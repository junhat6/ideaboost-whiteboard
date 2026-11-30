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
