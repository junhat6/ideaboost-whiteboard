import { test, expect } from "@playwright/test";
import { setup } from "./fixtures";

// 滞留（2026-12-07）。Doing・Wait の付箋は、GitHub の Project の Status 値の更新時刻（statusSince）から
// 土日（JST）を除いて 24 時間で「1d」、48 時間以上で枠を強い色にする。人の入力は使わない。
// 列の上限（WIP の目安）は出さない（2026-12-09 のオーナー承認の見本）。
test("滞留の日数バッジと強い枠を GitHub の時刻だけから出し、列の上限は出さない", async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date("2026-12-09T12:00:00+09:00"));
  const f = await setup(page);
  const tasks = f.board.tasks as any[];
  const byId = (id: string) => tasks.find((t) => t.id === id);
  byId("t0-1-0").statusSince = "2026-12-08T10:00:00+09:00"; // Doing 26h
  byId("t0-2-0").statusSince = "2026-12-07T08:00:00+09:00"; // Wait 52h
  byId("t0-0-0").statusSince = "2026-11-01T00:00:00+09:00"; // ToDo は出さない
  byId("t0-3-0").statusSince = "2026-11-01T00:00:00+09:00"; // Done は出さない
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  const card = (id: string) => page.locator(`[data-task="${id}"]`);
  await expect(card("t0-1-0").locator(".stale-age")).toHaveText("1d");
  await expect(card("t0-1-0")).not.toHaveClass(/is-stale/);
  await expect(card("t0-2-0").locator(".stale-age")).toHaveText("2d");
  await expect(card("t0-2-0")).toHaveClass(/is-stale/);
  await expect(card("t0-2-0").locator(".stale-age")).toHaveAttribute(
    "aria-label",
    /レビュー中 のまま 2 日/,
  );
  for (const id of ["t0-0-0", "t0-3-0", "t0-1-1"])
    await expect(card(id).locator(".stale-age")).toHaveCount(0);
  // 土日は数えない: 金 18:00 → 月 12:00 は 6h + 12h。
  expect(
    await page.evaluate(() =>
      (window as any).weekdayHoursSince(
        "2026-12-04T18:00:00+09:00",
        Date.parse("2026-12-07T12:00:00+09:00"),
      ),
    ),
  ).toBeCloseTo(18, 5);
  await expect(page.locator(".board-head")).not.toContainText("目安");
  expect(f.posts()).toBe(0);
});
