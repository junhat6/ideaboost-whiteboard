import { test, expect, type Page } from "@playwright/test";
import { setup } from "./fixtures";

// PBI 行の「残り / 全体」見積（#40）。バーンダウンと同じ対象・完了の定義で数え、
// 未見積があるときは合計を断定しない。行の高さ・タイトル・担当者を圧迫しない。
const hours = (page: Page, lane: string) =>
  page.locator(`[data-lane-hours="${lane}"]`);

async function ready(page: Page) {
  const f = await setup(page);
  await page.route(/\/api\/burndown(?:\?.*)?$/, (route) =>
    route.fulfill({ status: 404, json: { error: "sprint_unavailable" } }),
  );
  (f.board.scope as any).estimateHoursField = true;
  for (const task of f.board.tasks as any[])
    Object.assign(task, {
      subIssueCount: 0,
      parentId: task.lane,
      estimateHours: 1,
    });
  return f;
}

test("PBI 行に完了以外の残りと全体の見積を出し、未見積・対象外を区別する", async ({
  page,
}) => {
  const f = await ready(page);
  const t = (f.board.tasks as any[]).filter((task) => task.lane === "p0");
  // p0: 未整理5・作業中4・レビュー中4・完了4 の17件、各1h。
  t[0].estimateHours = 2.5; // 未整理
  t[13].state = "CLOSED"; // 完了列だが Close 理由でも完了
  t[13].stateReason = "COMPLETED";
  t[5].state = "CLOSED"; // 作業中でも Close(completed) は完了扱い
  t[5].stateReason = "COMPLETED";
  t[6].state = "CLOSED"; // 見送り扱い（not planned）は対象外
  t[6].stateReason = "NOT_PLANNED";
  t[7].subIssueCount = 2; // 親作業は対象外
  // p1: 未見積を含む
  const p1 = (f.board.tasks as any[]).filter((task) => task.lane === "p1");
  p1[0].estimateHours = null;
  p1[1].estimateHours = null;
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);

  // 対象15件 = 17 - 取消1 - 親1。全体 = 2.5 + 14 = 16.5h。
  // 完了 = 完了列4 + Close(completed)の作業中1 = 5件・5h。残り = 11.5h。
  await expect(hours(page, "p0")).toBeVisible();
  await expect(hours(page, "p0")).toHaveText("残り 11.5h / 16.5h");
  await expect(hours(page, "p0")).toHaveAttribute(
    "aria-label",
    "見積時間: 残り11.5時間 / 全体16.5時間",
  );
  await expect(hours(page, "p1")).toHaveText("残り 11h / 15h · 未見積 2件");
  await expect(hours(page, "p1")).toHaveAttribute(
    "aria-label",
    /（未見積 2件を含まない）$/,
  );
});

test("見積が公開確認できない間は PBI 行の見積を出さない", async ({ page }) => {
  const f = await ready(page);
  (f.board.scope as any).estimateHoursField = false;
  delete (f.board.tasks as any[]).find((task) => task.lane === "p2")
    .estimateHours;
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await expect(page.locator("[data-lane-hours]:visible")).toHaveCount(0);
  (f.board.scope as any).estimateHoursField = true;
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  // 値が未取得の作業がある行だけ断定しない。
  await expect(hours(page, "p2")).toBeHidden();
  await expect(hours(page, "p3")).toHaveText("残り 13h / 17h");
});

