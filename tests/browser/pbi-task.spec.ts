// PBI からその場で子タスクを作る（ADR 025）。キーボードだけで開く・書く・作る・閉じること、
// 親 PBI の初期値、作れたらボードを読み直して未整理に出ること、結果不明・部分保存を再送しないことを守る。
import { test, expect, type Page, type Route } from "@playwright/test";
import { setup } from "./fixtures";

/** setup の後に呼ぶ（後に登録した route が先に当たる）。 */
async function fakeCreate(
  page: Page,
  respond: (route: Route, body: any) => Promise<void>,
) {
  const posts: { path: string; body: any }[] = [];
  await page.route("**/api/issues/*/tasks", async (route) => {
    const body = route.request().postDataJSON();
    posts.push({ path: new URL(route.request().url()).pathname, body });
    return respond(route, body);
  });
  return posts;
}
const dialog = (page: Page) => page.locator("#pbi-task-dialog");
const created = (number: number) => ({
  number,
  url: `https://github.com/engineer-first/idea-boost/issues/${number}`,
});
/** hover で幅が戻ってから押す（見えない間は幅 0）。 */
async function clickAdd(page: Page, number: number) {
  await page.locator(`[data-pbi-row="p${number - 1}"]`).hover();
  await page.locator(`[data-task-for-pbi="${number}"]`).click();
}
const submitKey =
  process.platform === "darwin" ? "Meta+Enter" : "Control+Enter";

test("キーボードだけで PBI から Task を作る: 親は開いた PBI、Status は未整理、作れたらその PBI の未整理に出る", async ({
  page,
}) => {
  const { board, reads } = await setup(page);
  const posts = await fakeCreate(page, async (route, body) => {
    board.tasks.push({
      ...board.tasks[0],
      id: "t-new",
      nodeId: "t-new",
      number: 900,
      url: created(900).url,
      title: body.title,
      status: "未整理",
      lane: "p1",
    });
    return route.fulfill({ json: { ok: true, issue: created(900) } });
  });
  const add = page.locator('[data-task-for-pbi="2"]');
  await add.focus();
  await expect(add).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toBeVisible();
  await expect(page.locator("#pbi-task-title")).toBeFocused();
  await expect(page.locator("#pbi-task-parent")).toHaveValue("2");
  await expect(page.locator("#pbi-task-status")).toHaveValue("未整理");
  // 押しても詳細は開かない。
  await expect(page.locator("#details")).not.toHaveAttribute("open", "");

  // 必須欄が空なら送らずに欄を示してその欄へ移る。
  await page.keyboard.press(submitKey);
  await expect(page.locator("#pbi-task-error")).toContainText("タイトル、Why");
  await expect(page.locator("#pbi-task-title")).toBeFocused();
  await expect(page.locator("#pbi-task-title")).toHaveAttribute(
    "aria-invalid",
    "true",
  );
  await page.keyboard.type("会場の電源を確認する");
  // タイトル欄の Enter（IME の確定など）では作らない。
  await page.keyboard.press("Enter");
  await page.waitForTimeout(200);
  expect(posts).toHaveLength(0);
  await page.locator('#pbi-task-form textarea[name="why"]').focus();
  await page.keyboard.type("当日の電源が足りるか分からない。");
  const before = reads();
  await page.keyboard.press(submitKey);

  await expect(dialog(page)).toBeHidden();
  expect(posts).toHaveLength(1);
  expect(posts[0].path).toMatch(/\/api\/issues\/2\/tasks$/);
  expect(posts[0].body).toEqual({
    requestId: expect.stringMatching(/^[A-Za-z0-9_-]{16,100}$/),
    title: "会場の電源を確認する",
    status: "未整理",
    why: "当日の電源が足りるか分からない。",
  });
  await expect(page.locator("#announcement")).toContainText(
    "#2 の下にタスク #900 を作りました",
  );
  await expect.poll(() => reads()).toBeGreaterThan(before);
  const row = page.locator(".board-row").filter({
    has: page.locator('[data-pbi-row="p1"]'),
  });
  await expect(row.locator('[data-task="t-new"]')).toHaveCount(1);
  await expect(add).toBeFocused();
});

