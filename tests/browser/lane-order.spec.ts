// PBI の優先順の並べ替え（ADR 023）。▲▼ と Alt+↑/↓、⤒ と Alt+Shift+↑（#189）、送信中の抑止、競合の案内、6 PBI 表示の維持。
import { test, expect, type Page } from "@playwright/test";
import { setup } from "./fixtures";

type Ctx = Awaited<ReturnType<typeof setup>>;
async function routeMoves(
  page: Page,
  ctx: Ctx,
  respond: "ok" | "conflict" | "slow" = "ok",
) {
  const bodies: any[] = [];
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/issues/*/position", async (route) => {
    const body = route.request().postDataJSON();
    bodies.push({ url: new URL(route.request().url()).pathname, body });
    if (respond === "conflict")
      return route.fulfill({
        status: 409,
        json: { ok: false, error: "conflict", ambiguous: false },
      });
    if (respond === "slow") await gate;
    const order = [...body.expectedOrder];
    const number = Number(
      new URL(route.request().url()).pathname.split("/")[3],
    );
    const moving = ctx.board.lanes.find((l) => l.number === number)!.id;
    const at = order.indexOf(moving),
      to = body.direction === "up" ? at - 1 : at + 1;
    if (body.direction === "top") order.unshift(...order.splice(at, 1));
    else [order[at], order[to]] = [order[to], order[at]];
    // 偽の GitHub 側の順も入れ替える。
    const slots = ctx.board.lanes
      .map((l, i) => (order.includes(l.id) ? i : -1))
      .filter((i) => i >= 0);
    const byId = new Map(ctx.board.lanes.map((l) => [l.id, l]));
    slots.forEach((slot, i) => (ctx.board.lanes[slot] = byId.get(order[i])!));
    return route.fulfill({ json: { ok: true, lanes: order } });
  });
  return { bodies, release };
}
const titles = (page: Page) =>
  page.locator(".pbi-title-text").allTextContents();

test("PBI の題の上で Alt+↓ / Alt+↑ を押すと隣と入れ替わり、6 行と焦点を保つ", async ({
  page,
}) => {
  const ctx = await setup(page);
  const moves = await routeMoves(page, ctx);
  const before = await titles(page);
  await page.locator('.pbi-title[data-pbi="p0"]').focus();
  await page.keyboard.press("Alt+ArrowDown");
  await expect
    .poll(() => titles(page))
    .toEqual([before[1], before[0], ...before.slice(2)]);
  expect(moves.bodies).toHaveLength(1);
  expect(moves.bodies[0].url).toBe("/api/issues/1/position");
  expect(moves.bodies[0].body).toMatchObject({
    direction: "down",
    expectedOrder: ["p0", "p1", "p2", "p3", "p4", "p5"],
  });
  expect(moves.bodies[0].body.requestId).toMatch(/^[A-Za-z0-9_-]{16,100}$/);
  await expect(page.locator("#announcement")).toContainText("反映済み");
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  // 焦点は動かした PBI の行に残り、続けて押せる。
  await page.keyboard.press("Alt+ArrowUp");
  await expect.poll(() => titles(page)).toEqual(before);
  expect(moves.bodies).toHaveLength(2);
});

test("▲▼ は hover で出て、先頭の ▲ は押せず、押しても詳細を開かない", async ({
  page,
}) => {
  const ctx = await setup(page);
  const moves = await routeMoves(page, ctx);
  const before = await titles(page);
  await page.locator('[data-pbi-row="p0"]').hover();
  await expect(
    page.locator('[data-lane-move="up"][data-lane-id="p0"]'),
  ).toBeDisabled();
  await page.locator('[data-pbi-row="p2"]').hover();
  await page.locator('[data-lane-move="up"][data-lane-id="p2"]').click();
  await expect
    .poll(() => titles(page))
    .toEqual([before[0], before[2], before[1], ...before.slice(3)]);
  await expect(page.locator("#details")).not.toHaveAttribute("open", "");
  expect(moves.bodies.map((b) => b.body.direction)).toEqual(["up"]);
});

test("⤒ と Alt+Shift+↑ で表示中の先頭へ一度に移し、残りの順と 6 行・焦点を保つ（#189）", async ({
  page,
}) => {
  const ctx = await setup(page);
  const moves = await routeMoves(page, ctx);
  const before = await titles(page);
  await page.locator('[data-pbi-row="p0"]').hover();
  await expect(
    page.locator('[data-lane-move="top"][data-lane-id="p0"]'),
  ).toBeDisabled();
  await page.locator('[data-pbi-row="p4"]').hover();
  await page.locator('[data-lane-move="top"][data-lane-id="p4"]').click();
  await expect
    .poll(() => titles(page))
    .toEqual([before[4], ...before.slice(0, 4), before[5]]);
  await expect(page.locator("#details")).not.toHaveAttribute("open", "");
  expect(moves.bodies).toHaveLength(1);
  expect(moves.bodies[0].body).toMatchObject({
    direction: "top",
    expectedOrder: ["p0", "p1", "p2", "p3", "p4", "p5"],
  });
  await expect(page.locator("#announcement")).toContainText("先頭へ移しました");
  // 先頭に来た ⤒ は押せなくなり、焦点は題へ移る。
  await expect(page.locator('.pbi-title[data-pbi="p4"]')).toBeFocused();
  await page.keyboard.press("Alt+Shift+ArrowUp");
  await expect(page.locator("#announcement")).toContainText("いちばん上");
  expect(moves.bodies).toHaveLength(1);
  // キーボードでも同じ。焦点は動かした PBI に残る。
  await page.locator('.pbi-title[data-pbi="p5"]').focus();
  await page.keyboard.press("Alt+Shift+ArrowUp");
  await expect
    .poll(() => titles(page))
    .toEqual([before[5], before[4], ...before.slice(0, 4)]);
  expect(moves.bodies.map((b) => b.body.direction)).toEqual(["top", "top"]);
  await expect(page.locator('.pbi-title[data-pbi="p5"]')).toBeFocused();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  // Shift+Alt+↓ は何もしない（先頭へ以外の Shift 付きは使わない）。
  await page.keyboard.press("Alt+Shift+ArrowDown");
  expect(moves.bodies).toHaveLength(2);
});

test("送信中は次の並べ替えを受け付けない", async ({ page }) => {
  const ctx = await setup(page);
  const moves = await routeMoves(page, ctx, "slow");
  await page.locator('.pbi-title[data-pbi="p3"]').focus();
  await page.keyboard.press("Alt+ArrowUp");
  await expect.poll(() => moves.bodies.length).toBe(1);
  await expect(page.locator('[data-pbi-row="p3"] .pbi-move')).toHaveAttribute(
    "aria-busy",
    "true",
  );
  await page.keyboard.press("Alt+ArrowUp");
  await page.locator('[data-pbi-row="p4"]').hover();
  await expect(
    page.locator('[data-lane-move="up"][data-lane-id="p4"]'),
  ).toBeDisabled();
  // 待つ間に検索欄へ移って打った文字は、応答が戻っても奪われない（N/P として働かない）。
  const search = page.locator("#search");
  await search.focus();
  await page.keyboard.type("np");
  moves.release();
  await expect(page.locator(".pbi-title").nth(2)).toHaveAttribute(
    "data-pbi",
    "p3",
  );
  expect(moves.bodies).toHaveLength(1);
  await expect(search).toBeFocused();
  await expect(search).toHaveValue("np");
});

test("競合なら順を変えず、再送せずに最新の取得を案内する", async ({ page }) => {
  const ctx = await setup(page);
  const moves = await routeMoves(page, ctx, "conflict");
  const before = await titles(page);
  await page.locator('.pbi-title[data-pbi="p1"]').focus();
  await page.keyboard.press("Alt+ArrowUp");
  await expect(page.locator("#announcement")).toContainText("最新を取得");
  expect(await titles(page)).toEqual(before);
  expect(moves.bodies).toHaveLength(1);
  await expect(page.locator('.pbi-title[data-pbi="p1"]')).toBeFocused();
  // 先頭へも同じく断られ、案内文が日本語として崩れない。
  await page.keyboard.press("Alt+Shift+ArrowUp");
  await expect(page.locator("#announcement")).toContainText(
    "優先順を先頭へ移せませんでした",
  );
  expect(await titles(page)).toEqual(before);
  expect(moves.bodies.map((b) => b.body.direction)).toEqual(["up", "top"]);
});
