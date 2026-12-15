"use client";
import { Link } from "react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { PromotionToast } from "./card-rank";
import { PromotionTracker, type Rank } from "@/lib/card-rank";
import { cardRequest } from "@/lib/card-client";
import type { Card } from "@/lib/card-contracts";
import { EveningReminder } from "./evening-reminder";
import type { ReviewCommand, Today } from "@/lib/review-contracts";

async function request(command?: ReviewCommand): Promise<Today> {
  const response = await fetch(
    "/api/reviews",
    command
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(command),
        }
      : { cache: "no-store" },
  );
  const body = await response.json();
  if (!response.ok)
    throw new Error(body.error || "Review is unavailable. Please retry.");
  return body;
}
const verdicts = {
  correct: { label: "Correct", icon: "✓" },
  incorrect: { label: "Incorrect", icon: "×" },
  partial: { label: "Partially correct", icon: "◐" },
  typo: { label: "Typo", icon: "✎" },
  needs_review: { label: "Needs review", icon: "?" },
  reveal: { label: "Answer revealed", icon: "↗" },
};

// Rank feedback is decorative and best-effort: a failed lookup stays silent and
// never delays or blocks the review itself.
async function lookup(cardId: string) {
  return (
    await cardRequest<{ card: Card }>(
      "/api/cards/" + cardId,
      undefined,
      AbortSignal.timeout(4000),
    )
  ).card;
}

