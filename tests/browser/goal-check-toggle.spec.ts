import { test, expect, type Page } from "@playwright/test";
import { setup, fillEditor } from "./fixtures";

// PBI の詳細で受け入れ条件のチェックを付け外しする（#195）。今後守る契約:
// - 押す・Space でその 1 行の印だけを書き換え、本文だけを前提の revision 付きで送る（他の項目を便乗させない）
// - 保存後の読み直しでボードの Demo goal 欄の済み数（#191）が変わる
// - 本文の書きかけがある間は付け外しさせない（書きかけを黙って上書きしない）
// - 競合・結果不明は自動再送せず、読み直しを求める
// - 全画面の閲覧モードでは出さない
const BODY = [
  "## ユーザーに提供する体験",
  "一覧で絞り込める",
  "",
  "## 受け入れ条件",
  "- [ ] 担当者で絞れる",
  "- [ ] 担当者で絞れる",
  "```",
  "- [ ] コードの中",
  "```",
  "",
  "## 詳細",
  "- [ ] 節の外",
].join("\n");
const boxes = (page: Page) =>
  page.locator("#goal-check-list input[type=checkbox]");

async function ready(page: Page, reply?: () => any) {
  const s = await setup(page);
  s.board.lanes[0].body = BODY;
  const writes: any[] = [];
  await page.route("**/api/issues/1", (r) => {
    const p = r.request().postDataJSON();
    writes.push(p);
    const custom = reply?.();
    if (custom) return r.fulfill(custom);
    if (typeof p.body === "string") s.board.lanes[0].body = p.body;
    s.board.lanes[0].revision = `rev-${writes.length}`;
    return r.fulfill({ json: { ok: true, issue: { ...s.board.lanes[0] } } });
  });
  await page.reload();
  await page.locator('.pbi-title[data-pbi="p0"]').click();
  await expect(page.locator("#goal-check-editor")).toBeVisible();
  return { ...s, writes };
}

test("押した 1 行の印だけを書き換えて本文だけを送り、ボードの済み数が変わる", async ({
  page,
}) => {
  const s = await ready(page);
  await expect(boxes(page)).toHaveCount(2);
  await expect(
    page.locator('#board [data-goal-checks="p0"] .goal-checks-label'),
  ).toHaveText("受け入れ条件のチェック 2 件中 0 件済み");
  await boxes(page).nth(1).click();
  await expect.poll(() => s.writes.length).toBe(1);
  expect(s.writes[0].body).toBe(
    BODY.replace(
      "- [ ] 担当者で絞れる\n- [ ] 担当者で絞れる",
      "- [ ] 担当者で絞れる\n- [x] 担当者で絞れる",
    ),
  );
  expect(s.writes[0].expectedRevision).toBe("2026-10-26T00:00:00Z");
  for (const key of ["title", "assignees", "status", "storyPoints", "close"])
    expect(s.writes[0]).not.toHaveProperty(key);
  await expect(page.locator("#announcement")).toContainText("済みにしました");
  await expect(boxes(page).nth(1)).toBeChecked();
  await expect(boxes(page).nth(0)).not.toBeChecked();
  await expect(page.locator("#save-issue")).toBeDisabled();
  await expect(
    page.locator('#board [data-goal-checks="p0"] .goal-checks-label'),
  ).toHaveText("受け入れ条件のチェック 2 件中 1 件済み");
  // キーボード（Space）でも外せ、次の保存は先の保存の revision を前提にする。
  await boxes(page).nth(1).focus();
  await page.keyboard.press("Space");
  await expect.poll(() => s.writes.length).toBe(2);
  expect(s.writes[1].body).toBe(BODY);
  expect(s.writes[1].expectedRevision).toBe("rev-1");
  await expect(boxes(page).nth(1)).not.toBeChecked();
  await expect(boxes(page).nth(1)).toBeFocused();
});

test("本文の書きかけがある間は付け外しできず、送らない", async ({ page }) => {
  const s = await ready(page);
  await fillEditor(page, BODY + "\n書きかけ");
  await expect(boxes(page).first()).toBeDisabled();
  await expect(page.locator("#goal-check-note")).toContainText(
    "書きかけを保存または取消",
  );
  await boxes(page).first().click({ force: true });
  await page.waitForTimeout(400);
  expect(s.writes).toHaveLength(0);
  await expect(boxes(page).first()).not.toBeChecked();
  await expect(page.locator("#detail-body")).toHaveValue(BODY + "\n書きかけ");
});

for (const [name, reply, text] of [
  [
    "競合",
    { status: 409, json: { ok: false, error: "conflict" } },
    "競合しました",
  ],
  [
    "結果不明",
    {
      status: 502,
      json: { ok: false, error: "readback_failed", ambiguous: true },
    },
    "保存結果が不明です",
  ],
] as const)
  test(`${name}は自動再送せず、読み直しを求める`, async ({ page }) => {
    const s = await ready(page, () => reply);
    await boxes(page).first().click();
    await expect(page.locator("#detail-error")).toContainText(text);
    await expect(page.locator("#announcement")).toContainText(
      "保存結果を確認してください",
    );
    await expect(page.locator("#recover-edit")).toBeVisible();
    await expect(boxes(page).first()).toBeDisabled();
    await page.waitForTimeout(500);
    expect(s.writes).toHaveLength(1);
  });

test("全画面の閲覧モードでは出さない", async ({ page }) => {
  await ready(page);
  await page.evaluate(() => document.documentElement.requestFullscreen());
  await expect
    .poll(() => page.evaluate(() => !!document.fullscreenElement))
    .toBe(true);
  await expect(page.locator("#goal-check-editor")).toBeHidden();
});
