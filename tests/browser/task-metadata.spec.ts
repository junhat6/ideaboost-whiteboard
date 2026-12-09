import { test, expect, type Page } from "@playwright/test";
import { setup } from "./fixtures";
const card = (page: Page, id = "t0-0-0") => page.locator(`[data-task="${id}"]`);
const amount = (page: Page, id = "t0-0-0") =>
  card(page, id).locator(".task-estimate");
async function ready(page: Page) {
  const f = await setup(page);
  (f.board.scope as any).estimateHoursField = true;
  for (const task of f.board.tasks)
    Object.assign(task, {
      estimateHours: 4,
      subIssueCount: 0,
      parentId: task.lane,
    });
  let chartReads = 0;
  await page.route(/\/api\/burndown(?:\?.*)?$/, (r) => {
    chartReads++;
    return r.fulfill({ status: 503, json: { error: "fixture_not_used" } });
  });
  await page.reload();
  await expect(amount(page)).toHaveText("4h");
  return { ...f, chartReads: () => chartReads };
}

test("2x2の付箋は担当avatarと見積を常時表示し、type/status/名前を詰め込まない", async ({
  page,
}) => {
  await page.route("https://avatars.githubusercontent.com/**", (r) =>
    r.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" rx="8" fill="#64748b"/></svg>',
    }),
  );
  const f = await ready(page);
  f.board.tasks[0].assignees = [
    {
      login: "first",
      name: "担当一",
      avatarUrl: "https://avatars.githubusercontent.com/u/1",
    },
    {
      login: "second",
      name: "担当二",
      avatarUrl: "https://avatars.githubusercontent.com/u/2",
    },
    {
      login: "third",
      name: "担当三",
      avatarUrl: "https://avatars.githubusercontent.com/u/3",
    },
  ];
  f.board.tasks[1].assignees = [];
  await page.reload();
  await expect(card(page).locator(".avatar-image")).toHaveCount(2);
  await expect(card(page).locator(".avatar-count")).toHaveText("+1");
  await expect(card(page).locator(".person")).toHaveAttribute(
    "aria-label",
    /担当一.*担当二.*担当三/,
  );
  await expect(card(page, "t0-0-1").locator(".avatar.none")).toHaveAttribute(
    "aria-label",
    "未割り当て",
  );
  await expect(
    page.locator(".task .type-cue, .task .raw-status, .task .person-name"),
  ).toHaveCount(0);
  await expect(page.locator(".pbi-assignees").first()).toContainText(
    "検証担当者",
  );
  await page.evaluate(() => document.fonts.ready);
  const geometry = await page.locator(".task-cell").evaluateAll((cells) =>
    cells.every((cell) =>
      [...cell.querySelectorAll(".task")].slice(0, 4).every((task) => {
        const bounds = task.getBoundingClientRect(),
          footer = task.querySelector(".task-bottom")!.getBoundingClientRect(),
          person = task.querySelector(".person")!.getBoundingClientRect(),
          value = task.querySelector(".task-estimate")!.getBoundingClientRect(),
          title = task.querySelector(".task-title")!.getBoundingClientRect();
        return (
          footer.height >= 16 &&
          footer.bottom <= bounds.bottom &&
          footer.top >= title.bottom - 1 &&
          person.width >= 16 &&
          person.height >= 16 &&
          value.width > 0 &&
          value.height >= 12 &&
          person.right <= value.left &&
          value.right <= bounds.right &&
          title.height >=
            parseFloat(
              getComputedStyle(task.querySelector(".task-title")!).lineHeight,
            )
        );
      }),
    ),
  );
  expect(geometry).toBe(true);
  const cell = page.locator('[data-lane="p0"][data-status="ToDo"]');
  await expect(cell.locator(".task-top").first()).toBeHidden();
  const button = cell.locator('[data-cell-step="1"]');
  const buttonSize = await button.boundingBox();
  expect(buttonSize!.height).toBeLessThanOrEqual(20);
  expect(buttonSize!.width).toBeGreaterThanOrEqual(36);
  await button.focus();
  await page.keyboard.press("Enter");
  await expect(cell.locator(".cell-range")).toHaveText("5–5 / 5");
  await expect(amount(page, "t0-0-4")).toHaveText("4h");
  await expect(
    card(page, "t0-0-4").locator(".avatar").first(),
  ).toBeInViewport();
  await cell.locator(".cell-viewport").focus();
  await page.keyboard.press("PageUp");
  await expect(cell.locator(".cell-range")).toHaveText("1–4 / 5");
  // One large card keeps its Issue number; the left PBI content is untouched.
  f.board.tasks = f.board.tasks.filter(
    (t) => t.lane !== "p0" || t.status !== "完了" || t.id === "t0-3-0",
  );
  await page.locator("#operations").click();
  await page.locator("#refresh").click();
  await expect(card(page, "t0-3-0").locator(".task-top")).toBeVisible();
  await expect(card(page, "t0-3-0").locator(".task-top")).toContainText("#115");
  expect(f.posts()).toBe(0);
  expect(f.chartReads()).toBe(0);
});

