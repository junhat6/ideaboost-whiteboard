import { test, expect, type Page } from "@playwright/test";
import { setup } from "./fixtures";

// 詳細画面からの Sprint（milestone）の付け替え（#186）。今後守る契約:
// - PBI・タスクの詳細から、開いた milestone か「なし」をキーボードだけで選んで保存できる
// - 送るのは付け替え先と開いたときの milestone だけ（本文・タイトル・Status を便乗させない）
// - 閉じた milestone は選べない
// - 競合・結果不明は自動再送せず、状態を示して再取得を促す
// - 全画面の閲覧モードでは出さない
// - PBI を移すとき、同じ Sprint にいる未完了の子タスクも既定で一緒に移す（#200）。PBI の成功を
//   確かめてから 1 件ずつ送り、完了・見送り・Close 済み・別 Sprint の子タスクは動かさない。
//   途中で失敗したら残りを送らない。選択を外せば PBI だけ移す
const TASK = "t0-1-0"; // #105
const select = (page: Page) => page.locator("#milestone-select");
const move = (page: Page) => page.locator("#milestone-move");
const SPRINT1 = { number: 1, title: "Sprint 1", state: "OPEN", dueOn: null };

async function ready(
  page: Page,
  response?: (body: any) => any,
  prepare?: (board: any) => void,
) {
  const f = await setup(page);
  for (const i of [...f.board.lanes, ...f.board.tasks])
    Object.assign(i, { milestone: { ...SPRINT1 } });
  prepare?.(f.board);
  const writes: any[] = [];
  await page.route(/\/api\/issues\/\d+$/, (r) => {
    const body = r.request().postDataJSON();
    const n = Number(new URL(r.request().url()).pathname.split("/").pop());
    writes.push({ ...body, __number: n });
    const custom = response?.({ ...body, __number: n });
    if (custom) return r.fulfill(custom);
    const item = [...f.board.lanes, ...f.board.tasks].find(
      (i: any) => i.number === n,
    )!;
    Object.assign(item, {
      milestone:
        body.milestone === null
          ? null
          : {
              number: body.milestone,
              title: `Sprint ${body.milestone}`,
              state: "OPEN",
              dueOn: null,
            },
      revision: "2026-10-26T00:00:09Z",
    });
    return r.fulfill({ json: { ok: true, issue: item } });
  });
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  return { ...f, writes };
}
async function openTask(page: Page) {
  await page.locator(`[data-open="${TASK}"]`).click();
  await expect(page.locator("#details")).toBeVisible();
  await expect(page.locator("#milestone-editor")).toBeVisible();
}

