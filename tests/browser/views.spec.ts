import { test, expect } from "@playwright/test";
import { setup } from "./fixtures";

// 上のタブで問いごとに画面を分ける（2026-12-09、オーナー承認の見本）。守る契約:
// - 開いて最初に出るのは「今」。「ながれ」は今までの板で、URL の #flow で直接開ける。タブは ←→ で送れる（今・予定・PBI・ながれの順）。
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
  await expect(tab("予定")).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ArrowRight");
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

// - PBI はジャンルでまとめ、主題の 1 行を押す（Enter でも）と Task が開く。
// - 予定は記録の節目・帯（bot が書く plan）を段（スプリント・ジャンル）に出し、ジャンルの絞り込みで段も絞る。
test("PBI は行を押すと Task が開き、予定は記録の節目と帯を段ごとに出す", async ({
  page,
}) => {
  const f = await setup(page);
  const lanes = f.board.lanes as { genre?: string }[];
  lanes.forEach((l, i) => (l.genre = i < 2 ? "ハッカソン" : "アプリ"));
  const today = new Date(Date.now() + 9 * 3600_000);
  const day = (n: number) =>
    new Date(today.getTime() + n * 86400_000).toISOString().slice(0, 10);
  (f.board as Record<string, unknown>).plan = [
    {
      ref: "hk-final",
      kind: "milestone",
      lane: "ハッカソン",
      title: "最終発表",
      start: day(20),
      end: null,
    },
    {
      ref: "hk-dev",
      kind: "band",
      lane: "ハッカソン",
      title: "開発",
      start: day(10),
      end: day(16),
    },
  ];
  await page.goto("/");
  await page.getByRole("tab", { name: "PBI" }).click();
  const groups = page.locator("#view-screen .vw-grp");
  await expect(groups).toHaveCount(2);
  await expect(groups.first()).toContainText("ハッカソン");
  const row = page.locator("#view-screen [data-pbi]").first();
  await expect(row).toHaveAttribute("aria-expanded", "false");
  await row.click();
  await expect(row).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("#view-screen .vw-tasks")).toHaveCount(1);
  await expect(
    page.locator("#view-screen .vw-tasks > div").first(),
  ).toBeVisible();
  await expect(row).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(row).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator("#view-screen .vw-tasks")).toHaveCount(0);

  await page.getByRole("tab", { name: "予定" }).click();
  await expect(page).toHaveURL(/#plan$/);
  const gantt = page.locator("#view-screen .vw-gantt");
  await expect(gantt.locator(".vw-gm")).toContainText(["最終発表"]);
  await expect(gantt.locator(".vw-gb", { hasText: "開発" })).toBeVisible();
  await page.getByRole("button", { name: "アプリ" }).click();
  await expect(gantt.locator(".vw-gl-name")).toHaveText([
    "スプリント",
    "アプリ",
  ]);
  await expect(gantt.locator(".vw-gm")).toHaveCount(0);
  expect(f.posts()).toBe(0);
});
