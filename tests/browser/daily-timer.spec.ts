import { test, expect, type Page } from "@playwright/test";
import { setup } from "./fixtures";

// デイリーの経過時間（D、#142）。今後守る契約: D（と時計ボタン）で計り始め・止め、画面の右下に
// 経過を出す。A で人を送ると話している人の時間を 0:00 から並べ、15 分を超えると「超過」の
// 文言を出す。同じタブの再読み込み・再描画・全画面の出入りで消えず、入力中・修飾キー付き・ダイアログ
// 表示中は反応しない。GitHub へは書かず読み取りも増やさない。10 秒以上話して送られた人を「話した」に
// 数え、まだの人を 2 行目に並べる（#145）。計っている間の再読み込みでは話している人の絞り込みを戻す（#148）。
// 1 分以上計って止めたら、長さと話した人数（名前なし）を 1 回だけ記録に送り、失敗しても送り直さない（#156）。文言・境界の細部は tests/daily-timer.test.ts。
const pill = (page: Page) => page.locator("#daily-timer-display");

async function ready(page: Page) {
  const f = await setup(page);
  const alice = { login: "alice", name: "アリス", avatarUrl: "" };
  f.board.assigneeOptions = [...f.board.assigneeOptions, alice];
  f.board.tasks[0].assignees = [alice];
  await page.reload();
  await expect(page.locator("#board [data-task]").first()).toBeVisible();
  await expect(page.locator("#daily-timer")).toBeEnabled();
  return f;
}

