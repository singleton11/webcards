import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { Client } from "pg";
import { readFileSync } from "node:fs";
const origin =
  process.env.WEBCARDS_E2E_HTTPS === "1"
    ? "https://127.0.0.1:33117"
    : "http://127.0.0.1:33117";
let cookies: Awaited<ReturnType<BrowserContext["cookies"]>>;
test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto("/login");
  await page.getByLabel("Username").fill("owner");
  await page.getByLabel("Password").fill("isolated-password-1234");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL("/");
  cookies = await context.cookies();
  await context.close();
});
test.beforeEach(async ({ context, page }) => {
  await context.addCookies(cookies);
  for (const status of ["active", "archived"]) {
    for (;;) {
      const list = await (
        await page.request.get("/api/cards?status=" + status)
      ).json();
      if (!list.cards.length) break;
      for (const card of list.cards)
        expect(
          (
            await page.request.post("/api/cards/" + card.id, {
              headers: { origin },
              data: {
                action: "delete",
                requestId: crypto.randomUUID(),
                revision: card.revision,
              },
            })
          ).ok(),
        ).toBe(true);
    }
  }
});
async function seed(page: Page, n: number) {
  const response = await page.request.post("/api/cards", {
    headers: { origin },
    data: {
      requestId: crypto.randomUUID(),
      source: "ru",
      model: "claude-haiku-5-5",
      promptVersion: "translate-v1",
      content: {
        russian: "берег " + n,
        english: "bank " + n,
        sense: "river edge",
        context: "",
        note: "",
      },
    },
  });
  expect(response.ok()).toBe(true);
  return (await response.json()).card as {
    id: string;
    revision: number;
    content: { russian: string; english: string };
  };
}
// Disposable database only: give a card N earlier correct answers (both directions).
async function giveCorrect(cardId: string, n: number, days = 3) {
  const file = process.env.WEBCARDS_E2E_DB_URL_FILE;
  if (!file) throw new Error("disposable database URL file is not configured");
  const db = new Client({
    connectionString: readFileSync(file, "utf8").trim(),
  });
  await db.connect();
  await db.query("SET session_replication_role = replica"); // history-only rows, disposable DB
  try {
    const card = (
      await db.query(
        "SELECT owner_id, current_version FROM cards WHERE id=$1",
        [cardId],
      )
    ).rows[0];
    for (let i = 0; i < n; i++) {
      const state = JSON.stringify({ state: 2, due: new Date().toISOString() });
      await db.query(
        `INSERT INTO review_events(attempt_id,owner_id,card_id,card_version,direction,answer,grade,rating,source,reviewed_at,before_state,after_state,scheduler_version,scheduler_parameters)
         VALUES (gen_random_uuid(),$1,$2,$3,$4,'x','{}'::jsonb,'good','self', now() - ($5 || ' days')::interval - ($6 || ' minutes')::interval,$7::jsonb,$7::jsonb,'fixture','{}'::jsonb)`,
        [
          card.owner_id,
          cardId,
          card.current_version,
          i % 2 ? "en-ru" : "ru-en",
          String(days),
          String(i),
          state,
        ],
      );
    }
  } finally {
    await db.end();
  }
}
async function answerCurrent(
  page: Page,
  card: { content: { russian: string; english: string } },
  correct: boolean,
) {
  const item = (await (await page.request.get("/api/reviews")).json()).session
    .item;
  await page
    .getByLabel("Your translation")
    .fill(
      correct
        ? item.direction === "ru-en"
          ? card.content.english
          : card.content.russian
        : "wrong",
    );
  await page.getByRole("button", { name: "Check answer", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Saved answer" }),
  ).toBeVisible();
}

test.describe("card collection", () => {
  test("shows ranks, progress and thresholds from existing correct answers", async ({
    page,
  }) => {
    const cards = [
      await seed(page, 0),
      await seed(page, 1),
      await seed(page, 2),
    ];
    await giveCorrect(cards[1].id, 4);
    await giveCorrect(cards[2].id, 10);
    await page.goto("/list");
    const row = (n: number) =>
      page.locator("article", { hasText: "bank " + n });
    await expect(row(0).getByText("New", { exact: true })).toBeVisible();
    await expect(row(1).getByText("Learned", { exact: true })).toBeVisible();
    await expect(row(2).getByText("Legendary", { exact: true })).toBeVisible();
    const summary = page.getByRole("region", { name: "Collection" });
    await expect(summary).toContainText("3 active cards");
    for (const [rank, n] of [
      ["New", 1],
      ["Familiar", 0],
      ["Learned", 1],
      ["Mastered", 0],
      ["Legendary", 1],
    ] as const)
      await expect(
        summary.getByText(rank + " " + n, { exact: true }),
      ).toBeVisible();
    await row(1).getByRole("link", { name: "bank 1", exact: true }).click();
    await expect(
      page.getByText("Learned", { exact: true }).first(),
    ).toBeVisible();
    await expect(
      page.getByText("2 more correct answers to Mastered"),
    ).toBeVisible();
    const thresholds = page.getByRole("list", { name: "Rank thresholds" });
    await expect(thresholds.getByRole("listitem")).toHaveCount(5);
    await expect(thresholds).toContainText("Legendary");
    await expect(thresholds).toContainText("10 correct");
    await expect(thresholds.locator("[aria-current=true]")).toContainText(
      "Learned",
    );
  });
  test("counts the whole matching collection across pages without scrolling", async ({
    page,
  }) => {
    const cards = [];
    for (let i = 0; i < 52; i++) cards.push(await seed(page, i));
    await giveCorrect(cards[0].id, 10); // oldest card: only on page 2
    await giveCorrect(cards[1].id, 1); // page 2 as well
    await page.goto("/list");
    const summary = page.getByRole("region", { name: "Collection" });
    await expect(summary).toContainText("All 52 active cards");
    for (const [rank, n] of [
      ["New", 50],
      ["Familiar", 1],
      ["Learned", 0],
      ["Mastered", 0],
      ["Legendary", 1],
    ] as const)
      await expect(
        summary.getByText(rank + " " + n, { exact: true }),
      ).toBeVisible();
    // Manual list pagination is unchanged: only the first page is displayed.
    await expect(page.locator("article.vocabulary-card")).toHaveCount(50);
    await expect(
      page.getByRole("button", { name: "Load more cards" }),
    ).toBeVisible();
  });
  test("falls back to honest loaded counts when counting fails, and can retry", async ({
    page,
  }) => {
    for (let i = 0; i < 52; i++) await seed(page, i);
    await page.route(/\/api\/cards\?.*page=2/, (route) => route.abort());
    await page.goto("/list");
    const summary = page.getByRole("region", { name: "Collection" });
    await expect(summary).toContainText("Counting 50 of 52 cards");
    await expect(summary).not.toContainText("All 52");
    await page.unrouteAll();
    await summary.getByRole("button", { name: "Retry counting" }).click();
    await expect(summary).toContainText("All 52 active cards");
  });
  test("restarts counting for search and status, ignoring slow earlier requests", async ({
    page,
  }) => {
    for (let i = 0; i < 52; i++) await seed(page, i);
    await page.route(/\/api\/cards\?.*page=2/, async (route) => {
      await new Promise((r) => setTimeout(r, 2500));
      await route.continue().catch(() => undefined);
    });
    await page.goto("/list");
    const summary = page.getByRole("region", { name: "Collection" });
    await expect(summary).toContainText("Counting 50 of 52 cards");
    await page.getByLabel("Search vocabulary").fill("bank 7");
    await page.getByRole("button", { name: "Search" }).click();
    await expect(summary).toContainText(
      "All 1 active card matching your search",
    );
    await page.getByRole("button", { name: "Archived" }).click();
    await expect(summary).toContainText("All 0 archived cards");
    await page.waitForTimeout(3500); // the slow first request has now finished
    await expect(summary).toContainText("All 0 archived cards");
    await expect(summary).not.toContainText("52");
  });
  test("celebrates a promotion after a confirmed review, even on the last card, without blocking", async ({
    page,
  }) => {
    const card = await seed(page, 0);
    await giveCorrect(card.id, 2); // next correct answer reaches Learned (3)
    await page.goto("/today");
    await page.getByRole("button", { name: "Start review" }).click();
    await answerCurrent(page, card, true);
    await page.getByRole("button", { name: "Continue with result" }).click();
    const toast = page.getByRole("status").filter({ hasText: "Learned" });
    await expect(toast).toContainText("Promoted to Learned");
    await expect(page.getByText("You're all caught up.")).toBeVisible(); // last card; page not blocked
    await expect(
      page.getByRole("main").getByRole("link", { name: "Translate" }),
    ).toBeEnabled();
    await toast.getByRole("button", { name: "Dismiss" }).click();
    await expect(toast).toHaveCount(0);
  });
  test("does not celebrate mistakes, skips, or answers that stay within a rank", async ({
    page,
  }) => {
    const card = await seed(page, 0);
    await giveCorrect(card.id, 1);
    await page.goto("/today");
    await page.getByRole("button", { name: "Start review" }).click();
    await answerCurrent(page, card, false);
    await page.getByRole("button", { name: "Continue with result" }).click();
    await expect(page.getByText("You're all caught up.")).toBeVisible();
    await expect(page.getByText(/Promoted to/)).toHaveCount(0);
    const after = (
      await (await page.request.get("/api/cards/" + card.id)).json()
    ).card;
    expect(after.reviewStats.correct).toBe(1); // mistakes cost nothing
  });
  test("a failed finalize shows no promotion; the retry celebrates exactly once", async ({
    page,
  }) => {
    const card = await seed(page, 0);
    await giveCorrect(card.id, 2);
    await page.goto("/today");
    await page.getByRole("button", { name: "Start review" }).click();
    await answerCurrent(page, card, true);
    let failed = false;
    await page.route("**/api/reviews", async (route) => {
      if (
        route.request().method() === "POST" &&
        !failed &&
        route.request().postData()?.includes("finalize")
      ) {
        failed = true;
        await route.fetch(); // server commits, but the response is lost
        await route.abort();
      } else await route.continue();
    });
    await page.getByRole("button", { name: "Continue with result" }).click();
    await expect(page.getByRole("alert")).toBeVisible();
    await expect(page.getByText(/Promoted to/)).toHaveCount(0);
    await page.getByRole("button", { name: "Continue with result" }).click();
    await expect(page.getByText(/Promoted to Learned/)).toHaveCount(1);
  });
  test("a stalled rank lookup never delays finalizing a review", async ({
    page,
  }) => {
    const card = await seed(page, 0);
    await giveCorrect(card.id, 2);
    await page.route(/\/api\/cards\/[0-9a-f-]{36}$/, async (route) => {
      await new Promise((r) => setTimeout(r, 12000));
      await route.abort().catch(() => undefined);
    });
    await page.goto("/today");
    await page.getByRole("button", { name: "Start review" }).click();
    await answerCurrent(page, card, true);
    const started = Date.now();
    await page.getByRole("button", { name: "Continue with result" }).click();
    await expect(page.getByText("You're all caught up.")).toBeVisible({
      timeout: 2000,
    });
    expect(Date.now() - started).toBeLessThan(2500);
    await expect(page.getByText(/Promoted to/)).toHaveCount(0);
    expect(
      (await (await page.request.get("/api/cards/" + card.id)).json()).card
        .reviewStats.correct,
    ).toBe(3);
  });
  test("respects reduced motion and stays usable on a phone", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 360, height: 700 });
    const card = await seed(page, 0);
    await giveCorrect(card.id, 5);
    await page.goto("/today");
    await page.getByRole("button", { name: "Start review" }).click();
    await answerCurrent(page, card, true);
    await page.getByRole("button", { name: "Continue with result" }).click();
    const toast = page
      .getByRole("status")
      .filter({ hasText: "Promoted to Mastered" });
    await expect(toast).toBeVisible();
    expect(
      await toast.evaluate((el) => getComputedStyle(el).animationName),
    ).toBe("none");
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.goto("/list");
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  });
});