test("0h・小数・候補外・未設定・未取得を区別し、公開失効は即座に見積を消す", async ({
  page,
}) => {
  const f = await ready(page);
  [0, 1.5, 13, null, undefined].forEach((value, i) => {
    (f.board.tasks[i] as any).estimateHours = value;
  });
  await page.reload();
  for (const [i, label, state] of [
    [0, "0h", "set"],
    [1, "1.5h", "set"],
    [2, "13h", "set"],
    [3, "未設定", "unset"],
    [4, "—", "unavailable"],
  ] as const) {
    await expect(amount(page, `t0-0-${i}`)).toHaveText(label);
    await expect(amount(page, `t0-0-${i}`)).toHaveAttribute(
      "data-state",
      state,
    );
  }
  let release!: () => void;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  await page.route("**/api/board", async (r) => {
    await gate;
    return r.fulfill({ json: f.board });
  });
  await page.locator("#operations").click();
  await page.locator("#refresh").click();
  await expect(amount(page)).toHaveText("0h");
  release();
  await expect(page.locator("#refresh")).toBeEnabled();
  await page.unroute("**/api/board");
  (f.board.scope as any).estimateHoursField = false;
  await page.locator("#refresh").click();
  await expect(
    page.locator(
      '.task-estimate[data-state="set"], .task-estimate[data-state="unset"]',
    ),
  ).toHaveCount(0);
  await expect(amount(page)).toHaveText("—");
  (f.board.scope as any).estimateHoursField = true;
  await page.locator("#refresh").click();
  await expect(amount(page)).toHaveText("0h");
  await page.route("**/api/board", (r) =>
    r.fulfill({ status: 403, json: { error: "estimate_hours_not_public" } }),
  );
  await page.locator("#refresh").click();
  await expect(amount(page)).toHaveText("—");
  expect(f.posts()).toBe(0);
  expect(f.chartReads()).toBe(0);
});

