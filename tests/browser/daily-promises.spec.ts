import { test, expect, type Page } from "@playwright/test";

// ツッコミで出た約束（#285）。期限が来た約束を、その人の番の上と左のバーに出し、「昨日やったこと」に出てきたらその場で消す。
// API は route で置き換え、実チームのデータは使わない。
function daily(page: Page) {
  const entries: Record<string, object> = {};
  page.route("**/api/daily**", (route) => {
    const req = route.request();
    if (req.method() === "POST") {
      const body = req.postDataJSON();
      const entry = {
        yesterday: "",
        today: "",
        blockers: "",
        absent: false,
        ...body.fields,
        rev: (body.rev ?? 0) + 1,
        by: "member:alice",
        at: Date.now(),
      };
      entries[body.login] = entry;
      return route.fulfill({ json: { ok: true, entry } });
    }
    return route.fulfill({
      json: {
        ok: true,
        today: "2026-12-04",
        roster: ["alice", "bob"],
        settings: { rev: 0, order: [], members: {} },
        day: {
          date: "2026-12-04",
          entries,
          memos: { general: [], teacher: [] },
        },
        promises: {
          alice: [
            {
              text: "会場の予約（明日まで）",
              said: "2026-12-02",
              due: "2026-12-03",
              phrase: "明日まで",
              late: 1,
            },
            {
              text: "LP の文言（明日まで）",
              said: "2026-12-03",
              due: "2026-12-04",
              phrase: "明日まで",
              late: 0,
            },
          ],
        },
        previous: null,
        dates: ["2026-12-04"],
        duties: {},
        features: { ai: false, voice: false, github: false },
      },
    });
  });
  page.route("**/api/board", (route) =>
    route.fulfill({ json: { assigneeOptions: [] } }),
  );
  page.route("**/api/current-sprint", (route) =>
    route.fulfill({ json: { ok: true, status: "none" } }),
  );
}

test("期限が来た約束を番の上と左のバーに出し、「昨日やったこと」に出てきたら消す", async ({
  page,
}) => {
  daily(page);
  await page.goto("/daily?date=2026-12-04");
  const rail = page.locator('#phases [data-phase="alice"] .phase-badge');
  await expect(rail).toHaveText("期限 2");
  await expect(
    page.locator('#phases [data-phase="bob"] .phase-badge'),
  ).toHaveCount(0);

  await page.locator('#phases [data-phase="alice"]').click();
  const box = page.getByRole("region", { name: "期限が来た約束" });
  await expect(box).toBeVisible();
  const items = box.locator(".promise-item");
  // 期限を過ぎた約束を先に出す。
  await expect(items.nth(0)).toContainText("1 日過ぎ");
  await expect(items.nth(0)).toContainText("会場の予約（明日まで）");
  await expect(items.nth(0)).toContainText("12/2 に「明日まで」（12/3）");
  await expect(items.nth(1)).toContainText("今日まで");

  // 発表で「昨日やったこと」に出てきたら、操作なしで消える（期限の括弧ではなく項目の本体で照らし合わせる）。
  await page.locator("#f-yesterday").fill("・会場の予約をした");
  await expect(items).toHaveCount(1);
  await expect(items.first()).toContainText("LP の文言");
  await page
    .locator("#f-yesterday")
    .fill("会場の予約をした\nLP の文言を直した");
  await expect(box).toHaveCount(0);
  await expect(rail).not.toContainText("期限");

  // 約束の無い人の番には何も出さない。
  await page.locator('#phases [data-phase="bob"]').click();
  await expect(page.locator(".promise-box")).toHaveCount(0);
});
