import { test, expect } from "@playwright/test";
import { setup } from "./fixtures";

// 滞留（2026-12-07）。Doing・Wait の付箋は、GitHub の Project の Status 値の更新時刻（statusSince）から
// 土日（JST）を除いて 24 時間で「1d」、48 時間以上で枠を強い色にする。人の入力は使わない。
// Doing の見出しは「担当者数 × 2」を目安に、超えたら見出しだけを警告の色にする（誰が多いかは出さない）。
test("滞留の日数バッジと強い枠、Doing の目安を GitHub の時刻だけから出す", async ({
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
  // 担当者 1 人 × 2 件を超える Doing は見出しだけ警告。
  const doing = page.locator(".board-head .cell.wip-over");
  await expect(doing).toHaveCount(1);
  await expect(doing.locator(".wip-limit")).toHaveText("/ 目安 2");
  expect(f.posts()).toBe(0);
});