test("色凡例は操作バー内だけ、未知・未設定を同じ中立色へ示しlight/darkとtoolbar操作を維持", async ({
  page,
}) => {
  const f = await ready(page);
  await page.clock.setFixedTime(new Date("2026-10-28T02:00:00Z"));
  await page.route("**/api/current-sprint", (r) =>
    r.fulfill({
      json: {
        ok: true,
        status: "current",
        checkedAt: "2026-10-28T02:00:00Z",
        currentSprint: {
          number: 10,
          title: "Sprint 10",
          startAt: "2026-10-27T15:00:00.000Z",
          endAt: "2026-11-08T15:00:00.000Z",
          policy: "sprint-v2-exclusive-jst",
        },
      },
    }),
  );
  f.board.tasks[1].type = "競合調査";
  f.board.tasks[2].type = "新しい種別";
  (f.board.tasks[3] as any).type = null;
  (f.board.tasks[0] as any).estimateHours = 12;
  await page.reload();
  await expect(page.locator("#chrome")).not.toHaveClass(/controls-open/);
  await page.locator("#operations").click();
  const legend = page.locator("#type-legend");
  // ながれでは付箋の色の凡例を出さない（知らせなくてよい文字を外す、2026-12-10）。
  // 凡例と付箋の色が同じ規則で決まることは、隠れていても computed style で確かめる。
  await expect(legend).toBeHidden();
  for (const label of ["Task", "競合調査"])
    await expect(legend).toContainText(label);
  for (const theme of ["light", "dark"]) {
    if (theme === "dark") await page.locator("#theme").click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    for (const [i, kind] of [
      [0, "task"],
      [1, "research"],
      [2, "unknown"],
      [3, "unknown"],
    ] as const) {
      expect(
        await legend
          .locator(`[data-type-kind="${kind}"] .type-legend-swatch`)
          .evaluate((e) => getComputedStyle(e).backgroundColor),
      ).toBe(
        await card(page, `t0-0-${i}`).evaluate(
          (e) => getComputedStyle(e).backgroundColor,
        ),
      );
    }
    const panel = await page.locator(".control-panel").boundingBox(),
      operations = await page.locator("#operations").boundingBox();
    // Bounding-box transforms can report 64.0000019 for the exact 64px layout.
    expect(Math.round(panel!.height * 1e4) / 1e4).toBeLessThanOrEqual(64);
    expect(operations).not.toBeNull();
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({
      path: `test-results/task-metadata-${page.viewportSize()!.width}-${theme}.png`,
      animations: "disabled",
    });
  }
  await page.locator("#operations").click();
  await expect(page.locator("#chrome")).not.toHaveClass(/controls-open/);
  await page.mouse.move(500, 300);
  // 上の帯（48px）の上ではパネルを開かず、帯のすぐ下の細い帯で開く（2026-12-10）。
  await page.mouse.move(500, 52);
  await expect(page.locator("#chrome")).toHaveClass(/controls-open/);
  // Even with both contextual rows visible, the first compact title must be
  // reachable by a normal pointer click, without force or keyboard substitution.
  const title = card(page).locator(".task-title");
  await expect
    .poll(() =>
      title.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return (
          document
            .elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
            ?.closest(".task-title") === el
        );
      }),
    )
    .toBe(true);
  await title.click();
  await expect(page.locator("#chrome")).not.toHaveClass(/controls-open/);
  await page.keyboard.press("Escape");
  expect(f.posts()).toBe(0);
  expect(f.chartReads()).toBe(0);
});

test("12h presetは見積だけautosaveし、遅いackは公開失効したfooterへ復活しない", async ({
  page,
}) => {
  const f = await ready(page);
  let release!: () => void, sent: any;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  await page.route("**/api/issues/100", async (r) => {
    sent = r.request().postDataJSON();
    await gate;
    return r.fulfill({
      json: {
        ok: true,
        issue: { ...f.board.tasks[0], estimateHours: 12, revision: "saved" },
      },
    });
  });
  await card(page).locator(".task-title").click();
  await page.locator('#estimate-hours-choices button[data-value="12"]').click();
  await expect.poll(() => sent?.estimateHours).toBe(12);
  await expect(amount(page)).toHaveText("4h");
  expect(sent).not.toHaveProperty("body");
  expect(sent).not.toHaveProperty("storyPoints");
  (f.board.scope as any).estimateHoursField = false;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(amount(page)).toHaveText("—");
  release();
  await expect(page.locator("#estimate-hours-editor")).toBeHidden();
  await expect(amount(page)).toHaveText("—");
  expect(f.chartReads()).toBe(0);
});

