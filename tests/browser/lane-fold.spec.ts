import { test, expect } from "@playwright/test";
import { setup } from "./fixtures";

// 終わった PBI の行（2026-12-07）。PBI 自身も子もすべて完了した行は 1 本のバーにたたみ、
// 空いた高さを動いている行へ渡す。開く・たたむは画面の表示だけで GitHub へ書き込まない。
// 子だけ終わった行は「子タスク完了」（#311）を見せるためたたまない。検索中は探す付箋を隠さない。
test("完了した PBI の行は 1 本のバーにたたまれ、開く・たたむ・検索中は展開", async ({
  page,
}) => {
  const f = await setup(page);
  const tasks = f.board.tasks as any[];
  for (const id of ["p0", "p1"])
    for (const t of tasks) if (t.lane === id) t.status = "完了";
  (f.board.lanes[0] as any).status = "完了";
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  const row = (id: string) =>
    page.locator(`#board .board-row:has([data-pbi-row="${id}"])`);
  await expect(row("p0")).toHaveClass(/is-folded/);
  // 子だけ終わった PBI（p1）はたたまない。
  await expect(row("p1")).not.toHaveClass(/is-folded/);
  await expect(row("p0").locator("[data-task]")).toHaveCount(0);
  const bar = row("p0").locator("[data-unfold-lane]");
  await expect(bar).toHaveAttribute("aria-expanded", "false");
  const folded = await row("p0").evaluate(
    (n) => n.getBoundingClientRect().height,
  );
  const open = await row("p2").evaluate(
    (n) => n.getBoundingClientRect().height,
  );
  expect(folded).toBeLessThanOrEqual(41);
  expect(open).toBeGreaterThan(folded * 3);
  // キーボードで開き、同じ行の「たたむ」へ移る。
  await bar.focus();
  await page.keyboard.press("Enter");
  await expect(row("p0")).not.toHaveClass(/is-folded/);
  await expect(row("p0").locator("[data-task]").first()).toBeVisible();
  await expect(row("p0").locator("[data-fold-lane]")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(row("p0")).toHaveClass(/is-folded/);
  // 検索中はたたまない。
  await page.locator("#operations").click();
  await page.locator("#search").fill("共有");
  await expect(row("p0")).not.toHaveClass(/is-folded/);
  expect(f.posts()).toBe(0);
});
