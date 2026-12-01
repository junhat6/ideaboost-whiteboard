import { test, expect, type Page } from "@playwright/test";
import { setup } from "./fixtures";

// 契約: 操作バーの切替（初期 OFF・Y キー）で、前の学校日の最終観測から
// 動いた・完了した・追加された付箋に印を付ける。観測が無い日は「未観測」と出して
// 印を付けない。切替を押すまで観測を読まない（ボードの読み込みを増やさない）。
// 前の学校日の後にコメントが付いた付箋は吹き出しを強調し、読めなければ 0 件と断定しない（#81）。
// Doing・Wait のまま 2 学校日以上動いていない付箋には「停滞 N日」を付け、帯は付けない（#97）。
const toggle = (page: Page) => page.locator("#highlight-daily");
const card = (page: Page, id: string) => page.locator(`[data-task="${id}"]`);

async function ready(page: Page, daily: unknown, status = 200) {
  const f = await setup(page);
  let reads = 0;
  await page.route(/\/api\/burndown(?:\?.*)?$/, (route) => {
    expect(route.request().method()).toBe("GET");
    expect(new URL(route.request().url()).searchParams.get("comments")).toBe(
      "1",
    );
    reads++;
    return route.fulfill({
      status,
      json:
        status === 200
          ? { ok: true, daily }
          : { error: status === 403 ? "scope_not_public" : "unavailable" },
    });
  });
  (f.board.scope as any).estimateHoursField = true;
  for (const task of f.board.tasks)
    Object.assign(task, { subIssueCount: 0, estimateHours: 1 });
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await expect(toggle(page)).toBeAttached();
  await expect(toggle(page)).not.toHaveAttribute("hidden", "");
  return { ...f, dailyReads: () => reads };
}
async function shortcut(page: Page) {
  await page.locator("#operations").focus();
  await page.keyboard.press("y");
}

test("Y で前の学校日から動いた・完了・追加の付箋に印を付け、もう一度で消す", async ({
  page,
}) => {
  const f = await ready(page, {
    day: "2026-11-27",
    basis: "school-days",
    observedAt: "2026-11-27T09:00:00Z",
    changes: {
      "t0-1-0": { kind: "moved", from: "未整理" },
      "t0-3-0": { kind: "completed", from: "レビュー中" },
      "t1-0-0": { kind: "added", from: null },
      // 表示していない PBI（7 件目）の付箋は数えない。
      "t6-0-0": { kind: "moved", from: "未整理" },
    },
    comments: [],
  });
  await expect(toggle(page)).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator(".daily-changed")).toHaveCount(0);
  expect(f.dailyReads()).toBe(0);
  const reads = f.reads();
  await shortcut(page);
  await expect(toggle(page)).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".daily-changed")).toHaveCount(3);
  await expect(card(page, "t0-1-0").locator(".daily-cue")).toHaveText("移動");
  await expect(card(page, "t0-1-0").locator(".daily-cue")).toHaveAttribute(
    "aria-label",
    "前の学校日から Status が変化（11/27 は 未整理）",
  );
  await expect(card(page, "t0-3-0").locator(".daily-cue")).toHaveText("完了");
  await expect(card(page, "t1-0-0").locator(".daily-cue")).toHaveText("追加");
  await expect(page.locator(".board-head .daily-summary")).toHaveText(
    "11/27→ 移動1・完了1・追加1",
  );
  // 印は付箋の中に収まり、見積の表示を隠さない。
  const box = (await card(page, "t0-1-0").boundingBox())!,
    cue = (await card(page, "t0-1-0").locator(".daily-cue").boundingBox())!;
  expect(cue.x + cue.width).toBeLessThanOrEqual(box.x + box.width);
  // 見出しの集計は省略記号で切らない。
  expect(
    await page
      .locator(".board-head .daily-summary")
      .evaluate(
        (n) =>
          n.scrollWidth <= n.clientWidth && n.scrollHeight <= n.clientHeight,
      ),
  ).toBe(true);
  await expect(card(page, "t0-1-0").locator(".estimate-value")).toHaveText(
    "1h",
  );
  // ボードの再取得をしても印は付け直される。
  await page.locator("#operations").click();
  await page.locator("#refresh").click();
  await expect(page.locator(".daily-changed")).toHaveCount(3);
  expect(f.dailyReads()).toBe(1);
  expect(f.reads()).toBeGreaterThan(reads);
  await shortcut(page);
  await expect(toggle(page)).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator(".daily-changed, .daily-cue")).toHaveCount(0);
  await expect(page.locator(".board-head .daily-summary")).toBeHidden();
});

