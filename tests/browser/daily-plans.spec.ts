import { test, expect, type Page } from "@playwright/test";

// デイリーのヘッダーの「みんなのやること」（#288 の一部）。API は route で置き換え、実チームのデータは使わない。
function daily(page: Page) {
  const requests: string[] = [];
  page.route("**/api/daily**", (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("view") === "plans") {
      requests.push(url.search);
      return route.fulfill({
        json: {
          ok: true,
          view: "plans",
          date: "2026-12-03",
          today: "2026-12-03",
          roster: ["alice", "bob"],
          settings: {
            rev: 1,
            order: [],
            members: { alice: { name: "ありす" } },
          },
          plans: [
            {
              login: "alice",
              date: "2026-12-03",
              items: [
                {
                  text: "#12 ログインを直す",
                  refs: [12],
                  count: 3,
                  since: "2026-12-01",
                },
                {
                  text: "会場を予約する",
                  refs: [],
                  count: 1,
                  since: "2026-12-03",
                },
              ],
              more: 0,
              dropped: {
                date: "2026-12-02",
                items: [{ text: "#31 を調べる", refs: [31] }],
              },
            },
            {
              login: "bob",
              date: "2026-12-02",
              items: [
                {
                  text: "テストを書く",
                  refs: [],
                  count: 1,
                  since: "2026-12-02",
                },
              ],
              more: 0,
            },
          ],
        },
      });
    }
    return route.fulfill({
      json: {
        ok: true,
        today: "2026-12-03",
        roster: ["alice", "bob"],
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
    });
  });
  page.route("**/api/board", (route) =>
    route.fulfill({
      json: { assigneeOptions: [{ login: "bob", name: "Bob B" }] },
    }),
  );
  page.route("**/api/current-sprint", (route) =>
    route.fulfill({ json: { ok: true, status: "none" } }),
  );
  return requests;
}

test("T でみんなのやることを開き、続けて言っている項目に回数を出し、#番号をリンクにする。Esc で閉じる", async ({
  page,
}) => {
  const requests = daily(page);
  await page.goto("/daily");
  const toggle = page.locator("#plans-toggle");
  await expect(toggle).toBeVisible();
  // 基準日は画面で開いている日。daily.js が日付を入れてから開く。
  await expect(page.locator("#date")).toHaveValue("2026-12-03");
  await page.locator("body").press("t");
  const panel = page.locator("#plans-panel");
  await expect(panel).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect.poll(() => requests.at(-1)).toBe("?view=plans&date=2026-12-03");
  const alice = panel.locator('[data-login="alice"]');
  await expect(alice).toContainText("ありす");
  await expect(alice.locator(".plans-count")).toHaveText("12/1 から 3 回目");
  await expect(alice.getByRole("link", { name: "#12" })).toHaveAttribute(
    "href",
    "https://github.com/engineer-first/idea-boost/issues/12",
  );
  // 1 回目の項目には回数を出さない。最後に言った日が基準日でなければ、その日を添える。
  await expect(alice.locator("li").nth(1).locator(".plans-count")).toHaveCount(
    0,
  );
  // 前に言ったのに、その後の話に出てこない項目は、日付を添えて薄く残す。
  const dropped = alice.locator(".plans-dropped");
  await expect(dropped).toContainText("12/2 に言って、その後出てこない");
  await expect(dropped.getByRole("link", { name: "#31" })).toBeVisible();
  const bob = panel.locator('[data-login="bob"]');
  await expect(bob.locator(".plans-dropped")).toHaveCount(0);
  await expect(bob).toContainText("Bob B");
  await expect(bob).toContainText("12/2 に言ったこと");
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(toggle).toBeFocused();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
});

test("読み込めないときは空と言わず、読み込めなかったと出す", async ({
  page,
}) => {
  daily(page);
  await page.route("**/api/daily?view=plans**", (route) =>
    route.fulfill({
      status: 503,
      json: { ok: false, error: "service_unavailable" },
    }),
  );
  await page.goto("/daily");
  await page.locator("#plans-toggle").click();
  await expect(page.locator("#plans-panel")).toContainText(
    "読み込めませんでした",
  );
});

