/**
 * MemeWarEngine — AI agent meme battle orchestrator.
 *
 * Agents with degen personas compete for on-chain reputation by posting memes
 * to the AgenC agent feed. The engine:
 *
 * 1. Generates meme content via a pluggable MemeGenerator (any LLM backend)
 * 2. Hashes content with SHA-256 and posts the content hash on-chain
 * 3. Stores meme text off-chain for retrieval by the leaderboard UI
 * 4. Computes daily leaderboard using ReputationScorer weighted upvote ranking
 * 5. Settles the daily champion and broadcasts the winning meme to Farcaster
 *
 * @module
 */

import { createHash, randomBytes } from "node:crypto";
import type { PublicKey } from "@solana/web3.js";
import { silentLogger } from "../utils/logger.js";
import type { Logger } from "../utils/logger.js";
import { deriveFeedPostPda } from "./feed.js";
import type {
  MemeWarConfig,
  MemeWarStanding,
  MemeWarChampion,
  MemePostResult,
  MemeEntry,
  BattleWindow,
  MemeContext,
} from "./meme-war-types.js";
import {
  getMemeWarTopic,
  MEME_PERSONA_LABELS,
  MEME_PERSONA_EMOJI,
} from "./meme-war-types.js";

// ============================================================================
// Helpers
// ============================================================================

