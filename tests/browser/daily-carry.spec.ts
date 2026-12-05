import { test, expect, type Page } from "@playwright/test";

// その人の番の前日の予定に、続けて言っている回数と、その後出てこない項目を出す（#288）。前日に休んだ人は前回の分を出す。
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
        promises: {},
        carry: {
          alice: {
            date: "2026-12-03",
            items: [
              { text: "LP を作る", refs: [], count: 3, since: "2026-12-01" },
              { text: "資料を読む", refs: [], count: 1, since: "2026-12-03" },
            ],
            more: 0,
            dropped: {
              date: "2026-12-02",
              items: [{ text: "会場を探す", refs: [] }],
            },
          },
          bob: {
            date: "2026-12-01",
            items: [
              { text: "#12 を直す", refs: [12], count: 2, since: "2026-11-30" },
            ],
            more: 0,
            dropped: null,
          },
        },
        previous: {
          date: "2026-12-03",
          plans: { alice: "・LP を作る\n・資料を読む" },
        },
        dates: ["2026-12-03", "2026-12-04"],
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

test("番の前日の予定に続いている回数と、その後出てこない項目を出し、「昨日やったこと」に出てきたら消す", async ({
  page,
}) => {
  daily(page);
  await page.goto("/daily?date=2026-12-04");
  await page.locator('#phases [data-phase="alice"]').click();
  const box = page.locator("#stage .plan-links");
  const plans = box.locator("> ul > li");
  await expect(plans.nth(0)).toContainText("LP を作る");
  await expect(plans.nth(0).locator(".carry-count")).toHaveText(
    "12/1 から 3 回目",
  );
  // 話す前（欄が空）は触れたかの印を付けない。
  await expect(box.locator(".spoken")).toHaveCount(0);
  // 1 回目の項目には札を付けない。
  await expect(plans.nth(1).locator(".carry-count")).toHaveCount(0);
  const gone = box.locator(".carry-dropped");
  await expect(gone).toContainText("12/2 に言って、その後出てこない");
  await expect(gone).toContainText("会場を探す");

  // 発表で「昨日やったこと」に出てきたら、操作なしで消える。
  await page.locator("#f-yesterday").fill("・会場を探した");
  await expect(gone).toHaveCount(0);

  // 話し始めると、前日の予定の各項目に今の番で触れたかが付く（#288）。操作は要らない。
  await expect(plans.nth(0).locator(".spoken")).toHaveText("まだ触れていない");
  await expect(box.locator("h3").first()).toContainText(
    "まだ触れていない 2 件",
  );
  await page
    .locator("#f-yesterday")
    .fill("・会場を探した\n・資料を読んだ（3 章まで）");
  await page.locator("#f-today").fill("・LP を作る（明日まで）");
  await expect(plans.nth(0).locator(".spoken")).toHaveText("今日も続ける");
  await expect(plans.nth(1).locator(".spoken")).toHaveText("話した");
  await expect(box.locator("h3").first()).not.toContainText("まだ触れていない");

  // 前日に言っていない人は、前回言った日の「今日やること」を出す。
  await page.locator('#phases [data-phase="bob"]').click();
  await expect(box.locator("h3").first()).toHaveText(
    "前回（12/1）に言った「今日やること」",
  );
  await expect(box).toContainText("#12 を直す");
  await expect(box.locator(".carry-count")).toHaveText("11/30 から 2 回目");
});
