// ツールバーから付箋を経ずに PBI を作る（#225、ADR 027）。キーボードだけで開く・書く・作る・閉じること、
// Sprint の初期値と送る本文、作れたら読み直してその行を表示範囲に入れてフォーカスすること、
// 結果不明・部分保存を再送しないこと、全画面・サンプル表示では出さないことを守る。
import { test, expect, type Page, type Route } from "@playwright/test";
import { setup } from "./fixtures";

/** setup の後に呼ぶ（後に登録した route が先に当たる）。 */
async function fakeCreate(
  page: Page,
  respond: (route: Route, body: any) => Promise<void>,
) {
  const posts: { path: string; body: any }[] = [];
  await page.route("**/api/pbi-drafts/*/issue", async (route) => {
    const body = route.request().postDataJSON();
    posts.push({ path: new URL(route.request().url()).pathname, body });
    return respond(route, body);
  });
  return posts;
}
const dialog = (page: Page) => page.locator("#pbi-create-dialog");
const created = (number: number) => ({
  number,
  url: `https://github.com/engineer-first/idea-boost/issues/${number}`,
});
/** ツールバーはキーボードのフォーカスで現れる。フォーカスして Enter で押す。 */
async function clickOpen(page: Page) {
  await page.locator("#pbi-create-open").focus();
  await page.keyboard.press("Enter");
}
const submitKey =
  process.platform === "darwin" ? "Meta+Enter" : "Control+Enter";

async function fill(page: Page) {
  await page
    .locator("#pbi-create-title")
    .fill("当日受付：名札をすぐ受け取れる");
  await page
    .locator('#pbi-create-form textarea[name="story"]')
    .fill("参加者として、受付で待たずに名札を受け取りたい。");
  await page
    .locator('#pbi-create-form textarea[name="why"]')
    .fill("受付に列ができ、開始が遅れている。");
}

