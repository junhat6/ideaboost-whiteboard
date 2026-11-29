import { test, expect, type Page } from "@playwright/test";
import { setup } from "./fixtures";

// PBI 行の「残り / 全体」見積（#40）。バーンダウンと同じ対象・完了の定義で数え、
// 未見積があるときは合計を断定しない。行の高さ・タイトル・担当者を圧迫しない。
const hours = (page: Page, lane: string) =>
  page.locator(`[data-lane-hours="${lane}"]`);

async function ready(page: Page) {
  const f = await setup(page);
  await page.route(/\/api\/burndown(?:\?.*)?$/, (route) =>
    route.fulfill({ status: 404, json: { error: "sprint_unavailable" } }),
  );
  (f.board.scope as any).estimateHoursField = true;
  for (const task of f.board.tasks as any[])
    Object.assign(task, {
      subIssueCount: 0,
      parentId: task.lane,
      estimateHours: 1,
    });
  return f;
}

test("PBI 行に完了以外の残りと全体の見積を出し、未見積・対象外を区別する", async ({
  page,
}) => {
  const f = await ready(page);
  const t = (f.board.tasks as any[]).filter((task) => task.lane === "p0");
  // p0: 未整理5・作業中4・レビュー中4・完了4 の17件、各1h。
  t[0].estimateHours = 2.5; // 未整理
  t[13].state = "CLOSED"; // 完了列だが Close 理由でも完了
  t[13].stateReason = "COMPLETED";
  t[5].state = "CLOSED"; // 作業中でも Close(completed) は完了扱い
  t[5].stateReason = "COMPLETED";
  t[6].state = "CLOSED"; // 見送り扱い（not planned）は対象外
  t[6].stateReason = "NOT_PLANNED";
  t[7].subIssueCount = 2; // 親作業は対象外
  // p1: 未見積を含む
  const p1 = (f.board.tasks as any[]).filter((task) => task.lane === "p1");
  p1[0].estimateHours = null;
  p1[1].estimateHours = null;
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);

  // 対象15件 = 17 - 取消1 - 親1。全体 = 2.5 + 14 = 16.5h。
  // 完了 = 完了列4 + Close(completed)の作業中1 = 5件・5h。残り = 11.5h。
  await expect(hours(page, "p0")).toBeVisible();
  await expect(hours(page, "p0")).toHaveText("残り 11.5h / 16.5h");
  await expect(hours(page, "p0")).toHaveAttribute(
    "aria-label",
    "見積時間: 残り11.5時間 / 全体16.5時間",
  );
  await expect(hours(page, "p1")).toHaveText("残り 11h / 15h · 未見積 2件");
  await expect(hours(page, "p1")).toHaveAttribute(
    "aria-label",
    /（未見積 2件を含まない）$/,
  );
});

test("見積が公開確認できない間は PBI 行の見積を出さない", async ({ page }) => {
  const f = await ready(page);
  (f.board.scope as any).estimateHoursField = false;
  delete (f.board.tasks as any[]).find((task) => task.lane === "p2")
    .estimateHours;
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await expect(page.locator("[data-lane-hours]:visible")).toHaveCount(0);
  (f.board.scope as any).estimateHoursField = true;
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  // 値が未取得の作業がある行だけ断定しない。
  await expect(hours(page, "p2")).toBeHidden();
  await expect(hours(page, "p3")).toHaveText("残り 13h / 17h");
});

test("長い PBI タイトルと担当者・進捗・見積が重ならない", async ({ page }) => {
  const f = await ready(page);
  (f.board.lanes[0] as any).title =
    "日本語の非常に長いPBIタイトルを読みながら進捗も確認する".repeat(8);
  for (const task of (f.board.tasks as any[]).filter((t) => t.lane === "p0"))
    task.estimateHours = 12;
  (f.board.tasks as any[]).find((t) => t.lane === "p0").estimateHours = null;
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await expect(hours(page, "p0")).toHaveText("残り 144h / 192h · 未見積 1件");
  const boxes = await page.locator('[data-pbi-row="p0"]').evaluate((cell) => {
    const rect = (n: Element | null) => n!.getBoundingClientRect();
    const own = rect(cell);
    return {
      cell: { left: own.left, right: own.right, bottom: own.bottom },
      parts: [
        ".pbi-title",
        ".pbi-assignees",
        ".progress-track",
        ".lane-hours",
      ].map((s) => {
        const r = rect(cell.querySelector(s));
        return {
          s,
          left: r.left,
          right: r.right,
          top: r.top,
          bottom: r.bottom,
          width: r.width,
        };
      }),
    };
  });
  const [title, assignee, track, label] = boxes.parts;
  for (const p of boxes.parts) {
    expect(p.left, p.s).toBeGreaterThanOrEqual(boxes.cell.left - 0.5);
    expect(p.right, p.s).toBeLessThanOrEqual(boxes.cell.right + 0.5);
    expect(p.bottom, p.s).toBeLessThanOrEqual(boxes.cell.bottom + 0.5);
  }
  // 見積はタイトル・担当者の下に置き、進捗バーを潰さない（入らなければ次の行へ）。
  expect(label.top).toBeGreaterThanOrEqual(assignee.bottom - 0.5);
  expect(label.top).toBeGreaterThanOrEqual(title.bottom - 0.5);
  expect(label.top >= track.bottom - 0.5 || label.left >= track.right).toBe(
    true,
  );
  expect(track.width).toBeGreaterThanOrEqual(64);
});
