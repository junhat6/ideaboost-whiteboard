import { test, expect, type Page } from "@playwright/test";

// デイリーのヘッダーの Sprint の状況と目標（#275）。API は route で置き換え、実チームのデータは使わない。
function daily(page: Page) {
  page.route("**/api/daily**", (route) =>
    route.fulfill({
      json: {
        ok: true,
        today: "2026-12-03",
        roster: ["alice"],
        settings: { rev: 0, order: [], members: {} },
        day: {
          date: "2026-12-03",
          entries: {},
          memos: { general: [], teacher: [] },
        },
        previous: null,
        dates: ["2026-12-03"],
        duties: {},
        features: { ai: false, voice: false, github: false },
      },
    }),
  );
  page.route("**/api/board", (route) =>
    route.fulfill({ json: { assigneeOptions: [] } }),
  );
}
const sprint = {
  number: 7,
  title: "Sprint 7",
  startAt: "2026-11-30T15:00:00.000Z",
  endAt: "2026-12-08T15:00:00.000Z",
  goal: "発表会でアイデア投稿から共有までを通しでデモする\n- 受付の流れを決める",
};
function burndown(page: Page, remainingHours = 22) {
  return page.route("**/api/burndown?**", (route) =>
    route.fulfill({
      json: {
        ok: true,
        milestone: 7,
        milestones: [{ number: 7, title: "Sprint 7" }],
        current: {
          estimated: true,
          estimatedHours: 30,
          remainingHours,
          unestimated: 2,
        },
        observations: [],
        scope: "pbis",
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
}

test("ヘッダーに今の Sprint と理想の線との差を出し、G で目標を開いて Esc で閉じる", async ({
  page,
}) => {
  // 学校日の位置（3 日目 / 6 日）だけが判定の条件なので、時刻を固定する。
  await page.clock.setFixedTime(new Date("2026-12-03T03:00:00Z"));
  daily(page);
  await page.route("**/api/current-sprint", (route) =>
    route.fulfill({
      json: { ok: true, status: "current", currentSprint: sprint },
    }),
  );
  await burndown(page);
  await page.goto("/daily");
  const toggle = page.locator("#sprint-toggle");
  await expect(toggle).toContainText("Sprint 7");
  // 理想は 30h × (1 − 2/5) = 18h。残り 22h なので 4h 多い。
  await expect(page.locator("#sprint-pace")).toHaveText(
    "残り 4 学校日 · 理想の線より 4h 多い",
  );
  await expect(page.locator("#sprint-pace")).toHaveAttribute(
    "data-trend",
    "behind",
  );
  await page.locator("body").press("g");
  const panel = page.locator("#sprint-panel");
  await expect(panel).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(panel.locator(".sprint-goal")).toHaveText(sprint.goal);
  await expect(panel).toContainText("22h / 全体 30h（未見積 2 件を含まない）");
  // ヘッダーの 1 行と同じ帯に収まり、ページを横に溢れさせない。
  const scroll = await page.evaluate(
    () => document.documentElement.scrollWidth - innerWidth,
  );
  expect(scroll).toBeLessThanOrEqual(0);
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(toggle).toBeFocused();
  // 入力中の g は文字として入り、目標を開かない。
  await page.locator('#phases [data-phase="alice"]').click();
  await page.locator(".field textarea").first().press("g");
  await expect(panel).toBeHidden();
});

test("バーンダウンを読めないときは 0 や理想どおりと言わず、Sprint が読めなければ目標を開けない", async ({
  page,
}) => {
  daily(page);
  let current: object = {
    ok: true,
    status: "current",
    currentSprint: { ...sprint, goal: null },
  };
  await page.route("**/api/current-sprint", (route) =>
    route.fulfill({ json: current }),
  );
  await page.route("**/api/burndown?**", (route) =>
    route.fulfill({
      status: 503,
      json: { ok: false, error: "observation_unavailable" },
    }),
  );
  await page.goto("/daily");
  await expect(page.locator("#sprint-pace")).toHaveText("見積を確認できません");
  await page.locator("#sprint-toggle").click();
  await expect(page.locator("#sprint-panel .sprint-goal")).toHaveText(
    "この Sprint の milestone に目標が書かれていません。",
  );
  await expect(page.locator("#sprint-panel")).toContainText(
    "確認できません（0 ではありません）",
  );
  current = { ok: false, error: "github_request_failed" };
  await page.reload();
  await expect(page.locator("#sprint-label")).toHaveText(
    "Sprint を確認できません",
  );
  await expect(page.locator("#sprint-toggle")).toBeDisabled();
});

test("公開モードなどで Sprint の API が無いときは、ヘッダーに何も出さない", async ({
  page,
}) => {
  daily(page);
  await page.route("**/api/current-sprint", (route) =>
    route.fulfill({ status: 404, json: { ok: false, error: "not_found" } }),
  );
  await page.goto("/daily");
  await expect(page.locator("#stage-title")).toBeVisible();
  await expect(page.locator("#sprint-status")).toBeHidden();
});
