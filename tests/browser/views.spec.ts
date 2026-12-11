import { test, expect } from "@playwright/test";
import { setup } from "./fixtures";

// 上のタブで問いごとに画面を分ける（2026-12-09、オーナー承認の見本）。守る契約:
// - 開いて最初に出るのは「今」。「ながれ」は今までの板で、URL の #flow で直接開ける。タブは ←→ で送れる（今・予定・PBI・ながれの順）。
// - ジャンルの絞り込みは板の行にも効き、画面を替えても続く。人の絞り込みは板の担当者の絞り込みと同じ値。
// - 「今」の間は、板のキー操作（S など）を隠れた板へ渡さない。
// - 「ながれ」でもほかの画面と同じ上の帯（タブ・ジャンル・人）を常に出し、操作パネルを開かずに移れる
//   （2026-12-10 オーナー指示。6 PBI が 1 画面に入ることより迷わず移れることを優先し、板は帯の下から始める）。
test("開くと「今」、タブとジャンル・人の絞り込みが画面をまたいで続く", async ({
  page,
}) => {
  const f = await setup(page);
  const lanes = f.board.lanes as { genre?: string }[];
  lanes.forEach((l, i) => (l.genre = i < 3 ? "アプリ" : "発信"));
  await page.goto("/");
  const tab = (name: string) => page.getByRole("tab", { name });
  await expect(tab("今")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#view-screen")).toBeVisible();
  await expect(page.locator("#view-screen")).toContainText("終わった PBI");
  await expect(page.locator("main")).toBeHidden();
  await page.keyboard.press("s");
  await expect(page.locator("#present")).toHaveAttribute(
    "aria-pressed",
    "false",
  );

  await tab("今").focus();
  await page.keyboard.press("ArrowRight");
  await expect(tab("予定")).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(tab("ながれ")).toHaveAttribute("aria-selected", "true");
  await expect(tab("ながれ")).toBeFocused();
  await expect(page).toHaveURL(/#flow$/);
  await expect(page.locator("#view-screen")).toBeHidden();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  const barBottom = await page
    .locator("#view-bar")
    .evaluate((el) => el.getBoundingClientRect().bottom);
  expect(barBottom).toBeGreaterThan(0);
  expect(
    await page
      .locator("#board-scroll")
      .evaluate((el) => el.getBoundingClientRect().top),
  ).toBe(barBottom + 8);
  await expect(page.locator("#view-bar #view-tabs")).toBeInViewport();
  // デイリー（別のページ）にも帯から 1 回で行ける（2026-12-10 オーナー指示）。
  await expect(
    page.locator("#view-bar").getByRole("link", { name: "デイリー" }),
  ).toHaveAttribute("href", "daily");
  await expect(page.locator("#chrome")).not.toHaveClass(/controls-open/);
  // 担当者の絞り込みは帯の「人」に一本化し、操作の中に二重に出さない。
  await expect(page.locator("#assignee-filter")).toBeHidden();

  const app = page.getByRole("button", { name: "アプリ" });
  await app.click();
  await expect(app).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".pbi-title")).toHaveCount(3);
  await tab("今").click();
  await expect(page.getByRole("button", { name: "アプリ" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  const areas = page.locator("#view-screen .vw-area");
  await expect(areas).toHaveCount(1);
  await expect(areas.first()).toContainText("アプリ");

  await page.getByRole("button", { name: "検証担当者" }).click();
  await expect(page.locator("#assignee-filter")).toHaveValue("tester");
  await tab("ながれ").click();
  await expect(page.locator(".pbi-title")).toHaveCount(3);
  await expect(page.locator("#assignee-filter")).toHaveValue("tester");
  expect(f.posts()).toBe(0);
});

// - PBI はジャンルでまとめ、主題の 1 行を押す（Enter でも）と Task が開く。
// - 予定は記録の節目・帯（bot が書く plan）を段（スプリント・ジャンル）に出し、ジャンルの絞り込みで段も絞る。
test("PBI は行を押すと Task が開き、予定は記録の節目と帯を段ごとに出す", async ({
  page,
}) => {
  const f = await setup(page);
  const lanes = f.board.lanes as { genre?: string }[];
  lanes.forEach((l, i) => (l.genre = i < 2 ? "ハッカソン" : "アプリ"));
  const today = new Date(Date.now() + 9 * 3600_000);
  const day = (n: number) =>
    new Date(today.getTime() + n * 86400_000).toISOString().slice(0, 10);
  (f.board as Record<string, unknown>).plan = [
    {
      ref: "hk-final",
      kind: "milestone",
      lane: "ハッカソン",
      title: "最終発表",
      start: day(20),
      end: null,
    },
    {
      ref: "hk-dev",
      kind: "band",
      lane: "ハッカソン",
      title: "開発",
      start: day(10),
      end: day(16),
    },
  ];
  await page.goto("/");
  await page.getByRole("tab", { name: "PBI" }).click();
  const groups = page.locator("#view-screen .vw-grp");
  await expect(groups).toHaveCount(2);
  await expect(groups.first()).toContainText("ハッカソン");
  const row = page.locator("#view-screen [data-pbi]").first();
  await expect(row).toHaveAttribute("aria-expanded", "false");
  await row.click();
  await expect(row).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("#view-screen .vw-tasks")).toHaveCount(1);
  await expect(
    page.locator("#view-screen .vw-tasks > div").first(),
  ).toBeVisible();
  await expect(row).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(row).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator("#view-screen .vw-tasks")).toHaveCount(0);

  await page.getByRole("tab", { name: "予定" }).click();
  await expect(page).toHaveURL(/#plan$/);
  const gantt = page.locator("#view-screen .vw-gantt");
  await expect(gantt.locator(".vw-gm")).toContainText(["最終発表"]);
  await expect(gantt.locator(".vw-gb", { hasText: "開発" })).toBeVisible();
  await page.getByRole("button", { name: "アプリ" }).click();
  await expect(gantt.locator(".vw-gl-name")).toHaveText([
    "スプリント",
    "アプリ",
  ]);
  await expect(gantt.locator(".vw-gm")).toHaveCount(0);
  expect(f.posts()).toBe(0);
});

// まだ決めていないことを PBI を開かずに見せる（2026-12-11 オーナーの困りごと）。守る契約:
// - 題が「未決：」で始まる開いた Task の数を PBI の行に「未決 N」で出す。0 なら出さない。
// - 印（行）を押すと、未決が上・ふつうが中・「決定：」の閉じた Task が下。見送りで閉じた決定も消さない。
// - ハッカソンに絞ったときだけ、未決の合計を絞り込みのそばに出す。読むだけで何も書かない。
test("PBI の行に未決の数を出し、開くと未決が上・決定が下、ハッカソンの合計も出す", async ({
  page,
}) => {
  const f = await setup(page);
  const board = f.board as any;
  board.lanes.forEach(
    (l: { genre?: string }, i: number) =>
      (l.genre = i < 2 ? "ハッカソン" : "アプリ"),
  );
  const task = (id: string) => board.tasks.find((t: any) => t.id === id);
  Object.assign(task("t0-3-0"), {
    title: "決定：発表は三分にする",
    state: "CLOSED",
    stateReason: "COMPLETED",
  });
  Object.assign(task("t0-1-1"), {
    title: "決定：見送りで閉じた決めごと",
    state: "CLOSED",
    stateReason: "NOT_PLANNED",
  });
  task("t0-0-3").title = "未決：審査で見る点｜検証｜1/10 まで";
  task("t0-2-0").title = "未決：会場の広さ";
  Object.assign(task("t0-0-4"), { title: "未決：もう決めた", state: "CLOSED" });
  task("t1-0-0").title = "未決：作品の名前";
  task("t2-0-0").title = "未決：アプリの色";
  await page.goto("/");
  await page.getByRole("tab", { name: "PBI" }).click();
  const rows = page.locator("#view-screen [data-pbi]");
  const marks = page.locator("#view-screen .vw-prow .vw-pill.u");
  await expect(marks).toHaveText(["未決 2", "未決 1", "未決 1"]);
  await expect(rows.nth(0).locator(".vw-pill.u")).toHaveText("未決 2");
  await expect(rows.nth(3).locator(".vw-pill.u")).toHaveCount(0);

  await rows.nth(0).locator(".vw-pill.u").click();
  await expect(rows.nth(0)).toHaveAttribute("aria-expanded", "true");
  const lines = page.locator("#view-screen .vw-tasks > div");
  await expect(lines.nth(0)).toContainText("未決：審査で見る点");
  await expect(lines.nth(1)).toContainText("未決：会場の広さ");
  await expect(lines.nth(2)).not.toContainText("未決：");
  const n = await lines.count();
  await expect(lines.nth(n - 2)).toContainText("決定：発表は三分にする");
  await expect(lines.nth(n - 1)).toContainText("決定：見送りで閉じた決めごと");
  await expect(lines.nth(n - 1).locator("s")).toHaveCount(0);
  await expect(lines.filter({ hasText: "未決：もう決めた" })).toHaveCount(1);

  const total = page.locator("#view-filters .vw-undecided");
  await expect(total).toHaveCount(0);
  await page.getByRole("button", { name: "ハッカソン" }).click();
  await expect(total).toHaveText("未決 3");
  await expect(marks).toHaveCount(2);
  await page.getByRole("button", { name: "アプリ" }).click();
  await expect(total).toHaveCount(0);
  expect(f.posts()).toBe(0);
});

// - グラフは記録の流れ（/api/scrum/flow の各日の終わり）から実際・理想・見込みの線を学校日の軸に引き、
//   途中で足した・外した Task を並べる。ベロシティは終わった Sprint と今の予定 SP。
// - ひとは担当ごとの残りと関わっている PBI（人どうしの順位は出さない）。
// - レビュー用は今の PBI の表と、今までの「レビュー用まとめ」（コピー・スライド・管理簿コピー）への入口。
test("グラフ・ひと・レビュー用を記録と板の読み取りだけで出す", async ({
  page,
}) => {
  // 月曜。Sprint は 12/1（火）〜12/11（金）の平日 9 日で、今日は 5 日目。
  await page.clock.setFixedTime(new Date("2026-12-07T12:00:00+09:00"));
  const f = await setup(page, { customCurrentSprint: true });
  await page.route("**/api/current-sprint", (route) =>
    route.fulfill({
      json: {
        ok: true,
        status: "current",
        checkedAt: "2026-12-07T03:00:00.000Z",
        currentSprint: {
          number: 7,
          title: "Sprint 7",
          startAt: "2026-11-30T15:00:00.000Z",
          endAt: "2026-12-11T15:00:00.000Z",
          policy: "sprint-v2-exclusive-jst",
          goal: "",
        },
      },
    }),
  );
  const board = f.board as any;
  board.scope.source = "scrum";
  board.scope.viewFilter = "scrum-store:r10";
  for (const l of board.lanes) l.milestone = { number: 7, title: "Sprint 7" };
  for (const t of board.tasks) t.estimateHours = 1;
  const end = (d: string) => Date.parse(`${d}T00:00:00+09:00`);
  const point = (at: number, remainingHours: number, added: number[] = []) => ({
    at,
    totalHours: 102,
    remainingHours,
    unestimated: 0,
    points: 12,
    tasks: 102,
    added,
    removed: [],
  });
  const flowReads: string[] = [];
  await page.route(/\/api\/scrum\/flow\?/, (route) => {
    flowReads.push(new URL(route.request().url()).search);
    return route.fulfill({
      json: {
        ok: true,
        sprint: { number: 7, title: "Sprint 7" },
        points: [
          point(end("2026-12-02"), 96),
          point(end("2026-12-03"), 90, [999]),
          point(end("2026-12-04"), 84),
          point(end("2026-12-05"), 80),
          point(end("2026-12-06"), 80),
          point(Date.now(), 78),
        ],
      },
    });
  });
  await page.route(/\/api\/scrum\/history\?/, (route) =>
    route.fulfill({ json: { ok: true, events: [] } }),
  );
  f.velocity.json = {
    ok: true,
    sprints: [{ number: 6, title: "Sprint 6", velocity: 10 }],
    checkedAt: "2026-12-07T00:00:00Z",
  };
  await page.goto("/");
  await page.getByRole("tab", { name: "グラフ" }).click();
  await expect(page).toHaveURL(/#chart$/);
  const chart = page.locator("#view-screen .vw-chart");
  await expect(chart).toHaveAttribute(
    "aria-label",
    /全体 102h、今の残り 78h、見込み/,
  );
  await expect(chart.locator(".act")).toBeVisible();
  await expect(chart.locator(".ideal")).toBeVisible();
  await expect(chart.locator(".fc")).toBeVisible();
  expect(flowReads[0]).toBe("?sprint=7");
  await expect(page.locator("#view-screen")).toContainText("12/2");
  await expect(page.locator("#view-screen")).toContainText("足した");
  await expect(page.locator("#view-screen .vw-vbars")).toHaveAttribute(
    "aria-label",
    /S6 10 SP/,
  );

  await page.getByRole("tab", { name: "ひと" }).click();
  const people = page.locator("#view-screen .vw-person");
  await expect(people.first()).toContainText("残り");
  await expect(page.locator("#view-screen table")).toHaveCount(0);

  await page.getByRole("tab", { name: "レビュー用" }).click();
  await expect(page.locator("#view-screen .vw-review tbody tr")).toHaveCount(
    board.lanes.filter((l: any) => l.type === "PBI").length,
  );
  await page.locator("[data-open-review]").click();
  await expect(page.locator("#sprint-review-dialog")).toBeVisible();
  expect(f.posts()).toBe(0);
});
