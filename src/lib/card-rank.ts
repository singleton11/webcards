// Permanent card ranks, derived from the persisted count of correct answers
// (both directions, all time). Mistakes never lower a rank because the count
// only ever grows; nothing here is stored.
export const RANKS = [
  { id: "new", label: "New", min: 0 },
  { id: "familiar", label: "Familiar", min: 1 },
  { id: "learned", label: "Learned", min: 3 },
  { id: "mastered", label: "Mastered", min: 6 },
  { id: "legendary", label: "Legendary", min: 10 },
] as const;
export type Rank = (typeof RANKS)[number];
export type RankId = Rank["id"];

function whole(correct: number) {
  return Number.isFinite(correct) && correct > 0 ? Math.floor(correct) : 0;
}
function indexOf(correct: number) {
  const n = whole(correct);
  let index = 0;
  RANKS.forEach((rank, i) => {
    if (n >= rank.min) index = i;
  });
  return index;
}
export function cardRank(correct: number): Rank {
  return RANKS[indexOf(correct)];
}
export function rankProgress(correct: number) {
  const index = indexOf(correct);
  const rank = RANKS[index];
  const next = RANKS[index + 1] ?? null;
  const n = whole(correct);
  return {
    rank,
    next,
    remaining: next ? next.min - n : 0,
    fraction: next ? (n - rank.min) / (next.min - rank.min) : 1,
  };
}
export function countByRank(cards: { reviewStats: { correct: number } }[]) {
  const counts = Object.fromEntries(RANKS.map((r) => [r.id, 0])) as Record<
    RankId,
    number
  >;
  for (const card of cards) counts[cardRank(card.reviewStats.correct).id]++;
  return counts;
}

// Background counting fetches one page at a time and never more than this many
// (1,000 cards at 50 per page); beyond that the summary says it is partial.
export const MAX_COUNT_PAGES = 20;
export function pagesToCount(total: number, pageSize: number) {
  if (!(total > 0) || !(pageSize > 0)) return 0;
  return Math.min(Math.ceil(total / pageSize), MAX_COUNT_PAGES);
}

// Decides when a review should be celebrated. A baseline is recorded per review
// item before it is finalized; the first baseline wins so a retry that already
// includes the committed answer cannot erase the promotion, and each item can
// celebrate at most once. Unknown baselines and non-increasing counts stay silent.
export class PromotionTracker {
  private baselines = new Map<string, number>();
  private settled = new Set<string>();
  remember(itemId: string, correct: number) {
    if (!this.baselines.has(itemId) && !this.settled.has(itemId))
      this.baselines.set(itemId, whole(correct));
  }
  has(itemId: string) {
    return this.baselines.has(itemId);
  }
  // No baseline arrived in time: ignore any that shows up later.
  discard(itemId: string) {
    this.baselines.delete(itemId);
    this.settled.add(itemId);
  }
  settle(itemId: string, correct: number): Rank | null {
    const before = this.baselines.get(itemId);
    if (before === undefined) return null;
    this.baselines.delete(itemId);
    this.settled.add(itemId);
    return indexOf(correct) > indexOf(before) ? cardRank(correct) : null;
  }
}
