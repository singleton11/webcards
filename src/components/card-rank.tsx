import { RANKS, countByRank, rankProgress, type Rank } from "@/lib/card-rank";
import type { Card } from "@/lib/card-contracts";

export function RankBadge({ rank }: { rank: Rank }) {
  return (
    <span className="rank-badge" data-rank={rank.id}>
      <span>{rank.label}</span>
    </span>
  );
}

const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

export function CardRankPanel({ correct }: { correct: number }) {
  const { rank, next, remaining, fraction } = rankProgress(correct);
  const summary = next
    ? `${plural(remaining, "more correct answer")} to ${next.label}`
    : "Top rank reached";
  return (
    <section className="rank-panel" aria-label="Collection rank">
      <div className="rank-panel-head">
        <RankBadge rank={rank} />
        <span>{summary}</span>
      </div>
      <div
        className="rank-track"
        data-rank={(next ?? rank).id}
        role="progressbar"
        aria-label={next ? `Progress to ${next.label}` : "Rank progress"}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(fraction * 100)}
        aria-valuetext={summary}
      >
        <span style={{ width: `${Math.round(fraction * 100)}%` }} />
      </div>
      <ul className="rank-thresholds" aria-label="Rank thresholds">
        {RANKS.map((entry) => (
          <li
            key={entry.id}
            data-rank={entry.id}
            aria-current={entry.id === rank.id ? "true" : undefined}
          >
            <span>{entry.label}</span>
            <span>{entry.min === 0 ? "Saved" : `${entry.min} correct`}</span>
          </li>
        ))}
      </ul>
      <p className="rank-note">
        Every correct answer, in either direction, counts. Mistakes never lower
        a rank, and resetting learning keeps it. Deleting the card removes it.
      </p>
    </section>
  );
}

export function CollectionSummary({
  cards,
  total,
  status,
  query,
}: {
  cards: Card[];
  total: number;
  status: "active" | "archived";
  query: string;
}) {
  const counts = countByRank(cards);
  const complete = cards.length >= total;
  const scope = `${status}${total === 1 ? " card" : " cards"}${query ? " matching your search" : ""}`;
  return (
    <section className="collection-summary" aria-label="Collection">
      <p>
        {complete
          ? `All ${total} ${scope}`
          : `Counting the ${cards.length} cards loaded so far (${total} in this list). Load the rest to include them.`}
      </p>
      <ul>
        {RANKS.map((rank) => (
          <li key={rank.id} data-rank={rank.id}>
            <span>{rank.label}</span> <strong>{counts[rank.id]}</strong>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function PromotionToast({
  rank,
  name,
  onDismiss,
}: {
  rank: Rank | null;
  name: string;
  onDismiss: () => void;
}) {
  // The live region stays mounted so assistive tech announces its contents.
  return (
    <div role="status" className="rank-toast-slot">
      {rank && (
        <div className="rank-toast" data-rank={rank.id}>
          <div>
            <strong>Promoted to {rank.label}</strong>
            <span lang="en">{name}</span>
          </div>
          <button type="button" className="text-button" onClick={onDismiss}>
            Dismiss
          </button>
        </div>
      )}
    </div>
  );
}
