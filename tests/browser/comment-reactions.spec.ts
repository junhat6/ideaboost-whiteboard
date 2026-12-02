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

// リアクションの付け外し（#232）。札と見出しの「リアクション」（8 種の選択）から自分の分を付け外しする。
// 守る契約: キーボードだけで操作できる / ボードから付けた人数を数に含め、GitHub 上は App の 1 件だと示す /
// 全画面の閲覧モードでは出さない / 結果不明は止めて自動再送せず、「更新」で確かめた後に押し直せる。
async function reactable(
  page: import("@playwright/test").Page,
  reply: (body: any) => { status: number; json: unknown },
) {
  await setup(page);
  let reactions: Record<string, number> = { "+1": 2 };
  let board: Record<string, { count: number; mine: boolean }> = {
    "+1": { count: 2, mine: false },
  };
  const posts: any[] = [];
  await page.route("**/api/issues/100/comments**", async (route) => {
    const request = route.request();
    if (request.method() === "GET")
      return route.fulfill({
        json: {
          comments: [comment(reactions)],
          nextPage: null,
          mine: [],
          boardReactions: Object.keys(board).length ? { 1: board } : {},
        },
      });
    const body = request.postDataJSON();
    posts.push({ path: new URL(request.url()).pathname, body });
    const r = reply(body);
    if (r.status === 200) {
      const was = board[body.content]?.count ?? 0;
      const count = was + (body.on ? 1 : -1);
      if (body.on && !was)
        reactions = {
          ...reactions,
          [body.content]: (reactions[body.content] ?? 0) + 1,
        };
      if (!body.on && !count) {
        const { [body.content]: _, ...rest } = reactions;
        reactions = rest;
      }
      const { [body.content]: _, ...others } = board;
      board = count
        ? { ...others, [body.content]: { count, mine: body.on } }
        : others;
    }
    return route.fulfill({ status: r.status, json: r.json });
  });
  await page.reload();
  await page.locator('[data-open="t0-0-0"]').click();
  return { posts };
}
const ok = () => ({ status: 200, json: { ok: true, reaction: null } });

test("札と「リアクション」の選択から自分の分をキーボードで付け外しする", async ({
  page,
}) => {
  const { posts } = await reactable(page, ok);
  const article = page.locator('#comments-list [data-comment-id="1"]');
  // GitHub の 2 件のうち 1 件はボードの 2 人分の App のリアクションなので、付けた人は 3 人。
  const thumbs = article.locator('li[data-reaction="+1"] button');
  await expect(thumbs).toHaveText("👍3👍 いいね 3 件");
  await expect(thumbs).toHaveAttribute("aria-pressed", "false");
  await expect(article.locator('li[data-reaction="+1"]')).toHaveAttribute(
    "title",
    /ボードから 2 人。GitHub 上は App の名前で 1 件にまとめて付き、GitHub では 2 件/,
  );

  const trigger = article.locator(".comment-react");
  await trigger.focus();
  await page.keyboard.press("Enter");
  const picker = page.locator("#reaction-picker");
  await expect(picker).toBeVisible();
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
  await expect(picker.getByRole("button", { name: "いいね" })).toBeFocused();
  await expect(picker).toContainText("GitHub 上は App の名前で付きます");
  await page.screenshot({
    path: `test-results/comment-reactions-picker-${page.viewportSize()!.width}.png`,
    animations: "disabled",
  });
  // Escape は選択だけを閉じ、詳細は閉じない。
  await page.keyboard.press("Escape");
  await expect(picker).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect(page.locator("#details")).toBeVisible();

  await page.keyboard.press("Enter");
  await page.keyboard.press("End");
  await expect(picker.getByRole("button", { name: "見ている" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(picker).toBeHidden();
  await expect(trigger).toBeFocused();
  const eyes = article.locator('li[data-reaction="eyes"] button');
  await expect(eyes).toHaveAttribute("aria-pressed", "true");
  await expect(eyes).toHaveText("👀1👀 見ている 1 件");

  // 札を押すと自分の分を外す。
  await eyes.focus();
  await page.keyboard.press("Space");
  await expect(article.locator('[data-reaction="eyes"]')).toHaveCount(0);
  // 他の人が付けている札は、押すと自分も付ける。
  await thumbs.click();
  await expect(thumbs).toHaveAttribute("aria-pressed", "true");
  await expect(thumbs).toHaveText("👍4👍 いいね 4 件");
  await article.scrollIntoViewIfNeeded();
  await page.screenshot({
    path: `test-results/comment-reactions-toggle-${page.viewportSize()!.width}.png`,
    animations: "disabled",
  });
  expect(posts.map((p) => [p.path, p.body.content, p.body.on])).toEqual([
    ["/api/issues/100/comments/1/reactions", "eyes", true],
    ["/api/issues/100/comments/1/reactions", "eyes", false],
    ["/api/issues/100/comments/1/reactions", "+1", true],
  ]);
  // requestId は書き込みごとに新しく作る。
  expect(new Set(posts.map((p) => p.body.requestId)).size).toBe(3);
});

test("全画面の閲覧モードでは付け外しを出さない", async ({ page }) => {
  const { posts } = await reactable(page, ok);
  await page.locator("#close-detail").click();
  await page.evaluate(() => document.documentElement.requestFullscreen());
  await expect
    .poll(() => page.evaluate(() => !!document.fullscreenElement))
    .toBe(true);
  await page.locator('[data-open="t0-0-0"]').click();
  await expect(page.locator("#details")).toHaveClass(/view-only/);
  const article = page.locator('#comments-list [data-comment-id="1"]');
  await expect(article.locator(".comment-reactions li")).toHaveCount(1);
  await expect(article.locator(".comment-react")).toBeHidden();
  await expect(article.locator('li[data-reaction="+1"] button')).toBeDisabled();
  // 閲覧モードで押されても送らない（ボタンは disabled、ハンドラーも閲覧モードを確かめる）。
  await article
    .locator('li[data-reaction="+1"] button')
    .evaluate((b: HTMLButtonElement) => b.click());
  await page.waitForTimeout(300);
  expect(posts).toHaveLength(0);
});

test("結果不明は付け外しを止めて自動再送せず、「更新」の後に押し直せる", async ({
  page,
}) => {
  const { posts } = await reactable(page, () => ({
    status: 503,
    json: { ok: false, error: "mutation_outcome_unresolved", ambiguous: true },
  }));
  const article = page.locator('#comments-list [data-comment-id="1"]');
  const thumbs = article.locator('li[data-reaction="+1"] button');
  await thumbs.click();
  await expect(page.locator("#comment-reaction-state")).toContainText(
    "リアクションの結果を確定できません",
  );
  await expect(thumbs).toBeDisabled();
  await expect(article.locator(".comment-react")).toBeDisabled();
  await page.waitForTimeout(500);
  expect(posts).toHaveLength(1);
  await page.locator("#comments-refresh").click();
  await expect(page.locator("#comment-reaction-state")).toHaveText("");
  await expect(thumbs).toBeEnabled();
  expect(posts).toHaveLength(1);
});
