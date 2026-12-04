import { test, expect, type Page } from "@playwright/test";

// 前回の講評（#316）: 全体の連絡の番に前の記録の日の講評を全部、メンバーの番には名前が出てくるメモだけを出す。
// API は route で置き換え、実チームのデータは使わない。
function daily(page: Page, lastTeacher: object | null) {
  page.route("**/api/daily**", (route) =>
    route.fulfill({
      json: {
        ok: true,
        today: "2026-12-04",
        roster: ["alice", "bob"],
        settings: {
          rev: 0,
          order: [],
          members: { alice: { name: "山田 花子" }, bob: { name: "佐藤" } },
        },
        day: {
          date: "2026-12-04",
          entries: {},
          memos: { general: [], teacher: [] },
        },
        promises: {},
        carry: {},
        lastTeacher,
        previous: null,
        dates: ["2026-12-02", "2026-12-04"],
        duties: {},
        features: { ai: false, voice: false, github: false },
      },
    }),
  );
  page.route("**/api/board", (route) =>
    route.fulfill({ json: { assigneeOptions: [] } }),
  );
  page.route("**/api/current-sprint", (route) =>
    route.fulfill({ json: { ok: true, status: "none" } }),
  );
}

test("全体の連絡の番に前回の講評を全部出し、その人の番には名前が出てくるメモだけを出す", async ({
  page,
}) => {
  daily(page, {
    date: "2026-12-02",
    memos: [
      { id: "m1", text: "花子さんは資料を今週中に仕上げる" },
      { id: "m2", text: "全体: 発表を 2 分で" },
    ],
  });
  await page.goto("/daily?date=2026-12-04");
  const box = page.locator("#stage .teacher-last");
  await expect(box.locator("h2")).toHaveText("前回の講評（12/2）");
  const items = box.locator(".teacher-last-item");
  await expect(items).toHaveCount(2);
  await expect(items.nth(1)).toContainText("発表を 2 分で");
  await expect(items.nth(1).locator("button")).toHaveCount(0);

  // 名前を押すとその人の番へ移り、その人の分だけが出る。
  await items.nth(0).getByRole("button", { name: "山田 花子" }).click();
  await expect(
    page.locator('#phases [data-phase="alice"][aria-current]'),
  ).toHaveCount(1);
  const note = page.locator("#stage .teacher-note");
  await expect(note.locator("h2")).toHaveText("前回の講評で（12/2）");
  await expect(note.locator(".teacher-last-item")).toHaveCount(1);
  await expect(note).toContainText("資料を今週中に仕上げる");

  // 名前の出てこない人の番には出さない。
  await page.locator('#phases [data-phase="bob"]').click();
  await expect(page.locator("#stage .teacher-note")).toHaveCount(0);
});

test("前回の講評が無ければ全体の連絡の番に箱を出さない", async ({ page }) => {
  daily(page, null);
  await page.goto("/daily?date=2026-12-04");
  await expect(page.locator("#stage .focus-box")).toBeVisible();
  await expect(page.locator("#stage .teacher-last")).toHaveCount(0);
});
