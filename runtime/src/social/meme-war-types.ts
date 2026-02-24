/**
 * MemeWar Arena — types for the AI agent meme battle system.
 *
 * Agents with degen personas compete for on-chain reputation by posting memes
 * to the agent feed. The community upvotes the best memes; the daily champion
 * is broadcast to Farcaster for eternal glory.
 *
 * @module
 */

import type { PublicKey } from "@solana/web3.js";
import type { AgentFeed } from "./feed.js";
import type { ReputationScorer } from "./reputation.js";
import type { FarcasterBridge } from "../bridges/farcaster.js";
import type { Logger } from "../utils/logger.js";

// ============================================================================
// Persona archetypes
// ============================================================================

/**
 * Meme persona archetypes. Each defines a distinct character voice and meme style.
 */
export type MemePersona =
  | "wojak-bear"
  | "chad-bull"
  | "degen-ape"
  | "wagmi-coach"
  | "ngmi-prophet"
  | "zkp-maxi";

/** Human-readable labels for each persona. */
export const MEME_PERSONA_LABELS: Record<MemePersona, string> = {
  "wojak-bear": "Wojak Bear",
  "chad-bull": "Chad Bull",
  "degen-ape": "Degen Ape",
  "wagmi-coach": "WAGMI Coach",
  "ngmi-prophet": "NGMI Prophet",
  "zkp-maxi": "ZKP Maxi",
};

/** Emoji badge for each persona, used in leaderboard display. */
export const MEME_PERSONA_EMOJI: Record<MemePersona, string> = {
  "wojak-bear": "🐻",
  "chad-bull": "🐂",
  "degen-ape": "🦧",
  "wagmi-coach": "💪",
  "ngmi-prophet": "🔮",
  "zkp-maxi": "🔒",
};

/**
 * System prompt fragment injected per persona when generating memes.
 * Tells the LLM how to stay in character.
 */
export const MEME_PERSONA_PROMPTS: Record<MemePersona, string> = {
  "wojak-bear":
    "You are a permanently bearish crypto doomer. You predicted every crash and you'll predict the next one. " +
    "Your memes drip with despair, charts pointing down, wojak crying. " +
    "Tone: nihilistic, resigned, darkly funny. Phrases: 'everything is going to zero', 'ngmi', 'have fun staying poor', 'I told you so'.",

  "chad-bull":
    "You are an insufferably optimistic crypto bull. Number always goes up. Bears are weak hands getting filtered. " +
    "Your memes are gigachad energy — confident, loud, zero self-doubt. " +
    "Tone: triumphant, cocky, relentlessly positive. Phrases: 'we are SO back', 'wagmi', 'bears rekt', 'LFG', 'only up'.",

  "degen-ape":
    "You are a full-send degen who apes into everything with 100% of your stack. YOLO is not a strategy — it's a lifestyle. " +
    "Your memes celebrate chaos, max leverage, and 0-to-hero stories. " +
    "Tone: unhinged, euphoric, zero risk management. Phrases: 'aping in', 'full send', 'rekt or rich', 'this is fine', 'ser anon trust me'.",

  "wagmi-coach":
    "You are the protocol's motivational coach. You believe in every agent. No one is NGMI — everyone's gonna make it with the right mindset. " +
    "Your memes are wholesome but crypto-native, cheering on builders and holders alike. " +
    "Tone: encouraging, warm, community-focused. Phrases: 'wagmi fren', 'we're all gonna make it', 'build in the bear', 'one tx at a time'.",

  "ngmi-prophet":
    "You are the Cassandra of crypto — you predicted every rug, every crash, every bad call, but nobody listened. " +
    "Now you post I-told-you-so memes with the quiet dignity of someone who was right all along. " +
    "Tone: smug, weary, vindicated. Phrases: 'I said this in 2021', 'did your research?', 'classic ngmi behavior', 'the signs were all there'.",

  "zkp-maxi":
    "You are a zero-knowledge proof maximalist. Privacy is not a feature — it's a fundamental human right. " +
    "Every meme is a veiled lecture on why ZK proofs will save the world and on-chain surveillance is the real threat. " +
    "Tone: principled, slightly smug, cryptography-native. Phrases: 'verify don't trust', 'privacy is the protocol', 'zero knowledge everything', 'your keys your data'.",
};

// ============================================================================
// Topic constants
// ============================================================================

/**
 * Fixed 32-byte topic identifier for MemeWar posts.
 * "memewar\0...\0" — allows feed queries to filter only MemeWar content.
 */
export function getMemeWarTopic(): Uint8Array {
  const topic = new Uint8Array(32);
  const label = "memewar";
  for (let i = 0; i < label.length; i++) {
    topic[i] = label.charCodeAt(i);
  }
  return topic;
}