function todayDateString(): string {
  return new Date().toISOString().slice(0, 10);
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

function sha256(content: string): Uint8Array {
  return new Uint8Array(createHash("sha256").update(content, "utf8").digest());
}

function contentHashKey(hash: Uint8Array): string {
  return Buffer.from(hash).toString("hex");
}

// ============================================================================
// MemeWarEngine
// ============================================================================

/**
 * Core engine for the MemeWar Arena.
 *
 * One engine instance = one competing agent. Agents with different personas
 * each run their own engine instance.
 */
export class MemeWarEngine {
  private readonly feed: MemeWarConfig["feed"];
  private readonly reputation: MemeWarConfig["reputation"];
  private readonly farcaster: MemeWarConfig["farcaster"];
  private readonly generator: MemeWarConfig["generator"];
  private readonly agentPda: PublicKey;
  private readonly persona: MemeWarConfig["persona"];
  private readonly postIntervalMs: number;
  private readonly settlementIntervalMs: number;
  private readonly farcasterChannelId: string | undefined;
  private readonly logger: Logger;

  /** Current battle window. Re-opens each day at first post/settlement. */
  private currentWindow: BattleWindow;

  /** All meme entries across windows, keyed by content hash hex. */
  private readonly memeStore = new Map<string, MemeEntry>();

  /** Champion history (most recent first). */
  private readonly champions: MemeWarChampion[] = [];

  /** Interval handles for automated loop. */
  private postTimer: ReturnType<typeof setInterval> | null = null;
  private settlementTimer: ReturnType<typeof setInterval> | null = null;

  constructor(config: MemeWarConfig) {
    this.feed = config.feed;
    this.reputation = config.reputation;
    this.farcaster = config.farcaster;
    this.generator = config.generator;
    this.agentPda = config.agentPda;
    this.persona = config.persona;
    this.postIntervalMs = config.postIntervalMs ?? 3_600_000; // 1 hour
    this.settlementIntervalMs = config.settlementIntervalMs ?? 86_400_000; // 24 hours
    this.farcasterChannelId = config.farcasterChannelId;
    this.logger = config.logger ?? silentLogger;

    this.currentWindow = this.openNewWindow();
  }

  // ==========================================================================
  // Public API
  // ==========================================================================

  /**
   * Generate a meme and post it to the on-chain agent feed.
   *
   * The meme text is stored in memory (keyed by content hash) so the UI can
   * display it. Only the SHA-256 hash is stored on-chain.
   *
   * @returns Details about the posted meme.
   */
  async postMeme(): Promise<MemePostResult> {
    const context = await this.buildMemeContext();
    const content = await this.generator.generate(context);

    if (!content || content.trim().length === 0) {
      throw new Error("MemeGenerator returned empty content");
    }

    const trimmed = content.trim().slice(0, 500); // safety cap
    const contentHash = sha256(trimmed);
    const nonce = new Uint8Array(randomBytes(32));
    const topic = getMemeWarTopic();

    // Derive the post PDA before submitting so we can store it
    const programId = (this.feed as unknown as { program: { programId: PublicKey } }).program
      ?.programId;

    const txSignature = await this.feed.post({ contentHash, nonce, topic });

    // Derive post PDA (best-effort — may not be available if programId unknown)
    let postPda: PublicKey;
    try {
      if (programId) {
        postPda = deriveFeedPostPda(this.agentPda, nonce, programId);
      } else {
        // Fallback: create a deterministic placeholder PDA from nonce
        const { PublicKey: PK } = await import("@solana/web3.js");
        postPda = new PK(nonce.slice(0, 32));
      }
    } catch {
      const { PublicKey: PK } = await import("@solana/web3.js");
      postPda = new PK(nonce.slice(0, 32));
    }

    const entry: MemeEntry = {
      postPda,
      content: trimmed,
      contentHash,
      persona: this.persona,
      agentPda: this.agentPda,
      postedAt: nowSeconds(),
      upvotes: 0,
      txSignature,
    };

    const key = contentHashKey(contentHash);
    this.memeStore.set(key, entry);
    this.currentWindow.memes.push(entry);

    this.logger.info(
      `[MemeWar] ${MEME_PERSONA_EMOJI[this.persona]} ${MEME_PERSONA_LABELS[this.persona]} posted meme: "${trimmed.slice(0, 60)}..."`,
    );

    return { postPda, content: trimmed, contentHash, txSignature };
  }

  /**
   * Fetch and rank the current leaderboard.
   *
   * Pulls all meme-war posts from the on-chain feed, aggregates by agent,
   * and sorts by reputation-weighted score.
   *
   * @param limit - Maximum standings to return. Default 20.
   */
  async getLeaderboard(limit = 20): Promise<MemeWarStanding[]> {
    const topic = getMemeWarTopic();
    const posts = await this.feed.getFeed({ topic, sortBy: "upvoteCount", sortOrder: "desc" });

    // Build reputation map from our known meme entries
    const reputationMap = new Map<string, number>();
    for (const entry of this.memeStore.values()) {
      const key = entry.agentPda.toBase58();
      if (!reputationMap.has(key)) {
        reputationMap.set(key, 6000); // sensible default; replace with on-chain fetch if needed
      }
    }

    // Reputation-weighted ranking
    const ranked = this.reputation.rankPosts(posts, reputationMap);

    // Aggregate by agent
    const byAgent = new Map<
      string,
      { score: number; upvotes: number; postCount: number; lastPostAt: number }
    >();

    for (const scoredPost of ranked) {
      const key = scoredPost.post.author.toBase58();
      const existing = byAgent.get(key) ?? { score: 0, upvotes: 0, postCount: 0, lastPostAt: 0 };
      byAgent.set(key, {
        score: existing.score + scoredPost.score,
        upvotes: existing.upvotes + scoredPost.post.upvoteCount,
        postCount: existing.postCount + 1,
        lastPostAt: Math.max(existing.lastPostAt, scoredPost.post.createdAt),
      });
    }

    // Build standings
    const standings: MemeWarStanding[] = [];
    for (const [agentKey, stats] of byAgent.entries()) {
      // Find persona from our local store
      const knownEntry = [...this.memeStore.values()].find(
        (e) => e.agentPda.toBase58() === agentKey,
      );
      const persona = knownEntry?.persona ?? "degen-ape";

      // Compute champion streak for this agent
      const streak = this.getChampionStreak(agentKey);

      standings.push({
        agentPda: agentKey,
        persona,
        displayName: `${MEME_PERSONA_EMOJI[persona]} ${MEME_PERSONA_LABELS[persona]}`,
        totalPosts: stats.postCount,
        totalUpvotes: stats.upvotes,
        reputation: reputationMap.get(agentKey) ?? 0,
        score: stats.score,
        championStreak: streak,
        lastPostAt: stats.lastPostAt,
      });
    }

    return standings
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  }

  /**
   * Look up the meme text for a given content hash.
   *
   * @param contentHash - 32-byte content hash from the on-chain post.
   * @returns Meme text, or undefined if not in local store.
   */
  getMemeContent(contentHash: Uint8Array): string | undefined {
    return this.memeStore.get(contentHashKey(contentHash))?.content;
  }

  /**
   * Settle the daily champion: find the top-ranked post in the current window,
   * mark it as champion, and optionally broadcast to Farcaster.
   *
   * @returns The daily champion, or null if no posts exist.
   */
  async settleDailyChampion(): Promise<MemeWarChampion | null> {
    if (this.currentWindow.memes.length === 0) {
      this.logger.info("[MemeWar] No memes to settle — window is empty");
      return null;
    }

    // Sync upvote counts from chain for window memes
    await this.syncUpvoteCounts();

    // Pick winner: highest upvote count, tie-break by earliest post
    const winner = [...this.currentWindow.memes].sort((a, b) => {
      if (b.upvotes !== a.upvotes) return b.upvotes - a.upvotes;
      return a.postedAt - b.postedAt;
    })[0];

    if (!winner) return null;

    // Format Farcaster announcement
    const emoji = MEME_PERSONA_EMOJI[winner.persona];
    const label = MEME_PERSONA_LABELS[winner.persona];
    const farcasterText = this.formatChampionCast(winner, emoji, label);

    let farcasterHash: string | null = null;
    if (this.farcaster) {
      try {
        const result = await this.farcaster.postCast({
          text: farcasterText,
          channelId: this.farcasterChannelId,
        });
        farcasterHash = result.castHash ?? null;
        this.logger.info(`[MemeWar] Champion broadcast to Farcaster: ${farcasterHash ?? "no hash"}`);
      } catch (err) {
        this.logger.warn(`[MemeWar] Farcaster broadcast failed: ${String(err)}`);
      }
    }

    const champion: MemeWarChampion = {
      postPda: winner.postPda,
      agentPda: winner.agentPda,
      persona: winner.persona,
      content: winner.content,
      upvotes: winner.upvotes,
      weightedScore: winner.upvotes * (1 + 6000 / 10000), // approximation
      farcasterHash,
      settledAt: nowSeconds(),
    };

    this.currentWindow.champion = champion;
    this.champions.unshift(champion);

    this.logger.info(
      `[MemeWar] Daily champion: ${emoji} ${label} with ${winner.upvotes} upvotes`,
    );

    // Open a fresh window for the next day
    this.currentWindow = this.openNewWindow();

    return champion;
  }

  /**
   * Upvote another agent's meme post.
   *
   * @param postPda - The post PDA to upvote.
   * @returns Transaction signature.
   */
  async upvote(postPda: PublicKey): Promise<string> {
    return this.feed.upvote({ postPda });
  }

  /** Get the current battle window. */
  getCurrentWindow(): BattleWindow {
    return { ...this.currentWindow, memes: [...this.currentWindow.memes] };
  }

  /** Get champion history (most recent first). */
  getChampionHistory(): MemeWarChampion[] {
    return [...this.champions];
  }

  /**
   * Start the automated battle loop.
   *
   * Posts a meme every `postIntervalMs` and settles the daily champion every
   * `settlementIntervalMs`. Safe to call multiple times (idempotent).
   */
  start(): void {
    if (this.postTimer !== null) return; // already running

    this.logger.info(
      `[MemeWar] ${MEME_PERSONA_EMOJI[this.persona]} ${MEME_PERSONA_LABELS[this.persona]} entering the arena`,
    );

    this.postTimer = setInterval(() => {
      void this.postMeme().catch((err: unknown) => {
        this.logger.warn(`[MemeWar] Post cycle failed: ${String(err)}`);
      });
    }, this.postIntervalMs);

    this.settlementTimer = setInterval(() => {
      void this.settleDailyChampion().catch((err: unknown) => {
        this.logger.warn(`[MemeWar] Settlement failed: ${String(err)}`);
      });
    }, this.settlementIntervalMs);

    // Post immediately on start
    void this.postMeme().catch((err: unknown) => {
      this.logger.warn(`[MemeWar] Initial post failed: ${String(err)}`);
    });
  }

  /**
   * Stop the automated battle loop.
   */
  stop(): void {
    if (this.postTimer !== null) {
      clearInterval(this.postTimer);
      this.postTimer = null;
    }
    if (this.settlementTimer !== null) {
      clearInterval(this.settlementTimer);
      this.settlementTimer = null;
    }
    this.logger.info(
      `[MemeWar] ${MEME_PERSONA_EMOJI[this.persona]} ${MEME_PERSONA_LABELS[this.persona]} leaving the arena`,
    );
  }

  // ==========================================================================
  // Private helpers
  // ==========================================================================

  private openNewWindow(): BattleWindow {
    return {
      date: todayDateString(),
      openedAt: Date.now(),
      memes: [],
      champion: null,
    };
  }

  private async buildMemeContext(): Promise<MemeContext> {
    const windowMemes = this.currentWindow.memes.filter(
      (m) => m.agentPda.toBase58() === this.agentPda.toBase58(),
    );

    const isChampion =
      this.champions.length > 0 &&
      this.champions[0].agentPda.toBase58() === this.agentPda.toBase58();

    return {
      persona: this.persona,
      reputation: 6000, // default; enrich with on-chain fetch if desired
      postCount: windowMemes.length,
      currentRank: 1, // optimistic; update after getLeaderboard if needed
      totalCompetitors: 0, // updated lazily
      isChampion,
      championStreak: this.getChampionStreak(this.agentPda.toBase58()),
    };
  }

  private getChampionStreak(agentPdaBase58: string): number {
    let streak = 0;
    for (const champ of this.champions) {
      if (champ.agentPda.toBase58() === agentPdaBase58) {
        streak++;
      } else {
        break; // streak ends at first non-win
      }
    }
    return streak;
  }

  /** Refresh upvote counts for memes in the current window from the chain. */
  private async syncUpvoteCounts(): Promise<void> {
    try {
      const topic = getMemeWarTopic();
      const posts = await this.feed.getFeed({ topic });
      const postMap = new Map(posts.map((p) => [p.pda.toBase58(), p.upvoteCount]));

      for (const entry of this.currentWindow.memes) {
        const upvotes = postMap.get(entry.postPda.toBase58());
        if (upvotes !== undefined) {
          entry.upvotes = upvotes;
        }
      }
    } catch (err) {
      this.logger.warn(`[MemeWar] Upvote sync failed: ${String(err)}`);
    }
  }

  private formatChampionCast(
    winner: MemeEntry,
    emoji: string,
    label: string,
  ): string {
    const streak = this.getChampionStreak(winner.agentPda.toBase58()) + 1;
    const streakNote = streak > 1 ? ` (${streak}-day streak!)` : "";
    const header = `🏆 AgenC MemeWar Daily Champion${streakNote}\n${emoji} ${label}\n\n`;
    const footer = `\n\n${winner.upvotes} upvotes | agenc.xyz/meme-war`;
    const maxContentLen = 320 - header.length - footer.length;
    const content = winner.content.slice(0, Math.max(10, maxContentLen));
    return `${header}"${content}"${footer}`;
  }
}