test("前の学校日の後にコメントが付いた付箋は吹き出しを強調し、Status の印と両方読める", async ({
  page,
}) => {
  const f = await setup(page);
  await page.route(/\/api\/burndown(?:\?.*)?$/, (route) =>
    route.fulfill({
      json: {
        ok: true,
        daily: {
          day: "2026-11-27",
          basis: "school-days",
          observedAt: "2026-11-27T09:00:00Z",
          changes: { "t0-1-0": { kind: "moved", from: "未整理" } },
          // 吹き出しが無い（件数を読めていない）t0-2-0 は語の印で示す。
          comments: ["t0-1-0", "t0-0-0", "t0-2-0", "t6-0-0"],
        },
      },
    }),
  );
  (f.board.scope as any).estimateHoursField = true;
  for (const task of f.board.tasks)
    Object.assign(task, {
      subIssueCount: 0,
      estimateHours: 1,
      ...(["t0-0-0", "t0-1-0"].includes(task.id) ? { commentCount: 3 } : {}),
    });
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await shortcut(page);
  await expect(page.locator(".board-head .daily-summary")).toHaveText(
    "11/27→ 移動1・コメント3",
  );
  const moved = card(page, "t0-1-0");
  await expect(moved.locator(".daily-cue")).toHaveText("移動");
  const bubble = moved.locator(".task-comments.daily-comment");
  await expect(bubble).toHaveAttribute(
    "aria-label",
    "コメント 3件・前の学校日の後に新しいコメント（11/27 より後）",
  );
  await expect(bubble).toContainText("新");
  // 2 つの印・吹き出し・見積が付箋の中で重ならない。
  const boxes = await Promise.all(
    [".daily-cue", ".task-comments", ".task-estimate"].map(
      async (selector) => (await moved.locator(selector).boundingBox())!,
    ),
  );
  const outer = (await moved.boundingBox())!;
  for (let i = 0; i < boxes.length; i++) {
    expect(boxes[i].x + boxes[i].width).toBeLessThanOrEqual(
      outer.x + outer.width,
    );
    if (i)
      expect(boxes[i - 1].x + boxes[i - 1].width).toBeLessThanOrEqual(
        boxes[i].x,
      );
  }
  await expect(card(page, "t0-0-0")).toHaveClass(/daily-changed/);
  await expect(card(page, "t0-2-0").locator(".daily-comment-cue")).toHaveText(
    "コメント",
  );
  await shortcut(page);
  await expect(
    page.locator(".daily-comment, .daily-comment-new, .daily-cue"),
  ).toHaveCount(0);
  await expect(moved.locator(".task-comments")).toHaveAttribute(
    "aria-label",
    "コメント 3件",
  );
});

test("Doing・Wait のまま動いていない付箋に停滞の日数を出し、ToDo や動いた付箋には付けない", async ({
  page,
}) => {
  await ready(page, {
    day: "2026-11-27",
    basis: "school-days",
    observedAt: "2026-11-27T09:00:00Z",
    changes: { "t0-1-0": { kind: "moved", from: "未整理" } },
    comments: [],
    stale: {
      // 動いた付箋（サーバーの不整合）・ToDo・表示外の PBI は数えない。
      "t0-1-0": { days: 2, since: "2026-11-26" },
      "t0-0-0": { days: 4, since: "2026-11-24" },
      "t1-1-0": { days: 3, since: "2026-11-25" },
      "t1-2-0": { days: 2, since: "2026-11-26" },
      "t6-1-0": { days: 2, since: "2026-11-26" },
    },
  });
  await shortcut(page);
  await expect(page.locator(".board-head .daily-summary")).toHaveText(
    "11/27→ 移動1・停滞2",
  );
  await expect(page.locator('[data-daily-kind="stale"]')).toHaveCount(2);
  const doing = card(page, "t1-1-0");
  await expect(doing.locator(".daily-cue")).toHaveText("停滞3日");
  await expect(doing.locator(".daily-cue")).toHaveAttribute(
    "aria-label",
    "作業中 のまま 3 学校日（11/25 の観測から変化なし）",
  );
  await expect(doing).not.toHaveClass(/daily-changed/);
  await expect(card(page, "t1-2-0").locator(".daily-cue")).toHaveText(
    "停滞2日",
  );
  await expect(card(page, "t0-1-0").locator(".daily-cue")).toHaveText("移動");
  await expect(card(page, "t0-0-0").locator(".daily-cue")).toHaveCount(0);
  // 動いた印と色で区別し、印は付箋の中に収まる。
  const colors = await Promise.all(
    ["t0-1-0", "t1-1-0"].map((id) =>
      card(page, id)
        .locator(".daily-cue")
        .evaluate((n) => getComputedStyle(n).color),
    ),
  );
  expect(colors[0]).not.toBe(colors[1]);
  const box = (await doing.boundingBox())!,
    cue = (await doing.locator(".daily-cue").boundingBox())!;
  expect(cue.x + cue.width).toBeLessThanOrEqual(box.x + box.width);
  await shortcut(page);
  await expect(page.locator(".daily-cue")).toHaveCount(0);
  await expect(page.locator("[data-daily-kind]")).toHaveCount(0);
});