test("タスクの Sprint をキーボードだけで付け替え、送るのは付け替え先と前提の milestone だけ", async ({
  page,
}) => {
  const f = await ready(page);
  await openTask(page);
  await expect(select(page)).toHaveValue("1");
  await expect(select(page).locator("option:checked")).toContainText(
    "（いま）",
  );
  // 今の Sprint のままでは押せない。
  await expect(move(page)).toBeDisabled();
  await select(page).focus();
  await select(page).selectOption("2");
  await expect(move(page)).toBeEnabled();
  await page.keyboard.press("Tab");
  await expect(move(page)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect.poll(() => f.writes.length).toBe(1);
  expect(f.writes[0]).toMatchObject({ milestone: 2, expectedMilestone: 1 });
  for (const key of ["title", "body", "assignees", "status", "close", "parent"])
    expect(f.writes[0]).not.toHaveProperty(key);
  await expect(page.locator("#announcement")).toContainText(
    "Sprint 2 にしました",
  );
  await expect(select(page)).toHaveValue("2");
  await expect(move(page)).toBeDisabled();
});

test("PBI の Sprint を「なし」にでき、閉じた Sprint は選べない", async ({
  page,
}) => {
  const f = await ready(page, undefined, (board) => {
    board.lanes[0].milestone = {
      number: 9,
      title: "Sprint 0",
      state: "CLOSED",
      dueOn: null,
    };
  });
  await page.locator('[data-pbi="p0"]').first().click();
  await expect(page.locator("#details")).toBeVisible();
  await expect(page.locator("#milestone-editor")).toBeVisible();
  // いまの milestone が閉じていれば、見えるが選べない。候補は開いたものと「なし」だけ。
  const closed = select(page).locator('option[value="9"]');
  await expect(closed).toBeDisabled();
  await expect(closed).toContainText("閉じた Sprint");
  await expect(select(page).locator("option:not([disabled])")).toHaveText([
    "Sprint なし",
    "Sprint 1",
    "Sprint 2",
  ]);
  await select(page).selectOption("");
  await move(page).click();
  await expect.poll(() => f.writes.length).toBe(1);
  expect(f.writes[0]).toMatchObject({ milestone: null, expectedMilestone: 9 });
  await expect(page.locator("#announcement")).toContainText(
    "Sprint なし にしました",
  );
});

for (const [name, reply, text] of [
  [
    "競合",
    { status: 409, json: { ok: false, error: "conflict" } },
    "競合しました",
  ],
  [
    "結果不明",
    {
      status: 502,
      json: { ok: false, error: "readback_failed", ambiguous: true },
    },
    "保存結果が不明です",
  ],
] as const)
  test(`${name}は自動再送せず、状態を示して再取得を促す`, async ({ page }) => {
    const f = await ready(page, () => reply);
    await openTask(page);
    await select(page).selectOption("2");
    await move(page).click();
    await expect(page.locator("#detail-error")).toContainText(text);
    await expect(page.locator("#announcement")).toContainText(
      "変更結果を確認してください",
    );
    // 結果を確かめるまで同じ Issue の Sprint を変え直せない。
    await expect(move(page)).toBeDisabled();
    await expect(page.locator("#recover-edit")).toBeVisible();
    await page.waitForTimeout(500);
    expect(f.writes).toHaveLength(1);
  });

test("全画面の閲覧モードでは Sprint の選択を出さない", async ({ page }) => {
  const f = await ready(page);
  await page.evaluate(() => document.documentElement.requestFullscreen());
  await expect
    .poll(() => page.evaluate(() => !!document.fullscreenElement))
    .toBe(true);
  await page.locator(`[data-open="${TASK}"]`).click();
  await expect(page.locator("#details")).toHaveClass(/view-only/);
  await expect(page.locator("#milestone-editor")).toBeHidden();
  expect(f.writes).toHaveLength(0);
});

test("候補を読めないときは理由を示して押させず、描き直しのたびに読み直さない", async ({
  page,
}) => {
  const f = await ready(page);
  let reads = 0;
  await page.route("**/api/milestones", (r) => {
    reads++;
    return r.fulfill({
      status: 502,
      json: { ok: false, error: "github_unavailable" },
    });
  });
  await openTask(page);
  await expect(page.locator("#milestone-note")).toContainText("最新を取得");
  await expect(select(page)).toBeDisabled();
  await expect(move(page)).toBeDisabled();
  await page.waitForTimeout(1000);
  expect(reads).toBe(1);
  expect(f.writes).toHaveLength(0);
});

// 持ち越しの対象: p0（#1）の子タスク 17 件のうち、Done の 4 件と、下で外す 4 件を除いた 9 件。
function carryFixture(board: any) {
  const task = (id: string) => board.tasks.find((t: any) => t.id === id);
  task("t0-0-0").milestone = { ...SPRINT1, number: 2, title: "Sprint 2" };
  task("t0-1-0").milestone = null;
  task("t0-0-1").state = "CLOSED";
  task("t0-2-0").status = "見送り";
}
const CARRIED = [102, 103, 104, 106, 107, 108, 111, 112, 113];
async function openPbi(page: Page) {
  await page.locator('[data-pbi="p0"]').first().click();
  await expect(page.locator("#details")).toBeVisible();
  await expect(page.locator("#milestone-editor")).toBeVisible();
}

test("PBI の Sprint を変えると、同じ Sprint の未完了の子タスクも 1 件ずつ一緒に移す", async ({
  page,
}) => {
  let inflight = 0,
    most = 0;
  const f = await ready(page, undefined, carryFixture);
  // 1 件ずつ送ることを確かめるため、応答を少し遅らせて同時に送られた数を数える。
  await page.route(/\/api\/issues\/\d+$/, async (r) => {
    most = Math.max(most, ++inflight);
    await new Promise((resolve) => setTimeout(resolve, 40));
    inflight--;
    return r.fallback();
  });
  await openPbi(page);
  const carry = page.locator("#milestone-carry");
  await expect(carry).toBeVisible();
  await expect(carry).toContainText("未完了の子タスク 9 件も一緒に移す");
  await expect(page.locator("#milestone-carry-input")).toBeChecked();
  await select(page).selectOption("2");
  await move(page).click();
  // 持ち越しの途中はもう一度変えられない（2 回の持ち越しを混ぜない）。
  await expect(page.locator("#milestone-carry-input")).toBeDisabled();
  await expect(page.locator("#announcement")).toContainText(
    "未完了の子タスク 9 件も移しました",
    { timeout: 15000 },
  );
  const numbers = f.writes.map((w: any) => w.__number);
  expect(numbers).toEqual([1, ...CARRIED]);
  for (const w of f.writes) {
    expect(w).toMatchObject({ milestone: 2, expectedMilestone: 1 });
    for (const key of ["title", "body", "assignees", "status", "close"])
      expect(w).not.toHaveProperty(key);
  }
  expect(most).toBe(1);
  // 移した後は、Sprint 2 にいる子タスク（移した 9 件と元から居た #100）が次の持ち越しの対象になる。
  await expect(select(page)).toHaveValue("2");
  await expect(carry).toContainText("未完了の子タスク 10 件");
});

test("選択を外せば PBI だけ移す", async ({ page }) => {
  const f = await ready(page, undefined, carryFixture);
  await openPbi(page);
  await page.locator("#milestone-carry-input").uncheck();
  await select(page).selectOption("2");
  await move(page).click();
  await expect(page.locator("#announcement")).toContainText(
    "Sprint 2 にしました",
  );
  await page.waitForTimeout(500);
  expect(f.writes.map((w: any) => w.__number)).toEqual([1]);
});

test("子タスクの途中で失敗したら残りを送らず、何件移して何件残ったかを知らせる", async ({
  page,
}) => {
  const f = await ready(
    page,
    (body) =>
      body.__number === CARRIED[2]
        ? { status: 409, json: { ok: false, error: "conflict" } }
        : undefined,
    carryFixture,
  );
  await openPbi(page);
  await select(page).selectOption("2");
  await move(page).click();
  await expect(page.locator("#announcement")).toContainText(
    "9 件のうち 2 件を移しました",
    { timeout: 15000 },
  );
  await expect(page.locator("#announcement")).toContainText(
    "その後の 6 件は送っていません",
  );
  await expect(page.locator("#save-problems")).toContainText(
    `#${CARRIED[2]} 保存を確認`,
  );
  await page.waitForTimeout(800);
  expect(f.writes.map((w: any) => w.__number)).toEqual([
    1,
    ...CARRIED.slice(0, 3),
  ]);
});

// Sprint 違いのタスク（#292）。今後守る契約: 選んでいる Sprint の PBI 行にあり、タスク自身の milestone が
// 空か別の Sprint のときだけ印を付ける（読めない形・PBI に milestone が無い行には付けない）。詳細の初期値は
// PBI の Sprint で、人が押したときだけ送り、揃えると印が消える。印は担当者・見積と重ならない。
test("Sprint 違いのタスクにだけ印が付き、詳細で PBI の Sprint に揃えると消える", async ({
  page,
}) => {
  const f = await ready(page, undefined, (board) => {
    board.scope.selectedMilestone = 1;
    const task = (id: string) => board.tasks.find((t: any) => t.id === id);
    task("t0-1-0").milestone = null; // #105: 空
    task("t0-1-1").milestone = { ...SPRINT1, number: 2, title: "Sprint 2" }; // #106: 別
    task("t0-1-2").milestone = { title: "?" }; // #107: 読めない形
    board.lanes[1].milestone = null; // p1 の子は空でも別でも断定しない
    task("t1-1-0").milestone = null;
  });
  const cue = page.locator(".sprint-mismatch-cue");
  await expect(cue).toHaveCount(2);
  for (const id of ["t0-1-0", "t0-1-1"]) {
    const card = page.locator(`[data-task="${id}"]`);
    await expect(card.locator(".sprint-mismatch-cue")).toHaveText("Sprint違い");
    await expect(card).toHaveAttribute("aria-label", /親 PBI と Sprint が違う/);
    // 4 件のセルでも担当者・見積と重ならない。
    const boxes = await card.evaluate((el) =>
      [".person", ".sprint-mismatch-cue", ".task-estimate"].map((s) => {
        const r = el.querySelector(s)!.getBoundingClientRect();
        return { left: r.left, right: r.right, width: r.width };
      }),
    );
    // 札の文字を省略せずに見せる。
    expect(
      await card
        .locator(".sprint-mismatch-cue")
        .evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    expect(boxes[1].left).toBeGreaterThanOrEqual(boxes[0].right);
    expect(boxes[1].right).toBeLessThanOrEqual(boxes[2].left);
  }
  await openTask(page);
  // 初期値は PBI の Sprint。開いただけでは送らない。
  await expect(select(page)).toHaveValue("1");
  await expect(page.locator("#milestone-note")).toContainText(
    "親 PBI は Sprint 1 です",
  );
  expect(f.writes).toHaveLength(0);
  await move(page).click();
  await expect.poll(() => f.writes.length).toBe(1);
  expect(f.writes[0]).toMatchObject({ milestone: 1, expectedMilestone: null });
  await expect(
    page.locator(`[data-task="${TASK}"] .sprint-mismatch-cue`),
  ).toHaveCount(0);
  await expect(cue).toHaveCount(1);
});
