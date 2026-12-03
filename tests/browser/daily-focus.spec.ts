import { test, expect, type Page } from "@playwright/test";

// 全体の連絡の番に「今日気にかけること」（#308）: 全員分の期限が来た約束と、3 回以上続けて言っている項目をまとめて出す。
// 欠席の人は出さず、その人の「昨日やったこと」に出てきたら消える。API は route で置き換え、実チームのデータは使わない。
function daily(page: Page) {
  const entries: Record<string, object> = {
    carol: {
      yesterday: "",
      today: "",
      blockers: "",
      absent: true,
      rev: 1,
      by: "member:carol",
      at: 1,
    },
  };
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
        roster: ["alice", "bob", "carol"],
        settings: { rev: 0, order: [], members: {} },
        day: {
          date: "2026-12-04",
          entries,
          memos: { general: [], teacher: [] },
        },
        promises: {
          bob: [
            {
              text: "会場の予約（明日まで）",
              said: "2026-12-02",
              due: "2026-12-03",
              phrase: "明日まで",
              late: 1,
            },
          ],
          carol: [
            {
              text: "原稿の確認（今日まで）",
              said: "2026-12-04",
              due: "2026-12-04",
              phrase: "今日まで",
              late: 0,
            },
          ],
        },
        carry: {
          alice: {
            date: "2026-12-03",
            items: [
              { text: "LP を作る", refs: [], count: 4, since: "2026-11-30" },
              { text: "資料を読む", refs: [], count: 2, since: "2026-12-02" },
            ],
            more: 0,
            dropped: null,
          },
          bob: {
            date: "2026-12-03",
            items: [
              {
                text: "会場の予約（明日まで）",
                refs: [],
                count: 3,
                since: "2026-12-01",
              },
            ],
            more: 0,
            dropped: null,
          },
          carol: {
            date: "2026-12-03",
            items: [
              { text: "動画を撮る", refs: [], count: 5, since: "2026-11-27" },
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

test("全体の連絡の番に期限が来た約束と長く続いている項目をまとめ、「昨日やったこと」に出てきたら消す", async ({
  page,
}) => {
  daily(page);
  await page.goto("/daily?date=2026-12-04");
  const box = page.locator("#stage .focus-box");
  await expect(box.locator("h2")).toContainText("今日気にかけること");
  const items = box.locator(".focus-item");
  // 過ぎた約束が先、続いている項目は 3 回以上だけ。約束と同じ項目は 1 件にまとめ、欠席の人（carol）は出さない。
  await expect(items).toHaveCount(2);
  await expect(items.nth(0)).toContainText("bob");
  await expect(items.nth(0).locator(".focus-tag")).toHaveText("期限 1 日過ぎ");
  await expect(items.nth(0)).toContainText("会場の予約（明日まで）");
  await expect(items.nth(1)).toContainText("alice");
  await expect(items.nth(1).locator(".focus-tag")).toHaveText(
    "4 回続けて言っている",
  );
  await expect(items.nth(1).locator(".focus-said")).toHaveText(
    "11/30 から 12/3 まで",
  );
  await expect(box).not.toContainText("資料を読む");
  await expect(box).not.toContainText("動画を撮る");
  await expect(box).not.toContainText("原稿の確認");

  // 名前を押すとその人の番へ移る。発表で「昨日やったこと」に出てきたら、全体の連絡に戻っても消えている。
  await items.nth(1).locator(".focus-who").click();
  await expect(
    page.locator('#phases [data-phase="alice"][aria-current]'),
  ).toHaveCount(1);
  await page.locator("#f-yesterday").fill("・LP を作った");
  await page.locator('#phases [data-phase="general"]').click();
  await expect(items).toHaveCount(1);
  await expect(box).not.toContainText("LP を作る");
});
