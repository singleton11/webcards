import { describe, expect, it } from "vitest";
import { shuffleWithinGroups } from "../src/lib/reviews";

// Deterministic PRNG so the test never depends on chance.
function seeded(seed: number) {
  let a = seed >>> 0;
  return (n: number) => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n);
  };
}
const session = (seed: number) =>
  shuffleWithinGroups(
    Array.from({ length: 20 }, (_, id) => ({
      priority: Math.floor(id / 7),
      id,
    })),
    (c) => c.priority,
    seeded(seed),
  );

describe("review session order", () => {
  it("keeps priority groups in order with the same cards in each", () => {
    for (let seed = 0; seed < 50; seed++) {
      const items = session(seed);
      const priorities = items.map((c) => c.priority);
      expect(priorities).toEqual([...priorities].sort((a, b) => a - b));
      for (const c of items) expect(c.priority).toBe(Math.floor(c.id / 7));
      expect(items.map((c) => c.id).sort((a, b) => a - b)).toEqual(
        Array.from({ length: 20 }, (_, i) => i),
      );
    }
  });
  it("does not fix the order inside a group", () => {
    const orders = Array.from({ length: 50 }, (_, seed) => session(seed));
    for (const group of [0, 1, 2]) {
      const inside = new Set(
        orders.map((o) =>
          o
            .filter((c) => c.priority === group)
            .map((c) => c.id)
            .join(),
        ),
      );
      expect(inside.size).toBeGreaterThan(40);
      const firsts = new Set(
        orders.map((o) => o.find((c) => c.priority === group)!.id),
      );
      expect(firsts.size).toBeGreaterThan(1);
    }
    expect(session(7)).toEqual(session(7));
  });
});
