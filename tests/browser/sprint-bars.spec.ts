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
  await expect(bars).toBeVisible();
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
  await expect(bars.locator('[data-kind="elapsed"]')).toBeVisible();
  await expect(bars.locator(".sprint-goal-line")).toBeHidden();
  expect(f.posts()).toBe(0);
});
