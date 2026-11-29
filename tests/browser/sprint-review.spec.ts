import { test, expect, type Page } from "@playwright/test";
import { setup } from "./fixtures";

async function openReview(page: Page) {
  if (
    (await page.locator("#operations").getAttribute("aria-expanded")) !== "true"
  )
    await page.locator("#operations").click();
  await page.locator("#sprint-review").click();
}

// スプリントレビューのまとめ: ボードで表示中の PBI だけを読み、GitHub へ何も書かず、
// 人が書いた理由ごとスライド用（HTML 表）と Markdown を同時にコピーする。
test("review summary reads displayed PBIs, writes nothing to GitHub and copies HTML and Markdown", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const f = await setup(page);
  (f.board as any).storyPoints = {
    values: { 1: 3, 2: 5, 3: 2, 4: 1, 5: 8, 6: null, 7: 13 },
  };
  f.board.lanes[0].status = "完了";
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await expect(page.locator('#board [data-story-points="p0"]')).toHaveText("3");
  const before = f.posts();
  await openReview(page);
  const dialog = page.locator("#sprint-review-dialog");
  await expect(dialog).toBeVisible();
  // 7 件目の PBI はボードの 6 件に入っていないので数えない（バーンダウンと同じ集合）。
  await expect(dialog.locator("[data-review-pbi]")).toHaveCount(6);
  await expect(dialog.locator(".review-stats")).toContainText("19 SP");
  await expect(dialog.locator(".review-stats")).toContainText("SP 未設定 1件");
  await expect(
    dialog.locator(".review-stat").filter({ hasText: "今回のベロシティ" }),
  ).toContainText("3 SP");
  await expect(dialog.locator(".review-goal").first()).toContainText(
    "原文の **Markdown** を保持する",
  );
  // 各 PBI の完了以外の 13 件（ToDo 5・Doing 4・Wait 4）が残りに並ぶ。
  await expect(dialog.locator("[data-review-reason]")).toHaveCount(6 * 13);
  await dialog.locator('[data-review-reason="t0-0-0"]').fill("仕様の確認待ち");
  await dialog.locator("#review-previous").fill("11");
  await dialog.locator("#sprint-review-copy").click();
  await expect(dialog.locator("#sprint-review-status")).toContainText(
    "コピーしました",
  );
  const copied = await page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    return {
      types: item.types,
      text: await (await item.getType("text/plain")).text(),
      html: await (await item.getType("text/html")).text(),
    };
  });
  expect(copied.types).toEqual(
    expect.arrayContaining(["text/plain", "text/html"]),
  );
  expect(copied.text).toContain(
    "| #1 | チームのアイデアを共有して育てる 1 | 3 | 完了 | 4/17 |",
  );
  expect(copied.text).toContain("前回のベロシティ: 11 SP");
  expect(copied.text).toContain("— 理由: 仕様の確認待ち");
  expect(copied.html).toContain("<table");
  expect(copied.html).toContain("仕様の確認待ち");
  // 閉じて開き直しても、書きかけの理由はこのタブの中に残る。
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page.locator("#sprint-review")).toBeFocused();
  await openReview(page);
  await expect(dialog.locator('[data-review-reason="t0-0-0"]')).toHaveValue(
    "仕様の確認待ち",
  );
  expect(f.posts()).toBe(before);
});