test("D で計り始め、A で話す人の時間を並べ、再読み込みしても続き、もう一度 D で止まる", async ({
  page,
}) => {
  const f = await ready(page);
  const reads = f.reads();
  await expect(pill(page)).toBeHidden();
  await page.locator("#board").focus();
  await page.keyboard.press("d");
  await expect(page.locator("#announcement")).toHaveText(
    "デイリー: 時間を計り始めました（枠 15 分）",
  );
  await expect(page.locator("#daily-timer")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(pill(page)).toBeVisible();
  await expect(pill(page).locator(".daily-timer-total")).toHaveText(/^0:0\d$/);
  await expect(pill(page).locator(".daily-timer-lap")).toBeHidden();
  await expect(pill(page)).not.toHaveClass(/over/);
  // 毎秒進む。
  await expect(pill(page).locator(".daily-timer-total")).not.toHaveText("0:00");

  await page.keyboard.press("a");
  await expect(page.locator("#assignee-filter")).not.toHaveValue("");
  await expect(pill(page).locator(".daily-timer-lap-time")).toHaveText(
    /^0:0\d$/,
  );
  await expect(pill(page).locator(".daily-timer-speaker")).not.toBeEmpty();
  await expect(pill(page)).toHaveAttribute("aria-label", /、.+ 0:0\d(。|$)/);

  // 同じタブの再読み込みでは続きから（0:00 に戻らない）。
  await page.waitForTimeout(1100);
  await page.reload();
  await expect(pill(page)).toBeVisible();
  await expect(pill(page).locator(".daily-timer-total")).not.toHaveText("0:00");

  await page.locator("#board").focus();
  await page.keyboard.press("d");
  await expect(page.locator("#announcement")).toHaveText(
    /^デイリー: \d+:\d\d で終了（話した \d+\/\d+ 人）$/,
  );
  await expect(pill(page)).toBeHidden();
  await expect(page.locator("#daily-timer")).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  expect(f.posts()).toBe(0);
  // 1 分未満は押し間違いとして記録に送らない。
  expect(f.dailyRecords.bodies).toEqual([]);
  // 再読み込み 1 回ぶんの読み取りだけ（計っている間に読み取りを増やさない）。
  expect(f.reads()).toBeLessThanOrEqual(reads * 2);
});

test("15 分を超えたら「超過」を出し、全画面でも見え、入力中・ダイアログ表示中は D に反応しない", async ({
  page,
}) => {
  const f = await ready(page);
  await page.evaluate(() =>
    sessionStorage.setItem(
      "ideaboost-daily-timer",
      JSON.stringify({
        start: Date.now() - 16 * 60 * 1000,
        speaker: "",
        speakerStart: Date.now() - 16 * 60 * 1000,
      }),
    ),
  );
  await page.reload();
  await expect(pill(page)).toHaveClass(/over/);
  await expect(pill(page)).toContainText("超過");
  await expect(pill(page)).toHaveAttribute("aria-label", /15分を 1:\d\d 超過/);

  await page.evaluate(() => document.documentElement.requestFullscreen());
  await expect
    .poll(() => page.evaluate(() => !!document.fullscreenElement))
    .toBe(true);
  await expect(pill(page)).toBeVisible();
  await page.evaluate(() => document.exitFullscreen());
  await expect(pill(page)).toBeVisible();

  await page.locator("#operations").click();
  await page.locator("#search").fill("");
  await page.locator("#search").press("d");
  await expect(page.locator("#search")).toHaveValue("d");
  await expect(pill(page)).toBeVisible();
  await page.locator("#search").fill("");
  await page.locator("#board").focus();
  await page.keyboard.press("Control+d");
  await page.keyboard.press("Shift+D");
  await expect(pill(page)).toBeVisible();
  await page.locator("#about").click();
  await expect(page.locator("#about-dialog")).toContainText("時間を計る");
  await page.keyboard.press("d");
  await expect(pill(page)).toBeVisible();
  await page.keyboard.press("Escape");
  // 時計ボタンでも止められる。記録に残せなくても送り直さず、通知で知らせる（#156）。
  f.dailyRecords.status = 503;
  await page.locator("#daily-timer").click();
  await expect(pill(page)).toBeHidden();
  await expect(page.locator("#announcement")).toHaveText(
    /^デイリー: 16:\d\d で終了.*。記録に残せませんでした（送り直しはしません）$/,
  );
  await page.waitForTimeout(300);
  expect(f.dailyRecords.bodies).toHaveLength(1);
  expect(f.posts()).toBe(0);
});

test("10 秒以上話して送られた人を「話した」に数え、まだの人を並べ、止めた通知に人数を添える（#145）", async ({
  page,
}) => {
  const f = await ready(page);
  // 計り始める前は「話した」行を出さない。
  await expect(pill(page)).toBeHidden();
  await page.locator("#board").focus();
  await page.keyboard.press("d");
  const round = pill(page).locator(".daily-timer-round");
  await expect(round).toHaveText(/^話した 0\/\d+ · まだ .*アリス/);
  // 10 秒未満で通り過ぎた人は数えない。
  await page.keyboard.press("a");
  await expect(page.locator("#assignee-filter")).not.toHaveValue("");
  await page.keyboard.press("Shift+A");
  await expect(page.locator("#assignee-filter")).toHaveValue("");
  await expect(round).toHaveText(/^話した 0\//);

  // アリスが話している途中で同じタブを再読み込みした（10 秒を待たずに済むよう保存値から始める）。
  // 絞り込みはアリスのまま戻り、時間は続きから進み、再読み込みだけでは「話した」に数えない（#148）。
  await page.evaluate(() =>
    sessionStorage.setItem(
      "ideaboost-daily-timer",
      JSON.stringify({
        start: Date.now() - 60 * 1000,
        speaker: "alice",
        speakerStart: Date.now() - 30 * 1000,
        spoken: {},
      }),
    ),
  );
  await page.reload();
  await expect(page.locator("#assignee-filter")).toHaveValue("alice");
  await expect(pill(page).locator(".daily-timer-speaker")).toHaveText("アリス");
  await expect(pill(page).locator(".daily-timer-lap-time")).toHaveText(
    /^0:3\d$/,
  );
  await expect(round).toHaveText(/^話した 0\//);
  await expect(round).not.toContainText("アリス");
  // もう一度再読み込みしても、アリスのまま続く。
  await page.reload();
  await expect(page.locator("#assignee-filter")).toHaveValue("alice");
  await expect(round).toHaveText(/^話した 0\//);

  // 「全員」へ戻すと、アリスを話したに数える。
  await page
    .locator("#assignee-filter")
    .evaluate((select: HTMLSelectElement) => {
      select.value = "";
      select.dispatchEvent(new Event("change"));
    });
  await expect(page.locator("#assignee-filter")).toHaveValue("");
  await expect(round).toHaveText(/^(話した 1\/\d+|全員話しました 1\/1)/);
  await expect(round).not.toContainText("アリス");
  await expect(pill(page)).toHaveAttribute("aria-label", /。(話した|全員)/);
  // 再読み込みしても記録は続き、計っていても「全員」は「全員」のまま。
  await page.reload();
  await expect(round).toHaveText(/^(話した 1\/\d+|全員話しました 1\/1)/);
  await expect(page.locator("#assignee-filter")).toHaveValue("");

  await page.locator("#board").focus();
  await page.keyboard.press("d");
  await expect(page.locator("#announcement")).toHaveText(
    /^デイリー: 1:\d\d で終了（話した 1\/\d+ 人）。Sprint の記録に残しました$/,
  );
  // 送るのは長さと人数だけ（名前・login は送らない）。
  expect(f.dailyRecords.bodies).toHaveLength(1);
  const sent = f.dailyRecords.bodies[0] as Record<string, unknown>;
  expect(Object.keys(sent).sort()).toEqual([
    "done",
    "durationMs",
    "requestId",
    "total",
  ]);
  expect(sent.done).toBe(1);
  expect(sent.durationMs).toBeGreaterThanOrEqual(60 * 1000);
  expect(JSON.stringify(sent)).not.toContain("alice");
  // 止めると記録は消え、次に計り始めたら 0 から。
  await page.keyboard.press("d");
  await expect(round).toHaveText(/^話した 0\//);
  expect(f.posts()).toBe(0);
});
