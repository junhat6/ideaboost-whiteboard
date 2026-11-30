import { test, expect, type Page } from "@playwright/test";
import { setup } from "./fixtures";

// 担当者の候補に、その人の残りの見積時間を添える（#52）。PBI 行の残り h と同じ対象・完了の
// 定義で、管理中の PBI の範囲を数える。断定できない人には出さず、値だけの変化で一覧を閉じない。
const other = {
  login: "other",
  name: "別の担当者",
  avatarUrl: "https://avatars.githubusercontent.com/u/2?v=4",
};
const option = (page: Page, login: string) =>
  page
    .locator("#assignee-filter-options")
    .getByRole("option")
    .filter({ hasText: `@${login}` });

async function ready(page: Page) {
  const f = await setup(page);
  await page.route(/\/api\/burndown(?:\?.*)?$/, (route) =>
    route.fulfill({ status: 404, json: { error: "sprint_unavailable" } }),
  );
  (f.board.scope as any).estimateHoursField = true;
  f.board.assigneeOptions = [...f.board.assigneeOptions, other];
  for (const task of f.board.tasks as any[])
    Object.assign(task, {
      subIssueCount: 0,
      parentId: task.lane,
      estimateHours: 1,
    });
  return f;
}

test("候補に担当の残り h と未見積を出し、対象外・管理外の PBI・断定できない人を区別する", async ({
  page,
}) => {
  const f = await ready(page);
  const tasks = f.board.tasks as any[];
  const p0 = tasks.filter((t) => t.lane === "p0");
  // other: 未整理 2.5h・作業中 2h（複数担当）・完了 3h・見送り 5h・未見積 1件・親作業 7h。
  p0[0].assignees = [other];
  p0[0].estimateHours = 2.5;
  p0[5].assignees = [other, ...p0[5].assignees];
  p0[5].estimateHours = 2;
  p0[13].assignees = [other];
  p0[13].estimateHours = 3;
  p0[1].assignees = [other];
  p0[1].status = "見送り";
  p0[1].estimateHours = 5;
  p0[2].assignees = [other];
  p0[2].estimateHours = null;
  p0[3].assignees = [other];
  p0[3].subIssueCount = 2;
  p0[3].estimateHours = 7;
  // 管理外（初期 6 件の外）の PBI の作業は数えない。
  const p6 = tasks.find((t) => t.lane === "p6");
  p6.assignees = [other];
  p6.estimateHours = 8;
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await page.locator("#operations").click();
  await page.locator("#assignee-filter-trigger").click();
  // 完了件数は未見積も含め、見送り・親作業・管理外を除く 4 件のうち完了 1 件（#78）。
  await expect(option(page, "other")).toContainText(
    "残り 4.5h · 未見積 1件 · 完了 1/4件",
  );
  // tester: 管理中 6 PBI の 102 件から other へ移した 5 件を除く 97 件（p0[5] は共同担当で残る）。
  // 完了は 24 件から移した p0[13] を除く 23 件。残り 74 件 = 73 件×1h + p0[5] の 2h = 75h。
  await expect(option(page, "tester")).toContainText("残り 75h · 完了 23/97件");
  await expect(option(page, "tester")).not.toContainText("未見積");
  // 全員の行には添えない。
  await expect(
    page.locator("#assignee-filter-options").getByRole("option").first(),
  ).not.toContainText("残り");
  await page.screenshot({
    path: `test-results/assignee-hours-${page.viewportSize()!.width}.png`,
  });
  const popup = await page
    .locator(".toolbar-select-panel:visible")
    .boundingBox();
  expect(popup!.x).toBeGreaterThanOrEqual(0);
  expect(popup!.x + popup!.width).toBeLessThanOrEqual(
    page.viewportSize()!.width,
  );
  expect(popup!.y + popup!.height).toBeLessThanOrEqual(
    page.viewportSize()!.height,
  );
});

test("見積が公開確認できない間・値の未取得がある人には残り h を出さない", async ({
  page,
}) => {
  const f = await ready(page);
  const tasks = f.board.tasks as any[];
  const mine = tasks.filter((t) => t.lane === "p1").slice(0, 2);
  for (const t of mine) t.assignees = [other];
  delete mine[1].estimateHours;
  (f.board.scope as any).estimateHoursField = false;
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await page.locator("#operations").click();
  await page.locator("#assignee-filter-trigger").click();
  await expect(option(page, "tester")).not.toContainText("残り");
  await page.keyboard.press("Escape");
  (f.board.scope as any).estimateHoursField = true;
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await page.locator("#operations").click();
  await page.locator("#assignee-filter-trigger").click();
  await expect(option(page, "tester")).toContainText("残り");
  await expect(option(page, "other")).toBeVisible();
  await expect(option(page, "other")).not.toContainText("残り");
  await expect(option(page, "other")).not.toContainText("完了");
});

test("再取得で残り h だけ変わっても、開いている候補一覧を閉じずに書き換える", async ({
  page,
}) => {
  const f = await ready(page);
  const tasks = f.board.tasks as any[];
  const mine = tasks.filter((t) => t.lane === "p2")[0];
  mine.assignees = [other];
  mine.estimateHours = 3;
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await page.locator("#operations").click();
  const trigger = page.locator("#assignee-filter-trigger");
  await trigger.click();
  await expect(option(page, "other")).toContainText("残り 3h");
  mine.estimateHours = 6;
  const before = f.reads();
  // 定期同期と同じ経路（window の focus）で読み直す。候補一覧の focus は動かさない。
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect.poll(f.reads).toBeGreaterThan(before);
  await expect(option(page, "other")).toContainText("残り 6h · 完了 0/1件");
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
});
