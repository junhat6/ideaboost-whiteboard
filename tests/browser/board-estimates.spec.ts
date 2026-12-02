import { test, expect, type Page } from "@playwright/test";
import { setup } from "./fixtures";

// ボード上の数値入力（#64）。今後守る契約:
// - キーボードだけで開く・確定（Enter）・取消（Esc）・未設定に戻す（空欄）ができる
// - 範囲外・負数・数字以外は送らない。送るのは対象の 1 項目と前提値だけ（本文・タイトルを便乗させない）
// - 競合・結果不明は自動再送せず、ボード外の「保存を確認」に残す
const popover = (page: Page) => page.locator("#estimate-popover");
const input = (page: Page) => page.locator("#estimate-popover-input");
const hours = (page: Page, id = "t0-0-0") =>
  page.locator(`[data-task="${id}"] .task-estimate`);

async function ready(page: Page, response?: (patch: any) => any) {
  const f = await setup(page);
  (f.board as any).storyPoints = { values: { 1: null, 2: 3 } };
  (f.board.scope as any).storyPointsField = true;
  (f.board.scope as any).estimateHoursField = true;
  for (const task of f.board.tasks)
    Object.assign(task, {
      estimateHours: 4,
      subIssueCount: 0,
      parentId: task.lane,
    });
  const writes: any[] = [];
  await page.route("**/api/health", (r) =>
    r.fulfill({ json: { configured: true, storyPoints: true } }),
  );
  await page.route(/\/api\/burndown(?:\?.*)?$/, (r) =>
    r.fulfill({ status: 503, json: { error: "fixture_not_used" } }),
  );
  await page.route(/\/api\/issues\/\d+$/, (r) => {
    const patch = r.request().postDataJSON();
    writes.push(patch);
    const custom = response?.(patch);
    if (custom) return r.fulfill(custom);
    const number = Number(new URL(r.request().url()).pathname.split("/").pop());
    const item = [...f.board.lanes, ...f.board.tasks].find(
      (i) => i.number === number,
    )!;
    item.revision = "2026-10-26T00:00:09Z";
    if ("storyPoints" in patch)
      (f.board as any).storyPoints.values[number] = patch.storyPoints;
    if ("estimateHours" in patch)
      (item as any).estimateHours = patch.estimateHours;
    return r.fulfill({
      json: {
        ok: true,
        issue: {
          ...item,
          ...("storyPoints" in patch ? { storyPoints: patch.storyPoints } : {}),
        },
      },
    });
  });
  await page.reload();
  await expect(hours(page)).toHaveText("4h");
  return { ...f, writes };
}

test("PBI の SP をキーボードだけで書き、範囲外は送らず、空欄で未設定に戻す", async ({
  page,
}) => {
  const f = await ready(page);
  const edit = page.locator('[data-edit-points="p0"]');
  await expect(page.locator('[data-story-points="p0"]')).toBeHidden();
  await edit.focus();
  await expect(edit).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(popover(page)).toBeVisible();
  await expect(input(page)).toBeFocused();
  await expect(input(page)).toHaveValue("");

  for (const wrong of ["4", "-1", "abc"]) {
    await input(page).fill(wrong);
    await page.keyboard.press("Enter");
    await expect(page.locator("#estimate-popover-error")).toBeVisible();
    await expect(input(page)).toHaveAttribute("aria-invalid", "true");
  }
  expect(f.writes).toHaveLength(0);

  await input(page).fill("8");
  await page.keyboard.press("Escape");
  await expect(popover(page)).toBeHidden();
  await expect(edit).toBeFocused();
  expect(f.writes).toHaveLength(0);

  await page.keyboard.press("Enter");
  await input(page).fill("５");
  await page.keyboard.press("Enter");
  await expect.poll(() => f.writes.length).toBe(1);
  expect(f.writes[0]).toMatchObject({
    storyPoints: 5,
    expectedStoryPoints: null,
  });
  for (const key of ["title", "body", "assignees", "status", "estimateHours"])
    expect(f.writes[0]).not.toHaveProperty(key);
  await expect(page.locator('#board [data-story-points="p0"]')).toHaveText("5");

  // 数字のバッジを押しても同じ入力欄が開く。空欄で確定すると未設定に戻す。
  await page.locator('#board [data-story-points="p0"]').click();
  await expect(input(page)).toHaveValue("5");
  await input(page).fill("");
  await page.keyboard.press("Enter");
  await expect.poll(() => f.writes.length).toBe(2);
  expect(f.writes[1]).toMatchObject({
    storyPoints: null,
    expectedStoryPoints: 5,
  });
  await expect(page.locator('#board [data-story-points="p0"]')).toBeHidden();
  await expect(page.locator("#details")).not.toBeVisible();
});