test("12h追加の明示選択はmetadataだけを自動保存し、付箋と再訪に同じ12hを示す", async ({
  page,
}) => {
  const f = await ready(page);
  const patches: any[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST") patches.push(r.postDataJSON());
  });
  await card(page).locator(".task-title").click();
  await page.locator('#estimate-hours-choices button[data-value="12"]').click();
  await expect.poll(f.posts).toBe(1);
  expect(patches[0].estimateHours).toBe(12);
  expect(patches[0]).not.toHaveProperty("body");
  expect(patches[0]).not.toHaveProperty("storyPoints");
  await expect(amount(page)).toHaveText("12h");
  await page.locator("#close-detail").click();
  await card(page).locator(".task-title").click();
  await expect(
    page.locator('#estimate-hours-choices button[data-value="12"]'),
  ).toHaveAttribute("aria-pressed", "true");
  expect(f.chartReads()).toBe(0);
});

for (const canonical of [4, null])
  test(`保存中と結果不明502でもfooterは確認済み見積を保持 ${canonical}`, async ({
    page,
  }) => {
    const f = await ready(page);
    (f.board.tasks[0] as any).estimateHours = canonical;
    await page.reload();
    const label = canonical === null ? "未設定" : "4h";
    let release!: () => void,
      posts = 0;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    await page.route("**/api/issues/100", async (r) => {
      posts++;
      await gate;
      return r.fulfill({
        status: 502,
        json: { error: "mutation_outcome_unresolved", ambiguous: true },
      });
    });
    await card(page).locator(".task-title").click();
    await page
      .locator('#estimate-hours-choices button[data-value="12"]')
      .click();
    await expect.poll(() => posts).toBe(1);
    await expect(amount(page)).toHaveText(label);
    release();
    await expect(page.locator("#detail-error")).toBeVisible();
    await expect(amount(page)).toHaveText(label);
    await page.locator("#close-detail").click();
    await expect(amount(page)).toHaveText(label);
    expect(posts).toBe(1);
  });

test("avatar画像失敗でもfallbackと時間footerを2x2に残す", async ({ page }) => {
  await page.route("https://avatars.githubusercontent.com/**", (r) =>
    r.abort(),
  );
  const f = await ready(page);
  const avatar = card(page).locator(".avatar").first();
  await expect(avatar).toBeVisible();
  await expect(avatar.locator("img")).toHaveCount(0);
  await expect(avatar).toContainText("検");
  await expect(amount(page)).toHaveText("4h");
  const box = await avatar.boundingBox(),
    value = await amount(page).boundingBox();
  expect(box!.height).toBeGreaterThanOrEqual(16);
  expect(box!.x + box!.width).toBeLessThanOrEqual(value!.x);
  expect(f.posts()).toBe(0);
});

test("コメントがある付箋だけ吹き出しと件数を出し、担当者と見積に重ねない（#72）", async ({
  page,
}) => {
  const f = await ready(page);
  const people = ["first", "second", "third"].map((login) => ({
    login,
    name: login,
    avatarUrl: "",
  }));
  [3, 0, undefined, 120, -1].forEach((value, i) => {
    Object.assign(f.board.tasks[i], { commentCount: value, assignees: people });
  });
  // 最も狭い組み合わせ: 3 人担当・99+・見積「未設定」。
  (f.board.tasks[3] as any).estimateHours = null;
  await page.reload();
  const bubble = (id: string) => card(page, id).locator(".task-comments");
  await expect(bubble("t0-0-0")).toHaveAttribute("aria-label", "コメント 3件");
  await expect(bubble("t0-0-0")).toHaveText("3");
  await expect(bubble("t0-0-3")).toHaveText("99+");
  await expect(bubble("t0-0-3")).toHaveAttribute(
    "aria-label",
    "コメント 120件",
  );
  for (const id of ["t0-0-1", "t0-0-2", "t0-0-4"])
    await expect(bubble(id)).toHaveCount(0);
  for (const id of ["t0-0-0", "t0-0-3"]) {
    const box = await card(page, id).evaluate((task) => {
      const r = (s: string) => task.querySelector(s)!.getBoundingClientRect();
      const [b, p, c, v] = [
        task.getBoundingClientRect(),
        r(".person"),
        r(".task-comments"),
        r(".task-estimate"),
      ];
      const person = task.querySelector(".person")!;
      return (
        person.scrollWidth <= person.clientWidth &&
        p.right <= c.left &&
        c.right <= v.left &&
        v.right <= b.right &&
        c.bottom <= b.bottom &&
        c.height >= 12
      );
    });
    expect(box).toBe(true);
  }
  // 45 秒の同期と同じ再取得で件数が更新され、0 件になれば消える。
  f.board.tasks[0].commentCount = 4;
  f.board.tasks[3].commentCount = 0;
  await page.locator("#operations").click();
  await page.locator("#refresh").click();
  await expect(bubble("t0-0-0")).toHaveText("4");
  await expect(bubble("t0-0-3")).toHaveCount(0);
  expect(f.posts()).toBe(0);
});

