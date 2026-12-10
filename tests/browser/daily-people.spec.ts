import { test, expect, type Page } from "@playwright/test";

// デイリーの話し手のアイコン（2026-12-10）。今後守る契約: アイコンは Worker の控え（/api/daily/avatar）から読み、
// Discord の CDN を画面から読まない。遅延読み込み・幅と高さの指定・2x の絵を付け、読めなければ頭文字の丸に替える。
// 値は作り物で、API は route で置き換える。
const WEBP = Buffer.from(
  "UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AA/vuUAAA=",
  "base64",
);
function server(page: Page, people: Record<string, unknown>) {
  const asked: string[] = [];
  page.route("**/api/daily**", (route) =>
    route.fulfill({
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
        people,
        features: { ai: false, voice: false, github: false },
      },
    }),
  );
  page.route("**/api/daily/avatar/**", (route) => {
    asked.push(new URL(route.request().url()).pathname);
    return route.request().url().includes("/bob/")
      ? route.fulfill({ status: 404, json: { ok: false } })
      : route.fulfill({ body: WEBP, contentType: "image/webp" });
  });
  page.route("**/api/board", (route) =>
    route.fulfill({ json: { assigneeOptions: [] } }),
  );
  return asked;
}

test("話し手の一覧と今の話し手の名前の横に、控えのアイコンを出し、読めなければ頭文字の丸にする", async ({
  page,
}) => {
  const external: string[] = [];
  page.on("request", (r) => {
    if (!new URL(r.url()).hostname.match(/^(127\.0\.0\.1|localhost)$/))
      external.push(r.url());
  });
  server(page, {
    alice: { callNames: [], avatar: "api/daily/avatar/alice/96?v=0123abcd" },
    bob: { callNames: [], avatar: "api/daily/avatar/bob/96?v=89ef" },
  });
  await page.goto("/daily");
  const railIcon = page.locator('#phases [data-phase="alice"] img.avatar');
  await expect(railIcon).toHaveAttribute(
    "src",
    "api/daily/avatar/alice/96?v=0123abcd",
  );
  await expect(railIcon).toHaveAttribute(
    "srcset",
    "api/daily/avatar/alice/96?v=0123abcd 1x, api/daily/avatar/alice/192?v=0123abcd 2x",
  );
  await expect(railIcon).toHaveAttribute("loading", "lazy");
  await expect(railIcon).toHaveAttribute("width", "28");
  await expect(railIcon).toHaveAttribute("height", "28");
  // 読めなかった bob は頭文字の丸。
  await expect(
    page.locator('#phases [data-phase="bob"] .avatar.fallback'),
  ).toHaveText("b");

  await page.keyboard.press("j");
  const head = page.locator(".stage-head > img.avatar");
  await expect(head).toHaveAttribute("width", "48");
  await expect(head).toBeVisible();
  await expect(page.locator("#stage-title")).toHaveText("alice");
  expect(external).toEqual([]);
});
