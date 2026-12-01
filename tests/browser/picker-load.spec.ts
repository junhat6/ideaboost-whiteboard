import { test, expect, type Page } from "@playwright/test";
import { setup } from "./fixtures";

// プランニングの負荷（#158）: 「管理するPBI」で選びながら、選んだ PBI の作業を担当者ごとに
// 足した残り h と、1 日の稼働 × 6 日の目安を並べる。数え方はボードの担当者の候補（#52）と同じ。
// 確かめられない人は断定せず、稼働はこのブラウザーだけに置き、GitHub へは何も書かない。
const other = {
  login: "other",
  name: "別の担当者",
  avatarUrl: "https://avatars.githubusercontent.com/u/2?v=4",
};
const third = {
  login: "third",
  name: "三人目",
  avatarUrl: "https://avatars.githubusercontent.com/u/3?v=4",
};

async function openPicker(page: Page) {
  if (
    (await page.locator("#operations").getAttribute("aria-expanded")) !== "true"
  )
    await page.locator("#operations").click();
  await page.locator("#choose-pbis").click();
  await expect(page.locator("#pbi-picker")).toBeVisible();
}

test("PBI picker sums remaining hours per assignee for the selection and flags those over the 6-day capacity", async ({
  page,
}) => {
  const f = await setup(page);
  await page.route(/\/api\/burndown(?:\?.*)?$/, (route) =>
    route.fulfill({ status: 404, json: { error: "sprint_unavailable" } }),
  );
  (f.board.scope as any).estimateHoursField = true;
  f.board.assigneeOptions = [...f.board.assigneeOptions, other, third];
  const tasks = f.board.tasks as any[];
  for (const task of tasks)
    Object.assign(task, {
      subIssueCount: 0,
      parentId: task.lane,
      estimateHours: 1,
    });
  const of = (lane: string) => tasks.filter((t) => t.lane === lane);
  // other: p0 の未整理 4h と作業中 3h。管理外の p6 に 10h。
  Object.assign(of("p0")[0], { assignees: [other], estimateHours: 4 });
  Object.assign(of("p0")[5], { assignees: [other], estimateHours: 3 });
  Object.assign(of("p6")[0], { assignees: [other], estimateHours: 10 });
  // 担当者の居ない作業は「未割り当て」へ。未見積は件数で添える。
  Object.assign(of("p1")[0], { assignees: [], estimateHours: 2 });
  Object.assign(of("p1")[1], { assignees: [], estimateHours: null });
  // 対象を確かめられない（子の件数が読めない）作業を持つ人は断定しない。
  Object.assign(of("p2")[0], { assignees: [third] });
  delete of("p2")[0].subIssueCount;
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  const before = f.posts();

  await openPicker(page);
  const load = page.locator("#pbi-load"),
    chip = (login: string) =>
      load.locator(`[data-plan-assignee="${login}"]`);
  await expect(load).toBeVisible();
  // tester: 6 PBI × 未完了 13 件 = 78 件から、他へ移した 5 件を除く 73h。完了は数えない。
  await expect(chip("tester")).toHaveText("検証担当者73h");
  await expect(chip("other")).toHaveText("別の担当者7h");
  await expect(chip(":unassigned")).toHaveText("未割り当て2h（未見積 1件）");
  await expect(chip("third")).toHaveText("三人目確認できない作業あり");
  // 残りの多い順。確かめられない人と未割り当ては後ろ。
  await expect(load.locator("li")).toHaveText([
    /^検証担当者/,
    /^別の担当者/,
    /^三人目/,
    /^未割り当て/,
  ]);
  await expect(page.locator("#pbi-capacity")).toContainText(
    "このブラウザーだけに保存",
  );

  // 1 日 2h × 6 日 = 12h を超える人に印を付ける。未割り当ては比べない。
  await page.locator("#pbi-daily-hours").fill("2");
  await expect(page.locator("#pbi-capacity")).toHaveText("目安 12h / 人");
  await expect(chip("tester")).toHaveText("検証担当者73h · 目安超え +61h");
  await expect(chip("tester")).toHaveClass(/load-over/);
  await expect(chip("other")).not.toHaveClass(/load-over/);

  // 選択を変えるとすぐ数え直す（管理外の p6 を足し、p0 を外す）。
  await page.locator('[data-select-pbi="p6"]').check();
  await expect(chip("other")).toHaveText("別の担当者17h · 目安超え +5h");
  await page.locator('[data-select-pbi="p0"]').uncheck();
  await expect(chip("other")).toHaveText("別の担当者10h");

  // 範囲外の値は目安を出さない（前の値で比べ続けない）。
  await page.locator("#pbi-daily-hours").fill("30");
  await expect(page.locator("#pbi-daily-hours")).toHaveAttribute(
    "aria-invalid",
    "true",
  );
  await expect(chip("tester")).not.toContainText("目安超え");
  await page.locator("#pbi-daily-hours").fill("1.5");
  await page.keyboard.press("Escape");
  await expect(page.locator("#pbi-picker")).toBeHidden();

  // 稼働はこのブラウザーに残り、開き直しても同じ目安で比べる。
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await openPicker(page);
  await expect(page.locator("#pbi-daily-hours")).toHaveValue("1.5");
  await expect(page.locator("#pbi-capacity")).toHaveText("目安 9h / 人");
  await page.screenshot({
    path: `test-results/picker-load-${page.viewportSize()!.width}.png`,
  });
  await page.locator("#pbi-cancel").click();
  expect(f.posts()).toBe(before);
});

// 見積時間フィールドが無い間は出さない（0h と断定しない）。
test("PBI picker hides the per-assignee load without the estimate field", async ({
  page,
}) => {
  await setup(page);
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await openPicker(page);
  await expect(page.locator("#pbi-load")).toBeHidden();
  await expect(page.locator("[data-plan-assignee]")).toHaveCount(0);
});
