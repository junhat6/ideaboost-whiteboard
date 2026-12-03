import { test, expect, type Page } from "@playwright/test";
import { setup } from "./fixtures";

// 終わらなかった PBI の一括持ち越し（#272、ADR 026 追記）。今後守る契約:
// - レビュー用まとめに、現在 Sprint の Open で完了・見送りでない PBI だけを並べる
// - 選び外した PBI は送らない。移す先は選ぶまで押せない（選んだだけでは送らない）
// - PBI ごとに、PBI → 未完了の子タスクの順で 1 件ずつ、前の 1 件の成功を確かめてから送る
//   （送るのは milestone と前提の milestone だけ、同時には 1 件）
// - 途中の失敗・競合・結果不明で残りを送らず、移した件数と止まった Issue を示す。再送しない
// - キーボードだけで選び・送れる。全画面の閲覧モードでは出さない
const SPRINT1 = { number: 1, title: "Sprint 1", state: "OPEN", dueOn: null };

async function ready(
  page: Page,
  response?: (body: any) => any,
  { fewChildren = false } = {},
) {
  const stamp = "2026-10-28T02:00:00.000Z";
  await page.clock.install({ time: new Date(stamp) });
  await page.route("**/api/current-sprint", (r) =>
    r.fulfill({
      json: {
        ok: true,
        status: "current",
        checkedAt: stamp,
        currentSprint: {
          number: 1,
          title: "Sprint 1",
          startAt: "2026-10-20T15:00:00.000Z",
          endAt: "2026-11-08T15:00:00.000Z",
          policy: "sprint-v2-exclusive-jst",
          goal: "",
        },
      },
    }),
  );
  const f = await setup(page, { customCurrentSprint: true });
  for (const i of [...f.board.lanes, ...f.board.tasks])
    Object.assign(i, { milestone: { ...SPRINT1 } });
  const lane = (n: number) => f.board.lanes.find((l: any) => l.number === n)!;
  // 対象外: 完了・見送り・Close 済み・別 Sprint の PBI。
  (lane(3) as any).status = "完了";
  (lane(4) as any).status = "見送り";
  (lane(5) as any).state = "CLOSED";
  (lane(6) as any).milestone = { ...SPRINT1, number: 2, title: "Sprint 2" };
  // 子タスクも #200 と同じく、見送り・別 Sprint のものは送らない。
  const task = (id: string) => f.board.tasks.find((t: any) => t.id === id)!;
  (task("t0-0-0") as any).status = "見送り";
  (task("t0-1-0") as any).milestone = {
    ...SPRINT1,
    number: 2,
    title: "Sprint 2",
  };
  // 送る件数が多いと遅い runner で待ちきれないため、未完了の子タスクを PBI ごとに 3 件までにする
  // （1 件ずつ順に送る契約は 3 件で確かめられる。残りは完了にして対象から外す）。
  if (fewChildren)
    for (const laneId of ["p0", "p6"])
      f.board.tasks
        .filter(
          (t: any) =>
            t.lane === laneId &&
            ["未整理", "作業中", "レビュー中"].includes(t.status) &&
            t.milestone?.number === 1,
        )
        .slice(3)
        .forEach((t: any) => (t.status = "完了"));
  const writes: any[] = [];
  let inflight = 0;
  const most = { value: 0 };
  await page.route(/\/api\/issues\/\d+$/, async (r) => {
    most.value = Math.max(most.value, ++inflight);
    await new Promise((resolve) => setTimeout(resolve, 20));
    inflight--;
    const body = r.request().postDataJSON();
    const n = Number(new URL(r.request().url()).pathname.split("/").pop());
    writes.push({ ...body, __number: n });
    const custom = response?.({ ...body, __number: n });
    if (custom) return r.fulfill(custom);
    const item = [...f.board.lanes, ...f.board.tasks].find(
      (i: any) => i.number === n,
    )!;
    Object.assign(item, {
      milestone: {
        number: body.milestone,
        title: `Sprint ${body.milestone}`,
        state: "OPEN",
        dueOn: null,
      },
      revision: "2026-10-26T00:00:09Z",
    });
    return r.fulfill({ json: { ok: true, issue: item } });
  });
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await page.locator("#operations").click();
  await expect(page.locator("#current-sprint-label")).toHaveText(
    "現在：Sprint 1",
  );
  await page.locator("#sprint-review").click();
  await expect(page.locator("#sprint-carry")).toBeVisible();
  // 子タスクの持ち越しは #200 と同じ数え方（Open で ToDo・Doing・Wait の列）。
  const open = (laneId: string) =>
    f.board.tasks
      .filter(
        (t: any) =>
          t.lane === laneId &&
          t.state === "OPEN" &&
          ["未整理", "作業中", "レビュー中"].includes(t.status) &&
          t.milestone?.number === 1,
      )
      .map((t: any) => t.number);
  return { ...f, writes, most, open };
}
const box = (page: Page, n: number) =>
  page.locator("#sprint-carry-list label").filter({ hasText: `#${n} ` });

