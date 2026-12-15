"use client";
import { CardReviewStats } from "@/components/card-review-stats";
import {
  CollectionSummary,
  RankBadge,
  type CollectionCount,
} from "@/components/card-rank";
import { cardRank, countByRank, pagesToCount } from "@/lib/card-rank";
import { Link } from "react-router";
import { useEffect, useRef, useState } from "react";
import { cardRequest } from "@/lib/card-client";
import type { Card, CardList } from "@/lib/card-contracts";

export function VocabularyList() {
  const [draft, setDraft] = useState("");
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<"active" | "archived">("active");
  const [search, setSearch] = useState(0);
  return (
    <main className="vocabulary-page">
      <h1 className="page-title">My list</h1>
      <div className="list-toolbar">
        <form
          className="list-search"
          onSubmit={(event) => {
            event.preventDefault();
            setQuery(draft.trim());
            setSearch((value) => value + 1);
          }}
        >
          <label htmlFor="vocabulary-search" className="sr-only">
            Search vocabulary
          </label>
          <input
            id="vocabulary-search"
            type="search"
            maxLength={100}
            placeholder="Search cards"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
          <button className="primary-button">Search</button>
        </form>
        <div className="list-filters" aria-label="Card status">
          {(["active", "archived"] as const).map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={status === value}
              onClick={() => setStatus(value)}
            >
              {value === "active" ? "Active" : "Archived"}
            </button>
          ))}
        </div>
      </div>
      <VocabularyResults key={status + search} query={query} status={status} />
    </main>
  );
}

// Counts the whole matching collection in the background, one page at a time,
// independently of the displayed (manually paginated) list. Aborted when the
// filter changes or the component unmounts; failures keep the honest partial count.
function useCollectionCount(query: string, status: string) {
  const [retry, setRetry] = useState(0);
  const [count, setCount] = useState<CollectionCount | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const seen = new Map<string, Card>();
    const publish = (total: number, state: CollectionCount["state"]) =>
      setCount({
        counts: countByRank([...seen.values()]),
        counted: seen.size,
        total,
        state,
      });
    void (async () => {
      let total = 0;
      try {
        for (let page = 1; ; page++) {
          const params = new URLSearchParams({
            q: query,
            status,
            page: String(page),
          });
          const result = await cardRequest<CardList>(
            "/api/cards?" + params,
            undefined,
            AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
          );
          if (controller.signal.aborted) return;
          total = result.total;
          for (const card of result.cards) seen.set(card.id, card);
          const needed = Math.ceil(total / result.pageSize);
          if (page >= needed || !result.cards.length)
            return publish(total, "done");
          if (page >= pagesToCount(total, result.pageSize))
            return publish(total, "capped");
          publish(total, "counting");
        }
      } catch {
        if (!controller.signal.aborted) publish(total, "failed");
      }
    })();
    return () => controller.abort();
  }, [query, status, retry]);
  return { count, retry: () => setRetry((n) => n + 1) };
}

function VocabularyResults({
  query,
  status,
}: {
  query: string;
  status: "active" | "archived";
}) {
  const [page, setPage] = useState(1);
  const [refresh, setRefresh] = useState(0);
  const [data, setData] = useState<CardList | null>(null);
  const [error, setError] = useState("");
  const collection = useCollectionCount(query, status);
  useEffect(() => {
    const controller = new AbortController();
    setError("");
    const params = new URLSearchParams({
      q: query,
      status,
      page: String(page),
    });
    void cardRequest<CardList>(
      "/api/cards?" + params,
      undefined,
      AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
    )
      .then((result) => {
        if (controller.signal.aborted) return;
        setData((previous) => {
          if (!previous || result.page === 1) return result;
          const seen = new Set(previous.cards.map((card) => card.id));
          return {
            ...result,
            cards: [
              ...previous.cards,
              ...result.cards.filter((card) => !seen.has(card.id)),
            ],
          };
        });
      })
      .catch((error) => {
        if (!controller.signal.aborted)
          setError(
            error instanceof Error
              ? error.message
              : "Could not load your list.",
          );
      });
    return () => controller.abort();
  }, [query, status, page, refresh]);
  const more = useRef<HTMLButtonElement>(null);
  const hasMore = data && data.page * data.pageSize < data.total;
  const nextPage = hasMore && data.page === page && !error ? page + 1 : null;
  useEffect(() => {
    if (
      !more.current ||
      nextPage === null ||
      typeof IntersectionObserver === "undefined"
    )
      return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) setPage(nextPage);
      },
      { rootMargin: "300px 0px" },
    );
    observer.observe(more.current);
    return () => observer.disconnect();
  }, [nextPage]);

  return (
    <section aria-label="Saved vocabulary">
      {data ? (
        <>
          <p role="status" className="list-summary">
            {data.total} {status} {data.total === 1 ? "card" : "cards"}
            {query ? " matching your search" : ""}
          </p>
          {collection.count && (
            <CollectionSummary
              count={collection.count}
              status={status}
              query={query}
              onRetry={collection.retry}
            />
          )}
          {data.cards.length ? (
            <div className="vocabulary-grid">
              {data.cards.map((card) => (
                <article className="vocabulary-card" key={card.id}>
                  <div className="vocabulary-card-top">
                    <span className="eyebrow">{card.content.sense}</span>
                    <RankBadge rank={cardRank(card.reviewStats.correct)} />
                  </div>
                  <h2 lang="en">
                    <Link to={"/list/" + card.id}>{card.content.english}</Link>
                  </h2>
                  <p className="russian-side" lang="ru">
                    {card.content.russian}
                  </p>
                  {card.content.context && (
                    <p className="card-context">{card.content.context}</p>
                  )}
                  <CardReviewStats stats={card.reviewStats} />
                  <div className="vocabulary-meta">
                    <span>
                      Version {card.version}
                      {card.status === "archived" ? " / Archived" : ""}
                    </span>
                    <Link
                      to={"/list/" + card.id}
                      aria-label={"Manage " + card.content.english}
                    >
                      Open card
                    </Link>
                  </div>
                </article>
              ))}
            </div>
          ) : (
            <div className="list-empty">
              <h2>
                {query
                  ? "No matching meanings."
                  : status === "archived"
                    ? "Nothing archived."
                    : "No saved cards."}
              </h2>
              {!query && status === "active" && (
                <Link className="primary-button" to="/">
                  Translate
                </Link>
              )}
            </div>
          )}
        </>
      ) : null}
      {error ? (
        <div className="error-banner" role="alert">
          <p>{error}</p>
          <button
            className="secondary-button"
            onClick={() => setRefresh((value) => value + 1)}
          >
            Retry loading
          </button>
        </div>
      ) : !data || data.page !== page ? (
        <p role="status" className="list-loading">
          {data ? "Loading more cards…" : "Loading cards…"}
        </p>
      ) : nextPage !== null ? (
        <button
          ref={more}
          className="secondary-button list-more"
          onClick={() => setPage(nextPage)}
        >
          Load more cards
        </button>
      ) : null}
    </section>
  );
}