test("オープンな PR がある付箋にだけ PR の印を出し、マージ後の再取得で消える（#333）", async ({
  page,
}) => {
  const f = await ready(page);
  const people = ["first", "second", "third"].map((login) => ({
    login,
    name: login,
    avatarUrl: "",
  }));
  const prs = [
    { open: 1, draft: 0, more: false },
    { open: 0, draft: 1, more: false },
    { open: 0, draft: 0, more: false },
    { open: 2, draft: 1, more: false },
    undefined,
  ];
  prs.forEach((linkedPrs, i) =>
    Object.assign(f.board.tasks[i], {
      linkedPrs,
      assignees: people,
      commentCount: i === 3 ? 120 : undefined,
    }),
  );
  // 最も狭い組み合わせ: 3 人担当・PR の印・99+・見積「未設定」。
  (f.board.tasks[3] as any).estimateHours = null;
  const mark = (id: string) => card(page, id).locator(".task-prs");
  for (const size of [
    { width: 1920, height: 1080 },
    { width: 2560, height: 1440 },
  ]) {
    await page.setViewportSize(size);
    await page.reload();
    await expect(mark("t0-0-0")).toHaveAttribute(
      "aria-label",
      "オープンな PR 1件・ドラフト 0件",
    );
    await expect(mark("t0-0-0")).toHaveAttribute("data-kind", "open");
    await expect(mark("t0-0-0")).toHaveText("");
    await expect(mark("t0-0-1")).toHaveAttribute("data-kind", "draft");
    await expect(mark("t0-0-3")).toHaveAttribute(
      "aria-label",
      "オープンな PR 2件・ドラフト 1件",
    );
    for (const id of ["t0-0-2", "t0-0-4"])
      await expect(mark(id)).toHaveCount(0);
    await expect(card(page, "t0-0-0").locator(".task-prs[title]")).toHaveCount(
      0,
    );
    for (const id of ["t0-0-0", "t0-0-1", "t0-0-3"]) {
      const fits = await card(page, id).evaluate((task) => {
        const r = (s: string) => task.querySelector(s)?.getBoundingClientRect();
        const [b, p, m, c, v] = [
          task.getBoundingClientRect(),
          r(".person")!,
          r(".task-prs")!,
          r(".task-comments"),
          r(".task-estimate")!,
        ];
        const person = task.querySelector(".person")!;
        return (
          person.scrollWidth <= person.clientWidth &&
          p.right <= m.left &&
          m.right <= (c ?? v).left &&
          (!c || c.right <= v.left) &&
          v.right <= b.right &&
          m.bottom <= b.bottom &&
          m.height >= 12
        );
      });
      expect(fits, `${id} ${size.width}`).toBe(true);
    }
  }
  // マージされると次の読み込み（45 秒の同期と同じ再取得）で印が消える。
  f.board.tasks[0].linkedPrs = { open: 0, draft: 0, more: false };
  await page.locator("#operations").click();
  await page.locator("#refresh").click();
  await expect(mark("t0-0-0")).toHaveCount(0);
  await expect(mark("t0-0-3")).toHaveCount(1);
  expect(f.posts()).toBe(0);
});

