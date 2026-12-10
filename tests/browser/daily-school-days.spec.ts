import { test, expect, type Page } from "@playwright/test";

// デイリーを学校の登校日に合わせる（ADR 028 追記）。学校のカレンダーは作り物で、API は route で置き換える。
const calendar = {
  v: 1,
  from: "2026-11-30",
  to: "2027-01-15",
  sprints: [
    ["PBL3 #7", "1130:1 1201:2 1202:3 1203:4 1204:5 1207:6"],
    ["PBL3 #8", "1208:1 1209:2 1210:3 1211:4 1214:5 1215:6"],
  ],
  other: "",
  events: {},
};

function daily(page: Page, today: string) {
  const posts: object[] = [];
  page.route("**/api/daily**", (route) => {
    const req = route.request();
    if (req.method() === "POST") {
      posts.push(req.postDataJSON());
      return route.fulfill({ status: 500, json: { ok: false } });
    }
    const date = new URL(req.url()).searchParams.get("date") || today;
    return route.fulfill({
      json: {
        ok: true,
        today,
        roster: ["alice"],
        settings: { rev: 0, order: [], members: {} },
        day: { date, entries: {}, memos: { general: [], teacher: [] } },
        previous: null,
        dates: ["2026-12-03", "2026-12-04"],
        duties: {},
        features: { ai: false, voice: false, github: false },
      },
    });
  });
  // 後から登録した route が先に当たる。
  page.route("**/api/daily/calendar", (route) =>
    route.fulfill({ json: { ok: true, calendar } }),
  );
  page.route("**/api/board", (route) =>
    route.fulfill({ json: { assigneeOptions: [] } }),
  );
  page.route("**/api/current-sprint", (route) =>
    route.fulfill({
      json: {
        ok: true,
        status: "current",
        currentSprint: {
          number: 13,
          title: "Sprint 13",
          startAt: "2026-11-30T15:00:00.000Z",
          endAt: "2026-12-08T15:00:00.000Z",
          goal: null,
        },
      },
    }),
  );
  page.route("**/api/burndown?**", (route) =>
    route.fulfill({
      json: {
        ok: true,
        milestone: 13,
        milestones: [{ number: 13, title: "Sprint 13" }],
        current: {
          estimated: true,
          estimatedHours: 30,
          remainingHours: 10,
          unestimated: 0,
        },
        observations: [],
        scope: "pbis",
        // バーンダウンの学校日（ボードで選んだ日）はカレンダーとずれている。残りの学校日はカレンダーを正とする。
        schedule: {
          schoolDays: [
            "2026-12-01",
            "2026-12-02",
            "2026-12-03",
            "2026-12-04",
            "2026-12-07",
            "2026-12-08",
          ],
        },
      },
    }),
  );
  return posts;
}

test("休みの日に開くと記入の欄を出さず前後の登校日を示し、日付のバーは登校日だけを並べる", async ({
  page,
}) => {
  // 今日が土曜（休み）であることだけが条件なので、時刻を固定する。
  await page.clock.setFixedTime(new Date("2026-12-05T01:00:00Z"));
  const posts = daily(page, "2026-12-05");
  await page.goto("/daily");

  const stage = page.locator("#stage");
  await expect(stage.getByRole("heading", { level: 1 })).toHaveText(
    "12/5（土） は休みの日です",
  );
  await expect(stage).toContainText("次の登校日: 12/7（月）（PBL3 #7 6 日目）");
  await expect(stage.locator("textarea")).toHaveCount(0);
  await expect(page.locator("#date-note")).toHaveText("（土） 今日 · 休み");

  // バー: 今日（休み）と、登校日だけの 6 日（土日・休みを飛ばす）。
  const days = page.locator("#days .day");
  await expect(days).toHaveCount(8);
  await expect(days.first()).toHaveAccessibleName("12/5（土） 休み");
  await expect(days.first()).toHaveClass(/holiday/);
  await expect(page.locator("#days .day-date")).toHaveText([
    "12/5",
    "12/4",
    "12/3",
    "12/2",
    "12/1",
    "11/30",
    // 範囲の外（11/27 以前）は平日を登校日とみなす。
    "11/27",
    "11/26",
  ]);
  await expect(days.nth(1)).toHaveAttribute("title", "PBL3 #7 5 日目 / 6");

  // ヘッダーの一番上は今の Sprint の名前と「休み」だけ。次の何日目かは読み上げ名で読む。
  await expect(page.locator("#sprint-label")).toHaveText("Sprint 13・休み");
  await expect(page.locator("#sprint-toggle")).toHaveAttribute(
    "title",
    /Sprint 13 · 休み（次は 6 日目 \/ 6）/,
  );

  // 前の登校日を開ける。
  await stage.getByRole("button", { name: "12/4（金） を開く" }).click();
  await expect(page).toHaveURL(/date=2026-12-04/);
  await expect(page.locator("#date-note")).toHaveText("（金） 過去の日");
  await page.locator('#phases [data-phase="alice"]').click();
  await expect(stage.locator("textarea").first()).toBeVisible();

  // 休みの日でも「この日に書く」で書ける（止めはしない）。
  await page.locator("#date-today").click();
  await expect(stage.getByRole("heading", { level: 1 })).toHaveText(
    "12/5（土） は休みの日です",
  );
  await stage.getByRole("button", { name: "この日に書く" }).click();
  await expect(stage.locator("textarea").first()).toBeVisible();
  expect(posts).toEqual([]);
});

test("登校日のヘッダーは今の Sprint の名前とカレンダーの何日目を短く出し、残りの学校日も出す", async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date("2026-12-07T01:00:00Z"));
  daily(page, "2026-12-07");
  await page.goto("/daily");
  // 名前は今の Sprint（ボードの「今」と同じ）、何日目は学校のカレンダー（2026-12-10）。
  await expect(page.locator("#sprint-label")).toHaveText("Sprint 13・6 日目");
  // バーンダウンの学校日では残り 2 日だが、カレンダーでは今日が最終日。
  await expect(page.locator("#sprint-pace")).toHaveText(
    /^今日が最終学校日 · 理想の線より /,
  );
  await page.locator("body").press("g");
  await expect(page.locator("#sprint-panel .sprint-dates")).toContainText(
    "学校のカレンダー: PBL3 #7（11/30（月）〜12/7（月）、6 日）· GitHub の milestone: Sprint 13",
  );
  // 登校日には休みの案内を出さない。
  await page.keyboard.press("Escape");
  await page.locator('#phases [data-phase="alice"]').click();
  await expect(page.locator("#stage textarea").first()).toBeVisible();
});