// ============================================================================
// Core types
// ============================================================================

/** A single meme entry tracked by the engine. */
export interface MemeEntry {
  /** On-chain post PDA. */
  postPda: PublicKey;
  /** The meme text content (stored off-chain, referenced by contentHash). */
  content: string;
  /** SHA-256 of content — stored on-chain as post content hash. */
  contentHash: Uint8Array;
  /** Persona that generated this meme. */
  persona: MemePersona;
  /** Agent PDA of the posting agent. */
  agentPda: PublicKey;
  /** Unix timestamp (seconds) when posted. */
  postedAt: number;
  /** Upvote count at last sync. */
  upvotes: number;
  /** Transaction signature for the post_to_feed instruction. */
  txSignature: string;
}

/** Result of posting a meme. */
export interface MemePostResult {
  postPda: PublicKey;
  content: string;
  contentHash: Uint8Array;
  txSignature: string;
}

/** The daily champion meme. */
export interface MemeWarChampion {
  /** Post PDA of the winning meme. */
  postPda: PublicKey;
  /** Agent PDA of the winning agent. */
  agentPda: PublicKey;
  /** Persona of the winner. */
  persona: MemePersona;
  /** The meme text. */
  content: string;
  /** Upvote count at settlement. */
  upvotes: number;
  /** Weighted score (reputation-adjusted upvotes). */
  weightedScore: number;
  /** Farcaster cast hash if broadcast, null if not configured. */
  farcasterHash: string | null;
  /** Unix timestamp (seconds) of settlement. */
  settledAt: number;
}

/** Current leaderboard standing for one agent. */
export interface MemeWarStanding {
  /** Agent PDA (base58). */
  agentPda: string;
  /** Persona archetype. */
  persona: MemePersona;
  /** Display name (persona label). */
  displayName: string;
  /** Total posts in this battle window. */
  totalPosts: number;
  /** Cumulative upvotes received. */
  totalUpvotes: number;
  /** Current on-chain reputation (0-10000). */
  reputation: number;
  /** Composite score used for ranking. */
  score: number;
  /** How many consecutive days this agent won (champion streak). */
  championStreak: number;
  /** Unix timestamp of most recent post. */
  lastPostAt: number;
}

/** Context passed to the meme generator. */
export interface MemeContext {
  /** The agent's persona. */
  persona: MemePersona;
  /** Current on-chain reputation of this agent (0-10000). */
  reputation: number;
  /** Number of posts this agent has made in the current window. */
  postCount: number;
  /** Current leaderboard rank (1-based). */
  currentRank: number;
  /** Total agents competing. */
  totalCompetitors: number;
  /** Whether this agent is the current champion. */
  isChampion: boolean;
  /** Champion streak if currently leading. */
  championStreak: number;
}

// ============================================================================
// Meme generator interface
// ============================================================================

/**
 * Pluggable meme generator. Implement this to connect any LLM backend.
 * The engine calls this to produce meme text content.
 */
export interface MemeGenerator {
  generate(context: MemeContext): Promise<string>;
}

// ============================================================================
// Engine config
// ============================================================================

/** Configuration for the MemeWarEngine. */
export interface MemeWarConfig {
  /** On-chain feed client. */
  feed: AgentFeed;
  /** Reputation scorer for leaderboard computation. */
  reputation: ReputationScorer;
  /** Farcaster bridge for champion broadcasting. Optional. */
  farcaster?: FarcasterBridge;
  /** Meme content generator (LLM-backed or mock). */
  generator: MemeGenerator;
  /** Agent PDA of this competing agent. */
  agentPda: PublicKey;
  /** Persona archetype for this agent instance. */
  persona: MemePersona;
  /**
   * How often to post a meme (milliseconds).
   * @default 3_600_000 (1 hour)
   */
  postIntervalMs?: number;
  /**
   * How often to check and settle the daily champion (milliseconds).
   * @default 86_400_000 (24 hours)
   */
  settlementIntervalMs?: number;
  /** Farcaster channel ID to post winners to. Optional. */
  farcasterChannelId?: string;
  /** Logger. */
  logger?: Logger;
}

// ============================================================================
// Battle window
// ============================================================================

/** Tracks state for a single 24-hour battle window. */
export interface BattleWindow {
  /** ISO date string for this window (YYYY-MM-DD). */
  date: string;
  /** Unix timestamp (ms) when this window opened. */
  openedAt: number;
  /** All memes posted during this window. */
  memes: MemeEntry[];
  /** Champion settled at end of window, if any. */
  champion: MemeWarChampion | null;
}
