import { test, expect } from "@playwright/test";
import { setup } from "./fixtures";

const sprint = (n: number, velocity: number, unpointed = 0) => ({
  number: n,
  title: `Sprint ${n}`,
  startAt: "2026-10-13T15:00:00.000Z",
  endAt: "2026-10-20T15:00:00.000Z",
  velocity,
  pbis: 3,
  unpointed,
});

// ボードの平均に収まる線（#219）: デイリーや全画面で picker を開かずに、表示中の PBI を上から
// 足して平均（出せなければ前回）に収まる最後の行の下に点線と札を出す。GitHub へは書かない。
test("board draws the average-velocity cut under the last PBI row that fits, also in fullscreen", async ({
  page,
}) => {
  const f = await setup(page);
  (f.board as any).storyPoints = {
    values: { 1: 3, 2: 5, 3: 2, 4: 1, 5: 8, 6: 2 },
  };
  f.velocity.json = {
    ok: true,
    sprints: [sprint(9, 12), sprint(8, 13), sprint(7, 15)],
    checkedAt: "2026-10-26T00:00:00Z",
  };
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  const before = f.posts();
  // 3 + 5 + 2 + 1 = 11 ≤ 13.3、次の 8 で超える → 4 行目（p3）の下。
  const line = page.locator("#board .board-row.velocity-cut");
  await expect(line).toHaveCount(1);
  await expect(line.locator('[data-pbi-row="p3"]')).toHaveCount(1);
  await expect(line).toHaveAttribute(
    "data-cut-label",
    "直近 3 Sprint の平均 13.3 SP はここまで（計 11 SP）",
  );
  // 線は文字でも読み上げられる。
  await expect(line.locator(".velocity-cut-text")).toHaveText(
    "。直近 3 Sprint の平均 13.3 SP はここまで（計 11 SP）",
  );
  // 札は次の行のカードの操作を妨げない（pointer-events: none）。
  expect(
    await line.evaluate((el) => getComputedStyle(el, "::after").pointerEvents),
  ).toBe("none");

  await page.evaluate(() => document.documentElement.requestFullscreen());
  await expect
    .poll(() => page.evaluate(() => !!document.fullscreenElement))
    .toBe(true);
  await expect(line).toHaveCount(1);
  await expect(line.locator('[data-pbi-row="p3"]')).toHaveCount(1);
  await page.evaluate(() => document.exitFullscreen());
  expect(f.posts()).toBe(before);
});

// 断定できないときは線を出さない: 途中の SP 未設定、全部が収まる、平均も前回も断定できない。
// 平均が SP 未設定の Sprint を含むときは前回のベロシティを目安にする。
test("board never draws the cut when it cannot be asserted and falls back to the previous velocity", async ({
  page,
}) => {
  const f = await setup(page);
  const line = page.locator("#board .board-row.velocity-cut");
  // ベロシティを読み終えてから「線が無い」を確かめる（読む前の無しと区別する）。
  const reload = async () => {
    const read = page.waitForResponse((r) => r.url().endsWith("/api/velocity"));
    await page.reload();
    await read;
    await expect(page.locator('[data-story-points="p0"]')).toHaveText("3");
    await page.evaluate(
      () => new Promise((r) => requestAnimationFrame(() => r(null))),
    );
  };
  // 2 件目が SP 未設定 → その先は断定しない。
  (f.board as any).storyPoints = {
    values: { 1: 3, 2: null, 3: 2, 4: 1, 5: 8, 6: 2 },
  };
  f.velocity.json = {
    ok: true,
    sprints: [sprint(9, 12), sprint(8, 13), sprint(7, 15)],
    checkedAt: "2026-10-26T00:00:00Z",
  };
  await reload();
  await expect(line).toHaveCount(0);

  // 全部（21 SP）が平均に収まる → 線は要らない。
  (f.board as any).storyPoints = {
    values: { 1: 3, 2: 5, 3: 2, 4: 1, 5: 8, 6: 2 },
  };
  f.velocity.json = {
    ok: true,
    sprints: [sprint(9, 30), sprint(8, 30)],
    checkedAt: "2026-10-26T00:00:00Z",
  };
  await reload();
  await expect(line).toHaveCount(0);

  // 平均の Sprint に SP 未設定がある → 前回（9 SP）を目安にする: 3 + 5 = 8 ≤ 9。
  f.velocity.json = {
    ok: true,
    sprints: [sprint(9, 9), sprint(8, 13, 1)],
    checkedAt: "2026-10-26T00:00:00Z",
  };
  await page.reload();
  await expect(line).toHaveCount(1);
  await expect(line.locator('[data-pbi-row="p1"]')).toHaveCount(1);
  await expect(line).toHaveAttribute(
    "data-cut-label",
    "前回のベロシティ 9 SP はここまで（計 8 SP）",
  );

  // 前回にも SP 未設定がある → 目安を断定しない。
  f.velocity.json = {
    ok: true,
    sprints: [sprint(9, 9, 1)],
    checkedAt: "2026-10-26T00:00:00Z",
  };
  await reload();
  await expect(line).toHaveCount(0);
});