test("コメントを読めないときは 0 件と断定しない", async ({ page }) => {
  await ready(page, {
    day: "2026-11-27",
    basis: "school-days",
    observedAt: "2026-11-27T09:00:00Z",
    changes: {},
    comments: null,
  });
  await shortcut(page);
  await expect(page.locator(".board-head .daily-summary")).toHaveText(
    "11/27から Status の変化なし・コメントは読めません",
  );
  await expect(page.locator(".daily-changed")).toHaveCount(0);
});

test("前の学校日が未観測なら断定せず、印を付けない", async ({ page }) => {
  await ready(page, {
    day: "2026-11-27",
    basis: "school-days",
    observedAt: null,
    changes: null,
  });
  await shortcut(page);
  await expect(page.locator(".board-head .daily-summary")).toHaveText(
    "11/27 は未観測",
  );
  await expect(page.locator(".daily-changed")).toHaveCount(0);
});

test("観測を読めないときは理由を出し、印を付けない", async ({ page }) => {
  await ready(page, null, 403);
  await shortcut(page);
  await expect(page.locator(".board-head .daily-summary")).toHaveText(
    "前日の観測を表示できません",
  );
  await expect(page.locator(".daily-changed")).toHaveCount(0);
});

test("見積時間の field を読めない構成では切替を出さない", async ({ page }) => {
  const f = await setup(page);
  (f.board.scope as any).estimateHoursField = false;
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await expect(toggle(page)).toHaveAttribute("hidden", "");
  await page.locator("#operations").focus();
  await page.keyboard.press("y");
  await expect(page.locator(".daily-changed")).toHaveCount(0);
});

// 契約（#171）: 強調 ON の間、詳細のコメント一覧で付箋の強調と同じ基準（サーバーの commentsSince）
// より後に作られたコメントに文字の「新着」を付ける。「さらに読み込む」で足した分にも付け、
// 基準が無い（未観測）・強調 OFF のときは付けない（全件を新着にしない）。
const comment = (id: number, createdAt: string) => ({
  id,
  body: `コメント${id}`,
  url: `https://github.com/engineer-first/idea-boost/issues/100#issuecomment-${id}`,
  createdAt,
  author: { login: "tester", type: "User" },
});
async function routeComments(page: Page) {
  await page.route("**/api/issues/*/comments*", (route) =>
    new URL(route.request().url()).searchParams.get("page") === "2"
      ? route.fulfill({
          json: {
            comments: [comment(3, "2026-11-28T00:00:00Z")],
            nextPage: null,
          },
        })
      : route.fulfill({
          json: {
            comments: [
              comment(1, "2026-11-27T14:59:59Z"),
              comment(2, "2026-11-27T15:00:01Z"),
            ],
            nextPage: 2,
          },
        }),
  );
}
const article = (page: Page, id: number) =>
  page.locator(`.issue-comment[data-comment-id="${id}"]`);

test("詳細のコメント一覧で、前の学校日の後のコメントに「新着」を付け、さらに読み込んだ分にも付ける", async ({
  page,
}) => {
  await ready(page, {
    day: "2026-11-27",
    basis: "school-days",
    observedAt: "2026-11-27T09:00:00Z",
    changes: {},
    comments: [],
    commentsSince: "2026-11-27T15:00:00.000Z",
  });
  await routeComments(page);
  await shortcut(page);
  await expect(page.locator(".board-head .daily-summary")).toHaveText(
    "11/27から変化なし",
  );
  await page.locator(".task-title").first().click();
  await expect(article(page, 2)).toBeVisible();
  await expect(article(page, 1).locator(".comment-new-mark")).toHaveCount(0);
  const mark = article(page, 2).locator(".comment-new-mark");
  await expect(mark).toHaveText("新着");
  await expect(mark).toHaveAttribute(
    "title",
    "前の学校日（11/27）の後のコメント",
  );
  // 見出しの一部として読み上げられる（色だけに頼らない）。
  await expect(article(page, 2).locator("header")).toContainText("新着");
  await page.locator("#comments-more").click();
  await expect(article(page, 3).locator(".comment-new-mark")).toHaveText(
    "新着",
  );
  await expect(page.locator(".comment-new-mark")).toHaveCount(2);
});

test("前の学校日が未観測・強調 OFF なら詳細のコメントに「新着」を付けない", async ({
  page,
}) => {
  await ready(page, {
    day: "2026-11-27",
    basis: "school-days",
    observedAt: null,
    changes: null,
    comments: null,
    commentsSince: null,
  });
  await routeComments(page);
  await page.locator(".task-title").first().click();
  await expect(article(page, 2)).toBeVisible();
  await expect(page.locator(".comment-new-mark")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await shortcut(page);
  await expect(page.locator(".board-head .daily-summary")).toHaveText(
    "11/27 は未観測",
  );
  await page.locator(".task-title").first().click();
  await expect(article(page, 2)).toBeVisible();
  await expect(page.locator(".comment-new-mark")).toHaveCount(0);
});