test("担当者以外が最後にコメントした付箋・PBI に返事待ちの印を出し、担当者が返すと消える（#327）", async ({
  page,
}) => {
  const f = await ready(page);
  const people = ["first", "second", "third"].map((login) => ({
    login,
    name: login,
    avatarUrl: "",
  }));
  const at = new Date(Date.now() - 2 * 86400000).toISOString();
  const by = (login: string | null, bot = false) => ({ at, login, bot });
  const cases: [any, any?][] = [
    [by("asker")], // 返事待ち
    [by("First")], // 担当者（大文字小文字は区別しない）
    [by("ci", true)], // bot
    [by("asker"), { assignees: [] }], // 担当者なし
    [by("asker"), { state: "CLOSED" }], // Close 済み
  ];
  cases.forEach(([lastComment, extra], i) =>
    Object.assign(f.board.tasks[i], {
      lastComment,
      assignees: people,
      commentCount: i === 0 ? 120 : 2,
      ...extra,
    }),
  );
  // 最も狭い組み合わせ: 3 人担当・PR の印・99+・見積「未設定」・返事待ち。
  Object.assign(f.board.tasks[0], {
    linkedPrs: { open: 1, draft: 0, more: false },
    estimateHours: null,
  });
  Object.assign(f.board.lanes[0], { lastComment: by("asker") });
  Object.assign(f.board.lanes[1], { lastComment: by("tester") });
  const bubble = (id: string) => card(page, id).locator(".task-comments");
  const waiting = (id: string) =>
    card(page, id).locator('.task-comments[data-awaiting-reply="true"]');
  const pbiWait = (i: number) =>
    page.locator(`[data-pbi-row="p${i}"] .pbi-reply-wait`);
  for (const size of [
    { width: 1920, height: 1080 },
    { width: 2560, height: 1440 },
  ]) {
    await page.setViewportSize(size);
    await page.reload();
    await expect(waiting("t0-0-0")).toHaveCount(1);
    await expect(bubble("t0-0-0")).toHaveAttribute(
      "aria-label",
      "コメント 120件・返事待ち（担当者以外 @asker の最後のコメントから 2日）",
    );
    await expect(card(page, "t0-0-0")).toHaveAttribute(
      "aria-label",
      /返事待ち/,
    );
    for (const id of ["t0-0-1", "t0-0-2", "t0-0-3", "t0-0-4"])
      await expect(waiting(id)).toHaveCount(0);
    await expect(bubble("t0-0-1")).toHaveAttribute(
      "aria-label",
      "コメント 2件",
    );
    await expect(pbiWait(0)).toHaveText("返事待ち 2日");
    await expect(pbiWait(1)).toHaveCount(0);
    // 下段の担当者・PR の印・吹き出し・見積が重ならず、担当者の欄を削らない。
    const fits = await card(page, "t0-0-0").evaluate((task) => {
      const r = (s: string) => task.querySelector(s)!.getBoundingClientRect();
      const [b, p, m, c, v] = [
        task.getBoundingClientRect(),
        r(".person"),
        r(".task-prs"),
        r(".task-comments"),
        r(".task-estimate"),
      ];
      const person = task.querySelector(".person")!;
      return (
        person.scrollWidth <= person.clientWidth &&
        p.right <= m.left &&
        m.right <= c.left &&
        c.right <= v.left &&
        v.right <= b.right &&
        c.bottom <= b.bottom
      );
    });
    expect(fits, `${size.width}`).toBe(true);
    // PBI 行の印は担当者・SP と重ならず、行の中に収まる。
    const row = await page.locator('[data-pbi-row="p0"]').evaluate((cell) => {
      const w = cell.querySelector(".pbi-reply-wait")!.getBoundingClientRect();
      const a = cell.querySelector(".pbi-assignees")!.getBoundingClientRect();
      const c = cell.getBoundingClientRect();
      return w.right <= a.left && w.left >= c.left && w.bottom <= c.bottom;
    });
    expect(row, `${size.width}`).toBe(true);
  }
  // 全画面（閲覧モード）でも印は見える。
  await page.evaluate(() => document.documentElement.requestFullscreen());
  await expect
    .poll(() => page.evaluate(() => !!document.fullscreenElement))
    .toBe(true);
  await expect(waiting("t0-0-0")).toBeVisible();
  await expect(pbiWait(0)).toBeVisible();
  await page.evaluate(() => document.exitFullscreen());
  // 担当者が返すと次の読み込み（45 秒の同期と同じ再取得）で消える。
  f.board.tasks[0].lastComment = by("second");
  f.board.lanes[0].lastComment = by("tester");
  await page.locator("#operations").click();
  await page.locator("#refresh").click();
  await expect(waiting("t0-0-0")).toHaveCount(0);
  await expect(pbiWait(0)).toHaveCount(0);
  expect(f.posts()).toBe(0);
});

