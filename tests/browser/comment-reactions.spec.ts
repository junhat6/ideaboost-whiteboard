import { test, expect } from "@playwright/test";
import { setup } from "./fixtures";

// コメントのリアクション（#231）。GitHub で付いた数を本文の下に読むだけで出す。
// 0・不明な種類・数でない値は出さない、再取得で数が変わったら追い、なくなったら行ごと消す。
// 本文・引用して返信は今まで通り残る。
const comment = (reactions: unknown) => ({
  id: 1,
  body: "この案で進めて良いですか？",
  createdAt: "2026-11-30T01:00:00Z",
  url: "https://github.com/engineer-first/idea-boost/issues/100#issuecomment-1",
  author: { login: "alice", type: "User" },
  reactions,
});

test("コメントの本文の下に GitHub のリアクションの数を出し、更新で追う", async ({
  page,
}) => {
  await setup(page);
  let reactions: unknown = {
    "+1": 2,
    eyes: 1,
    "-1": 0,
    heart: "3",
    unknown: 5,
  };
  await page.route("**/api/issues/100/comments*", (route) =>
    route.fulfill({
      json: { comments: [comment(reactions)], nextPage: null },
    }),
  );
  await page.reload();
  await page.locator('[data-open="t0-0-0"]').click();
  const article = page.locator('#comments-list [data-comment-id="1"]');
  const row = article.locator(".comment-reactions");
  await expect(row).toHaveAccessibleName("リアクション");
  await expect(row.locator("li")).toHaveText([
    "👍2👍 いいね 2 件",
    "👀1👀 見ている 1 件",
  ]);
  await expect(row.locator('[data-reaction="+1"]')).toHaveAttribute(
    "title",
    "いいね 2 件",
  );
  // 本文の下に置き、見出しの操作（引用して返信）は残す。
  await expect(
    article.locator(".comment-content + .comment-reactions"),
  ).toHaveCount(1);
  await expect(article.locator(".comment-quote")).toBeVisible();
  await article.scrollIntoViewIfNeeded();
  await page.screenshot({
    path: `test-results/comment-reactions-${page.viewportSize()!.width}.png`,
    animations: "disabled",
  });

  reactions = { "+1": 3, rocket: 1 };
  await page.locator("#comments-refresh").click();
  await expect(row.locator("li")).toHaveText([
    "👍3👍 いいね 3 件",
    "🚀1🚀 ロケット 1 件",
  ]);

  reactions = undefined;
  await page.locator("#comments-refresh").click();
  await expect(article.locator(".comment-reactions")).toHaveCount(0);
  await expect(article.locator(".comment-content")).toHaveText(
    "この案で進めて良いですか？",
  );
});