test("付箋の見積時間を書き、外へ移ると打ちかけの値を保存しない", async ({
  page,
}) => {
  const f = await ready(page);
  await hours(page).click();
  await expect(input(page)).toHaveValue("4");
  // 欄の見出しを押しても取消にならない。
  await page.locator("#estimate-popover-label").click();
  await expect(input(page)).toBeFocused();
  await input(page).fill("9");
  await page.locator("#search").focus();
  await expect(popover(page)).toBeHidden();
  expect(f.writes).toHaveLength(0);

  await hours(page).focus();
  await page.keyboard.press("Enter");
  await input(page).fill("1001");
  await page.keyboard.press("Enter");
  await expect(page.locator("#estimate-popover-error")).toContainText("1000");
  await input(page).fill("2.5h");
  await page.keyboard.press("Enter");
  await expect.poll(() => f.writes.length).toBe(1);
  expect(f.writes[0]).toMatchObject({
    estimateHours: 2.5,
    expectedEstimateHours: 4,
  });
  expect(f.writes[0]).not.toHaveProperty("storyPoints");
  await expect(hours(page)).toHaveText("2.5h");
  await expect(page.locator("#details")).not.toBeVisible();
});

for (const [name, reply] of [
  ["競合", { status: 409, json: { ok: false, error: "conflict" } }],
  [
    "結果不明",
    {
      status: 502,
      json: { ok: false, error: "readback_failed", ambiguous: true },
    },
  ],
] as const)
  test(`${name}は自動再送せず、ボード外に確認の導線を残す`, async ({
    page,
  }) => {
    const f = await ready(page, () => reply);
    await hours(page).click();
    await input(page).fill("6");
    await page.keyboard.press("Enter");
    await expect(
      page.locator("#save-problems").getByRole("button", { name: /#100/ }),
    ).toBeVisible();
    await expect(hours(page)).toHaveText("4h");
    await expect(page.locator("#announcement")).toContainText(
      "保存結果を確認してください",
    );
    // 保存の確認が残っている間は、同じ付箋をボードから書き直せない（詳細で判断する）。
    await expect(hours(page)).toHaveAttribute("aria-disabled", "true");
    await page.waitForTimeout(500);
    expect(f.writes).toHaveLength(1);
  });

test("公開を確かめられない見積は書けず、押すと従来どおり詳細を開く", async ({
  page,
}) => {
  const f = await setup(page);
  await expect(hours(page)).toHaveText("—");
  await expect(hours(page)).toHaveAttribute("aria-disabled", "true");
  await expect(page.locator('[data-edit-points="p0"]')).toBeHidden();
  // aria-disabled は Playwright の操作可能判定で止まるので、利用者の実クリックと同じく押し込む。
  await hours(page).click({ force: true });
  await expect(page.locator("#details")).toBeVisible();
  await expect(popover(page)).toBeHidden();
  expect(f.posts()).toBe(0);
});

// 全画面（F）の閲覧モード（#100）。今後守る契約: デイリーで映している間は付箋のドラッグ・
// 見積 h の入力・詳細の保存/Status/担当者/Close/コメント投稿を出さず、GitHub へ何も送らない。
// 全画面を抜けると、入る前に書いていた詳細の下書きがそのまま編集に戻る。
test("全画面は閲覧モード: ドラッグ・見積入力・保存を出さず、抜けると下書きのまま編集に戻る", async ({
  page,
}) => {
  const f = await ready(page);
  const full = (on: boolean) =>
    expect
      .poll(() => page.evaluate(() => !!document.fullscreenElement))
      .toBe(on);
  await page.locator("#operations").click();
  await page.locator("#fullscreen").click();
  await full(true);
  const card = page.locator('[data-task="t0-0-0"]');
  await expect(card).toHaveAttribute("draggable", "false");
  await card.dragTo(page.locator('[data-lane="p0"][data-status="Doing"]'));
  await expect(hours(page)).toHaveAttribute("aria-disabled", "true");
  await hours(page).click({ force: true });
  await expect(popover(page)).toBeHidden();
  const details = page.locator("#details");
  await expect(details).toBeVisible();
  await expect(details).toHaveClass(/view-only/);
  await expect(page.locator(".view-only-note")).toBeVisible();
  for (const hidden of [
    "#save-issue",
    "#rename-issue",
    "#status-choices",
    "#assignee-tiles",
    "#comment-form",
    "#close-issue",
  ])
    await expect(page.locator(hidden)).toBeHidden();
  await expect(page.locator(".cm-content")).toHaveAttribute(
    "contenteditable",
    "false",
  );
  await page.locator(".cm-content").click();
  await page.keyboard.press("ControlOrMeta+Enter");
  await page.keyboard.press("Escape");
  await expect(details).toBeHidden();
  await page.evaluate(() => document.exitFullscreen());
  await full(false);
  expect(f.writes).toEqual([]);
  expect(f.posts()).toBe(0);

  // 通常モードで書いた下書きは、全画面の間は隠れて送られず、抜けると残っている。
  await page.locator('[data-open="t0-0-0"]').click();
  await expect(details).toBeVisible();
  await page.locator(".cm-content").click();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.insertText("全画面の前に書いた下書き");
  await expect(page.locator("#save-issue")).toBeEnabled();
  await page.evaluate(() => document.documentElement.requestFullscreen());
  await full(true);
  await expect(details).toHaveClass(/view-only/);
  await expect(page.locator("#save-issue")).toBeHidden();
  await page.keyboard.press("ControlOrMeta+Enter");
  await page.evaluate(() => document.exitFullscreen());
  await full(false);
  await expect(details).not.toHaveClass(/view-only/);
  await expect(page.locator(".cm-content")).toContainText(
    "全画面の前に書いた下書き",
  );
  await expect(page.locator("#save-issue")).toBeEnabled();
  expect(f.writes).toEqual([]);
});

// SP の見本（#167）。今後守る契約: 終わった Sprint の完了 PBI を SP ごとに並べ、打った値の行に印を付ける。
// 開いている PBI 自身は出さない。読めないときは断定せず、入力・保存はそのまま使える。見積時間には出さない。
test("SP の入力欄に終わった Sprint の完了 PBI を SP ごとの見本として並べ、読めなくても保存できる", async ({
  page,
}) => {
  const f = await ready(page);
  f.velocity.json = {
    ok: true,
    sprints: [
      {
        number: 9,
        title: "Sprint 9",
        velocity: 8,
        pbis: 3,
        unpointed: 0,
        examples: [
          { number: 1, title: "開いている PBI 自身", points: 3 },
          { number: 41, title: "ログイン画面を作る", points: 3 },
          { number: 42, title: "通知を送る", points: 5 },
        ],
      },
      {
        number: 8,
        title: "Sprint 8",
        velocity: 1,
        pbis: 1,
        unpointed: 0,
        examples: [{ number: 31, title: "文言を直す", points: 1 }],
      },
    ],
  };
  // ボードは SP があると線（#219）のために起動時に /api/velocity を読む（5 分使い回す）ので、
  // 見本の値を置いてから読み込み直す。
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  const edit = page.locator('[data-edit-points="p0"]');
  const examples = page.locator("#estimate-popover-examples");
  await edit.focus();
  await page.keyboard.press("Enter");
  await expect(examples.locator("li")).toHaveText([
    "1#31 文言を直す（Sprint 8）",
    "3#41 ログイン画面を作る（Sprint 9）",
    "5#42 通知を送る（Sprint 9）",
  ]);
  await expect(examples).not.toContainText("開いている PBI 自身");
  await expect(examples.locator('li[aria-current="true"]')).toHaveCount(0);
  await input(page).fill("3");
  await expect(examples.locator('li[aria-current="true"]')).toHaveAttribute(
    "data-points",
    "3",
  );
  await input(page).fill("4");
  await expect(examples.locator('li[aria-current="true"]')).toHaveCount(0);
  // 入力欄は見本を並べても画面の中に収まる。
  const box = await popover(page).boundingBox();
  const view = page.viewportSize()!;
  expect(box!.x + box!.width).toBeLessThanOrEqual(view.width);
  expect(box!.y + box!.height).toBeLessThanOrEqual(view.height);
  await page.keyboard.press("Escape");
  expect(f.writes).toHaveLength(0);

  // 見積時間の入力欄には見本を出さない。
  await hours(page).click();
  await expect(popover(page)).toBeVisible();
  await expect(examples).toBeHidden();
  await page.keyboard.press("Escape");

  // 読めない（503）ときは「読めません」とだけ出し、保存はそのまま使える。
  // ボードは SP があると線（#219）のために起動時に読むので、値は読み込み直す前に差し替える。
  f.velocity.status = 503;
  f.velocity.json = { error: "story_points_unavailable" };
  await page.reload();
  await page.locator('[data-edit-points="p0"]').focus();
  await page.keyboard.press("Enter");
  await expect(examples).toContainText("見本を読めません");
  await expect(examples.locator("li")).toHaveCount(0);
  await input(page).fill("2");
  await page.keyboard.press("Enter");
  await expect.poll(() => f.writes.length).toBe(1);
  expect(f.writes[0]).toMatchObject({ storyPoints: 2 });
});

// 詳細の SP 選択の見本（#172）。今後守る契約: ボードの入力欄と同じ見本を詳細の SP 選択の下に並べ、
// 選んでいる値の行に印を付ける。開いている PBI 自身は出さない。読めなくても選択・保存はそのまま使える。
test("詳細の SP 選択にも終わった Sprint の見本を並べ、選んだ値に印を付け、読めなくても保存できる", async ({
  page,
}) => {
  const f = await ready(page);
  f.velocity.json = {
    ok: true,
    sprints: [
      {
        number: 9,
        title: "Sprint 9",
        velocity: 8,
        pbis: 3,
        unpointed: 0,
        examples: [
          { number: 2, title: "開いている PBI 自身", points: 3 },
          { number: 41, title: "ログイン画面を作る", points: 3 },
          { number: 42, title: "通知を送る", points: 5 },
        ],
      },
    ],
  };
  // ボードは SP があると線（#219）のために起動時に /api/velocity を読む（5 分使い回す）ので、
  // 見本の値を置いてから読み込み直す。
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  const examples = page.locator("#detail-point-examples");
  const choice = (name: string) =>
    page
      .locator("#story-point-choices")
      .getByRole("button", { name, exact: true });
  await page.locator('.pbi-title[data-pbi="p1"]').click();
  await expect(page.locator("#story-point-editor")).toBeVisible();
  await expect(examples.locator("li")).toHaveText([
    "3#41 ログイン画面を作る（Sprint 9）",
    "5#42 通知を送る（Sprint 9）",
  ]);
  await expect(examples).not.toContainText("開いている PBI 自身");
  // いまの値（3）の行に印が付き、選び直すと印も移る。
  await expect(examples.locator('li[aria-current="true"]')).toHaveAttribute(
    "data-points",
    "3",
  );
  await choice("5").click();
  await expect(examples.locator('li[aria-current="true"]')).toHaveAttribute(
    "data-points",
    "5",
  );
  await expect.poll(() => f.writes.length).toBe(1);
  expect(f.writes[0]).toMatchObject({ storyPoints: 5 });
  await choice("8").click();
  await expect(examples.locator('li[aria-current="true"]')).toHaveCount(0);
  await expect.poll(() => f.writes.length).toBe(2);

  // 読めない（503）ときは「読めません」とだけ出し、選択・保存はそのまま使える。
  // ボードは SP があると線（#219）のために起動時に読むので、値は読み込み直す前に差し替える。
  f.velocity.status = 503;
  f.velocity.json = { error: "story_points_unavailable" };
  await page.reload();
  await page.locator('.pbi-title[data-pbi="p0"]').click();
  await expect(examples).toContainText("見本を読めません");
  await expect(examples.locator("li")).toHaveCount(0);
  await choice("2").click();
  await expect.poll(() => f.writes.length).toBe(3);
  expect(f.writes[2]).toMatchObject({ storyPoints: 2 });
});
