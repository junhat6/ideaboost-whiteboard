import { test, expect, type Page } from "@playwright/test";
import { setup } from "./fixtures";

// コメント入力の # 補完（#210）。候補はボードに読み込み済みの PBI・タスクから番号・題名で絞り、
// 種別を見せる。操作と a11y は @ 補完（#170）と同じ listbox。見出し・コードの中・IME 中は反応せず、
// GitHub への追加の読み取りをしない。絞り込みの細部は tests/issue-ref.test.ts。
async function ready(page: Page) {
  await setup(page);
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
  await page.locator('[data-open="t0-0-0"]').click();
  await expect(page.locator(".cm-content")).toBeVisible();
  return posts;
}
const box = (page: Page) => page.locator("#comment-body");
const list = (page: Page) => page.locator("#comment-mention");
const options = (page: Page) => list(page).getByRole("option");

test("# に続けて番号か題名を打つと PBI・タスクの候補を種別つきで出し、Enter/Tab で #番号 を挿入する", async ({
  page,
}) => {
  const posts = await ready(page);
  const requests: string[] = [];
  page.on("request", (r) => requests.push(r.url()));
  await box(page).click();
  await page.keyboard.type("同じ件は #1");
  await expect(list(page)).toHaveAttribute(
    "aria-label",
    "参照する PBI・タスクの候補",
  );
  await expect(options(page)).toHaveCount(6);
  // 完全一致（PBI #1）を先頭に、番号の小さい順。
  await expect(options(page).first().locator(".mention-login")).toHaveText(
    "#1",
  );
  await expect(options(page).first().locator(".mention-kind")).toHaveText(
    "PBI",
  );
  await expect(options(page).first().locator(".mention-name")).toHaveText(
    "チームのアイデアを共有して育てる 1",
  );

  await page.keyboard.type("0");
  await expect(options(page)).toHaveCount(6);
  await expect(options(page).first().locator(".mention-login")).toHaveText(
    "#100",
  );
  await expect(options(page).first().locator(".mention-kind")).toHaveText(
    "Task",
  );
  const area = (await box(page).boundingBox())!,
    menu = (await list(page).boundingBox())!;
  expect(menu.y).toBeGreaterThanOrEqual(area.y + area.height);
  await expect(list(page)).toBeInViewport({ ratio: 1 });
  await page.screenshot({
    path: `test-results/comment-issue-ref-${page.viewportSize()!.width}.png`,
    animations: "disabled",
  });

  await page.keyboard.press("ArrowDown");
  await expect(options(page).nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(box(page)).toHaveAttribute(
    "aria-activedescendant",
    "comment-mention-1",
  );
  await page.keyboard.press("Enter");
  await expect(list(page)).toBeHidden();
  await expect(box(page)).toHaveValue("同じ件は #101 ");

  // 題名で絞る（PBI は 7 件読み込み済みで、上限の 6 件まで）。
  await page.keyboard.type("と #育てる");
  await expect(options(page)).toHaveCount(6);
  for (const kind of await options(page)
    .locator(".mention-kind")
    .allTextContents())
    expect(kind).toBe("PBI");
  await page.keyboard.press("Tab");
  await expect(box(page)).toHaveValue("同じ件は #101 と #1 ");
  await expect(box(page)).toBeFocused();

  await page.locator("#post-comment").click();
  await expect.poll(() => posts).toEqual(["同じ件は #101 と #1 "]);
  // 候補のために GitHub の読み取り（/api/）を増やしていない（投稿と投稿後の再取得だけ）。
  expect(
    requests.filter(
      (url) => url.includes("/api/") && !url.includes("/issues/100/comments"),
    ),
  ).toEqual([]);
});

test("見出し・コードの中では出さず、Escape は候補だけを閉じ、IME 変換中の Enter には反応しない", async ({
  page,
}) => {
  await ready(page);
  await box(page).click();
  await page.keyboard.type("# 見出し");
  await expect(list(page)).toBeHidden();
  await page.keyboard.press("Enter");
  await page.keyboard.type("```");
  await page.keyboard.press("Enter");
  await page.keyboard.type("#10");
  await expect(list(page)).toBeHidden();
  await page.keyboard.press("Enter");
  await page.keyboard.type("```");
  await page.keyboard.press("Enter");
  await page.keyboard.type("`#10");
  await expect(list(page)).toBeHidden();
  await page.keyboard.type("` #10");
  await expect(options(page)).toHaveCount(6);

  await page.keyboard.press("Escape");
  await expect(list(page)).toBeHidden();
  await expect(page.locator("#details")).toBeVisible();

  await page.keyboard.type("1");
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
  await expect(box(page)).toHaveValue("# 見出し\n```\n#10\n```\n`#10` #101");
  await expect(options(page)).toHaveCount(1);

  // 候補が無ければ Enter は普通の改行。
  await page.keyboard.type("9");
  await expect(list(page)).toBeHidden();
  await page.keyboard.press("Enter");
  await expect(box(page)).toHaveValue("# 見出し\n```\n#10\n```\n`#10` #1019\n");
});
