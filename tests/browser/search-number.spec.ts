import { test, expect } from "@playwright/test";
import { setup } from "./fixtures";

// 検索の Issue 番号と / キー（#178）。デイリーやリファインメントで番号で話が出たとき、
// その Issue だけをボードに残せること・入力中の / を奪わないことを守る。
const cards = (page: import("@playwright/test").Page) =>
  page.locator("#board [data-task]");

test("#番号でそのタスクだけ、PBI の番号でその PBI の作業に絞り、部分一致はしない", async ({
  page,
}) => {
  const f = await setup(page);
  const reads = f.reads();
  const search = page.locator("#search");
  await search.fill("#120");
  await expect(cards(page)).toHaveCount(1);
  await expect(cards(page).first()).toHaveAttribute("data-task", "t1-0-0");
  // 「12」は #120 などに部分一致させない。番号に当たらなければ文字一致へ戻る。
  await search.fill("12");
  await expect(page.locator("#empty")).toBeVisible();
  // PBI #2（p1）の番号では、その PBI の作業だけが残る。
  await search.fill("2");
  await expect(page.locator('#board [data-task^="t1-"]').first()).toBeVisible();
  await expect(
    page.locator('#board [data-task]:not([data-task^="t1-"])'),
  ).toHaveCount(0);
  // 文字の検索は従来どおり。
  await search.fill("チームへ共有できる 1");
  await expect(cards(page).first()).toBeVisible();
  expect(f.reads()).toBe(reads);
});

test("/ で検索欄へ移って語を選び、入力中の / はそのまま入る", async ({
  page,
}) => {
  await setup(page);
  const search = page.locator("#search");
  await expect(search).toHaveAttribute("aria-keyshortcuts", "/");
  await search.fill("#120");
  await page.locator("#board").focus();
  await page.keyboard.press("/");
  await expect(search).toBeFocused();
  await expect(page.locator("#chrome")).toHaveClass(/controls-open/);
  await page.keyboard.type("#101");
  await expect(search).toHaveValue("#101");
  await page.keyboard.press("/");
  await expect(search).toHaveValue("#101/");
});
