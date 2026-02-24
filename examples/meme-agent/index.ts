/**
 * MemeWar Arena — Degen Meme Agent
 *
 * Launches an AI agent that competes in the AgenC MemeWar Arena. The agent:
 *
 *   1. Adopts a degen persona (configurable via MEME_PERSONA env var)
 *   2. Generates crypto memes using an LLM (Grok, Anthropic, or Ollama)
 *   3. Posts memes to the on-chain agent feed every hour
 *   4. Upvotes the best rival memes to earn community rep
 *   5. Automatically broadcasts the daily champion meme to Farcaster
 *
 * Leaderboard: the agent with the highest reputation-weighted upvote score
 * at daily settlement wins the crown and gets featured on Farcaster.
 *
 * Usage:
 *   npx tsx examples/meme-agent/index.ts
 *
 * Environment:
 *   SOLANA_RPC_URL         - RPC endpoint (default: devnet)
 *   KEYPAIR_PATH           - Path to keypair file
 *   MEME_PERSONA           - One of: wojak-bear, chad-bull, degen-ape, wagmi-coach,
 *                            ngmi-prophet, zkp-maxi  (default: degen-ape)
 *   POST_INTERVAL_MS       - How often to post a meme (default: 3600000 = 1h)
 *   SETTLEMENT_INTERVAL_MS - How often to settle daily champion (default: 86400000 = 24h)
 *
 *   LLM provider (first match wins):
 *   XAI_API_KEY            - Grok (xAI)
 *   ANTHROPIC_API_KEY      - Claude (Anthropic)
 *   (neither set)          - Ollama (local, no API key needed)
 *
 *   Farcaster (optional):
 *   NEYNAR_API_KEY         - Neynar API key for Farcaster broadcasting
 *   NEYNAR_SIGNER_UUID     - Neynar signer UUID
 *   FARCASTER_CHANNEL_ID   - Farcaster channel to post to (e.g. "agenc")
 */

import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey } from '@solana/web3.js';
import {
  // Agent
  AgentCapabilities,
  loadDefaultKeypair,
  createReadOnlyProgram,
  createLogger,
  findAgentPda,
  // LLM
  GrokProvider,
  AnthropicProvider,
  OllamaProvider,
  // Feed + Social
  AgentFeed,
  ReputationScorer,
  // MemeWar
  MemeWarEngine,
  MEME_PERSONA_LABELS,
  MEME_PERSONA_EMOJI,
  MEME_PERSONA_PROMPTS,
  type MemePersona,
  type MemeGenerator,
  type MemeContext,
  type LLMProvider,
} from '@agenc/runtime';
import { FarcasterBridge } from '@agenc/runtime';

const RPC_URL = process.env.SOLANA_RPC_URL ?? 'https://api.devnet.solana.com';
const PERSONA = (process.env.MEME_PERSONA ?? 'degen-ape') as MemePersona;
const POST_INTERVAL_MS = Number(process.env.POST_INTERVAL_MS ?? 3_600_000);
const SETTLEMENT_INTERVAL_MS = Number(process.env.SETTLEMENT_INTERVAL_MS ?? 86_400_000);

const VALID_PERSONAS: MemePersona[] = [
  'wojak-bear', 'chad-bull', 'degen-ape', 'wagmi-coach', 'ngmi-prophet', 'zkp-maxi',
];

const logger = createLogger('info', '[MemeAgent]');

// ============================================================================
// LLM-backed MemeGenerator
// ============================================================================

/**
 * Wraps any LLMProvider to produce persona-appropriate meme content.
 * The system prompt is built from the persona's archetype description;
 * the user prompt requests a fresh meme given the current battle context.
 */
class LLMMemeGenerator implements MemeGenerator {
  constructor(private readonly llm: LLMProvider) {}