test("ラベルは詳細に読み取り専用のチップで出し、検索でラベル名に当たる（#334）", async ({
  page,
}) => {
  const f = await ready(page);
  Object.assign(f.board.tasks[0], {
    labels: [
      { name: "claimed", color: "0e8a16" },
      { name: "bug", color: "d73a4a" },
    ],
  });
  Object.assign(f.board.tasks[1], {
    labels: [{ name: "P2", color: "fbca04" }],
    labelsMore: true,
  });
  (f.board.tasks[2] as any).labels = [];
  const chips = page.locator("#detail-labels li");
  for (const size of [
    { width: 1920, height: 1080 },
    { width: 2560, height: 1440 },
  ]) {
    await page.setViewportSize(size);
    await page.reload();
    await card(page).locator(".task-title").click();
    await expect(page.locator("#detail-labels")).toBeVisible();
    await expect(chips).toHaveText(["claimed", "bug"]);
    // 読み取り専用: 押せる部品・Tab の止まり先を増やさない。
    await expect(
      page.locator("#detail-labels button, #detail-labels [tabindex]"),
    ).toHaveCount(0);
    const fits = await page.locator("#detail-labels").evaluate((root) => {
      const side = root.closest(".form-row")!.getBoundingClientRect();
      return [...root.querySelectorAll("li")].every((li) => {
        const r = li.getBoundingClientRect();
        return r.left >= side.left && r.right <= side.right && r.height >= 16;
      });
    });
    expect(fits, `${size.width}`).toBe(true);
    await page.locator("#close-detail").click();
    await card(page, "t0-0-1").locator(".task-title").click();
    await expect(chips).toHaveText(["P2", "ほかにもあり（GitHub で確認）"]);
    await page.locator("#close-detail").click();
    // ラベルが 0 件・読めない Issue では欄ごと出さない。
    for (const id of ["t0-0-2", "t0-0-3"]) {
      await card(page, id).locator(".task-title").click();
      await expect(page.locator("#detail-labels")).toBeHidden();
      await page.locator("#close-detail").click();
    }
  }
  await page.locator("#operations").click();
  await page.locator("#search").fill("claimed");
  await expect(page.locator("[data-task]")).toHaveCount(1);
  await expect(card(page)).toBeVisible();
  await page.locator("#search").fill("P2");
  await expect(page.locator("[data-task]")).toHaveCount(1);
  await expect(card(page, "t0-0-1")).toBeVisible();
  await page.locator("#search").fill("");
  await expect(page.locator("[data-task]").first()).toBeVisible();
  expect(f.posts()).toBe(0);
});