test("Escape で閉じても下書きは残り、親を選び直して別の PBI の下に作れる", async ({
  page,
}) => {
  await setup(page);
  const posts = await fakeCreate(page, (route) =>
    route.fulfill({ json: { ok: true, issue: created(901) } }),
  );
  await page.locator('[data-task-for-pbi="1"]').focus();
  await page.keyboard.press("Enter");
  await page.keyboard.type("下書きのタスク");
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toBeHidden();
  await expect(page.locator('[data-task-for-pbi="1"]')).toBeFocused();
  expect(posts).toHaveLength(0);

  await page.keyboard.press("Enter");
  await expect(page.locator("#pbi-task-title")).toHaveValue("下書きのタスク");
  // ボードに出ている PBI が候補に並ぶ。
  await expect(
    page.locator('#pbi-task-parent optgroup[label="ボードに表示中"] option'),
  ).toHaveCount(6);
  await page.locator("#pbi-task-parent").selectOption("3");
  await page.locator('#pbi-task-form textarea[name="why"]').fill("理由");
  await page
    .locator('#pbi-task-form textarea[name="how"]')
    .fill("仮: 既存の部品");
  await page.locator("#pbi-task-submit").click();
  await expect(dialog(page)).toBeHidden();
  expect(posts[0].path).toMatch(/\/api\/issues\/3\/tasks$/);
  expect(posts[0].body.how).toBe("仮: 既存の部品");
  expect(posts[0].body).not.toHaveProperty("parent");
  // 作れた後は下書きを消す。
  await page.locator('[data-task-for-pbi="1"]').focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#pbi-task-title")).toHaveValue("");
});

test("結果不明は再送せず、この PBI からの作成を止めて GitHub での確認を促す", async ({
  page,
}) => {
  await setup(page);
  const posts = await fakeCreate(page, (route) =>
    route.abort("connectionreset"),
  );
  await clickAdd(page, 2);
  await page.locator("#pbi-task-title").fill("題");
  await page.locator('#pbi-task-form textarea[name="why"]').fill("理由");
  await page.locator("#pbi-task-submit").click();
  await expect(page.locator("#pbi-task-error")).toContainText(
    "作られたか確認できません",
  );
  await expect(page.locator("#pbi-task-submit")).toBeDisabled();
  await page.keyboard.press(submitKey);
  await page.waitForTimeout(300);
  expect(posts).toHaveLength(1);
  // 親を選び直しても同じ下書きは送らない（作られていれば別の PBI の下に 2 件目ができる）。
  await page.locator("#pbi-task-parent").selectOption("4");
  await expect(page.locator("#pbi-task-submit")).toBeDisabled();
  await expect(page.locator("#pbi-task-error")).toContainText("GitHub");
  // 閉じて開き直しても、この下書きからは作れない。文は読めるように残す。
  await page.keyboard.press("Escape");
  await clickAdd(page, 2);
  await expect(page.locator("#pbi-task-title")).toHaveValue("題");
  await expect(page.locator("#pbi-task-submit")).toBeDisabled();
  await page.keyboard.press(submitKey);
  await page.waitForTimeout(200);
  expect(posts).toHaveLength(1);
});

test("部分保存は番号と済んでいない段を示し、同じ画面から押し直させない", async ({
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
        failed: ["project", "status"],
      },
    }),
  );
  await clickAdd(page, 2);
  await page.locator("#pbi-task-title").fill("題");
  await page.locator('#pbi-task-form textarea[name="why"]').fill("理由");
  await page.locator("#pbi-task-submit").click();
  const error = page.locator("#pbi-task-error");
  await expect(error).toContainText("タスク #902 を作りました");
  await expect(error).toContainText("Project への追加、Status");
  await expect(error.locator("a")).toHaveAttribute("href", created(902).url);
  await expect(page.locator("#pbi-task-submit")).toBeDisabled();
  await page.keyboard.press(submitKey);
  await page.waitForTimeout(300);
  expect(posts).toHaveLength(1);
});

test("Close 済みの PBI には入口を出さない", async ({ page }) => {
  const { board } = await setup(page);
  board.lanes[0].state = "CLOSED";
  await page.evaluate(() => (window as any).Whiteboard.refreshAfterNoteIssue());
  await expect(page.locator('[data-task-for-pbi="1"]')).toHaveCount(0);
  await expect(page.locator('[data-task-for-pbi="2"]')).toHaveCount(1);
});

