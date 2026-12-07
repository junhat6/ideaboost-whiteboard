import { test, expect, type Page } from "@playwright/test";
import { setup } from "./fixtures";

async function openReview(page: Page) {
  if (
    (await page.locator("#operations").getAttribute("aria-expanded")) !== "true"
  )
    await page.locator("#operations").click();
  await page.locator("#sprint-review").click();
}

// 跡から 3 行（2026-12-07、PDCA の A）。まとめの中で押したときだけ AI が 3 行を作り、同じ日は作り直さない。
// 送るのは完了・残り・滞留・抜けた数と題だけで、担当者の名前は送らない。人は各行に「試す / 見送る」を付けるだけ。
// 記録が読めない（既定の 503）ときは節ごと出さない。GitHub へは書かない。
test("跡から 3 行: 押したときだけ作り、名前を送らず、同じ日は作り直さず、各行に試す・見送るを付けられる", async ({
  page,
}) => {
  const f = await setup(page);
  const sent: any[] = [];
  let retro: any = null;
  await page.route("**/api/work-trace/retro**", async (route) => {
    const r = route.request();
    const path = new URL(r.url()).pathname;
    if (r.method() === "GET")
      return route.fulfill({
        json: { ok: true, retro, today: "2026-12-07", ai: true },
      });
    if (path.endsWith("/verdict")) {
      const b = r.postDataJSON();
      sent.push(b);
      retro = {
        ...retro,
        verdicts: retro.verdicts.map((v: any, i: number) =>
          i === b.index ? b.verdict : v,
        ),
      };
      return route.fulfill({ json: { ok: true, retro, today: "2026-12-07" } });
    }
    sent.push(r.postDataJSON());
    retro = {
      day: "2026-12-07",
      at: 1,
      lines: ["小さく出せた", "レビュー待ちが続いた", "レビューを朝に回す"],
      verdicts: [null, null, null],
    };
    return route.fulfill({
      json: { ok: true, retro, today: "2026-12-07", ai: true },
    });
  });
  Object.assign(f.board.scope, {
    milestones: [{ number: 10, title: "Sprint 10" }],
    selectedMilestone: "10",
  });
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await openReview(page);
  const section = page.locator("#sprint-retro");
  await expect(section).toBeVisible();
  const make = section.locator("#sprint-retro-make");
  await expect(make).toHaveText("3 行にまとめる");
  await make.click();
  const lines = section.locator(".sprint-retro-line");
  await expect(lines).toHaveCount(3);
  await expect(lines.nth(2)).toContainText("次に試すこと");
  await expect(lines.nth(2)).toContainText("レビューを朝に回す");
  // 同じ日はもう作らない。
  await expect(make).toBeHidden();
  await expect(section.locator("#sprint-retro-status")).toContainText(
    "今日はもう作り直しません",
  );
  expect(sent[0].milestone).toBe(10);
  expect(sent[0].facts.pbis.length).toBeGreaterThan(0);
  // 担当者の名前・login を送らない。
  expect(JSON.stringify(sent[0])).not.toMatch(/検証担当者|tester/);
  await lines.nth(2).getByRole("button", { name: "試す" }).click();
  await expect(
    lines.nth(2).getByRole("button", { name: "試す" }),
  ).toHaveAttribute("aria-pressed", "true");
  expect(sent[1]).toEqual({
    milestone: 10,
    day: "2026-12-07",
    index: 2,
    verdict: "adopt",
  });
  expect(f.posts()).toBe(0);
});