test("長い PBI タイトルと担当者・進捗・見積が重ならない", async ({ page }) => {
  const f = await ready(page);
  (f.board.lanes[0] as any).title =
    "日本語の非常に長いPBIタイトルを読みながら進捗も確認する".repeat(8);
  for (const task of (f.board.tasks as any[]).filter((t) => t.lane === "p0"))
    task.estimateHours = 12;
  (f.board.tasks as any[]).find((t) => t.lane === "p0").estimateHours = null;
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await expect(hours(page, "p0")).toHaveText("残り 144h / 192h · 未見積 1件");
  // タイトルの縮小などで再描画している途中に測ると進捗バーが 0 幅に見えるため、
  // 配置の判定は描画が落ち着くまで待って行う（main の CI で一度 0 を測った）。
  await expect(async () => {
    const boxes = await page.locator('[data-pbi-row="p0"]').evaluate((cell) => {
      const rect = (n: Element | null) => n!.getBoundingClientRect();
      const own = rect(cell);
      return {
        cell: { left: own.left, right: own.right, bottom: own.bottom },
        parts: [
          ".pbi-title",
          ".pbi-assignees",
          ".progress-track",
          ".lane-hours",
        ].map((s) => {
          const r = rect(cell.querySelector(s));
          return {
            s,
            left: r.left,
            right: r.right,
            top: r.top,
            bottom: r.bottom,
            width: r.width,
          };
        }),
      };
    });
    const [title, assignee, track, label] = boxes.parts;
    for (const p of boxes.parts) {
      expect(p.left, p.s).toBeGreaterThanOrEqual(boxes.cell.left - 0.5);
      expect(p.right, p.s).toBeLessThanOrEqual(boxes.cell.right + 0.5);
      expect(p.bottom, p.s).toBeLessThanOrEqual(boxes.cell.bottom + 0.5);
    }
    // 見積はタイトル・担当者の下に置き、進捗バーを潰さない（入らなければ次の行へ）。
    expect(label.top).toBeGreaterThanOrEqual(assignee.bottom - 0.5);
    expect(label.top).toBeGreaterThanOrEqual(title.bottom - 0.5);
    expect(label.top >= track.bottom - 0.5 || label.left >= track.right).toBe(
      true,
    );
    expect(track.width).toBeGreaterThanOrEqual(64);
  }).toPass({ timeout: 5000 });
});

// ボード全体の計画 SP と残り h（#61）。PBI 列の見出しに、表示中の PBI 全体を合計して出す。
const totals = (page: Page) => page.locator(".board-head .board-totals");

test("PBI 列の見出しに表示中の PBI 全体の計画 SP と残り h を出し、見出しの中に収める", async ({
  page,
}) => {
  const f = await ready(page);
  (f.board.scope as any).storyPointsField = true;
  // 表示中は p0〜p5。p2 は SP 未設定、p3 は見送りの PBI で計画に数えない。p6 は表示外。
  (f.board as any).storyPoints = {
    values: { 1: 3, 2: 5, 3: null, 4: 8, 5: 0.5, 6: 13, 7: 100 },
  };
  (f.board.lanes[3] as any).status = "見送り";
  (f.board.tasks as any[]).find((t) => t.lane === "p1").estimateHours = null;
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  // SP = 3 + 5 + 0.5 + 13。h は 6 行 × 17 件 × 1h、未見積 1 件、完了列 4 件 × 6 行。
  await expect(totals(page)).toHaveText(
    "計 21.5 SP（未設定 1件） · 残り 77h（未見積 1件）",
  );
  await expect(totals(page)).toHaveAttribute(
    "aria-label",
    "表示中の PBI 全体: 計画 21.5 Story points（未設定 1件を含まない）、見積時間: 残り77時間 / 全体101時間（未見積 1件を含まない）",
  );
  const box = await page
    .locator(".board-head .cell")
    .first()
    .evaluate((cell) => {
      const own = cell.getBoundingClientRect();
      const t = cell.querySelector(".board-totals")!;
      return {
        cell: own.toJSON(),
        totals: t.getBoundingClientRect().toJSON(),
        clipped: t.scrollHeight > t.clientHeight + 0.5,
        rowHeight: cell.parentElement!.getBoundingClientRect().height,
      };
    });
  expect(box.clipped).toBe(false);
  expect(box.totals.left).toBeGreaterThanOrEqual(box.cell.left);
  expect(box.totals.right).toBeLessThanOrEqual(box.cell.right + 0.5);
  expect(box.totals.top).toBeGreaterThanOrEqual(box.cell.top);
  expect(box.totals.bottom).toBeLessThanOrEqual(box.cell.bottom + 0.5);
  expect(box.rowHeight).toBeLessThanOrEqual(44.5);
});