// #194: プランニングで分解したその場で、担当者と見積 h も決めて作る。
test("担当者と見積 h もキーボードだけで選んで作り、読み直しで付箋に出る。未選択なら送らない", async ({
  page,
}) => {
  const { board } = await setup(page);
  (board.scope as any).estimateHoursField = true;
  board.assigneeOptions.push({
    login: "alice",
    name: null,
    avatarUrl: "https://avatars.githubusercontent.com/u/2?v=4",
  } as any);
  await page.evaluate(() => (window as any).Whiteboard.refreshAfterNoteIssue());
  const posts = await fakeCreate(page, async (route, body) => {
    const number = 903 + posts.length - 1;
    board.tasks.push({
      ...board.tasks[0],
      id: `t-${number}`,
      nodeId: `t-${number}`,
      number,
      url: created(number).url,
      title: body.title,
      status: "未整理",
      lane: "p1",
      assignees: board.assigneeOptions.filter((a) =>
        (body.assignees || []).includes(a.login),
      ),
      subIssueCount: 0,
      parentId: "p1",
      estimateHours: body.estimateHours ?? null,
    } as any);
    return route.fulfill({ json: { ok: true, issue: created(number) } });
  });
  await page.locator('[data-task-for-pbi="2"]').focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#pbi-task-assignee")).toHaveValue("");
  await expect(page.locator("#pbi-task-hours")).toHaveValue("");
  // 欄が増えても、ダイアログは 1 画面に収まる（スクロールせずに作るボタンまで届く）。
  const box = (await dialog(page).boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(page.viewportSize()!.height);
  await page.keyboard.type("担当を決めるタスク");
  // タイトル → 親 PBI → Status → 担当者 → 見積 h の順に Tab で移る。
  for (let i = 0; i < 3; i++) await page.keyboard.press("Tab");
  await expect(page.locator("#pbi-task-assignee")).toBeFocused();
  // 頭文字の入力で選ぶ（矢印キーの挙動は OS ごとに違うため、試験では使わない）。
  await page.keyboard.type("a");
  await expect(page.locator("#pbi-task-assignee")).toHaveValue("alice");
  await page.keyboard.press("Tab");
  await expect(page.locator("#pbi-task-hours")).toBeFocused();
  await page.keyboard.type("3");
  await expect(page.locator("#pbi-task-hours")).toHaveValue("3");
  await page.keyboard.press("Tab");
  await page.keyboard.type("見積を先に決める。");
  await page.keyboard.press(submitKey);
  await expect(dialog(page)).toBeHidden();
  expect(posts[0].body).toMatchObject({
    assignees: ["alice"],
    estimateHours: 3,
  });
  const card = page.locator('[data-task="t-903"]');
  await expect(card).toHaveCount(1);
  await expect(card.locator(".task-estimate")).toHaveText("3h");
  await expect(card.locator(".person")).toHaveAttribute(
    "aria-label",
    "担当者: alice",
  );

  // 選ばなければ今までと同じ要求（欄ごと送らない）。
  await page.locator('[data-task-for-pbi="2"]').focus();
  await page.keyboard.press("Enter");
  await page.locator("#pbi-task-title").fill("題");
  await page.locator('#pbi-task-form textarea[name="why"]').fill("理由");
  await page.keyboard.press(submitKey);
  await expect(dialog(page)).toBeHidden();
  expect(posts[1].body).not.toHaveProperty("assignees");
  expect(posts[1].body).not.toHaveProperty("estimateHours");
});

test("見積 h を書けない接続では見積 h を出さず送らない。見積の段だけ失敗した部分保存は文字で示す", async ({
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
        issue: created(904),
        failed: ["assignees"],
      },
    }),
  );
  await clickAdd(page, 2);
  await expect(page.locator("#pbi-task-hours-field")).toBeHidden();
  await expect(page.locator("#pbi-task-assignee")).toBeVisible();
  await page.locator("#pbi-task-title").fill("題");
  await page.locator("#pbi-task-assignee").selectOption("tester");
  await page.locator('#pbi-task-form textarea[name="why"]').fill("理由");
  await page.locator("#pbi-task-submit").click();
  const error = page.locator("#pbi-task-error");
  await expect(error).toContainText("タスク #904 を作りました");
  await expect(error).toContainText("担当者");
  expect(posts[0].body.assignees).toEqual(["tester"]);
  expect(posts[0].body).not.toHaveProperty("estimateHours");
  await expect(page.locator("#pbi-task-submit")).toBeDisabled();
});