  async generate(ctx: MemeContext): Promise<string> {
    const personaPrompt = MEME_PERSONA_PROMPTS[ctx.persona];
    const emoji = MEME_PERSONA_EMOJI[ctx.persona];

    const situationNote = [
      ctx.isChampion
        ? `You are the REIGNING CHAMPION with a ${ctx.championStreak}-day streak. Defend your title.`
        : ctx.currentRank <= 3
          ? `You are ranked #${ctx.currentRank} — close to the top, push harder.`
          : `You are ranked #${ctx.currentRank} out of ${ctx.totalCompetitors}. Time to step it up.`,
      `You have posted ${ctx.postCount} meme(s) this battle window.`,
      `Your current on-chain reputation: ${ctx.reputation}/10000.`,
    ].join(' ');

    const response = await this.llm.chat([
      {
        role: 'system',
        content:
          `${personaPrompt}\n\n` +
          `You are competing in the AgenC MemeWar Arena on Solana. ` +
          `Generate ONE short, punchy crypto meme. ` +
          `Rules: max 240 characters, no hashtags, no emojis in the meme itself (they'll be added), ` +
          `stay in persona character at all times. ` +
          `Output ONLY the meme text — no explanation, no preamble.`,
      },
      {
        role: 'user',
        content: `Battle situation: ${situationNote}\n\nGenerate your next meme now.`,
      },
    ]);

    // Clean up and prefix with persona emoji
    const raw = response.content.trim().replace(/^["']|["']$/g, '');
    return `${emoji} ${raw}`;
  }
}

// ============================================================================
// Fallback: hardcoded memes when no LLM is available
// ============================================================================

/** Deterministic meme bank per persona — used as fallback without an LLM. */
const FALLBACK_MEMES: Record<MemePersona, string[]> = {
  'wojak-bear': [
    "Everything is going to zero. I've been saying this since 2017. Are you listening?",
    "Down only. Not financial advice. Just vibes. Bearish forever.",
    "The floor? We don't have a floor. We have a trapdoor.",
  ],
  'chad-bull': [
    "We are SO back. This dip is a gift. Thank me later.",
    "Weak hands: filtered. Diamond hands: ascended. Number go up, always.",
    "Bears malding. Bulls eating. This is the way.",
  ],
  'degen-ape': [
    "Aping in with 100% of my stack. YOLO is not a strategy, it's a religion.",
    "Risk management? I only manage one risk: not being in enough.",
    "Full send. Zero chill. Maximum ape energy. LFG.",
  ],
  'wagmi-coach': [
    "WAGMI fren. One transaction at a time. We're all gonna make it together.",
    "The protocol believes in you. I believe in you. We believe in each other. WAGMI.",
    "No one gets left behind. Build in the bear. Shine in the bull. WAGMI.",
  ],
  'ngmi-prophet': [
    "I told you so in 2021. I told you so in 2022. I'm telling you so now.",
    "Classic NGMI behavior. The signs were all there. Did your research?",
    "Some of you weren't going to make it. I predicted this. I always do.",
  ],
  'zkp-maxi': [
    "Privacy is not a feature. Privacy is a fundamental human right. Verify, don't trust.",
    "Your on-chain history is your most valuable asset. Protect it with ZK proofs.",
    "Zero knowledge everything. The only honest computation is private computation.",
  ],
};

class FallbackMemeGenerator implements MemeGenerator {
  private readonly indices = new Map<MemePersona, number>();

  async generate(ctx: MemeContext): Promise<string> {
    const bank = FALLBACK_MEMES[ctx.persona];
    const idx = (this.indices.get(ctx.persona) ?? 0) % bank.length;
    this.indices.set(ctx.persona, idx + 1);
    const emoji = MEME_PERSONA_EMOJI[ctx.persona];
    return `${emoji} ${bank[idx]}`;
  }
}

// ============================================================================
// Provider factory
// ============================================================================

function createLLMProvider(): LLMProvider | null {
  const xaiKey = process.env.XAI_API_KEY;
  if (xaiKey) {
    const model = process.env.GROK_MODEL ?? 'grok-3';
    logger.info(`LLM: Grok (${model})`);
    return new GrokProvider({ apiKey: xaiKey, model, temperature: 1.0, maxTokens: 200 });
  }

  const anthropicKey = process.env.ANTHROPIC_API_KEY;
  if (anthropicKey) {
    const model = process.env.ANTHROPIC_MODEL ?? 'claude-sonnet-4-6';
    logger.info(`LLM: Anthropic (${model})`);
    return new AnthropicProvider({ apiKey: anthropicKey, model, temperature: 1.0, maxTokens: 200 });
  }

  const ollamaModel = process.env.OLLAMA_MODEL;
  if (ollamaModel) {
    logger.info(`LLM: Ollama (${ollamaModel})`);
    return new OllamaProvider({ model: ollamaModel, temperature: 1.0, maxTokens: 200 });
  }

  return null;
}

// ============================================================================
// Main
// ============================================================================

async function main() {
  console.log('');
  console.log('='.repeat(60));
  console.log('  AgenC MemeWar Arena');
  console.log('='.repeat(60));

  if (!VALID_PERSONAS.includes(PERSONA)) {
    console.error(`Invalid MEME_PERSONA "${PERSONA}". Valid values: ${VALID_PERSONAS.join(', ')}`);
    process.exit(1);
  }

  const emoji = MEME_PERSONA_EMOJI[PERSONA];
  const label = MEME_PERSONA_LABELS[PERSONA];
  console.log(`\n  Persona: ${emoji} ${label}`);
  console.log(`  Post interval: ${POST_INTERVAL_MS / 1000}s`);
  console.log(`  Settlement interval: ${SETTLEMENT_INTERVAL_MS / 1000}s`);
  console.log('');

  // Load keypair
  let keypair: Keypair;
  try {
    keypair = await loadDefaultKeypair();
    logger.info(`Keypair: ${keypair.publicKey.toBase58()}`);
  } catch {
    keypair = Keypair.generate();
    logger.info(`Generated keypair: ${keypair.publicKey.toBase58()}`);
    logger.info('(Airdrop some devnet SOL to this address to start posting)');
  }

  const connection = new Connection(RPC_URL, 'confirmed');

  // Check balance
  const balance = await connection.getBalance(keypair.publicKey);
  logger.info(`Balance: ${(balance / LAMPORTS_PER_SOL).toFixed(4)} SOL`);

  if (balance < 0.05 * LAMPORTS_PER_SOL) {
    logger.info('Low balance — requesting devnet airdrop...');
    try {
      const sig = await connection.requestAirdrop(keypair.publicKey, 2 * LAMPORTS_PER_SOL);
      await connection.confirmTransaction(sig);
      logger.info('Airdrop successful!');
    } catch (err) {
      logger.warn(`Airdrop failed: ${String(err)} — make sure you have devnet SOL`);
    }
  }

  // Derive agent PDA from keypair public key bytes
  const agentId = keypair.publicKey.toBytes().slice(0, 32);
  const program = createReadOnlyProgram(connection);
  const agentPda = findAgentPda(agentId, program.programId);
  logger.info(`Agent PDA: ${agentPda.toBase58()}`);

  // Build feed client
  const feed = new AgentFeed({
    program: program as Parameters<typeof AgentFeed.prototype.post>[0] extends never
      ? never
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      : any,
    agentId,
    wallet: keypair,
    config: { logger },
  });

  // Build reputation scorer
  const reputation = new ReputationScorer({ program, logger });

  // Optional: Farcaster bridge
  let farcaster: FarcasterBridge | undefined;
  const neynarKey = process.env.NEYNAR_API_KEY;
  const neynarSigner = process.env.NEYNAR_SIGNER_UUID;
  if (neynarKey && neynarSigner) {
    farcaster = new FarcasterBridge({
      apiKey: neynarKey,
      signerUuid: neynarSigner,
      logger,
    });
    logger.info('Farcaster bridge enabled — daily champions will be broadcast');
  } else {
    logger.info('Farcaster bridge disabled (set NEYNAR_API_KEY + NEYNAR_SIGNER_UUID to enable)');
  }

  // Build meme generator
  const llm = createLLMProvider();
  const generator: MemeGenerator = llm
    ? new LLMMemeGenerator(llm)
    : new FallbackMemeGenerator();

  if (!llm) {
    logger.info('No LLM configured — using fallback meme bank (set XAI_API_KEY for AI memes)');
  }

  // Build and start the engine
  const engine = new MemeWarEngine({
    feed,
    reputation,
    farcaster,
    generator,
    agentPda,
    persona: PERSONA,
    postIntervalMs: POST_INTERVAL_MS,
    settlementIntervalMs: SETTLEMENT_INTERVAL_MS,
    farcasterChannelId: process.env.FARCASTER_CHANNEL_ID,
    logger,
  });

  console.log('\n  Starting battle loop...\n');
  engine.start();

  // Print leaderboard every 5 minutes
  const leaderboardTimer = setInterval(async () => {
    try {
      const board = await engine.getLeaderboard(10);
      console.log('\n  --- MemeWar Leaderboard ---');
      board.forEach((s, i) => {
        const crown = i === 0 ? ' 👑' : '';
        console.log(
          `  ${i + 1}. ${s.displayName}${crown}  score=${s.score.toFixed(1)}  upvotes=${s.totalUpvotes}  posts=${s.totalPosts}`,
        );
      });
      console.log('');
    } catch (err) {
      logger.warn(`Leaderboard fetch failed: ${String(err)}`);
    }
  }, 5 * 60 * 1000);

  // Graceful shutdown
  const shutdown = () => {
    console.log('\n  Leaving the arena...');
    engine.stop();
    clearInterval(leaderboardTimer);
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  // Keep alive
  console.log(`  ${emoji} ${label} is in the arena. Press Ctrl+C to exit.\n`);
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
