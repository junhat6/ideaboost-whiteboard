import { test, expect, type Page } from "@playwright/test";
import { setup } from "./fixtures";

// 全画面で発表する PBI の 1 行を大きくし、↓↑ で送る（#101）。今後守る契約:
// 発表は全画面（閲覧モード）の間だけ S で切り替わり、↓↑ で次・前の PBI へ送り、端では止まる。
// 発表をやめる・全画面を抜けると元の行（6 行・4 枚/セル）に戻る。入力中・ダイアログ表示中・修飾キー付きでは
// 反応せず、GitHub へは書かず読み取りも増やさない。
const rows = (page: Page) => page.locator("#board .board-row:not(.board-head)");
const presented = (page: Page) =>
  page.locator("#board .board-row.is-presented [data-pbi-row]");
const full = (page: Page, on: boolean) =>
  expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(on);

async function enterFullscreen(page: Page) {
  await page.evaluate(() => document.documentElement.requestFullscreen());
  await full(page, true);
  await page.locator("#board").focus();
}

test("全画面の S で 1 行を大きくし、↓↑ で送り、端で止まり、抜けると元に戻る", async ({
  page,
}) => {
  const f = await setup(page);
  await expect(page.locator("#board [data-task]").first()).toBeVisible();
  const reads = f.reads();
  const total = await rows(page).count();
  expect(total).toBe(6);
  // 全画面でないときは S に反応せず、切替も出さない。
  await expect(page.locator("#present")).toBeHidden();
  await page.locator("#board").focus();
  await page.keyboard.press("s");
  await expect(page.locator("#board")).not.toHaveClass(/presenting/);

  await enterFullscreen(page);
  await expect(page.locator("#present")).toHaveAttribute(
    "aria-keyshortcuts",
    "S",
  );
  await page.keyboard.press("s");
  await expect(page.locator("#board")).toHaveClass(/presenting/);
  await expect(page.locator("#present")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(presented(page)).toHaveAttribute("data-pbi-row", "p0");
  await expect(page.locator("#announcement")).toContainText("発表: #1");
  await expect(page.locator("#announcement")).toContainText("（1/6）");
  // 発表している行が大きく、ほかの行は題だけの帯になる。
  const big = await page
    .locator("#board .board-row.is-presented")
    .boundingBox();
  const strip = await page
    .locator("#board .board-row.is-collapsed")
    .first()
    .boundingBox();
  expect(big!.height).toBeGreaterThan(strip!.height * 4);
  await expect(
    page.locator("#board .board-row.is-collapsed [data-task]").first(),
  ).toBeHidden();
  await expect(
    page.locator("#board .board-row.is-collapsed .pbi-title").first(),
  ).toBeVisible();
  await expect(
    page.locator("#board .board-row.is-presented [data-task]").first(),
  ).toBeVisible();
  // 発表中の行でも 1 セル 4 枚のまま。
  await expect(
    page.locator(
      '#board .board-row.is-presented [data-status="Doing"] [data-task]',
    ),
  ).toHaveCount(4);

  await page.keyboard.press("ArrowUp"); // 先頭の前は回り込まない。
  await expect(presented(page)).toHaveAttribute("data-pbi-row", "p0");
  await expect(page.locator("#announcement")).toHaveText(
    "発表: 最初の PBI です",
  );
  await page.keyboard.press("ArrowDown");
  await expect(presented(page)).toHaveAttribute("data-pbi-row", "p1");
  await expect(page.locator("#announcement")).toContainText("（2/6）");
  // 修飾キー付きでは送らない。
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("Control+ArrowDown");
  await expect(presented(page)).toHaveAttribute("data-pbi-row", "p1");
  for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowDown");
  await expect(presented(page)).toHaveAttribute("data-pbi-row", "p5");
  await page.keyboard.press("ArrowDown"); // 最後の次は先頭へ戻らず止まる。
  await expect(presented(page)).toHaveAttribute("data-pbi-row", "p5");
  await expect(page.locator("#announcement")).toHaveText(
    "発表: 最後の PBI です",
  );

  // 詳細（ダイアログ）を開いている間は ↓ も S も効かない。
  await page.locator("#board .board-row.is-presented .pbi-title").click();
  await expect(page.locator("#details")).toBeVisible();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("s");
  await page.keyboard.press("Escape");
  await expect(page.locator("#details")).toBeHidden();
  await expect(presented(page)).toHaveAttribute("data-pbi-row", "p5");

  // もう一度 S でやめると、元の 6 行に戻る。
  await page.locator("#board").focus();
  await page.keyboard.press("s");
  await expect(page.locator("#board")).not.toHaveClass(/presenting/);
  await expect(page.locator("#board .board-row.is-collapsed")).toHaveCount(0);
  await expect(rows(page)).toHaveCount(6);
  await expect(page.locator("#present")).toHaveAttribute(
    "aria-pressed",
    "false",
  );

  // 発表中に全画面を抜けても元の見え方に戻り、切替は隠れる。
  await page.keyboard.press("s");
  await page.keyboard.press("ArrowDown");
  await expect(presented(page)).toHaveAttribute("data-pbi-row", "p1");
  await page.evaluate(() => document.exitFullscreen());
  await full(page, false);
  await expect(page.locator("#board")).not.toHaveClass(/presenting/);
  await expect(page.locator("#present")).toBeHidden();
  const heights = await rows(page).evaluateAll((els) =>
    els.map((el) => Math.round(el.getBoundingClientRect().height)),
  );
  expect(Math.max(...heights) - Math.min(...heights)).toBeLessThanOrEqual(1);
  // ↓ は全画面の外では発表に使わない。
  await page.locator("#board").focus();
  await page.keyboard.press("ArrowDown");
  await expect(page.locator("#board .board-row.is-presented")).toHaveCount(0);

  expect(f.posts()).toBe(0);
  expect(f.reads()).toBe(reads);
});

test("入力中・IME 変換中は S で発表を切り替えない", async ({ page }) => {
  const f = await setup(page);
  await expect(page.locator("#board [data-task]").first()).toBeVisible();
  await enterFullscreen(page);
  await page.locator("#operations").click();
  const search = page.locator("#search");
  await search.focus();
  await page.keyboard.press("s");
  await expect(search).toHaveValue("s");
  await search.dispatchEvent("keydown", { key: "s", isComposing: true });
  await expect(page.locator("#board")).not.toHaveClass(/presenting/);
  // 切替ボタンでも同じように入る。
  await page.locator("#present").click();
  await expect(page.locator("#board")).toHaveClass(/presenting/);
  expect(f.posts()).toBe(0);
});

// #197: スプリントレビューのデモで、発表中の PBI の体験と受け入れ条件を詳細を開かずに映す。
// 今後守る契約: 発表中の 1 行だけ両方の節を小見出し付きで並べ、チェックは ✓ / □（読み上げは済み/未）。
// 送ると送った先の PBI に替わり、発表していない行・発表をやめた後の欄は原文の最初の節のまま。
test("発表中の行の Demo goal に体験と受け入れ条件を ✓ / □ で並べ、通常の欄は原文のまま", async ({
  page,
}) => {
  const f = await setup(page);
  f.board.lanes[0].body =
    "## ユーザーに提供する体験\n一覧で絞り込める\n\n## 受け入れ条件\n- [x] 担当者で絞れる\n  - [ ] 番号で探せる\n\n## 詳細\n- [ ] 節の外は出さない";
  f.board.lanes[1].body = "## 受け入れ条件\n- [x] 見積が出る";
  await page.locator("#operations").click();
  await page.locator("#refresh").click();
  const goals = page.locator(
    ".board-row:not(.board-head) .goal-cell .goal-text",
  );
  await expect(goals.first()).toHaveText("一覧で絞り込める");
  const reads = f.reads();

  await enterFullscreen(page);
  await page.keyboard.press("s");
  const shown = page.locator(
    "#board .board-row.is-presented .goal-text.goal-presented",
  );
  await expect(shown.locator(".goal-heading")).toHaveText([
    "ユーザーに提供する体験",
    "受け入れ条件",
  ]);
  const checks = shown.locator(".goal-check");
  await expect(checks).toHaveCount(2);
  await expect(checks.nth(0)).toHaveAttribute("data-check", "done");
  await expect(checks.nth(0)).toHaveText("✓済み: 担当者で絞れる");
  await expect(checks.nth(1)).toHaveAttribute("data-check", "open");
  await expect(checks.nth(1)).toContainText("□未: 番号で探せる");
  await expect(shown).not.toContainText("節の外は出さない");
  await expect(shown).not.toContainText("[x]");
  // 済み数の 1 行（#191）はそのまま上に残る。
  await expect(
    page.locator("#board .board-row.is-presented .goal-checks"),
  ).toContainText("1/2");
  // 発表していない帯の欄は隠れたまま、文字も原文のまま。
  await expect(page.locator("#board .goal-presented")).toHaveCount(1);
  // 大きな文字でも欄からはみ出さない。
  const inside = await shown.evaluate((el) => {
    const cell = el.parentElement!.getBoundingClientRect();
    return el.getBoundingClientRect().bottom <= cell.bottom + 1;
  });
  expect(inside).toBe(true);

  // 送ると送った先の PBI に替わる（受け入れ条件だけなら小見出しを足さない）。
  await page.keyboard.press("ArrowDown");
  await expect(shown.locator(".goal-heading")).toHaveCount(0);
  await expect(shown.locator(".goal-check")).toHaveText(["✓済み: 見積が出る"]);
  await expect(page.locator("#board .goal-presented")).toHaveCount(1);

  // 押すと従来どおり詳細が開く。
  await shown.click();
  await expect(page.locator("#details")).toBeVisible();
  await page.keyboard.press("Escape");

  // やめると原文の最初の節に戻る。
  await page.locator("#board").focus();
  await page.keyboard.press("s");
  await expect(page.locator("#board .goal-presented")).toHaveCount(0);
  await expect(goals.first()).toHaveText("一覧で絞り込める");
  expect(f.posts()).toBe(0);
  expect(f.reads()).toBe(reads);
});
