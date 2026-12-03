import { test, expect, type Page } from "@playwright/test";

// デイリーの画面の経過時間（#280）。今後守る契約: /daily でも D（と「時間を計る」）で計り始め・止め、
// 番の人は左の進行で選ばれている人で、人が変わると 0:00 から数え直す。再読み込みでは話していた人を
// 選び直して続きから計り（交代に数えない）、15 分を超えたら「超過」の文言を出す。止めたら長さと人数だけを
// 1 回記録に送る。入力中・修飾キー付きでは反応しない。数え方の細部は tests/daily-timer.test.ts。
// API は route で置き換え、実チームのデータは使わない。
function server(page: Page) {
  const records: Record<string, unknown>[] = [];
  page.route("**/api/daily**", (route) =>
    route.fulfill({
      json: {
        ok: true,
        today: "2026-12-03",
        roster: ["alice", "bob", "carol"],
        settings: { rev: 0, order: [], members: {} },
        day: {
          date: "2026-12-03",
          entries: {},
          memos: { general: [], teacher: [] },
        },
        previous: null,
        dates: ["2026-12-03"],
        duties: {},
        features: { ai: false, voice: false, github: false },
      },
    }),
  );
  page.route("**/api/board", (route) =>
    route.fulfill({ json: { assigneeOptions: [] } }),
  );
  page.route("**/api/burndown/daily", (route) => {
    records.push(route.request().postDataJSON());
    return route.fulfill({ json: { ok: true } });
  });
  return records;
}
const clock = (page: Page) => page.locator("#daily-clock");
const current = (page: Page) => page.locator('#phases [aria-current="step"]');

test("D で計り始め、左の進行で選んだ人の時間を数え、入力中は反応しない", async ({
  page,
}) => {
  server(page);
  await page.goto("/daily");
  await expect(page.locator('#phases [data-phase="carol"]')).toBeVisible();
  await expect(page.locator("#clock-display")).toBeHidden();

  await page.keyboard.press("d");
  await expect(page.locator("#clock-toggle")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(clock(page).locator(".clock-total")).toHaveText(/^0:0\d$/);
  // 全体の連絡では番の人を出さない。
  await expect(clock(page).locator(".clock-lap")).toBeHidden();
  await expect(clock(page).locator(".clock-round")).toHaveText(
    "話した 0/3 · まだ alice・bob・carol",
  );

  await page.keyboard.press("j");
  await expect(current(page)).toHaveAttribute("data-phase", "alice");
  await expect(clock(page).locator(".clock-speaker")).toHaveText("alice");
  await expect(clock(page).locator(".clock-lap-time")).toHaveText(/^0:0\d$/);
  await expect(clock(page).locator(".clock-round")).toHaveText(
    "話した 0/3 · まだ bob・carol",
  );

  // 入力中・修飾キー付きでは止めない。
  await page.locator("#date").focus();
  await page.keyboard.press("d");
  await page.locator("#date").blur();
  await page.keyboard.press("Shift+D");
  await page.keyboard.press("Control+d");
  await expect(page.locator("#clock-toggle")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});

test("再読み込みで話していた人を選び直して続け、15 分を超えたら「超過」、止めたら長さと人数だけを記録に送る", async ({
  page,
}) => {
  const records = server(page);
  await page.goto("/daily");
  await expect(page.locator('#phases [data-phase="carol"]')).toBeVisible();
  await page.evaluate(() =>
    sessionStorage.setItem(
      "ideaboost-daily-timer",
      JSON.stringify({
        start: Date.now() - 16 * 60 * 1000,
        speaker: "bob",
        speakerStart: Date.now() - 30 * 1000,
        spoken: { alice: 20_000 },
      }),
    ),
  );
  await page.reload();
  await expect(current(page)).toHaveAttribute("data-phase", "bob");
  await expect(clock(page).locator(".clock-lap-time")).toHaveText(/^0:3\d$/);
  await expect(clock(page)).toHaveClass(/over/);
  await expect(clock(page).locator(".clock-over")).toHaveText("超過");
  await expect(page.locator("#clock-display")).toHaveAttribute(
    "aria-label",
    /15分を 1:\d\d 超過/,
  );
  // 再読み込みだけでは bob を話し終えた扱いにしない。
  await expect(clock(page).locator(".clock-round")).toHaveText(
    "話した 1/3 · まだ carol",
  );

  await page.locator("#clock-toggle").click();
  await expect(page.locator("#clock-display")).toBeHidden();
  await expect(page.locator("#clock-note")).toHaveText(
    /^16:\d\d で終了（話した 2\/3 人）。Sprint の記録に残しました$/,
  );
  expect(records).toHaveLength(1);
  expect(Object.keys(records[0]).sort()).toEqual([
    "done",
    "durationMs",
    "requestId",
    "total",
  ]);
  expect(records[0]).toMatchObject({ done: 2, total: 3 });
});