export function DailyReview() {
  const tracker = useRef(new PromotionTracker());
  const baselines = useRef(new Map<string, Promise<void>>());
  const [promotion, setPromotion] = useState<{
    rank: Rank;
    name: string;
  } | null>(null);
  const [today, setToday] = useState<Today | null>(null);
  const [answer, setAnswer] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try {
      setToday(await request());
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load Today.");
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  const session = today?.session;
  const current = session?.item;
  useEffect(() => {
    setAnswer(current?.answer ?? "");
  }, [current?.id, current?.answer]);
  useEffect(() => {
    if (!current || tracker.current.has(current.id)) return;
    if (!baselines.current.has(current.id))
      baselines.current.set(
        current.id,
        lookup(current.cardId).then(
          (card) =>
            tracker.current.remember(current.id, card.reviewStats.correct),
          () => undefined,
        ),
      );
  }, [current]);
  useEffect(() => {
    if (!promotion) return;
    const timer = setTimeout(() => setPromotion(null), 10000);
    return () => clearTimeout(timer);
  }, [promotion]);
  async function celebrate(itemId: string, cardId: string) {
    try {
      const card = await lookup(cardId);
      const rank = tracker.current.settle(itemId, card.reviewStats.correct);
      baselines.current.delete(itemId);
      if (rank)
        setPromotion({
          rank,
          name: card.content.english + " / " + card.content.russian,
        });
    } catch {
      // Feedback only; the confirmed review is already saved.
    }
  }
  async function act(command: ReviewCommand) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const rated =
        command.action === "finalize" && current?.id === command.itemId
          ? { itemId: command.itemId, cardId: current.cardId }
          : null;
      // Never wait on the lookup: without a baseline by now, stay silent.
      const known = rated ? tracker.current.has(rated.itemId) : false;
      if (rated && !known) tracker.current.discard(rated.itemId);
      setToday(await request(command));
      if (rated && known) void celebrate(rated.itemId, rated.cardId);
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Connection interrupted. Retry the same action; no answer has been discarded.",
      );
    } finally {
      setBusy(false);
    }
  }
  const verdict =
    current?.grade?.source === "reveal" ? "reveal" : current?.grade?.verdict;
  const defaultAction =
    current?.grade?.verdict === "correct" ||
    current?.grade?.verdict === "incorrect" ||
    current?.grade?.verdict === "partial";
  return (
    <main className="review-page">
      <h1 className="page-title">Today</h1>
      <PromotionToast
        rank={promotion?.rank ?? null}
        name={promotion?.name ?? ""}
        onDismiss={() => setPromotion(null)}
      />
      <EveningReminder />
      {error && (
        <div className="error-banner" role="alert">
          {error}{" "}
          <button
            className="text-button"
            onClick={() => void load()}
            disabled={busy}
          >
            Refresh Today
          </button>
        </div>
      )}
      {!today ? (
        <p role="status">
          {error ? "Today could not be loaded." : "Loading your review..."}
        </p>
      ) : (
        <>
          <section className="review-stats" aria-label="Today's progress">
            <div>
              <span>Reviewed</span>
              <strong>{today.completed}</strong>
            </div>
            <div>
              <span>Due</span>
              <strong>{today.dueCards}</strong>
            </div>
            <div>
              <span>Total cards</span>
              <strong>{today.totalCards}</strong>
            </div>
          </section>
          {!current ? (
            <section className="review-empty">
              {today.dueCards === 0 && (
                <>
                  <h2>You're all caught up.</h2>
                  {today.attempts > 0 && <p>Missed cards return tomorrow.</p>}
                </>
              )}
              {today.dueCards > 0 && (
                <button
                  className="primary-button"
                  disabled={busy}
                  onClick={() => void act({ action: "start" })}
                >
                  Start review
                </button>
              )}{" "}
              <Link className="secondary-button review-link" to="/">
                Translate
              </Link>
            </section>
          ) : (
            <section className="review-sheet" aria-label="Review question">
              <div className="review-topline">
                <span className="eyebrow">
                  {current.direction === "ru-en"
                    ? "RUSSIAN TO ENGLISH"
                    : "ENGLISH TO RUSSIAN"}
                </span>
                <span>
                  {session?.remaining}{" "}
                  {session?.remaining === 1 ? "card" : "cards"} left
                </span>
              </div>
              <h2 lang={current.direction === "ru-en" ? "ru" : "en"}>
                {current.prompt}
              </h2>
              {current.context && (
                <div className="review-context">
                  <span>Context</span>
                  <p>{current.context}</p>
                </div>
              )}
              {!current.grade && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void act({
                      action: "check",
                      itemId: current.id,
                      answer,
                    });
                  }}
                >
                  <label htmlFor="review-answer">Your translation</label>
                  <textarea
                    id="review-answer"
                    lang={current.direction === "ru-en" ? "en" : "ru"}
                    maxLength={1000}
                    value={answer}
                    disabled={busy}
                    required
                    onChange={(e) => setAnswer(e.target.value)}
                  />
                  <div className="review-actions">
                    <button
                      className="primary-button"
                      disabled={busy || !answer.trim()}
                    >
                      {busy ? "Checking..." : "Check answer"}
                    </button>
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={busy}
                      onClick={() =>
                        void act({ action: "reveal", itemId: current.id })
                      }
                    >
                      Show answer
                    </button>
                    <button
                      type="button"
                      className="text-button"
                      disabled={busy}
                      onClick={() =>
                        void act({
                          action: "finalize",
                          itemId: current.id,
                          decision: "skip",
                        })
                      }
                    >
                      Skip without rating
                    </button>
                  </div>
                  <p className="review-privacy">
                    Non-exact answers and this card's context are sent to the
                    configured model provider for checking. Provider retention
                    remains unverified.
                  </p>
                </form>
              )}
              {current.grade && verdict && (
                <div
                  className="review-feedback"
                  data-verdict={verdict}
                  aria-live="polite"
                >
                  <div className="review-verdict">
                    <span aria-hidden="true">{verdicts[verdict].icon}</span>
                    {verdicts[verdict].label}
                  </div>
                  <h3>Saved answer</h3>
                  <p
                    className="review-reference"
                    lang={current.direction === "ru-en" ? "en" : "ru"}
                  >
                    {current.reference}
                  </p>
                  {current.answer && (
                    <p>
                      Your answer: <strong>{current.answer}</strong>
                    </p>
                  )}
                  {current.grade.source === "model" && (
                    <p>{current.grade.reason}</p>
                  )}
                  {current.grade.correction && (
                    <p>Suggested correction: {current.grade.correction}</p>
                  )}
                  {(current.grade.verdict === "typo" ||
                    current.grade.verdict === "needs_review") && (
                    <p>
                      This needs your judgment; it will not update the schedule
                      automatically.
                    </p>
                  )}
                  <div className="review-actions">
                    {defaultAction && (
                      <button
                        className="primary-button"
                        disabled={busy}
                        onClick={() =>
                          void act({
                            action: "finalize",
                            itemId: current.id,
                            decision: "accept",
                          })
                        }
                      >
                        Continue with result
                      </button>
                    )}
                    <button
                      className="secondary-button"
                      disabled={busy}
                      onClick={() =>
                        void act({
                          action: "finalize",
                          itemId: current.id,
                          decision: "good",
                        })
                      }
                    >
                      I recalled it
                    </button>
                    <button
                      className="secondary-button"
                      disabled={busy}
                      onClick={() =>
                        void act({
                          action: "finalize",
                          itemId: current.id,
                          decision: "again",
                        })
                      }
                    >
                      Review tomorrow
                    </button>
                    <button
                      className="text-button"
                      disabled={busy}
                      onClick={() =>
                        void act({
                          action: "finalize",
                          itemId: current.id,
                          decision: "skip",
                        })
                      }
                    >
                      Skip without rating
                    </button>
                  </div>
                </div>
              )}
              <button
                className="text-button review-end"
                disabled={busy}
                onClick={() =>
                  void act({ action: "end", sessionId: session!.id })
                }
              >
                End session
              </button>
            </section>
          )}
        </>
      )}
    </main>
  );
}
