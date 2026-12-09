import { test, expect } from "@playwright/test";
import { setup } from "./fixtures";

// スプリントの進み具合（2026-12-07）。右下の「進捗」に経過（学校日）と消化（見積時間）の 2 本の細いバー。
// 新しい入力・GitHub の読み取りは足さない。見送りの見積は終わっていないので消化に数えない（残りに足す）。
// 消化が経過より 15 ポイント以上遅れたら消化のバーだけ注意の色。Sprint のゴールは milestone の説明の 1 行目。
test("経過と消化のバー、遅れの色、ゴールの 1 行を既存のデータだけで出す", async ({
  page,
}) => {
  // 月曜。Sprint は 12/1（火）〜12/11（金）の平日 9 日で、今日は 5 日目（終わった日は 4）。
  await page.clock.setFixedTime(new Date("2026-12-07T12:00:00+09:00"));
  const f = await setup(page, { customCurrentSprint: true });
  const sprint = {
    ok: true,
    status: "current",
    checkedAt: "2026-12-07T03:00:00.000Z",
    currentSprint: {
      number: 7,
      title: "Sprint 7",
      startAt: "2026-11-30T15:00:00.000Z",
      endAt: "2026-12-11T15:00:00.000Z",
      policy: "sprint-v2-exclusive-jst",
      goal: "## スマホからも参加できる\n- 詳細",
    },
  };
  await page.route("**/api/current-sprint", (route) =>
    route.fulfill({ json: sprint }),
  );
  await page.route(/\/api\/burndown(?:\?.*)?$/, (route) =>
    route.fulfill({ status: 404, json: { error: "sprint_unavailable" } }),
  );
  (f.board.scope as any).estimateHoursField = true;
  const tasks = f.board.tasks as any[];
  for (const t of tasks)
    Object.assign(t, { subIssueCount: 0, parentId: t.lane, estimateHours: 1 });
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  const bars = page.locator("#burndown-open .sprint-bars");
  // ながれでは進捗の箱を外し、小さな「進捗」ボタンだけ帯に置く（2026-12-10）。バーは画面に
  // 出さないが、計算と読み上げ（aria-label）は残すので、hidden 属性と文で確かめる。
  await expect(page.locator("#burndown-open")).toBeVisible();
  await expect(bars).toHaveJSProperty("hidden", false);
  await expect(bars.locator(".sprint-goal-line")).toHaveText(
    "ゴール：スマホからも参加できる",
  );
  await expect(
    bars.locator('[data-kind="elapsed"] .sprint-bar-value'),
  ).toHaveText("5 日目 / 9");
  // 表示中 6 PBI × 17 件のうち完了 4 件ずつ: 24/102 ≈ 24%。経過 4/9 ≈ 44% より 15 ポイント以上遅れ。
  await expect(
    bars.locator('[data-kind="consumed"] .sprint-bar-value'),
  ).toHaveText("24%");
  await expect(bars).toHaveAttribute("data-behind", "true");
  await expect(page.locator("#burndown-open")).toHaveAttribute(
    "aria-label",
    /経過 5 日目 \/ 9（学校日）。消化 24%.*消化が経過より遅れています/,
  );
  // 残りを見送りにしても消化は増えない（終わったのではない）。
  for (const t of tasks)
    if (t.status !== "完了") {
      t.state = "CLOSED";
      t.stateReason = "NOT_PLANNED";
    }
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await expect(
    bars.locator('[data-kind="consumed"] .sprint-bar-value'),
  ).toHaveText("24%");
  await expect(page.locator("#burndown-open")).toHaveAttribute(
    "aria-label",
    /うち見送り 78h は残りに数える/,
  );
  // ゴールが書かれていなければ出さない。
  sprint.currentSprint.goal = null as any;
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await expect(bars.locator('[data-kind="elapsed"]')).toBeAttached();
  await expect(bars.locator(".sprint-goal-line")).toHaveJSProperty(
    "hidden",
    true,
  );
  expect(f.posts()).toBe(0);
});

// 利用の数（2026-12-08、ADR 030）。PostHog の送り先が送った日ごとの数から、ゴールの下に直近 7 日の
// 作成・招待・完了を 1 行で出す。記録がまだ無い・読めないときは出さない（0 と断定しない）。
test("ゴールの下に直近 7 日の利用の数を出し、記録が無ければ出さない", async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date("2026-12-08T12:00:00+09:00"));
  const f = await setup(page, { customCurrentSprint: true });
  await page.route("**/api/current-sprint", (route) =>
    route.fulfill({
      json: {
        ok: true,
        status: "current",
        checkedAt: "2026-12-08T03:00:00.000Z",
        currentSprint: {
          number: 7,
          title: "Sprint 7",
          startAt: "2026-11-30T15:00:00.000Z",
          endAt: "2026-12-11T15:00:00.000Z",
          policy: "sprint-v2-exclusive-jst",
          goal: "スマホからも参加できる",
        },
      },
    }),
  );
  const day = (d: number, start: number, join: number, done: number) => ({
    day: `2026-12-${String(d).padStart(2, "0")}`,
    start,
    join,
    done,
  });
  const counts: any = {
    ok: true,
    since: "2026-11-20",
    days: [
      day(1, 9, 9, 9), // 7 日より前は数えない
      day(2, 1, 2, 0),
      day(3, 0, 1, 0),
      day(4, 2, 0, 1),
      day(5, 0, 0, 0),
      day(6, 1, 3, 1),
      day(7, 0, 0, 0),
      day(8, 1, 1, 1),
    ],
  };
  await page.route("**/api/goal-counts", (route) =>
    route.fulfill({ json: counts }),
  );
  (f.board.scope as any).estimateHoursField = true;
  for (const t of f.board.tasks as any[])
    Object.assign(t, { subIssueCount: 0, parentId: t.lane, estimateHours: 1 });
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  const line = page.locator("#burndown-open .sprint-usage-line");
  await expect(line).toHaveText("利用 7日 作成 5・招待 7・完了 3");
  await expect(page.locator("#burndown-open")).toHaveAttribute(
    "aria-label",
    /ルーム作成 5 回・招待を開いた 7 回・完了 3 回/,
  );
  // 送り先が動き始めたばかり（記録の最初が 7 日以内）なら、その日からと書く。
  counts.since = "2026-12-06";
  await page.reload();
  await expect(line).toHaveText("利用 12/6〜 作成 5・招待 7・完了 3");
  // まだ 1 件も記録が無いときは出さない。
  counts.since = null;
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await expect(
    page.locator("#burndown-open .sprint-goal-line"),
  ).toHaveJSProperty("hidden", false);
  await expect(line).toHaveJSProperty("hidden", true);
  expect(f.posts()).toBe(0);
});