test("キーボードだけで PBI を作る: B で開き、必須欄を示し、作れたら新しい行を表示範囲に入れてフォーカスする", async ({
  page,
}) => {
  const { board, reads } = await setup(page);
  const posts = await fakeCreate(page, async (route, body) => {
    board.lanes.push({
      ...board.lanes[0],
      id: "p-new",
      nodeId: "p-new",
      number: 900,
      url: created(900).url,
      title: body.title,
      status: "未整理",
    });
    return route.fulfill({ json: { ok: true, issue: created(900) } });
  });
  // 入力中の B では開かない。
  await page.locator("#search").focus();
  await page.keyboard.press("b");
  await expect(dialog(page)).toBeHidden();
  await page.locator("#search").fill("");
  await page.locator("#board").focus();
  await page.keyboard.press("b");
  await expect(dialog(page)).toBeVisible();
  await expect(page.locator("#pbi-create-title")).toBeFocused();
  await expect(page.locator("#pbi-create-status")).toHaveValue("未整理");
  // 現在の Sprint が無く、絞り込みも無ければ Sprint なし。候補は開いた milestone。
  await expect(page.locator("#pbi-create-milestone")).toHaveValue("");
  await expect(page.locator("#pbi-create-milestone option")).toHaveText([
    "Sprint なし",
    "Sprint 1",
    "Sprint 2",
  ]);
  // 1 画面に収まる（スクロールせずに作るボタンまで届く）。
  const box = (await dialog(page).boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(page.viewportSize()!.height);

  // 必須欄が空なら送らずに欄を示してその欄へ移る。
  await page.keyboard.press(submitKey);
  await expect(page.locator("#pbi-create-error")).toContainText(
    "タイトル、ユーザーストーリー、Why",
  );
  await expect(page.locator("#pbi-create-title")).toHaveAttribute(
    "aria-invalid",
    "true",
  );
  await page.keyboard.type("当日受付：名札をすぐ受け取れる");
  // タイトル欄の Enter（IME の確定など）では作らない。
  await page.keyboard.press("Enter");
  await page.waitForTimeout(200);
  expect(posts).toHaveLength(0);
  // タイトル → Status → Sprint の順に Tab で移る。
  await page.keyboard.press("Tab");
  await expect(page.locator("#pbi-create-status")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.locator("#pbi-create-milestone")).toBeFocused();
  await page.locator("#pbi-create-milestone").selectOption("2");
  await page
    .locator('#pbi-create-form textarea[name="story"]')
    .fill("参加者として、受付で待たずに名札を受け取りたい。");
  await page
    .locator('#pbi-create-form textarea[name="why"]')
    .fill("受付に列ができ、開始が遅れている。");
  const before = reads();
  await page.keyboard.press(submitKey);

  await expect(dialog(page)).toBeHidden();
  expect(posts).toHaveLength(1);
  expect(posts[0].path).toMatch(/\/api\/pbi-drafts\/d_[a-z0-9]{24}\/issue$/);
  expect(posts[0].body).toEqual({
    requestId: expect.stringMatching(/^[A-Za-z0-9_-]{16,100}$/),
    draftId: posts[0].path.split("/").at(-2),
    title: "当日受付：名札をすぐ受け取れる",
    status: "未整理",
    story: "参加者として、受付で待たずに名札を受け取りたい。",
    why: "受付に列ができ、開始が遅れている。",
    milestone: 2,
  });
  await expect.poll(() => reads()).toBeGreaterThan(before);
  // 7 件目の後ろに足された PBI も、表示範囲に入ってその行の題にフォーカスが来る。
  await expect(page.locator('.pbi-title[data-pbi="p-new"]')).toBeFocused();
  await expect(page.locator("#announcement")).toContainText(
    "PBI #900 を作りました",
  );
  // 次に開くと新しい下書き（前の内容は残らない）。
  await clickOpen(page);
  await expect(page.locator("#pbi-create-title")).toHaveValue("");
  await fill(page);
  await page.keyboard.press(submitKey);
  await expect.poll(() => posts.length).toBe(2);
  expect(posts[1].body.draftId).not.toBe(posts[0].body.draftId);
});

test("Escape で閉じても下書きは残り、Sprint の絞り込み中はその Sprint が初期値", async ({
  page,
}) => {
  const { board } = await setup(page);
  Object.assign(board.scope, {
    milestones: [
      { number: 1, title: "Sprint 1" },
      { number: 2, title: "Sprint 2" },
    ],
    selectedMilestone: "1",
  });
  await page.reload();
  await expect(page.locator("#milestone-filter")).toHaveValue("1");
  const posts = await fakeCreate(page, (route) =>
    route.fulfill({ json: { ok: true, issue: created(901) } }),
  );
  await page.locator("#board").focus();
  await page.keyboard.press("b");
  await expect(page.locator("#pbi-create-milestone")).toHaveValue("1");
  await page.keyboard.type("下書きの PBI");
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toBeHidden();
  // B で開いたときは、開く前の場所（ボード）へ戻る。
  await expect(page.locator("#board")).toBeFocused();
  await page.keyboard.press("b");
  await expect(page.locator("#pbi-create-title")).toHaveValue("下書きの PBI");
  await expect(page.locator("#pbi-create-milestone")).toHaveValue("1");
  expect(posts).toHaveLength(0);
});

test("結果不明は再送せず、その下書きからは作れない", async ({ page }) => {
  await setup(page);
  const posts = await fakeCreate(page, (route) => route.abort("failed"));
  await clickOpen(page);
  await fill(page);
  await page.keyboard.press(submitKey);
  await expect(page.locator("#pbi-create-error")).toContainText(
    "PBI が作られたか確認できません。再送はしていません。",
  );
  await expect(page.locator("#pbi-create-submit")).toBeDisabled();
  await page.keyboard.press(submitKey);
  await page.keyboard.press("Escape");
  await clickOpen(page);
  // 開き直しても同じ下書きで、押せないまま。
  await expect(page.locator("#pbi-create-title")).toHaveValue(
    "当日受付：名札をすぐ受け取れる",
  );
  await expect(page.locator("#pbi-create-submit")).toBeDisabled();
  await page.keyboard.press(submitKey);
  await page.waitForTimeout(200);
  expect(posts).toHaveLength(1);
});

test("部分保存は番号と済んでいない段を示し、押し直させない", async ({
  page,
}) => {
  await setup(page);
  const posts = await fakeCreate(page, (route) =>
    route.fulfill({
      status: 502,
      json: {
        ok: false,
        error: "partial_issue",
        partial: true,
        ambiguous: false,
        issue: created(902),
        failed: ["milestone"],
      },
    }),
  );
  await clickOpen(page);
  await fill(page);
  await page.keyboard.press(submitKey);
  const error = page.locator("#pbi-create-error");
  await expect(error).toContainText("PBI #902 を作りました。");
  await expect(error).toContainText("Sprint");
  await expect(error.getByRole("link", { name: "#902" })).toHaveAttribute(
    "href",
    created(902).url,
  );
  await expect(page.locator("#pbi-create-submit")).toBeDisabled();
  await page.keyboard.press(submitKey);
  await page.waitForTimeout(200);
  expect(posts).toHaveLength(1);
});

test("全画面（閲覧モード）では出さず、B でも開かない", async ({ page }) => {
  await setup(page);
  await expect(page.locator("#pbi-create-open")).toBeAttached();
  await page.evaluate(() => document.documentElement.requestFullscreen());
  await expect
    .poll(() => page.evaluate(() => !!document.fullscreenElement))
    .toBe(true);
  await expect(page.locator("#pbi-create-open")).toBeHidden();
  await page.locator("#board").focus();
  await page.keyboard.press("b");
  await expect(dialog(page)).toBeHidden();
});

test("接続していない（サンプル表示・未設定）なら出さず、B でも開かない", async ({
  page,
}) => {
  await page.route("**/api/health", (r) =>
    r.fulfill({ json: { configured: false } }),
  );
  await page.goto("/");
  await expect(page.locator("#empty")).toContainText("接続できません");
  await expect(page.locator("#pbi-create-open")).toBeHidden();
  await page.locator("#board").focus();
  await page.keyboard.press("b");
  await expect(dialog(page)).toBeHidden();
});
