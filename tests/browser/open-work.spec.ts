import { test, expect } from "@playwright/test";
import { setup } from "./fixtures";

// Issue なしの PR（2026-12-07）。Issue を作らずに進めている作業を、GitHub のオープンな PR から自動で集め、
// Doing の見出しの件数ボタンと読むだけの一覧で見せる。人の入力も書き込みも増やさない。
// 読めない・0 件なら出さない（読めないのに 0 件と言わない）。
test("Issue に紐づかない作業中の PR を Doing の見出しから一覧で開け、読めなければ出さない", async ({
  page,
}) => {
  const f = await setup(page);
  const work = {
    status: 200,
    json: {
      ok: true,
      truncated: false,
      fetchedAt: "2026-12-07T00:00:00Z",
      prs: [
        {
          number: 201,
          title: "スマホで投票をタップしやすくする",
          url: "https://github.com/engineer-first/idea-boost/pull/201",
          draft: true,
          branch: "dev/vote-tap",
          author: { login: "dev", avatarUrl: null },
          createdAt: "2026-12-05T00:00:00Z",
          updatedAt: "2026-12-06T00:00:00Z",
        },
      ],
    } as any,
  };
  await page.route("**/api/open-work", (route) =>
    route.fulfill({ status: work.status, json: work.json }),
  );
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  const chip = page.locator(".board-head .open-work-chip");
  await expect(chip).toHaveText("Issue なしの PR 1");
  await chip.click();
  const dialog = page.locator("#open-work-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(".open-work-item")).toHaveCount(1);
  const item = dialog.locator(".open-work-link");
  await expect(item).toHaveAttribute(
    "href",
    "https://github.com/engineer-first/idea-boost/pull/201",
  );
  await expect(item).toHaveAttribute("target", "_blank");
  await expect(item).toContainText("#201 スマホで投票をタップしやすくする");
  await expect(item).toContainText("Draft");
  await expect(item).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  // 読めないときは件数を出さない。
  work.status = 503;
  work.json = { ok: false };
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await expect(chip).toHaveCount(0);
  expect(f.posts()).toBe(0);
});

// PR → PBI の推定（2026-12-07）。本文などの番号がボードの PBI・子タスクを指せば、その PBI 行に「PR n（推定）」を出す。
// 外れは一覧の「直す…」で選び直せ（ボードの中だけの記録。GitHub には書かない）、推定の無い PR だけを押したときに AI へ聞く。
test("Issue なしの PR を PBI 行に推定で見せ、一覧で直せ、推定の無いものだけ押したときに AI へ聞く", async ({
  page,
}) => {
  const f = await setup(page);
  const pr = (number: number, refs: { number: number; from: string }[]) => ({
    number,
    title: `PR ${number}`,
    url: `https://github.com/engineer-first/idea-boost/pull/${number}`,
    draft: false,
    branch: `dev/pr-${number}`,
    author: { login: "dev", avatarUrl: null },
    createdAt: "2026-12-05T00:00:00Z",
    updatedAt: "2026-12-06T00:00:00Z",
    refs,
  });
  await page.route("**/api/open-work", (route) =>
    route.fulfill({
      json: {
        ok: true,
        truncated: false,
        fetchedAt: "2026-12-07T00:00:00Z",
        // #301 は子タスク #140（PBI #3 の子）を指す。#302 は手がかりなし。
        prs: [pr(301, [{ number: 140, from: "body" }]), pr(302, [])],
      },
    }),
  );
  let links: Record<string, unknown> = {};
  const writes: unknown[] = [];
  await page.route("**/api/work-trace**", async (route) => {
    const r = route.request();
    const path = new URL(r.url()).pathname;
    if (r.method() === "GET" && path.endsWith("/api/work-trace"))
      return route.fulfill({ json: { ok: true, links, ai: true } });
    if (r.method() === "POST" && path.endsWith("/link")) {
      const body = r.postDataJSON();
      writes.push(body);
      links = { ...links, [body.pr]: { pbi: body.pbi, by: "human", at: 1 } };
      return route.fulfill({ json: { ok: true, links, ai: true } });
    }
    if (r.method() === "POST" && path.endsWith("/guess")) {
      writes.push("guess");
      links = { ...links, "302": { pbi: 5, by: "ai", at: 2 } };
      return route.fulfill({ json: { ok: true, links, ai: true, asked: 1 } });
    }
    return route.fulfill({ status: 503, json: { ok: false } });
  });
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  const row = (n: number) => page.locator(`[data-pbi-row="p${n - 1}"]`);
  await expect(row(3).locator(".pr-guess-chip")).toHaveText("PR 1（推定）");
  await row(3).locator(".pr-guess-chip").click();
  const dialog = page.locator("#open-work-dialog");
  const items = dialog.locator(".open-work-item");
  await expect(items.nth(0)).toContainText("推定 #3");
  await expect(items.nth(0)).toContainText("PR の本文の番号");
  await expect(items.nth(1)).toContainText("推定なし");
  // 推定の無い 1 件だけを AI に聞く。
  const ai = dialog.locator("#open-work-ai");
  await expect(ai).toHaveText("推定の無い 1 件を AI で推定");
  await ai.click();
  await expect(items.nth(1)).toContainText("推定 #5");
  await expect(items.nth(1)).toContainText("AI の推定");
  await expect(ai).toBeHidden();
  // 外れは「直す…」で選び直す。
  await items.nth(0).locator("select").selectOption("2");
  await expect(items.nth(0)).toContainText("結び付け #2");
  await expect(items.nth(0)).toContainText("人が直した");
  expect(writes).toEqual(["guess", { pr: 301, pbi: 2 }]);
  await page.keyboard.press("Escape");
  // 人が直した結び付けは「推定」と言わない。
  await expect(row(2).locator(".pr-guess-chip")).toHaveText("PR 1");
  await expect(row(3).locator(".pr-guess-chip")).toHaveCount(0);
  expect(f.posts()).toBe(0);
});
