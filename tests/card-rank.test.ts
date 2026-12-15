import { describe, expect, it } from "vitest";
import {
  RANKS,
  MAX_COUNT_PAGES,
  PromotionTracker,
  pagesToCount,
  cardRank,
  countByRank,
  rankProgress,
} from "../src/lib/card-rank";

describe("card ranks", () => {
  it("defines the five permanent ranks and their thresholds", () => {
    expect(RANKS.map((r) => [r.id, r.label, r.min])).toEqual([
      ["new", "New", 0],
      ["familiar", "Familiar", 1],
      ["learned", "Learned", 3],
      ["mastered", "Mastered", 6],
      ["legendary", "Legendary", 10],
    ]);
  });
  it("switches rank exactly on each threshold", () => {
    const at = (n: number) => cardRank(n).id;
    expect([0, 1, 2, 3, 5, 6, 9, 10, 11, 500].map(at)).toEqual([
      "new",
      "familiar",
      "familiar",
      "learned",
      "learned",
      "mastered",
      "mastered",
      "legendary",
      "legendary",
      "legendary",
    ]);
  });
  it("treats invalid counts as zero instead of crashing", () => {
    for (const bad of [
      -3,
      Number.NaN,
      Infinity,
      undefined as unknown as number,
    ])
      expect(cardRank(bad).id).toBe("new");
    expect(cardRank(2.9).id).toBe("familiar");
  });
  it("reports progress to the next rank, and none at the top", () => {
    expect(rankProgress(0)).toMatchObject({
      rank: { id: "new" },
      next: { id: "familiar" },
      remaining: 1,
      fraction: 0,
    });
    expect(rankProgress(4)).toMatchObject({
      rank: { id: "learned" },
      next: { id: "mastered" },
      remaining: 2,
      fraction: 1 / 3,
    });
    expect(rankProgress(10)).toMatchObject({
      rank: { id: "legendary" },
      next: null,
      remaining: 0,
      fraction: 1,
    });
    expect(rankProgress(99).next).toBeNull();
  });
  it("counts cards by rank, including empty ranks", () => {
    const cards = [0, 0, 1, 2, 3, 6, 10, 40].map((correct) => ({
      reviewStats: { correct },
    }));
    expect(countByRank(cards)).toEqual({
      new: 2,
      familiar: 2,
      learned: 1,
      mastered: 1,
      legendary: 2,
    });
    expect(countByRank([])).toEqual({
      new: 0,
      familiar: 0,
      learned: 0,
      mastered: 0,
      legendary: 0,
    });
  });
});

describe("promotion tracking", () => {
  it("promotes only when a confirmed correct answer crosses a threshold", () => {
    const t = new PromotionTracker();
    t.remember("a", 0);
    expect(t.settle("a", 1)?.id).toBe("familiar");
    t.remember("b", 1);
    expect(t.settle("b", 2)).toBeNull();
    t.remember("c", 2);
    expect(t.settle("c", 3)?.id).toBe("learned");
    t.remember("d", 5);
    expect(t.settle("d", 6)?.id).toBe("mastered");
    t.remember("e", 9);
    expect(t.settle("e", 10)?.id).toBe("legendary");
  });
  it("never promotes after a mistake, a skip or an already-top card", () => {
    const t = new PromotionTracker();
    t.remember("wrong", 2);
    expect(t.settle("wrong", 2)).toBeNull();
    t.remember("top", 10);
    expect(t.settle("top", 11)).toBeNull();
  });
  it("never demotes or celebrates on a stale (lower) response", () => {
    const t = new PromotionTracker();
    t.remember("a", 3);
    expect(t.settle("a", 2)).toBeNull();
  });
  it("celebrates a retried finalize once, using the first baseline", () => {
    const t = new PromotionTracker();
    t.remember("a", 2);
    t.remember("a", 3); // re-fetch after the lost response already counts it
    expect(t.settle("a", 3)?.id).toBe("learned");
    expect(t.settle("a", 3)).toBeNull();
    t.remember("a", 3);
    expect(t.settle("a", 3)).toBeNull();
  });
  it("ignores a baseline that arrives after the item was discarded", () => {
    const t = new PromotionTracker();
    t.discard("a");
    t.remember("a", 2);
    expect(t.has("a")).toBe(false);
    expect(t.settle("a", 3)).toBeNull();
  });
  it("stays silent when no baseline is known", () => {
    expect(new PromotionTracker().settle("x", 6)).toBeNull();
  });
});

describe("collection counting bound", () => {
  it("fetches exactly the pages needed, never more than the cap", () => {
    expect(pagesToCount(0, 50)).toBe(0);
    expect(pagesToCount(50, 50)).toBe(1);
    expect(pagesToCount(87, 50)).toBe(2);
    expect(pagesToCount(52, 50)).toBe(2);
    expect(pagesToCount(10_000_000, 50)).toBe(MAX_COUNT_PAGES);
    expect(pagesToCount(Number.NaN, 50)).toBe(0);
    expect(pagesToCount(10, 0)).toBe(0);
  });
});
