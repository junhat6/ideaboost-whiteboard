import { test, expect, type Page } from "@playwright/test";
import { setup } from "./fixtures";

// デイリーで話す人を A / Shift+A で送る（#94）。順序の細部は tests/assignee-cycle.test.ts。
// ここでは実 keydown → 絞り込み・ツールバー・通知の配線と、入力中に反応しないことを守る。
async function ready(page: Page) {
  const f = await setup(page);
  const alice = { login: "alice", name: "アリス", avatarUrl: "" };
  const bob = { login: "bob", name: "ボブ", avatarUrl: "" };
  const unused = { login: "unused", name: "作業なし", avatarUrl: "" };
  f.board.assigneeOptions = [...f.board.assigneeOptions, unused, alice, bob];
  f.board.tasks[0].assignees = [alice];
  f.board.tasks[1].assignees = [bob];
  await page.reload();
  await expect(page.locator("#board")).toHaveAttribute("tabindex", "0");
  await expect(page.locator("#assignee-filter-trigger")).toHaveAttribute(
    "aria-keyshortcuts",
    "A Shift+A",
  );
  return f;
}
const filter = (page: Page) => page.locator("#assignee-filter");
const cards = (page: Page) => page.locator("#board [data-task]");

test("A で作業のある人を順に送り、最後の次は全員、Shift+A で戻る", async ({
  page,
}) => {
  const f = await ready(page);
  const reads = f.reads();
  const all = await cards(page).count();
  await page.locator("#board").focus();
  await page.keyboard.press("a");
  await expect(filter(page)).toHaveValue("tester");
  await expect(page.locator("#announcement")).toHaveText(
    "担当者: 検証担当者（1/3人目）",
  );
  await page.keyboard.press("a"); // 作業の無い「作業なし」は飛ばす。
  await expect(filter(page)).toHaveValue("alice");
  await expect(page.locator("#assignee-filter-trigger")).toContainText(
    "アリス",
  );
  await expect(cards(page)).toHaveCount(1);
  await expect(page.locator("#announcement")).toHaveText(
    "担当者: アリス（2/3人目）",
  );
  await page.keyboard.press("a");
  await expect(filter(page)).toHaveValue("bob");
  await page.keyboard.press("a");
  await expect(filter(page)).toHaveValue("");
  await expect(page.locator("#announcement")).toHaveText("担当者: 全員");
  await expect(cards(page)).toHaveCount(all);
  await page.keyboard.press("Shift+A");
  await expect(filter(page)).toHaveValue("bob");
  await page.keyboard.press("Shift+A");
  await expect(filter(page)).toHaveValue("alice");
  expect(f.reads()).toBe(reads);
  expect(f.posts()).toBe(0);
});

test("検索欄の入力中・修飾キー付き・ダイアログ表示中は A で送らない", async ({
  page,
}) => {
  const f = await ready(page);
  await page.locator("#operations").click();
  await page.locator("#search").fill("");
  await page.locator("#search").press("a");
  await expect(page.locator("#search")).toHaveValue("a");
  await expect(filter(page)).toHaveValue("");
  await page.locator("#search").fill("");
  await page.locator("#board").focus();
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Alt+a");
  await expect(filter(page)).toHaveValue("");
  await page.locator("#about").click();
  await expect(page.locator("#about-dialog")).toBeVisible();
  await expect(page.locator("#about-dialog")).toContainText("話す人を送る");
  await page.keyboard.press("a");
  await expect(filter(page)).toHaveValue("");
  expect(f.posts()).toBe(0);
});

test("担当者の居ない作業は「未割り当て」で絞り込め、A では人の後・全員の前に回る（#127）", async ({
  page,
}) => {
  const f = await setup(page);
  const alice = { login: "alice", name: "アリス", avatarUrl: "" };
  f.board.assigneeOptions = [...f.board.assigneeOptions, alice];
  f.board.tasks[0].assignees = [alice];
  f.board.tasks[1].assignees = [];
  f.board.tasks[2].assignees = [];
  await page.reload();
  await expect(page.locator("#board")).toHaveAttribute("tabindex", "0");
  const reads = f.reads();
  await expect(filter(page).locator('option[value=":unassigned"]')).toHaveText(
    "未割り当て",
  );
  await page.locator("#board").focus();
  await page.keyboard.press("a");
  await expect(page.locator("#announcement")).toHaveText(
    "担当者: 検証担当者（1/2人目）",
  );
  await page.keyboard.press("a");
  await expect(filter(page)).toHaveValue("alice");
  await page.keyboard.press("a");
  await expect(filter(page)).toHaveValue(":unassigned");
  await expect(page.locator("#announcement")).toHaveText("担当者: 未割り当て");
  await expect(page.locator("#assignee-filter-trigger")).toContainText(
    "未割り当て",
  );
  await expect(cards(page)).toHaveCount(2);
  await page.keyboard.press("a");
  await expect(filter(page)).toHaveValue("");
  await page.keyboard.press("Shift+A");
  await expect(filter(page)).toHaveValue(":unassigned");
  expect(f.reads()).toBe(reads);
  expect(f.posts()).toBe(0);
});