test("対象の PBI だけを並べ、外した PBI は送らず、PBI と子タスクを 1 件ずつ移す", async ({
  page,
}) => {
  const f = await ready(page, undefined, { fewChildren: true });
  // 送る前の子タスクの集合（送ると fixture の milestone が変わるため先に取る）。
  const p0 = f.open("p0"),
    p6 = f.open("p6");
  expect([p0.length, p6.length]).toEqual([3, 3]);
  const list = page.locator("#sprint-carry-list label");
  await expect(list).toHaveCount(3);
  await expect(list.nth(0)).toContainText("#1 ");
  await expect(list.nth(1)).toContainText("#2 ");
  await expect(list.nth(2)).toContainText("#7 ");
  // 移す先を選ぶまで押せない。
  await expect(page.locator("#sprint-carry-move")).toBeDisabled();
  // キーボードだけで外し、移す先を選んで送る。
  await box(page, 2).locator("input").focus();
  await page.keyboard.press("Space");
  await expect(box(page, 2).locator("input")).not.toBeChecked();
  await page.locator("#sprint-carry-target").focus();
  await page.locator("#sprint-carry-target").selectOption("2");
  await expect(page.locator("#sprint-carry-move")).toBeEnabled();
  await page.keyboard.press("Tab");
  await expect(page.locator("#sprint-carry-move")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("#sprint-carry-status")).toContainText(
    "Sprint 2 へ移しました",
    { timeout: 15000 },
  );
  expect(f.writes.map((w) => w.__number)).toEqual([1, ...p0, 7, ...p6]);
  expect(f.most.value).toBe(1);
  for (const w of f.writes) {
    expect(w).toMatchObject({ milestone: 2, expectedMilestone: 1 });
    for (const key of ["title", "body", "assignees", "status", "close"])
      expect(w).not.toHaveProperty(key);
  }
  await expect(page.locator("#sprint-carry-status")).toContainText(
    `PBI 2 件と未完了の子タスク ${p0.length + p6.length} 件`,
  );
  // 移した PBI は一覧から消え、外した PBI だけが残る。
  await expect(list).toHaveCount(1);
  await expect(list.nth(0)).toContainText("#2 ");
});

for (const [name, reply] of [
  ["競合", { status: 409, json: { ok: false, error: "conflict" } }],
  [
    "結果不明",
    {
      status: 502,
      json: { ok: false, error: "readback_failed", ambiguous: true },
    },
  ],
] as const)
  test(`途中の${name}で残りを送らず、移した件数と止まった Issue を示す`, async ({
    page,
  }) => {
    let stopAt = 0;
    const f = await ready(page, (body) =>
      body.__number === stopAt ? reply : undefined,
    );
    // #1 の子タスクの 2 件目で止める。後ろの #2・#7 は送らない。
    const p0 = f.open("p0");
    stopAt = p0[1];
    await page.locator("#sprint-carry-target").selectOption("2");
    await page.locator("#sprint-carry-move").click();
    const status = page.locator("#sprint-carry-status");
    await expect(status).toContainText(`#${stopAt}`, { timeout: 15000 });
    await expect(status).toContainText("PBI 3 件のうち 1 件（子タスク 1 件）");
    await expect(status).toContainText(
      `その後の子タスク ${p0.length - 2} 件と PBI 2 件は送っていません`,
    );
    await expect(status).toContainText("自動再送はしません");
    await expect(page.locator("#save-problems")).toContainText(
      `#${stopAt} 保存を確認`,
    );
    await page.waitForTimeout(500);
    expect(f.writes.map((w) => w.__number)).toEqual([1, p0[0], p0[1]]);
  });

test("PBI 自体の失敗で止め、後ろの PBI を送らない", async ({ page }) => {
  const f = await ready(page, (body) =>
    body.__number === 1
      ? { status: 409, json: { ok: false, error: "conflict" } }
      : undefined,
  );
  await page.locator("#sprint-carry-target").selectOption("2");
  await page.locator("#sprint-carry-move").click();
  await expect(page.locator("#sprint-carry-status")).toContainText(
    "PBI 3 件のうち 0 件",
    { timeout: 15000 },
  );
  await expect(page.locator("#sprint-carry-status")).toContainText(
    "その後の PBI 2 件は送っていません",
  );
  await page.waitForTimeout(500);
  expect(f.writes.map((w) => w.__number)).toEqual([1]);
});

test("全画面の閲覧モードでは出さない", async ({ page }) => {
  await ready(page);
  await page.evaluate(() => document.documentElement.requestFullscreen());
  await expect
    .poll(() => page.evaluate(() => !!document.fullscreenElement))
    .toBe(true);
  await expect(page.locator("#sprint-review-dialog")).toBeVisible();
  await expect(page.locator("#sprint-carry")).toBeHidden();
});

test("詳細で Sprint を送っている間は始めない（2 回の持ち越しを混ぜない）", async ({
  page,
}) => {
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const f = await ready(page);
  await page
    .locator("#sprint-review-dialog")
    .getByRole("button", { name: "まとめを閉じる" })
    .click();
  await expect(page.locator("#sprint-review-dialog")).toBeHidden();
  // 詳細の付け替えの応答を止めたまま、詳細を閉じてまとめを開く。
  await page.route(/\/api\/issues\/2$/, async (r) => {
    await held;
    return r.fallback();
  });
  await page.locator('[data-pbi="p1"]').first().focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#milestone-editor")).toBeVisible();
  await page.locator("#milestone-carry-input").uncheck();
  await page.locator("#milestone-select").selectOption("2");
  await page.locator("#milestone-move").click();
  await expect.poll(() => f.writes.length).toBe(0);
  await page.keyboard.press("Escape");
  await expect(page.locator("#details")).toBeHidden();
  if (
    (await page.locator("#operations").getAttribute("aria-expanded")) !== "true"
  )
    await page.locator("#operations").click();
  await page.locator("#sprint-review").click();
  await expect(page.locator("#sprint-carry")).toBeVisible();
  await expect(page.locator("#sprint-carry-target")).toBeDisabled();
  await expect(page.locator("#sprint-carry-move")).toBeDisabled();
  await expect(page.locator("#sprint-carry-note")).toContainText(
    "いまは移せません",
  );
  release();
  await expect.poll(() => f.writes.map((w) => w.__number)).toEqual([2]);
  // 終われば押せる。
  await page.locator("#sprint-carry-target").selectOption("2");
  await expect(page.locator("#sprint-carry-move")).toBeEnabled();
});
