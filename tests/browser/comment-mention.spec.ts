import { test, expect, type Page } from "@playwright/test";
import { setup } from "./fixtures";

// コメント入力の @ 補完（#170）。候補はボードの担当者候補から前方一致で最大 6 件、
// ↑↓・Enter/Tab・Escape の配線、IME 中は反応しないこと、投稿本文が補完以外で
// 書き換わらないこと、候補が入力欄に重ならないことを守る。
async function ready(page: Page) {
  const f = await setup(page);
  const people = [
    "alice",
    "alan",
    "albert",
    "alex",
    "alfred",
    "ali",
    "allen",
    "bob",
  ].map((login) => ({ login, name: `名前-${login}`, avatarUrl: "" }));
  f.board.assigneeOptions = [...f.board.assigneeOptions, ...people];
  const posts: string[] = [];
  await page.route("**/api/issues/100/comments*", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    const body = route.request().postDataJSON().body as string;
    posts.push(body);
    return route.fulfill({
      json: {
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
  await expect(page.locator(".cm-content")).toBeVisible();
  return posts;
}
const box = (page: Page) => page.locator("#comment-body");
const list = (page: Page) => page.locator("#comment-mention");
const options = (page: Page) => list(page).getByRole("option");

test("@ に続けて打つと前方一致の候補を最大 6 件出し、↑↓ と Enter/Tab で @login を挿入する", async ({
  page,
}) => {
  const posts = await ready(page);
  await box(page).click();
  await page.keyboard.type("確認お願いします @al");
  await expect(options(page)).toHaveCount(6);
  await expect(options(page).first()).toHaveAttribute("aria-selected", "true");
  for (const text of await options(page).allTextContents())
    expect(text).toMatch(/^@al/);
  await expect(options(page).filter({ hasText: "@bob" })).toHaveCount(0);

  // 候補は入力欄の下に置き、入力欄に重ねない。
  const area = (await box(page).boundingBox())!,
    menu = (await list(page).boundingBox())!;
  expect(menu.y).toBeGreaterThanOrEqual(area.y + area.height);
  await expect(list(page)).toBeInViewport({ ratio: 1 });
  await page.screenshot({
    path: `test-results/comment-mention-${page.viewportSize()!.width}.png`,
    animations: "disabled",
  });

  await page.keyboard.press("ArrowDown");
  await expect(options(page).nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(box(page)).toHaveAttribute(
    "aria-activedescendant",
    "comment-mention-1",
  );
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await expect(options(page).last()).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ArrowDown");
  const first = (await options(page)
    .first()
    .locator(".mention-login")
    .textContent())!;
  await page.keyboard.press("Enter");
  await expect(list(page)).toBeHidden();
  await expect(box(page)).toHaveValue(`確認お願いします ${first} `);

  await page.keyboard.type("と @bo");
  await expect(options(page)).toHaveCount(1);
  await page.keyboard.press("Tab");
  await expect(box(page)).toHaveValue(`確認お願いします ${first} と @bob `);
  await expect(box(page)).toBeFocused();

  // 候補が無いときは Enter で普通に改行できる。
  await page.keyboard.type("@zz");
  await expect(list(page)).toBeHidden();
  await page.keyboard.press("Enter");
  await page.keyboard.type("次の行");
  const expected = `確認お願いします ${first} と @bob @zz\n次の行`;
  await expect(box(page)).toHaveValue(expected);

  await page.locator("#post-comment").click();
  await expect.poll(() => posts).toEqual([expected]);
});

test("Escape は候補だけを閉じて詳細を閉じず、IME 変換中の Enter には反応しない", async ({
  page,
}) => {
  await ready(page);
  await box(page).click();
  await page.keyboard.type("@ali");
  await expect(options(page)).toHaveCount(2);
  await page.keyboard.press("Escape");
  await expect(list(page)).toBeHidden();
  await expect(page.locator("#details")).toBeVisible();
  await expect(box(page)).toHaveValue("@ali");

  await page.keyboard.type("c");
  await expect(options(page)).toHaveCount(1);
  await box(page).evaluate((node) =>
    node.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        isComposing: true,
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  await expect(box(page)).toHaveValue("@alic");
  await expect(options(page)).toHaveCount(1);

  // メールアドレスの途中の @ では出さない。
  await box(page).fill("");
  await page.keyboard.type("me@al");
  await expect(list(page)).toBeHidden();
});