test("確かめられない値があれば見出しの合計を断定しない", async ({ page }) => {
  const f = await ready(page);
  (f.board.scope as any).storyPointsField = true;
  // p4 の SP が欠落（未取得）なので SP の合計は出さず、残り h だけを出す。
  (f.board as any).storyPoints = { values: { 1: 3, 2: 5, 3: 1, 4: 8, 6: 1 } };
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await expect(totals(page)).toHaveText("残り 78h");
  // 見積も公開確認できなければ、見出しには何も出さない（0 と断定しない）。
  (f.board.scope as any).estimateHoursField = false;
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await expect(page.locator(".board-head .board-totals:visible")).toHaveCount(
    0,
  );
});

// 担当者で絞り込んでいる間の見出し（#138）。A で話す人を送るたびに、その人の担当分の
// 残り h と完了件数へ切り替わり、「全員」に戻すと全体の合計へ戻る。
test("担当者で絞り込むと、見出しをその人の残り h と完了件数に替え、見出しの中に収める", async ({
  page,
}) => {
  const f = await ready(page);
  const alice = { login: "alice", name: "アリス", avatarUrl: "" };
  f.board.assigneeOptions = [...f.board.assigneeOptions, alice];
  const p0 = (f.board.tasks as any[]).filter((t) => t.lane === "p0");
  // アリス: 未整理 2.5h・未見積 1件・完了列 1h。
  p0[0].assignees = [alice];
  p0[0].estimateHours = 2.5;
  p0[1].assignees = [alice];
  p0[1].estimateHours = null;
  p0[13].assignees = [alice];
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await expect(totals(page)).toHaveText("残り 78.5h（未見積 1件）");
  const reads = f.reads();
  await page.locator("#board").focus();
  await page.keyboard.press("a");
  await expect(page.locator("#assignee-filter")).toHaveValue("tester");
  // 6 PBI × 17 件のうちアリスへ移した 3 件を除く 99 件。完了は 24 - 1 件。
  await expect(totals(page)).toHaveText("残り 76h · 担当分 完了 23/99件");
  await page.keyboard.press("a");
  await expect(page.locator("#assignee-filter")).toHaveValue("alice");
  await expect(totals(page)).toHaveText(
    "残り 2.5h（未見積 1件） · 担当分 完了 1/3件",
  );
  await expect(totals(page)).toHaveAttribute(
    "aria-label",
    "アリスの担当分（表示中の PBI 全体）: 見積時間 残り2.5時間（未見積 1件を含まない）、完了 1/3件",
  );
  const box = await page
    .locator(".board-head .cell")
    .first()
    .evaluate((cell) => {
      const own = cell.getBoundingClientRect();
      const t = cell.querySelector(".board-totals")!;
      return {
        cell: own.toJSON(),
        totals: t.getBoundingClientRect().toJSON(),
        clipped: t.scrollHeight > t.clientHeight + 0.5,
        rowHeight: cell.parentElement!.getBoundingClientRect().height,
      };
    });
  expect(box.clipped).toBe(false);
  expect(box.totals.left).toBeGreaterThanOrEqual(box.cell.left);
  expect(box.totals.right).toBeLessThanOrEqual(box.cell.right + 0.5);
  expect(box.totals.bottom).toBeLessThanOrEqual(box.cell.bottom + 0.5);
  expect(box.rowHeight).toBeLessThanOrEqual(44.5);
  await page.keyboard.press("a");
  await expect(page.locator("#assignee-filter")).toHaveValue("");
  await expect(totals(page)).toHaveText("残り 78.5h（未見積 1件）");
  // 表示だけで、読み取り・書き込みを増やさない。
  expect(f.reads()).toBe(reads);
  expect(f.posts()).toBe(0);
});
