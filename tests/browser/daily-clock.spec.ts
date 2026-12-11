import { test, expect, type Page } from "@playwright/test";

// デイリーの画面の経過時間（#280）。今後守る契約: /daily でも D（と大きい「始める」）で計り始め、D（と小さい「止める」。音声入力も一緒に止める）で止め、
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
        speakerStart: Date.now() - 150 * 1000,
        spoken: { alice: 20_000 },
      }),
    ),
  );
  await page.reload();
  await expect(current(page)).toHaveAttribute("data-phase", "bob");
  await expect(clock(page).locator(".clock-lap-time")).toHaveText(/^2:3\d$/);
  // 1 人の目安（2 分）を超えたら文言を添える（#337）。番は自動で送らない。
  await expect(clock(page).locator(".clock-lap-long")).toHaveText("目安 2分");
  await expect(current(page)).toHaveAttribute("data-phase", "bob");
  // 話し終えた人の行にだけ「話した」の印（#337）。今話している bob・まだの carol には付けない。
  await expect(
    page.locator('#phases [data-phase="alice"] .phase-name'),
  ).toHaveAttribute("data-spoke", "✓ 話した 0:20");
  await expect(page.locator("#phases [data-spoke]")).toHaveCount(1);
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
  // 止めたら大きい「始める」に戻る（2026-12-10）。
  await expect(page.getByRole("button", { name: "始める" })).toBeVisible();
  // 止めたら印を外す（計っている間だけの表示）。
  await expect(page.locator("#phases [data-spoke]")).toHaveCount(0);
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

test("始める前は大きい「始める」だけを出し、押すと時間が始まり、止める操作は小さく出る", async ({
  page,
}) => {
  server(page);
  await page.goto("/daily");
  const start = page.getByRole("button", { name: "始める" });
  await expect(start).toBeVisible();
  await expect(page.locator("#clock-toggle")).toBeHidden();
  await start.click();
  await expect(start).toBeHidden();
  await expect(page.locator("#clock-display")).toBeVisible();
  await expect(page.locator("#clock-toggle")).toHaveText("止める");
  // 時計が出れば始まったと分かるので、文は出さない。
  await expect(page.locator("#clock-note")).toBeHidden();
});
