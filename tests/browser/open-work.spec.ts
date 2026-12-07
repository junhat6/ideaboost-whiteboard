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
  const item = dialog.locator(".open-work-item");
  await expect(item).toHaveCount(1);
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
