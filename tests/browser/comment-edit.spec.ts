import { test, expect, type Page } from "@playwright/test";
import { setup } from "./fixtures";

// 自分のコメントの編集（#184）。サーバーが mine で返した（ボードから自分が投稿した）コメントにだけ
// 「編集」を出し、投稿と同じ入力欄で直して ⌘↵ で保存する。書きかけの新しいコメントは退避して戻す。
// 競合（409）は最新を一覧に出して止め、結果不明は保存を止めて自動再送しない。
const comment = (id: number, body: string, login: string) => ({
  id,
  body,
  createdAt: "2026-12-01T01:00:00Z",
  updatedAt: "2026-12-01T01:00:00Z",
  url: `https://github.com/engineer-first/idea-boost/issues/100#issuecomment-${id}`,
  author: { login, type: login.endsWith("[bot]") ? "Bot" : "User" },
});

type Reply = { status: number; json: unknown };
async function ready(page: Page, replies: Reply[]) {
  await setup(page);
  const edits: { path: string; body: any }[] = [];
  let list = [
    comment(1, "他の人のコメント", "alice"),
    comment(2, "自分の誤字のあるコメンt", "ideaboost[bot]"),
  ];
  await page.route("**/api/issues/100/comments**", async (route) => {
    const request = route.request();
    if (request.method() === "GET")
      return route.fulfill({
        json: { comments: list, nextPage: null, mine: [2] },
      });
    edits.push({
      path: new URL(request.url()).pathname,
      body: request.postDataJSON(),
    });
    const reply = replies.shift()!;
    if (reply.status === 200)
      list = list.map((c) => (c.id === 2 ? (reply.json as any).comment : c));
    return route.fulfill({ status: reply.status, json: reply.json });
  });
  await page.reload();
  await page.locator('[data-open="t0-0-0"]').click();
  await expect(page.locator("#comments-list .issue-comment")).toHaveCount(2);
  return { edits };
}
const box = (page: Page) => page.locator("#comment-body");
const editButton = (page: Page, id: number) =>
  page.locator(`#comments-list [data-comment-id="${id}"] .comment-edit`);
const mod = process.platform === "darwin" ? "Meta" : "Control";

test("自分のコメントだけに編集を出し、同じ入力欄で直して ⌘↵ で保存し、書きかけを戻す", async ({
  page,
}) => {
  const saved = {
    ...comment(2, "自分の誤字のあるコメント", "ideaboost[bot]"),
    updatedAt: "2026-12-02T00:00:00Z",
  };
  const { edits } = await ready(page, [
    { status: 200, json: { ok: true, comment: saved } },
  ]);
  await expect(editButton(page, 1)).toHaveCount(0);
  await expect(editButton(page, 2)).toHaveAccessibleName(
    "自分のコメントを編集",
  );
  await box(page).fill("書きかけの新しいコメント");

  // キーボードだけで: 編集ボタンへ focus → Enter → 入力欄で直す → ⌘↵。
  await editButton(page, 2).focus();
  await page.keyboard.press("Enter");
  await expect(box(page)).toBeFocused();
  await expect(box(page)).toHaveValue("自分の誤字のあるコメンt");
  await expect(page.locator("#comment-body-label")).toHaveText(
    "コメントを編集",
  );
  await expect(page.locator("#post-comment")).toHaveText("コメントを保存");
  await expect(
    page.locator('#comments-list [data-comment-id="2"]'),
  ).toHaveClass(/comment-editing/);
  await page.screenshot({
    path: `test-results/comment-edit-${page.viewportSize()!.width}.png`,
    animations: "disabled",
  });
  await page.keyboard.press("Backspace");
  await page.keyboard.type("ト");
  await page.keyboard.press(`${mod}+Enter`);

  await expect(
    page.locator('#comments-list [data-comment-id="2"] .comment-content'),
  ).toHaveText("自分の誤字のあるコメント");
  expect(edits).toHaveLength(1);
  expect(edits[0].path).toBe("/api/issues/100/comments/2");
  expect(edits[0].body).toMatchObject({
    body: "自分の誤字のあるコメント",
    updatedAt: "2026-12-01T01:00:00Z",
  });
  // 保存後は投稿の入力に戻り、退避した書きかけが戻る。
  await expect(box(page)).toHaveValue("書きかけの新しいコメント");
  await expect(page.locator("#post-comment")).toHaveText("コメントを投稿");
  await expect(page.locator("#cancel-comment-edit")).toBeHidden();

  // Escape は編集だけをやめ、詳細は閉じない。
  await editButton(page, 2).click();
  await box(page).press("Escape");
  await expect(page.locator("#details")).toBeVisible();
  await expect(box(page)).toHaveValue("書きかけの新しいコメント");
  expect(edits).toHaveLength(1);
});

test("GitHub 上で先に直されていたら 409 で止めて最新を出し、押し直したときだけ上書きする", async ({
  page,
}) => {
  const latest = {
    ...comment(2, "GitHubで先に直された本文", "ideaboost[bot]"),
    updatedAt: "2026-12-01T05:00:00Z",
  };
  const { edits } = await ready(page, [
    {
      status: 409,
      json: {
        ok: false,
        error: "comment_conflict",
        ambiguous: false,
        comment: latest,
      },
    },
    {
      status: 200,
      json: {
        ok: true,
        comment: {
          ...latest,
          body: "私の直し",
          updatedAt: "2026-12-02T00:00:00Z",
        },
      },
    },
  ]);
  await editButton(page, 2).click();
  await box(page).fill("私の直し");
  await page.locator("#post-comment").click();
  await expect(page.locator("#comment-state")).toContainText(
    "先に直されていました",
  );
  await expect(
    page.locator('#comments-list [data-comment-id="2"] .comment-content'),
  ).toHaveText("GitHubで先に直された本文");
  await expect(box(page)).toHaveValue("私の直し");
  expect(edits).toHaveLength(1);
  // 見比べたうえで押し直すと、最新の updated_at を前提に送る。
  await page.locator("#post-comment").click();
  await expect(
    page.locator('#comments-list [data-comment-id="2"] .comment-content'),
  ).toHaveText("私の直し");
  expect(edits[1].body.updatedAt).toBe("2026-12-01T05:00:00Z");
});

test("結果不明は保存を止め、自動再送しない", async ({ page }) => {
  const { edits } = await ready(page, [
    {
      status: 502,
      json: { ok: false, error: "comment_edit_failed", ambiguous: true },
    },
  ]);
  await editButton(page, 2).click();
  await box(page).fill("直した");
  await page.locator("#post-comment").click();
  await expect(page.locator("#comment-error")).toContainText(
    "保存結果を確定できません",
  );
  await expect(page.locator("#post-comment")).toBeDisabled();
  await expect(box(page)).toHaveValue("直した");
  // 結果不明の間は編集をやめられず、見比べるための手元の文を残す。
  await expect(page.locator("#cancel-comment-edit")).toBeDisabled();
  await box(page).press("Escape");
  await expect(box(page)).toHaveValue("直した");
  expect(edits).toHaveLength(1);
});
