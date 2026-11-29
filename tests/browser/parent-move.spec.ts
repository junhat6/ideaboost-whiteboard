import { test, expect, type Page } from "@playwright/test";
import { setup } from "./fixtures";

// タスクの親 PBI の付け替え（#65）。今後守る契約:
// - タスクの詳細から、表示中の PBI を選んでキーボードだけで付け替えられる
// - 送るのは付け替え先と移す前の親だけ（本文・タイトル・Status を便乗させない）
// - 競合・部分保存（古い親から外れて新しい親に付かない）は自動再送せず、状態を示して再取得を促す
// - 直接の親が表示中の PBI でない（サブタスクの下など）ときは付け替えさせない
const TASK = "t0-1-0"; // #105、PBI #1 の行の「作業中」
const select = (page: Page) => page.locator("#parent-select");
const move = (page: Page) => page.locator("#parent-move");

async function ready(
  page: Page,
  response?: (body: any) => any,
  prepare?: (board: any) => void,
) {
  const f = await setup(page);
  for (const task of f.board.tasks)
    Object.assign(task, { parentId: task.lane });
  // 付け替え先の行に空きを作り、移した付箋が同じページに見えるようにする。
  f.board.tasks = f.board.tasks.filter((t) => t.id !== "t1-1-3");
  prepare?.(f.board);
  const writes: any[] = [];
  await page.route(/\/api\/issues\/\d+$/, (r) => {
    const body = r.request().postDataJSON();
    writes.push(body);
    const custom = response?.(body);
    if (custom) return r.fulfill(custom);
    const task = f.board.tasks.find((t) => t.id === TASK)!;
    const lane = f.board.lanes.find((l) => l.number === body.parent)!;
    Object.assign(task, {
      parentId: lane.id,
      lane: lane.id,
      revision: "2026-10-26T00:00:09Z",
    });
    return r.fulfill({
      json: { ok: true, issue: { ...task, parentNumber: lane.number } },
    });
  });
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await page.locator(`[data-open="${TASK}"]`).click();
  await expect(page.locator("#details")).toBeVisible();
  await expect(page.locator("#parent-editor")).toBeVisible();
  return { ...f, writes };
}

test("タスクの親 PBI をキーボードだけで付け替え、送るのは付け替え先と前提の親だけ", async ({
  page,
}) => {
  const f = await ready(page);
  await expect(select(page)).toHaveValue("1");
  await expect(select(page).locator("option:checked")).toContainText(
    "いまの親",
  );
  // 今の親のままでは押せない。
  await expect(move(page)).toBeDisabled();
  await select(page).focus();
  await select(page).selectOption("2");
  await expect(move(page)).toBeEnabled();
  await page.keyboard.press("Tab");
  await expect(move(page)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect.poll(() => f.writes.length).toBe(1);
  expect(f.writes[0]).toMatchObject({ parent: 2, expectedParent: 1 });
  for (const key of ["title", "body", "assignees", "status", "close"])
    expect(f.writes[0]).not.toHaveProperty(key);
  await expect(page.locator("#announcement")).toContainText("#2 にしました");
  await expect(select(page)).toHaveValue("2");
  await expect(move(page)).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(page.locator("#details")).not.toBeVisible();
  await expect(
    page.locator(`.task-cell[data-lane="p1"] [data-task="${TASK}"]`),
  ).toHaveCount(1);
  await expect(
    page.locator(`.task-cell[data-lane="p0"] [data-task="${TASK}"]`),
  ).toHaveCount(0);
});

for (const [name, reply, text] of [
  [
    "競合",
    { status: 409, json: { ok: false, error: "conflict" } },
    "競合しました",
  ],
  [
    "部分保存（親なしで残った）",
    {
      status: 502,
      json: {
        ok: false,
        error: "parent_detached",
        partial: true,
        ambiguous: false,
      },
    },
    "新しい PBI に付いていません",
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
    await select(page).selectOption("3");
    await move(page).click();
    await expect(page.locator("#detail-error")).toContainText(text);
    await expect(page.locator("#announcement")).toContainText(
      "付け替え結果を確認してください",
    );
    // 結果を確かめるまで同じタスクを付け替え直せない。ボード外にも確認の導線を残す。
    await expect(move(page)).toBeDisabled();
    await expect(page.locator("#recover-edit")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(
      page.locator("#save-problems").getByRole("button", { name: /#105/ }),
    ).toBeVisible();
    await page.waitForTimeout(500);
    expect(f.writes).toHaveLength(1);
  });

test("直接の親が表示中の PBI でないタスクは付け替えられない", async ({
  page,
}) => {
  const f = await ready(page, undefined, (board) => {
    board.tasks.find((t: any) => t.id === TASK).parentId = "subtask-parent";
  });
  await expect(select(page)).toBeDisabled();
  await expect(move(page)).toBeDisabled();
  await expect(page.locator("#parent-note")).toContainText(
    "表示中の PBI ではない",
  );
  expect(f.writes).toHaveLength(0);
});

test("PBI の詳細には親の付け替えを出さない", async ({ page }) => {
  await setup(page);
  await page.locator('[data-pbi="p0"]').first().click();
  await expect(page.locator("#details")).toBeVisible();
  await expect(page.locator("#parent-editor")).toBeHidden();
});