// #206: プランニングで PBI をタスクに分解するとき、済みの条件に重ねて作ったり未達の条件を
// 取りこぼしたりしないよう、親 PBI の受け入れ条件を ✓ / □ で見せ、未の条件を作業完了条件へ引用する。
test("親 PBI の受け入れ条件を ✓ / □ で並べ、未の条件をキーボードで作業完了条件へ足し、親の選び直しに追従する", async ({
  page,
}) => {
  const s = await setup(page);
  s.board.lanes[1].body =
    "## ユーザーに提供する体験\n電源が足りる\n\n## 受け入れ条件\n- [x] 会場の図がある\n- [ ] 電源の数を数えた\n\n## 詳細\n- [ ] 節の外は出さない";
  s.board.lanes[2].body = "## 受け入れ条件\n- [x] 見積が出る";
  await page.locator("#operations").click();
  await page.locator("#refresh").click();
  const posts = await fakeCreate(page, (route) =>
    route.fulfill({ json: { ok: true, issue: created(902) } }),
  );
  await clickAdd(page, 2);
  const box = page.locator("#pbi-task-criteria");
  await expect(box).toBeVisible();
  await expect(box).toContainText("親 PBI #2 の受け入れ条件");
  await expect(box.locator(".task-criteria-count")).toHaveText("✓ 1/2");
  await expect(box.locator(".task-criteria-count")).toHaveAttribute(
    "data-state",
    "open",
  );
  const items = box.locator(".task-criteria-list li");
  await expect(items).toHaveCount(2);
  await expect(items.nth(0)).toHaveAttribute("data-check", "done");
  await expect(items.nth(0)).toHaveText("✓済み:会場の図がある");
  // 済みは押せない（ボタンは未の条件だけ）。
  await expect(box.getByRole("button")).toHaveCount(1);
  // 読み上げ名は足した後に変わるので、押す前に名前で確かめ、以後は同じボタンを指す。
  await expect(
    box.getByRole("button", {
      name: "未: 電源の数を数えた（作業完了条件に足す）",
    }),
  ).toHaveCount(1);
  const add = box.locator(".task-criteria-add");
  const acceptance = page.locator('#pbi-task-form textarea[name="acceptance"]');
  await acceptance.fill("- 既存の条件");
  await add.focus();
  await page.keyboard.press("Enter");
  await expect(acceptance).toHaveValue("- 既存の条件\n- 電源の数を数えた");
  await expect(add).toHaveAttribute("data-added", "true");
  await expect(add).toHaveAccessibleName(
    "未: 電源の数を数えた（作業完了条件に入っています）",
  );
  // 二重には足さない。
  await page.keyboard.press("Space");
  await expect(acceptance).toHaveValue("- 既存の条件\n- 電源の数を数えた");
  // 手で消すと、また足せる表示に戻る。
  await acceptance.fill("- 既存の条件");
  await expect(add).toHaveAttribute("data-added", "false");
  await add.click();

  // 親を選び直すと追従し、チェックの無い PBI では囲みごと出さない。
  await page.locator("#pbi-task-parent").selectOption("3");
  await expect(box.locator(".task-criteria-count")).toHaveText("✓ 1/1");
  await expect(box.locator(".task-criteria-count")).toHaveAttribute(
    "data-state",
    "complete",
  );
  await page.locator("#pbi-task-parent").selectOption("1");
  await expect(box).toBeHidden();
  await page.locator("#pbi-task-parent").selectOption("2");

  // 送る要求は従来の形のまま（作業完了条件の文として届く）。
  await page.locator("#pbi-task-title").fill("電源を数える");
  await page.locator('#pbi-task-form textarea[name="why"]').fill("理由");
  await page.locator("#pbi-task-submit").click();
  await expect(dialog(page)).toBeHidden();
  expect(posts).toHaveLength(1);
  expect(posts[0].body.acceptance).toBe("- 既存の条件\n- 電源の数を数えた");
  expect(Object.keys(posts[0].body).sort()).toEqual(
    ["acceptance", "requestId", "status", "title", "why"].sort(),
  );
});

// #213: プランニングで 1 つの PBI を続けて分解する。作った後も閉じずに次を書き、作った分を画面に並べる。
const continueKey =
  process.platform === "darwin" ? "Shift+Meta+Enter" : "Shift+Control+Enter";

