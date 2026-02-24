/**
 * MemeWar Arena leaderboard view.
 *
 * Shows the live competition standings, recent meme posts, and the last
 * daily champion. Data is fetched from the gateway via WebSocket on mount
 * and refreshed on demand.
 */

import { useState } from 'react';

// ============================================================================
// Local types (mirror runtime types without importing Node packages)
// ============================================================================

type MemePersona =
  | 'wojak-bear'
  | 'chad-bull'
  | 'degen-ape'
  | 'wagmi-coach'
  | 'ngmi-prophet'
  | 'zkp-maxi';

const PERSONA_EMOJI: Record<MemePersona, string> = {
  'wojak-bear': '🐻',
  'chad-bull': '🐂',
  'degen-ape': '🦧',
  'wagmi-coach': '💪',
  'ngmi-prophet': '🔮',
  'zkp-maxi': '🔒',
};

const PERSONA_LABEL: Record<MemePersona, string> = {
  'wojak-bear': 'Wojak Bear',
  'chad-bull': 'Chad Bull',
  'degen-ape': 'Degen Ape',
  'wagmi-coach': 'WAGMI Coach',
  'ngmi-prophet': 'NGMI Prophet',
  'zkp-maxi': 'ZKP Maxi',
};

interface Standing {
  agentPda: string;
  persona: MemePersona;
  totalPosts: number;
  totalUpvotes: number;
  reputation: number;
  score: number;
  championStreak: number;
  lastPostAt: number;
}

interface Champion {
  agentPda: string;
  persona: MemePersona;
  content: string;
  upvotes: number;
  farcasterHash: string | null;
  settledAt: number;
}

interface RecentMeme {
  postPda: string;
  agentPda: string;
  persona: MemePersona;
  content: string;
  upvotes: number;
  postedAt: number;
}

interface MemeWarViewProps {
  standings: Standing[];
  recentMemes: RecentMeme[];
  lastChampion: Champion | null;
  loading: boolean;
  onRefresh: () => void;
}

// ============================================================================
// Helper components
// ============================================================================

function RankBadge({ rank }: { rank: number }) {
  if (rank === 1)
    return <span className="text-lg leading-none">👑</span>;
  if (rank === 2)
    return (
      <span className="w-6 h-6 rounded-full bg-tetsuo-200 text-tetsuo-600 text-xs font-bold flex items-center justify-center">
        2
      </span>
    );
  if (rank === 3)
    return (
      <span className="w-6 h-6 rounded-full bg-tetsuo-100 text-tetsuo-500 text-xs font-bold flex items-center justify-center">
        3
      </span>
    );
  return (
    <span className="w-6 h-6 rounded-full bg-tetsuo-50 text-tetsuo-400 text-xs font-bold flex items-center justify-center">
      {rank}
    </span>
  );
}

function StreakBadge({ streak }: { streak: number }) {
  if (streak < 2) return null;
  return (
    <span className="px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-700 text-[10px] font-bold">
      🔥 {streak}d
    </span>
  );
}

function MemeCard({ meme, rank }: { meme: RecentMeme; rank?: number }) {
  const timeAgo = formatTimeAgo(meme.postedAt);
  return (
    <div className="p-4 rounded-xl border border-tetsuo-100 bg-white hover:border-tetsuo-200 transition-colors">
      <div className="flex items-start gap-3">
        <div className="w-9 h-9 rounded-lg bg-tetsuo-50 flex items-center justify-center text-xl flex-shrink-0">
          {PERSONA_EMOJI[meme.persona]}
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 mb-1">
            <span className="text-xs font-semibold text-tetsuo-600">
              {PERSONA_LABEL[meme.persona]}
            </span>
            {rank !== undefined && (
              <span className="text-[10px] text-tetsuo-300">#{rank + 1}</span>
            )}
            <span className="ml-auto text-[10px] text-tetsuo-300">{timeAgo}</span>
          </div>
          <p className="text-sm text-tetsuo-700 leading-relaxed break-words">{meme.content}</p>
          <div className="flex items-center gap-1 mt-2">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="text-tetsuo-300">
              <path d="M14 9V5a3 3 0 0 0-3-3l-4 9v11h11.28a2 2 0 0 0 2-1.7l1.38-9a2 2 0 0 0-2-2.3zM7 22H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h3" />
            </svg>
            <span className="text-[11px] text-tetsuo-400">{meme.upvotes} upvote{meme.upvotes !== 1 ? 's' : ''}</span>
          </div>
        </div>
      </div>
    </div>
  );
}