// この Sprint でやったこと（#306）: R で同じ面の切り替えを開き、Sprint の開始日の翌日から開いている日までを読む。
test("R でこの Sprint でやったことを開き、Sprint の期間で読み、項目の回数を出して Markdown でコピーする。T で切り替える", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  daily(page);
  const done: string[] = [];
  await page.route("**/api/daily?view=done**", (route) => {
    done.push(new URL(route.request().url()).search);
    return route.fulfill({
      json: {
        ok: true,
        view: "done",
        from: "2026-11-30",
        date: "2026-12-03",
        today: "2026-12-03",
        roster: ["alice", "bob"],
        settings: { rev: 1, order: [], members: { alice: { name: "ありす" } } },
        dates: ["2026-12-01", "2026-12-03"],
        done: [
          {
            login: "alice",
            days: 2,
            items: [
              {
                text: "#12 ログインを直した",
                refs: [12],
                first: "2026-12-01",
                last: "2026-12-03",
                times: 2,
              },
              {
                text: "会場の予約",
                refs: [],
                first: "2026-12-03",
                last: "2026-12-03",
                times: 1,
              },
            ],
            more: 0,
          },
          { login: "bob", days: 0, items: [], more: 0 },
        ],
      },
    });
  });
  await page.route("**/api/current-sprint", (route) =>
    route.fulfill({
      json: {
        ok: true,
        status: "current",
        currentSprint: {
          number: 7,
          title: "Sprint 7",
          // JST 11/30 0:00 開始、12/8 0:00 終わり（排他的）。
          startAt: "2026-11-29T15:00:00Z",
          endAt: "2026-12-07T15:00:00Z",
          goal: null,
        },
      },
    }),
  );
  await page.route("**/api/burndown**", (route) =>
    route.fulfill({ status: 404, json: { ok: false } }),
  );
  await page.goto("/daily");
  await expect(page.locator("#date")).toHaveValue("2026-12-03");
  await page.locator("body").press("r");
  const panel = page.locator("#plans-panel");
  await expect(panel.locator("h2")).toHaveText("この Sprint でやったこと");
  await expect
    .poll(() => done.at(-1))
    .toBe("?view=done&from=2026-11-30&date=2026-12-03");
  await expect(panel.locator('[data-plans-mode="done"]')).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(panel.locator(".plans-note")).toContainText(
    "Sprint 7 のデイリー（12/1〜12/3）",
  );
  const alice = panel.locator('[data-login="alice"]');
  await expect(alice).toContainText("ありす");
  await expect(alice).toContainText("記入 2 日");
  await expect(alice.locator(".plans-count")).toHaveText("12/1〜12/3 に 2 回");
  await expect(alice.locator(".plans-day")).toHaveText("12/3");
  await expect(alice.getByRole("link", { name: "#12" })).toBeVisible();
  await expect(panel.locator('[data-login="bob"]')).toContainText(
    "「昨日やったこと」がありません",
  );
  await panel.getByRole("button", { name: "Markdown でコピー" }).click();
  await expect(panel.locator(".plans-copied")).toHaveText("コピーしました");
  const text = await page.evaluate(() => navigator.clipboard.readText());
  expect(text).toContain(
    "## この Sprint でやったこと（Sprint 7、デイリー 12/1〜12/3）",
  );
  expect(text).toContain(
    "### ありす\n- #12 ログインを直した（12/1〜12/3 に 2 回）\n- 会場の予約（12/3）",
  );
  // 面の中の切り替えで いまのやること に戻っても閉じない。T でも同じ面へ切り替わり、もう一度 T で閉じる。
  await panel.getByRole("button", { name: "いまのやること" }).click();
  await expect(panel).toBeVisible();
  await expect(panel.locator("h2")).toHaveText("みんなのやること");
  await page.locator("body").press("r");
  await expect(panel.locator("h2")).toHaveText("この Sprint でやったこと");
  await page.locator("body").press("t");
  await expect(panel.locator("h2")).toHaveText("みんなのやること");
  await page.locator("body").press("t");
  await expect(panel).toBeHidden();
});

test("今の Sprint が無いときは期間を推測せず、記録も読まない", async ({
  page,
}) => {
  daily(page);
  const done: string[] = [];
  await page.route("**/api/daily?view=done**", (route) => {
    done.push(route.request().url());
    return route.abort();
  });
  await page.goto("/daily");
  await expect(page.locator("#date")).toHaveValue("2026-12-03");
  await page.locator("body").press("r");
  await expect(page.locator("#plans-panel")).toContainText(
    "今の Sprint がありません",
  );
  expect(done).toEqual([]);
});