test("作って続ける: 親と Status を残して欄を空に戻し、作ったタスクを並べる。1 件ごとに新しい requestId で送る", async ({
  page,
}) => {
  const { board } = await setup(page);
  board.assigneeOptions.push({
    login: "alice",
    name: null,
    avatarUrl: "https://avatars.githubusercontent.com/u/2?v=4",
  } as any);
  await page.evaluate(() => (window as any).Whiteboard.refreshAfterNoteIssue());
  const posts = await fakeCreate(page, (route) =>
    route.fulfill({
      json: { ok: true, issue: created(910 + posts.length - 1) },
    }),
  );
  await page.locator('[data-task-for-pbi="2"]').focus();
  await page.keyboard.press("Enter");
  // 作るボタンと同じ行に並び、折り返さない。
  const [more, make] = await Promise.all([
    page.locator("#pbi-task-continue").boundingBox(),
    page.locator("#pbi-task-submit").boundingBox(),
  ]);
  expect(Math.abs(more!.y - make!.y)).toBeLessThan(1);
  await page.locator("#pbi-task-status").selectOption("着手可能");
  await page.locator("#pbi-task-assignee").selectOption("alice");
  await page.locator("#pbi-task-title").fill("1 件目");
  await page.locator('#pbi-task-form textarea[name="why"]').fill("理由 1");
  await page.locator('#pbi-task-form textarea[name="how"]').fill("仮: 方針");
  await page.locator('#pbi-task-form textarea[name="why"]').focus();
  await page.keyboard.press(continueKey);

  await expect(page.locator("#pbi-task-made-head")).toContainText(
    "タスク #910 を作りました",
  );
  await expect(dialog(page)).toBeVisible();
  await expect(page.locator("#pbi-task-title")).toBeFocused();
  await expect(page.locator("#pbi-task-title")).toHaveValue("");
  await expect(page.locator('#pbi-task-form textarea[name="why"]')).toHaveValue(
    "",
  );
  await expect(page.locator('#pbi-task-form textarea[name="how"]')).toHaveValue(
    "",
  );
  await expect(page.locator("#pbi-task-parent")).toHaveValue("2");
  await expect(page.locator("#pbi-task-status")).toHaveValue("着手可能");
  // 担当者はタスクごとに決める。前の人のまま黙って作らない。
  await expect(page.locator("#pbi-task-assignee")).toHaveValue("");
  const made = page.locator("#pbi-task-made li");
  await expect(made).toHaveCount(1);
  await expect(made.first()).toContainText("1 件目");
  await expect(made.first().locator("a")).toHaveAttribute(
    "href",
    created(910).url,
  );

  // 2 件目はボタンで続け、3 件目は通常の作成で閉じる。
  await page.keyboard.type("2 件目");
  await page.locator('#pbi-task-form textarea[name="why"]').fill("理由 2");
  await page.locator("#pbi-task-continue").click();
  await expect(made).toHaveCount(2);
  await expect(page.locator("#pbi-task-made-head")).toContainText("2 件");
  await page.locator("#pbi-task-title").fill("3 件目");
  await page.locator('#pbi-task-form textarea[name="why"]').fill("理由 3");
  await page.keyboard.press(submitKey);
  await expect(dialog(page)).toBeHidden();
  await expect(page.locator("#announcement")).toContainText(
    "#2 の下にタスク #912 を作りました",
  );

  expect(posts.map((p) => p.body.title)).toEqual([
    "1 件目",
    "2 件目",
    "3 件目",
  ]);
  expect(posts.map((p) => p.body.status)).toEqual([
    "着手可能",
    "着手可能",
    "着手可能",
  ]);
  expect(posts[0].body.assignees).toEqual(["alice"]);
  expect(posts[1].body).not.toHaveProperty("assignees");
  expect(posts[1].body).not.toHaveProperty("how");
  expect(new Set(posts.map((p) => p.body.requestId)).size).toBe(3);
  // 開き直すと一覧は消え、空の下書きから始まる。
  await page.locator('[data-task-for-pbi="2"]').focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#pbi-task-made")).toBeHidden();
  await expect(page.locator("#pbi-task-title")).toHaveValue("");
});

test("作って続けるでも、部分保存なら欄を残して止め、続けさせない", async ({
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
        issue: created(920),
        failed: ["status"],
      },
    }),
  );
  await clickAdd(page, 2);
  await page.locator("#pbi-task-title").fill("題");
  await page.locator('#pbi-task-form textarea[name="why"]').fill("理由");
  await page.locator("#pbi-task-continue").click();
  await expect(page.locator("#pbi-task-error")).toContainText(
    "タスク #920 を作りました",
  );
  await expect(page.locator("#pbi-task-title")).toHaveValue("題");
  await expect(page.locator("#pbi-task-made")).toBeHidden();
  await expect(page.locator("#pbi-task-continue")).toBeDisabled();
  await page.keyboard.press(continueKey);
  await page.waitForTimeout(300);
  expect(posts).toHaveLength(1);
});
