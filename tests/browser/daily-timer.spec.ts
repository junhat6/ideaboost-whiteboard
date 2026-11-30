import { test, expect, type Page } from "@playwright/test";
import { setup } from "./fixtures";

// デイリーの経過時間（D、#142）。今後守る契約: D（と時計ボタン）で計り始め・止め、画面の右下に
// 経過を出す。A で人を送ると話している人の時間を 0:00 から並べ、15 分を超えると「超過」の
// 文言を出す。同じタブの再読み込み・再描画・全画面の出入りで消えず、入力中・修飾キー付き・ダイアログ
// 表示中は反応しない。GitHub へは書かず読み取りも増やさない。文言・境界の細部は tests/daily-timer.test.ts。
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
  await expect(pill(page)).toHaveAttribute("aria-label", /、.+ 0:0\d$/);

  // 同じタブの再読み込みでは続きから（0:00 に戻らない）。
  await page.waitForTimeout(1100);
  await page.reload();
  await expect(pill(page)).toBeVisible();
  await expect(pill(page).locator(".daily-timer-total")).not.toHaveText("0:00");

  await page.locator("#board").focus();
  await page.keyboard.press("d");
  await expect(page.locator("#announcement")).toHaveText(
    /^デイリー: \d+:\d\d で終了$/,
  );
  await expect(pill(page)).toBeHidden();
  await expect(page.locator("#daily-timer")).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  expect(f.posts()).toBe(0);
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
  // 時計ボタンでも止められる。
  await page.locator("#daily-timer").click();
  await expect(pill(page)).toBeHidden();
  expect(f.posts()).toBe(0);
});
