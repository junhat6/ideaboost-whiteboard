import { test, expect, type Page } from "@playwright/test";
import { setup } from "./fixtures";

// 契約（#253）: Close 済みの Issue の詳細の最下部に「Issueを再開」を出し、押すと
// { reopen: true } と閉じた前提（state と理由）だけを送る。本文・題・Status を便乗させない。
// Open の Issue と全画面（閲覧モード）には出さない。結果不明は自動再送せず、
// 取り直しても Closed のままなら止めたままにする。
const reopen = (page: Page) => page.locator("#reopen-issue");

async function closedTask(page: Page, reason = "COMPLETED") {
  const s = await setup(page);
  Object.assign(s.board.tasks[0], {
    status: "完了",
    state: "CLOSED",
    stateReason: reason,
  });
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  return s;
}

test("Close済みのIssueを再開し、stateだけを送ってOpenの表示へ戻す", async ({
  page,
}) => {
  const s = await closedTask(page, "NOT_PLANNED");
  const payloads: any[] = [];
  await page.route("**/api/issues/100", async (route) => {
    payloads.push(route.request().postDataJSON());
    Object.assign(s.board.tasks[0], {
      state: "OPEN",
      stateReason: "REOPENED",
      revision: "2026-10-27T03:00:00Z",
    });
    await route.fulfill({ json: { ok: true, issue: s.board.tasks[0] } });
  });
  await page.locator('[data-open="t0-0-0"]').click();
  await expect(page.locator("#issue-state")).toHaveText("Closed · 見送り");
  await expect(page.locator("#close-issue")).toBeHidden();
  await expect(reopen(page)).toBeVisible();
  await expect(reopen(page)).toHaveText("Issueを再開");
  await expect(reopen(page).locator("svg")).toHaveCount(1);
  // Close 済みの Done 列の付箋には、Open の印を付けない（#259）。
  await expect(page.locator('[data-task="t0-0-0"]')).not.toHaveAttribute(
    "data-open-in-done",
    /.*/,
  );
  // Close 済みの間は、完了の Status が正しいので選び直しを促さない（#257）。
  await expect(page.locator("#status-reselect")).toBeHidden();
  await reopen(page).click();
  await expect.poll(() => payloads.length).toBe(1);
  const sent = payloads[0];
  expect(sent).toMatchObject({
    reopen: true,
    expectedState: "CLOSED",
    expectedStateReason: "NOT_PLANNED",
  });
  for (const key of ["status", "title", "body", "assignees", "close"])
    expect(Object.hasOwn(sent, key)).toBe(false);
  await expect(page.locator("#issue-state")).toHaveText("Open");
  await expect(reopen(page)).toBeHidden();
  await expect(page.locator("#close-issue")).toBeVisible();
  // Project Status は推測で変えない（完了のまま。人が選び直す）。
  expect(
    await page.evaluate(
      () => (window as any).Whiteboard.getSnapshot().tasks[0],
    ),
  ).toMatchObject({ state: "OPEN", status: "完了" });
  expect(payloads.length).toBe(1);
  // 再開後のボードの付箋は、Done 列の Open として破線と文字で示す（#259）。
  const card = page.locator('[data-task="t0-0-0"]');
  await expect(card).toHaveAttribute("data-open-in-done", "true");
  await expect(card).toHaveAttribute("aria-label", /Issue は Open のまま/);
  await expect(card).toHaveCSS("border-top-style", "dashed");
  // 再開後は Status の選び直しを促し（#257）、フォーカスは選択中の Status にある。
  const hint = page.locator("#status-reselect");
  await expect(hint).toBeVisible();
  await expect(hint).toContainText("Status は「完了」のまま");
  await expect(
    page.locator('#status-choices [data-status="完了"]'),
  ).toBeFocused();
  // キーボードのまま選び直せる。選び直せば案内は消え、送信は保存まで増えない。
  await page.keyboard.press("Shift+Tab");
  await expect(
    page.locator('#status-choices [data-status="レビュー中"]'),
  ).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(
    page.locator('#status-choices [data-status="レビュー中"]'),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(hint).toBeHidden();
  expect(payloads.length).toBe(1);
});

test("OpenのIssueと全画面の閲覧モードには再開を出さない", async ({ page }) => {
  await closedTask(page);
  await page.locator('[data-open="t0-0-1"]').click();
  await expect(page.locator("#issue-state")).toHaveText("Open");
  await expect(reopen(page)).toBeHidden();
  await expect(page.locator("#status-reselect")).toBeHidden();
  // Done 以外の列の Open の付箋には印を付けない（#259）。
  await expect(page.locator('[data-task="t0-0-1"]')).not.toHaveAttribute(
    "data-open-in-done",
    /.*/,
  );
  await page.keyboard.press("Escape");
  await expect(page.locator("#details")).not.toHaveAttribute("open");
  await page.keyboard.press("f");
  await page.locator('[data-open="t0-0-0"]').click();
  await expect(page.locator("#issue-state")).toHaveText("Closed · 完了");
  await expect(reopen(page)).toBeHidden();
  await expect(page.locator("#status-reselect")).toBeHidden();
});

test("再開の結果不明は自動再送せず、取り直してもClosedなら止めたままにする", async ({
  page,
}) => {
  const s = await closedTask(page);
  let posts = 0;
  await page.route("**/api/issues/100", async (route) => {
    posts++;
    await route.fulfill({
      status: 502,
      json: {
        ok: false,
        partial: false,
        ambiguous: true,
        error: "readback_mismatch",
        issue: s.board.tasks[0],
      },
    });
  });
  await page.locator('[data-open="t0-0-0"]').click();
  await reopen(page).click();
  await expect(page.locator("#detail-error")).toBeVisible();
  await expect(reopen(page)).toBeDisabled();
  await expect(page.locator("#recover-edit")).toBeEnabled();
  await page.locator("#recover-edit").click();
  await expect(page.locator("#detail-error")).toContainText("再開の結果が不明");
  await expect(reopen(page)).toBeDisabled();
  expect(posts).toBe(1);
});
