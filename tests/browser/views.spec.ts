import { test, expect } from "@playwright/test";
import { setup } from "./fixtures";

// 上のタブで問いごとに画面を分ける（2026-12-09、オーナー承認の見本）。守る契約:
// - 開いて最初に出るのは「今」。「ながれ」は今までの板で、URL の #flow で直接開ける。タブは ←→ で送れる。
// - ジャンルの絞り込みは板の行にも効き、画面を替えても続く。人の絞り込みは板の担当者の絞り込みと同じ値。
// - 「今」の間は、板のキー操作（S など）を隠れた板へ渡さない。
// - 「ながれ」では板の寸法を変えないよう上の帯を出さず、タブとジャンルは「操作」のパネルに出す。
test("開くと「今」、タブとジャンル・人の絞り込みが画面をまたいで続く", async ({
  page,
}) => {
  const f = await setup(page);
  const lanes = f.board.lanes as { genre?: string }[];
  lanes.forEach((l, i) => (l.genre = i < 3 ? "アプリ" : "発信"));
  await page.goto("/");
  const tab = (name: string) => page.getByRole("tab", { name });
  await expect(tab("今")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#view-screen")).toBeVisible();
  await expect(page.locator("#view-screen")).toContainText("終わった PBI");
  await expect(page.locator("main")).toBeHidden();
  await page.keyboard.press("s");
  await expect(page.locator("#present")).toHaveAttribute(
    "aria-pressed",
    "false",
  );

  await tab("今").focus();
  await page.keyboard.press("ArrowRight");
  await expect(tab("ながれ")).toHaveAttribute("aria-selected", "true");
  await expect(tab("ながれ")).toBeFocused();
  await expect(page).toHaveURL(/#flow$/);
  await expect(page.locator("#view-screen")).toBeHidden();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  expect(
    await page
      .locator("#board-scroll")
      .evaluate((el) => el.getBoundingClientRect().top),
  ).toBe(8);
  await expect(page.locator("#view-bar")).toBeHidden();
  await page.locator("#operations").click();
  await expect(page.locator("#chrome #view-tabs")).toBeInViewport();

  const app = page.getByRole("button", { name: "アプリ" });
  await app.click();
  await expect(app).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".pbi-title")).toHaveCount(3);
  await tab("今").click();
  await expect(page.getByRole("button", { name: "アプリ" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  const areas = page.locator("#view-screen .vw-area");
  await expect(areas).toHaveCount(1);
  await expect(areas.first()).toContainText("アプリ");

  await page.getByRole("button", { name: "検証担当者" }).click();
  await expect(page.locator("#assignee-filter")).toHaveValue("tester");
  await tab("ながれ").click();
  await expect(page.locator(".pbi-title")).toHaveCount(3);
  await expect(page.locator("#assignee-filter")).toHaveValue("tester");
  expect(f.posts()).toBe(0);
});
