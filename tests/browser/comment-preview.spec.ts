import { test, expect, type Page } from "@playwright/test";
import { setup } from "./fixtures";

// コメントの「書く / プレビュー」（#226）。送る前に、一覧と同じ描画（同じサニタイズ）で見え方を
// 確かめる。手元で描くだけで GitHub へは送らず、下書き・undo・補完を壊さない。
async function ready(page: Page) {
  await setup(page);
  const posts: string[] = [];
  const other: string[] = [];
  page.on("request", (r) => {
    if (/api\.github\.com|\/markdown/.test(r.url())) other.push(r.url());
  });
  await page.route("**/api/issues/100/comments*", async (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({
        json: {
          comments: [
            {
              id: 1,
              body: "どう思いますか？",
              createdAt: "2026-11-30T01:00:00Z",
              url: "https://github.com/engineer-first/idea-boost/issues/100#issuecomment-1",
              author: { login: "alice", type: "User" },
            },
          ],
          nextPage: null,
        },
      });
    const body = route.request().postDataJSON().body as string;
    posts.push(body);
    return route.fulfill({
      json: {
        ok: true,
        comment: {
          id: 9001,
          body,
          createdAt: "2026-12-01T00:00:00Z",
          author: { login: "ideaboost[bot]", type: "Bot" },
        },
      },
    });
  });
  await page.reload();
  await page.locator('[data-open="t0-0-0"]').click();
  await expect(page.locator("#comments-list .issue-comment")).toHaveCount(1);
  return { posts, other };
}
const box = (page: Page) => page.locator("#comment-body");
const panel = (page: Page) => page.locator("#comment-preview");
const mod = process.platform === "darwin" ? "Meta" : "Control";

test("プレビューは一覧と同じ描画で表・チェックリスト・コードを見せ、送らず、下書きと undo を保つ", async ({
  page,
}) => {
  const { posts, other } = await ready(page);
  const draft =
    "| 項目 | 結果 |\n| --- | --- |\n| API | OK |\n\n- [x] 済み\n- [ ] 未\n\n```js\nconst a = 1;\n```\n\n<script>alert(1)</script><img src=x onerror=alert(1)>";
  await box(page).fill(draft);
  await box(page).press("End");
  await box(page).pressSequentially("!");

  await page.getByRole("tab", { name: "プレビュー" }).click();
  await expect(box(page)).toBeHidden();
  await expect(panel(page)).toBeVisible();
  await expect(page.getByRole("tab", { name: "プレビュー" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(panel(page).locator("table td").first()).toHaveText("API");
  await expect(panel(page).locator('input[type="checkbox"]')).toHaveCount(2);
  await expect(panel(page).locator("pre code")).toContainText("const a = 1;");
  // 一覧と同じ DOMPurify の許可リストを通るので、script・onerror は残らない。
  await expect(panel(page).locator("script")).toHaveCount(0);
  expect(
    await panel(page).evaluate(
      (n) => n.innerHTML.includes("onerror") || n.innerHTML.includes("<script"),
    ),
  ).toBe(false);
  await page.screenshot({
    path: `test-results/comment-preview-${page.viewportSize()!.width}.png`,
    animations: "disabled",
  });

  // 書くへ戻ると下書きはそのまま、入力欄に焦点が戻り、undo で直前の入力を戻せる。
  await page.getByRole("tab", { name: "書く" }).click();
  await expect(box(page)).toBeFocused();
  await expect(box(page)).toHaveValue(draft + "!");
  await page.keyboard.press(`${mod}+z`);
  await expect(box(page)).toHaveValue(draft);
  expect(posts).toEqual([]);
  expect(other).toEqual([]);
});

test("⌘/Ctrl+Shift+P とタブの矢印キーで切り替え、プレビュー中も ⌘↵ で投稿でき、投稿後は書くへ戻る", async ({
  page,
}) => {
  const { posts } = await ready(page);
  // 空のときは空と示す。
  await box(page).focus();
  await page.keyboard.press(`${mod}+Shift+P`);
  await expect(panel(page)).toBeFocused();
  await expect(panel(page)).toHaveText("プレビューする内容がありません");
  await page.keyboard.press(`${mod}+Shift+P`);
  await expect(box(page)).toBeFocused();

  await box(page).fill("**太字** の確認");
  await page.keyboard.press(`${mod}+Shift+P`);
  await expect(panel(page).locator("strong")).toHaveText("太字");
  // 詳細を閉じずに、タブの ← → でも切り替わる（焦点はタブに置く）。
  await page.getByRole("tab", { name: "プレビュー" }).focus();
  await page.keyboard.press("ArrowLeft");
  await expect(page.getByRole("tab", { name: "書く" })).toBeFocused();
  await expect(box(page)).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("tab", { name: "プレビュー" })).toBeFocused();
  await expect(panel(page)).toBeVisible();

  await panel(page).focus();
  await page.keyboard.press(`${mod}+Enter`);
  await expect.poll(() => posts).toEqual(["**太字** の確認"]);
  await expect(box(page)).toBeVisible();
  await expect(box(page)).toHaveValue("");
  await expect(page.locator("#details")).toHaveAttribute("open", "");
});

test("プレビュー中に引用して返信すると、書くへ戻して入力欄の末尾へ足す", async ({
  page,
}) => {
  await ready(page);
  await box(page).fill("前置き");
  await page.getByRole("tab", { name: "プレビュー" }).click();
  await expect(panel(page)).toHaveText("前置き");
  await page
    .locator('#comments-list [data-comment-id="1"] .comment-quote')
    .click();
  await expect(panel(page)).toBeHidden();
  await expect(box(page)).toBeFocused();
  await expect(box(page)).toHaveValue(
    "前置き\n\n> どう思いますか？\n\n@alice ",
  );
  await expect(page.getByRole("tab", { name: "書く" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
});
