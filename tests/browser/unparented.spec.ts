import { test, expect, type Page } from "@playwright/test";
import { setup } from "./fixtures";

// 親 PBI の無いタスク（#238）。今後守る契約:
// - サーバーが別枠で返した「Sprint にあるのに親 PBI の無いタスク」を件数のボタンで知らせ、
//   キーボードだけで一覧 → 詳細 → 既存の親 PBI 付け替えまで進め、付けたら PBI の行へ移り一覧から消える
// - 送るのは付け替え先と前提の親（なし = null）だけ
// - 読みきれなかったときは 0 件と言わず「確認できません」、0 件なら何も出さない、全画面は件数の文字だけ
const ORPHAN = "orphan-1";
const button = (page: Page) => page.locator("#unparented-open");
const note = (page: Page) => page.locator("#unparented-note");

function orphan(base: any) {
  return {
    ...base,
    id: ORPHAN,
    nodeId: ORPHAN,
    number: 900,
    url: "https://github.com/engineer-first/idea-boost/issues/900",
    title: "親を付け忘れた作業",
    status: "作業中",
    lane: null,
    parentId: null,
    projectItemId: "item-900",
  };
}

test("親 PBI の無いタスクをキーボードだけで一覧から開き、表示中の PBI へ付けると行へ移る", async ({
  page,
}) => {
  const f = await setup(page);
  // 付け替え先の行に空きを作り、移した付箋が同じページに見えるようにする。
  f.board.tasks = f.board.tasks.filter((t: any) => t.id !== "t1-1-3");
  const task = orphan(f.board.tasks[0]);
  (f.board as any).unparented = { complete: true, tasks: [task] };
  const writes: any[] = [];
  await page.route(/\/api\/issues\/\d+$/, (r) => {
    const body = r.request().postDataJSON();
    writes.push(body);
    const lane = f.board.lanes.find((l: any) => l.number === body.parent)!;
    const saved = {
      ...task,
      parentId: lane.id,
      lane: lane.id,
      revision: "2026-10-26T00:00:09Z",
    };
    // 正本も付いた後の形にする（次の読み直しで別枠から行へ移る）。
    f.board.tasks.push(saved);
    (f.board as any).unparented = { complete: true, tasks: [] };
    return r.fulfill({
      json: { ok: true, issue: { ...saved, parentNumber: lane.number } },
    });
  });
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  // ボードには出ていない。
  await expect(page.locator(`[data-task="${ORPHAN}"]`)).toHaveCount(0);
  await expect(button(page)).toHaveText("親 PBI の無いタスク 1 件");
  await expect(note(page)).toBeHidden();

  await button(page).focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#unparented-dialog")).toBeVisible();
  const row = page.locator(`[data-unparented-task="${ORPHAN}"]`);
  await expect(row).toBeFocused();
  await expect(row).toContainText("#900 親を付け忘れた作業");
  await expect(row).toContainText("作業中");
  await page.keyboard.press("Enter");
  await expect(page.locator("#unparented-dialog")).not.toBeVisible();
  await expect(page.locator("#details")).toBeVisible();
  await expect(page.locator("#parent-editor")).toBeVisible();
  await expect(page.locator("#parent-select option:checked")).toContainText(
    "親 PBI なし",
  );
  await page.locator("#parent-select").focus();
  await page.locator("#parent-select").selectOption("2");
  await page.keyboard.press("Tab");
  await expect(page.locator("#parent-move")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0]).toMatchObject({ parent: 2, expectedParent: null });
  for (const key of ["title", "body", "assignees", "status", "close"])
    expect(writes[0]).not.toHaveProperty(key);
  await expect(page.locator("#announcement")).toContainText("#2 にしました");
  await page.keyboard.press("Escape");
  await expect(page.locator("#details")).not.toBeVisible();
  await expect(
    page.locator(`.task-cell[data-lane="p1"] [data-task="${ORPHAN}"]`),
  ).toHaveCount(1);
  await expect(button(page)).toBeHidden();
  // 読み直しても行にあり、一覧の入口は出ない。
  await page.reload();
  await expect(
    page.locator(`.task-cell[data-lane="p1"] [data-task="${ORPHAN}"]`),
  ).toHaveCount(1);
  await expect(button(page)).toBeHidden();
  await expect(note(page)).toBeHidden();
  expect(writes).toHaveLength(1);
});

test("読みきれないときは 0 件と言わず、0 件なら出さず、全画面では件数の文字だけ", async ({
  page,
}) => {
  const f = await setup(page);
  (f.board as any).unparented = { complete: false, tasks: [] };
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await expect(note(page)).toHaveText("親 PBI の無いタスク: 確認できません");
  await expect(button(page)).toBeHidden();

  (f.board as any).unparented = { complete: true, tasks: [] };
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await expect(note(page)).toBeHidden();
  await expect(button(page)).toBeHidden();

  (f.board as any).unparented = {
    complete: true,
    tasks: [orphan(f.board.tasks[0])],
  };
  await page.reload();
  await expect(button(page)).toHaveText("親 PBI の無いタスク 1 件");
  await page.evaluate(() => document.documentElement.requestFullscreen());
  await expect
    .poll(() => page.evaluate(() => !!document.fullscreenElement))
    .toBe(true);
  await expect(button(page)).toBeHidden();
  await expect(note(page)).toHaveText("親 PBI の無いタスク 1 件");
  await page.evaluate(() => document.exitFullscreen());
  await expect(button(page)).toBeVisible();
});
