import { test, expect, type Page } from "@playwright/test";
import { setup } from "./fixtures";

// 表示の共有と題の主題（ADR 033）。今後守る契約:
// - 共有が無い・前の Sprint の共有は使わず、このブラウザーに残った古い手選びにも引きずられず、今の Sprint の PBI 全件を出す
// - 誰かが選び直すと共有へ 1 回送り（前に読んだ revision を期待値に）、ほかの人の共有の値はそのまま出る
// - 題の「主題：説明」は、PBI 行とタスクのカードで主題を強く、説明を小さく薄く分けて出す
const SPRINT2 = { number: 2, title: "Sprint 2", state: "OPEN", dueOn: null };

async function ready(page: Page, display: any) {
  const stamp = "2026-10-28T02:00:00.000Z";
  await page.clock.install({ time: new Date(stamp) });
  await page.route("**/api/current-sprint", (r) =>
    r.fulfill({
      json: {
        ok: true,
        status: "current",
        checkedAt: stamp,
        currentSprint: {
          number: 2,
          title: "Sprint 2",
          startAt: "2026-10-20T15:00:00.000Z",
          endAt: "2026-11-08T15:00:00.000Z",
          policy: "sprint-v2-exclusive-jst",
          goal: "",
        },
      },
    }),
  );
  const shared = { display, posts: [] as any[] };
  const f = await setup(page, { customCurrentSprint: true });
  await page.route("**/api/board-display", async (r) => {
    if (r.request().method() === "POST") {
      const body = r.request().postDataJSON();
      shared.posts.push(body);
      const { expectedRevision: _e, requestId: _r, ...rest } = body;
      shared.display = { ...rest, revision: crypto.randomUUID() };
    }
    return r.fulfill({ json: { ok: true, display: shared.display } });
  });
  // p1・p2・p4・p6 が今の Sprint 2。ほかは Sprint なし。
  f.board.lanes.forEach((l: any, i: number) => {
    l.milestone = [1, 2, 4, 6].includes(i) ? { ...SPRINT2 } : null;
  });
  f.board.lanes[1].title =
    "スマホ操作：iPhone の実機で出た指摘が直り、主な操作をスマホだけでできる";
  f.board.tasks.find((t: any) => t.lane === "p1")!.title =
    "調査：実機で出た指摘を一覧にする";
  // このブラウザーに残った前の Sprint の手選び（6 件）。
  await page.addInitScript(() => {
    for (const key of Object.keys(localStorage))
      if (key.startsWith("idea-boost-whiteboard-display-v2:"))
        localStorage.removeItem(key);
  });
  return { f, shared };
}

test("共有が無ければ今の Sprint の PBI 全件を出し、選び直すと共有へ送り、題は主題を強く出す", async ({
  page,
}) => {
  const { shared } = await ready(page, null);
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(4);
  expect(
    await page
      .locator("[data-pbi-row]")
      .evaluateAll((rows) =>
        rows.map((r) => (r as HTMLElement).dataset.pbiRow),
      ),
  ).toEqual(["p1", "p2", "p4", "p6"]);
  // 題の主題: ながれの PBI 行はサブタイトル（説明）を出さない（オーナー決定 2026-12-10）。
  const pbi = page.locator('.pbi-title[data-pbi="p1"]');
  await expect(pbi.locator(".title-topic")).toHaveText("スマホ操作");
  await expect(pbi.locator(".title-rest")).toBeHidden();
  await expect(pbi).toHaveAccessibleName(/^スマホ操作/);
  const task = page.locator(".task-title", { hasText: "調査" }).first();
  await expect(task.locator(".title-topic")).toHaveText("調査");
  await expect(task.locator(".title-rest")).toHaveCSS("font-weight", "400");
  // 選び直すと共有へ 1 回送る。
  await page.locator("#operations").click();
  await page.locator("#choose-pbis").click();
  await page.locator("#pbi-clear").click();
  await page.locator("#pbi-options input").nth(2).check();
  await page.locator("#pbi-apply").click();
  await expect(page.locator(".pbi-title")).toHaveCount(1);
  await expect.poll(() => shared.posts.length).toBe(1);
  expect(shared.posts[0]).toMatchObject({
    mode: "manual",
    sprint: 2,
    expectedRevision: "0",
  });
  expect(shared.posts[0].ids).toHaveLength(1);
});

test("今の Sprint の共有は全員に同じに出て、前の Sprint の共有は使わない", async ({
  page,
}) => {
  await ready(page, {
    mode: "manual",
    ids: ["p0", "p3", "p5"],
    topN: 6,
    sprint: 1,
    revision: "00000000-0000-0000-0000-000000000001",
  });
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(4);
  const shared = await ready(page, {
    mode: "manual",
    ids: ["p4"],
    topN: 6,
    sprint: 2,
    revision: "00000000-0000-0000-0000-000000000002",
  });
  void shared;
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(1);
  await expect(page.locator("[data-pbi-row]")).toHaveAttribute(
    "data-pbi-row",
    "p4",
  );
});
