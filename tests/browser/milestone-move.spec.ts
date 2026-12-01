import { test, expect, type Page } from "@playwright/test";
import { setup } from "./fixtures";

// 詳細画面からの Sprint（milestone）の付け替え（#186）。今後守る契約:
// - PBI・タスクの詳細から、開いた milestone か「なし」をキーボードだけで選んで保存できる
// - 送るのは付け替え先と開いたときの milestone だけ（本文・タイトル・Status を便乗させない）
// - 閉じた milestone は選べない
// - 競合・結果不明は自動再送せず、状態を示して再取得を促す
// - 全画面の閲覧モードでは出さない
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
    writes.push(body);
    const custom = response?.(body);
    if (custom) return r.fulfill(custom);
    const n = Number(new URL(r.request().url()).pathname.split("/").pop());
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