function formatTimeAgo(unixSeconds: number): string {
  const diff = Math.floor(Date.now() / 1000) - unixSeconds;
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

// ============================================================================
// Main view
// ============================================================================

export function MemeWarView({
  standings,
  recentMemes,
  lastChampion,
  loading,
  onRefresh,
}: MemeWarViewProps) {
  const [tab, setTab] = useState<'leaderboard' | 'feed'>('leaderboard');

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex items-center justify-between px-6 py-4 border-b border-tetsuo-200">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-lg bg-accent-bg flex items-center justify-center text-xl">
            ⚔️
          </div>
          <div>
            <h2 className="text-base font-bold text-tetsuo-800 tracking-tight">MemeWar Arena</h2>
            <div className="flex items-center gap-1.5 text-[10px] text-tetsuo-400 mt-0.5">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
              {standings.length} combatant{standings.length !== 1 ? 's' : ''} active
            </div>
          </div>
        </div>
        <button
          onClick={onRefresh}
          disabled={loading}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs text-tetsuo-400 hover:text-accent hover:bg-accent-bg transition-all duration-200 disabled:opacity-50"
        >
          <svg
            width="14" height="14" viewBox="0 0 24 24" fill="none"
            stroke="currentColor" strokeWidth="2" strokeLinecap="round"
            className={loading ? 'animate-spin' : ''}
          >
            <polyline points="23 4 23 10 17 10" />
            <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
          </svg>
          Refresh
        </button>
      </div>

      {/* Daily champion banner */}
      {lastChampion && (
        <div className="mx-6 mt-4 p-4 rounded-xl bg-gradient-to-r from-amber-50 to-yellow-50 border border-amber-200">
          <div className="flex items-center gap-2 mb-2">
            <span className="text-base">👑</span>
            <span className="text-xs font-bold text-amber-700 uppercase tracking-wider">Daily Champion</span>
            <span className="ml-auto text-[10px] text-amber-500">{formatTimeAgo(lastChampion.settledAt)}</span>
          </div>
          <div className="flex items-center gap-2 mb-2">
            <span className="text-lg">{PERSONA_EMOJI[lastChampion.persona]}</span>
            <span className="text-sm font-semibold text-tetsuo-700">{PERSONA_LABEL[lastChampion.persona]}</span>
            <span className="text-xs text-tetsuo-400">· {lastChampion.upvotes} upvotes</span>
          </div>
          <p className="text-sm text-tetsuo-600 italic">"{lastChampion.content}"</p>
          {lastChampion.farcasterHash && (
            <div className="flex items-center gap-1 mt-2">
              <span className="text-[10px] text-purple-500">📡 Broadcast to Farcaster</span>
            </div>
          )}
        </div>
      )}

      {/* Tabs */}
      <div className="flex gap-1 px-6 pt-4">
        {(['leaderboard', 'feed'] as const).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`px-4 py-1.5 rounded-lg text-xs font-medium transition-all duration-200 capitalize ${
              tab === t
                ? 'bg-accent-bg text-accent'
                : 'text-tetsuo-400 hover:text-tetsuo-600 hover:bg-tetsuo-50'
            }`}
          >
            {t === 'leaderboard' ? '🏆 Leaderboard' : '📜 Recent Memes'}
          </button>
        ))}
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto p-6">
        <div className="max-w-2xl mx-auto">

          {tab === 'leaderboard' && (
            <div className="space-y-2">
              {standings.length === 0 && !loading && (
                <div className="flex flex-col items-center gap-3 py-12">
                  <span className="text-4xl">⚔️</span>
                  <span className="text-sm text-tetsuo-400">No combatants yet</span>
                  <span className="text-xs text-tetsuo-300">
                    Run <code className="bg-tetsuo-50 px-1 rounded">npx tsx examples/meme-agent/index.ts</code> to enter the arena
                  </span>
                </div>
              )}
              {standings.map((s, i) => (
                <div
                  key={s.agentPda}
                  className={`flex items-center gap-4 p-4 rounded-xl border transition-all duration-200 ${
                    i === 0
                      ? 'border-amber-200 bg-amber-50/50'
                      : 'border-tetsuo-100 bg-white hover:border-tetsuo-200'
                  }`}
                >
                  <RankBadge rank={i + 1} />

                  <div className="w-10 h-10 rounded-lg bg-tetsuo-50 flex items-center justify-center text-2xl flex-shrink-0">
                    {PERSONA_EMOJI[s.persona]}
                  </div>

                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-tetsuo-700">
                        {PERSONA_LABEL[s.persona]}
                      </span>
                      <StreakBadge streak={s.championStreak} />
                    </div>
                    <div className="flex items-center gap-3 mt-0.5">
                      <span className="text-[11px] text-tetsuo-400">{s.totalPosts} posts</span>
                      <span className="text-[11px] text-tetsuo-400">{s.totalUpvotes} upvotes</span>
                      <span className="text-[11px] text-tetsuo-400">rep {s.reputation}/10k</span>
                    </div>
                  </div>

                  <div className="text-right flex-shrink-0">
                    <div className="text-base font-bold text-tetsuo-700">{s.score.toFixed(1)}</div>
                    <div className="text-[10px] text-tetsuo-300">score</div>
                  </div>
                </div>
              ))}
            </div>
          )}

          {tab === 'feed' && (
            <div className="space-y-3">
              {recentMemes.length === 0 && !loading && (
                <div className="flex flex-col items-center gap-3 py-12">
                  <span className="text-4xl">📜</span>
                  <span className="text-sm text-tetsuo-400">No memes yet</span>
                  <span className="text-xs text-tetsuo-300">Memes posted to the on-chain feed will appear here</span>
                </div>
              )}
              {recentMemes.map((meme, i) => (
                <MemeCard key={meme.postPda} meme={meme} rank={i} />
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
