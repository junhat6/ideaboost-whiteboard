import { test, expect, type Page } from "@playwright/test";
import { setup } from "./fixtures";

// 引用して返信（#181）。元の原文を各行 "> " で引用し、人の投稿者には @login を続けて
// 入力欄の末尾へ足す。書きかけを消さない・選択だけを引用する・Bot には @ を付けない・
// 送信は人が押すまで行わない・投稿中は押せない、を守る。
const COMMENTS = [
  {
    id: 1,
    body: "API の形はこれで良いですか？\n\n- 1 件目\n- 2 件目",
    createdAt: "2026-11-30T01:00:00Z",
    url: "https://github.com/engineer-first/idea-boost/issues/100#issuecomment-1",
    author: { login: "alice", type: "User" },
  },
  {
    id: 2,
    body: "自動で付けた記録です",
    createdAt: "2026-11-30T02:00:00Z",
    url: "https://github.com/engineer-first/idea-boost/issues/100#issuecomment-2",
    author: { login: "ideaboost[bot]", type: "Bot" },
  },
];

async function ready(page: Page) {
  await setup(page);
  const posts: string[] = [];
  let release: (() => void) | null = null;
  await page.route("**/api/issues/100/comments*", async (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({ json: { comments: COMMENTS, nextPage: null } });
    const body = route.request().postDataJSON().body as string;
    posts.push(body);
    await new Promise<void>((resolve) => (release = resolve));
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
  await expect(page.locator("#comments-list .issue-comment")).toHaveCount(2);
  return { posts, release: () => release?.() };
}
const box = (page: Page) => page.locator("#comment-body");
const quote = (page: Page, id: number) =>
  page.locator(`#comments-list [data-comment-id="${id}"] .comment-quote`);

test("引用して返信は原文を引用し @投稿者 を続け、書きかけを残し、送信は人が押すまで行わない", async ({
  page,
}) => {
  const { posts, release } = await ready(page);
  await expect(quote(page, 1)).toHaveAccessibleName(
    "aliceのコメントを引用して返信",
  );
  await box(page).fill("先に書いた文");
  await quote(page, 1).click();
  await expect(box(page)).toBeFocused();
  await page
    .locator('#comments-list [data-comment-id="1"]')
    .scrollIntoViewIfNeeded();
  await page.screenshot({
    path: `test-results/comment-quote-${page.viewportSize()!.width}.png`,
    animations: "disabled",
  });
  await expect(box(page)).toHaveValue(
    "先に書いた文\n\n> API の形はこれで良いですか？\n>\n> - 1 件目\n> - 2 件目\n\n@alice ",
  );
  // 入力と同じ下書きの扱いで、投稿ボタンが押せるようになるだけ。自動では送らない。
  await expect(page.locator("#post-comment")).toBeEnabled();
  expect(posts).toEqual([]);

  // Bot には @ を付けない。キーボード（Tab で届くボタンの Enter）でも同じ。
  await box(page).fill("");
  await quote(page, 2).focus();
  await page.keyboard.press("Enter");
  await expect(box(page)).toHaveValue("> 自動で付けた記録です\n\n");

  // 投稿中は押せない。
  await box(page).fill("ok");
  await page.locator("#post-comment").click();
  await expect(quote(page, 1)).toBeDisabled();
  await expect.poll(() => posts.length).toBe(1);
  release();
  await expect(quote(page, 1)).toBeEnabled();
  expect(posts).toEqual(["ok"]);
});

test("コメントの中の文字を選んでから押すと、選んだ部分だけを引用する", async ({
  page,
}) => {
  await ready(page);
  // Markdown の表示（遅延読み込み）が済んで段落になってから選ぶ。
  await expect(
    page.locator('#comments-list [data-comment-id="1"] .comment-content p'),
  ).toHaveText("API の形はこれで良いですか？");
  await page.evaluate(() => {
    const p = document.querySelector(
      '#comments-list [data-comment-id="1"] .comment-content p',
    )!;
    const text = p.firstChild!;
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, 5);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);
  });
  await quote(page, 1).click();
  await expect(box(page)).toHaveValue("> API の\n\n@alice ");
});
