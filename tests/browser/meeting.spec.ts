import { test, expect, type Page } from "@playwright/test";
import { setup } from "./fixtures";

const digest = {
  ok: true,
  digest: {
    headline: "企業参加の形を決めた",
    overview: "スポンサーと参加企業に分けて案内する方針にした。",
    topics: [
      {
        title: "企業向け案内",
        summary: "募集サイトに企業向けの導線を置く。",
        points: ["ヘッダーに導線", "チラシ裏面に連絡方法"],
        state: "decided",
        pbis: [2],
      },
      {
        title: "当日の進行",
        summary: "発表時間を短くしブース展示と組み合わせる。",
        points: ["10:00開始"],
        state: "open",
        pbis: [],
      },
    ],
    decisions: [
      {
        text: "スポンサーと参加企業に分ける",
        topic: 0,
        needsConfirmation: false,
      },
      { text: "企業紹介は最大5分", topic: 1, needsConfirmation: true },
    ],
    actions: [
      {
        text: "フォームの表示崩れを直す",
        owner: "",
        due: "2026-11-25",
        topic: 0,
        pbis: [2],
      },
    ],
    openQuestions: [{ text: "スポンサーの最低金額", topic: 1 }],
  },
  generatedAt: "2026-11-22T03:00:00Z",
  model: "@cf/google/gemma-4-26b-a4b-it",
};

async function meetings(
  page: Page,
  { ai = true, fail = 0 }: { ai?: boolean; fail?: number } = {},
) {
  const posts: any[] = [];
  await page.route("**/api/meetings**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/api/meetings"))
      return route.fulfill({ json: { ok: true, ai } });
    posts.push(route.request().postDataJSON());
    if (posts.length <= fail)
      return route.fulfill({
        status: 502,
        json: { ok: false, error: "meeting_ai_incomplete" },
      });
    await new Promise((r) => setTimeout(r, 300));
    return route.fulfill({ json: digest });
  });
  return posts;
}

test("meeting digest lays out decisions, actions, open items and topics from pasted text", async ({
  page,
}) => {
  await setup(page);
  const posts = await meetings(page);
  await page.locator("#operations").click();
  await page.locator("#meeting-open").click();
  const dialog = page.locator("#meeting-dialog");
  await expect(dialog).toBeVisible();
  await expect(page.locator("#meeting-text")).toBeFocused();
  await expect(page.locator("#meeting-run")).toBeDisabled();
  await page.locator("#meeting-text").fill("決まったこと: スポンサーを分ける");
  await page.locator("#meeting-run").click();
  await expect(page.locator("#meeting-result")).toHaveAttribute(
    "aria-busy",
    "true",
  );
  await expect(page.locator("#meeting-run")).toBeDisabled();
  await expect(page.locator(".meeting-headline")).toHaveText(
    "企業参加の形を決めた",
  );
  expect(posts).toHaveLength(1);
  expect(Object.keys(posts[0]).sort()).toEqual(["pbis", "text"]);
  expect(posts[0].text).toContain("スポンサー");
  expect(posts[0].pbis.length).toBeGreaterThan(0);

  await expect(page.locator(".meeting-col h4")).toHaveText([
    "決まったこと2",
    "次にやること1",
    "未決・持ち越し1",
  ]);
  await expect(page.locator(".meeting-col-decided")).toContainText("要確認");
  await expect(page.locator(".meeting-owner.unassigned")).toHaveText(
    "担当未定",
  );
  await expect(page.locator(".meeting-topic")).toHaveCount(2);

  // 話題にフォーカスすると、その話題から出た決定ややることが強調される。
  await page.locator(".meeting-col-open .meeting-topic-ref").click();
  await expect(page.locator("#meeting-topic-1")).toBeFocused();
  await expect(page.locator(".meeting-col li.is-related")).toHaveCount(2);

  const box = await dialog.boundingBox();
  const width = page.viewportSize()!.width;
  expect(box!.x).toBeGreaterThan(width * 0.1);
  expect(box!.x + box!.width).toBeLessThanOrEqual(width + 1);
  await page.screenshot({
    path: `.wrangler/meeting-digest-${width}.png`,
  });

  // 閉じて開き直しても、結果は残り、勝手に再生成しない。
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await page.keyboard.press("m");
  await expect(dialog).toBeVisible();
  await expect(page.locator(".meeting-headline")).toBeVisible();
  expect(posts).toHaveLength(1);

  // PBIチップはボードと同じIssueエディターを開く。
  await page.locator('.meeting-topic [data-pbi="2"]').click();
  await expect(dialog).toBeHidden();
  await expect(page.locator("#details")).toBeVisible();
  await expect(page.locator("#details")).toContainText(
    "チームのアイデアを共有して育てる 2",
  );
});

test("meeting digest failures wait for an explicit retry", async ({ page }) => {
  await setup(page);
  const posts = await meetings(page, { fail: 1 });
  await page.locator("#operations").click();
  await page.locator("#meeting-open").click();
  await page.locator("#meeting-text").fill("決まったこと: スポンサーを分ける");
  await page.locator("#meeting-run").click();
  await expect(page.locator("#meeting-error")).toContainText(
    "AIの整理結果を受け取れませんでした",
  );
  await page.waitForTimeout(500);
  expect(posts).toHaveLength(1);
  await page.locator("#meeting-retry").click();
  await expect(page.locator(".meeting-headline")).toBeVisible();
  await expect(page.locator("#meeting-error")).toBeHidden();
  expect(posts).toHaveLength(2);
});

test("meeting digest stays unavailable until AI is enabled and is hidden in public mode", async ({
  page,
}) => {
  await setup(page);
  const posts = await meetings(page, { ai: false });
  await page.locator("#operations").click();
  await page.locator("#meeting-open").click();
  await expect(page.locator("#meeting-status")).toContainText(
    "AI整理はまだ有効になっていません",
  );
  await page.locator("#meeting-text").fill("議事録");
  await expect(page.locator("#meeting-run")).toBeDisabled();
  expect(posts).toHaveLength(0);

  const publicPage = await page.context().newPage();
  await setup(publicPage, { prefix: "/b/" + "a".repeat(48) });
  await expect(publicPage.locator("#meeting-open")).toBeHidden();
  await publicPage.keyboard.press("m");
  await expect(publicPage.locator("#meeting-dialog")).toBeHidden();
});

/** /api/team-notes の GET と create だけを持つ偽の棚。next で次の POST だけ差し替える。 */
async function fakeShelf(page: Page) {
  let seq = 100;
  const notes: {
    id: string;
    text: string;
    done: boolean;
    rev: number;
    pbi?: number;
  }[] = [];
  const posts: any[] = [];
  let next: "fail" | "abort" | "abort-saved" | null = null;
  await page.route("**/api/team-notes", async (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({ json: { ok: true, rev: seq, notes } });
    const body = route.request().postDataJSON();
    posts.push(body);
    const once = next;
    next = null;
    if (once === "fail")
      return route.fulfill({
        status: 409,
        json: { ok: false, error: "notes_full" },
      });
    const created = body.texts.map((text: string) => ({
      id: "n_fake" + String(++seq).padStart(6, "0"),
      text,
      done: false,
      rev: 1,
      ...(body.pbi ? { pbi: body.pbi } : {}),
    }));
    if (once !== "abort") notes.unshift(...created);
    if (once) return route.abort();
    await new Promise((r) => setTimeout(r, 200));
    return route.fulfill({ json: { ok: true, notes: created } });
  });
  return {
    notes,
    posts,
    failNext(kind: "fail" | "abort" | "abort-saved") {
      next = kind;
    },
  };
}

test("次にやることの 1 項目を、キーボードで 1 枚だけ付箋にでき、失敗・結果不明は再送しない", async ({
  page,
}) => {
  const shelf = await fakeShelf(page);
  await setup(page);
  await expect(page.locator("#team-shelf")).toHaveAttribute("data-mode", "api");
  await meetings(page);
  await page.locator("#operations").click();
  await page.locator("#meeting-open").click();
  await page.locator("#meeting-text").fill("やること: フォームを直す");
  await page.locator("#meeting-run").click();
  const button = page.locator(".meeting-col-actions .meeting-to-note");
  await expect(button).toHaveText("付箋にする");
  // 読み上げで何の付箋になるか分かる（担当未定は添えず、期限は添える）。
  const text = "フォームの表示崩れを直す（期限: 2026-11-25）";
  await expect(button).toHaveAttribute(
    "aria-label",
    `「${text}」をチームの付箋にする`,
  );

  // 確定した失敗は理由を示して押せる状態へ戻し、自動では送り直さない。
  shelf.failNext("fail");
  await button.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#meeting-status")).toContainText("上限");
  await expect(button).toHaveText("付箋にする");
  await page.waitForTimeout(300);
  expect(shelf.posts).toHaveLength(1);

  // Space で貼る。送っている間と貼った後の二度押しでは 2 枚目を送らない。
  await page.keyboard.press("Space");
  await page.keyboard.press("Space");
  await expect(button).toHaveText("付箋にしました");
  await expect(button).toBeFocused();
  await page.keyboard.press("Enter");
  await page.waitForTimeout(300);
  expect(shelf.posts).toHaveLength(2);
  const sent = shelf.posts[1];
  expect(Object.keys(sent).sort()).toEqual(["op", "pbi", "requestId", "texts"]);
  expect(sent).toMatchObject({ op: "create", texts: [text], pbi: 2 });
  expect(sent.requestId).not.toBe(shelf.posts[0].requestId);
  expect(shelf.notes.map((n) => n.text)).toEqual([text]);

  const width = page.viewportSize()!.width;
  await page.screenshot({ path: `.wrangler/meeting-to-note-${width}.png` });
  // 行の中で押しボタンが列からはみ出さない。
  const col = await page.locator(".meeting-col-actions").boundingBox();
  const box = await button.boundingBox();
  expect(box!.x + box!.width).toBeLessThanOrEqual(col!.x + col!.width);

  // 棚を開くと見える。
  await page.keyboard.press("Escape");
  await expect(
    page.locator("#team-note-list [data-note-id]").filter({ hasText: text }),
  ).toHaveCount(1);
});

test("付箋にする通信が結果不明なら、再送せず棚の読み直しで確かめる", async ({
  page,
}) => {
  const shelf = await fakeShelf(page);
  await setup(page);
  await expect(page.locator("#team-shelf")).toHaveAttribute("data-mode", "api");
  await meetings(page);
  await page.locator("#operations").click();
  await page.locator("#meeting-open").click();
  await page.locator("#meeting-text").fill("やること: フォームを直す");
  await page.locator("#meeting-run").click();
  const button = page.locator(".meeting-col-actions .meeting-to-note");

  // 届かなかった（保存されていない）結果不明 → 読み直して無ければ、もう一度押せる。
  shelf.failNext("abort");
  await button.click();
  await expect(button).toHaveText("棚で確かめる");
  await expect(page.locator("#meeting-status")).toContainText("再送せず");
  await page.waitForTimeout(300);
  expect(shelf.posts).toHaveLength(1);
  await button.click();
  await expect(button).toHaveText("付箋にする");
  expect(shelf.posts).toHaveLength(1);

  // 保存されたのに応答が途切れた結果不明 → 読み直すと棚にあり、2 枚目を送らない。
  shelf.failNext("abort-saved");
  await button.click();
  await expect(button).toHaveText("棚で確かめる");
  await button.click();
  await expect(button).toHaveText("付箋にしました");
  await expect(page.locator("#meeting-status")).toContainText(
    "棚に付箋がありました",
  );
  await expect(button).toBeFocused();
  await page.keyboard.press("Enter");
  await page.waitForTimeout(300);
  expect(shelf.posts).toHaveLength(2);
  expect(shelf.notes).toHaveLength(1);
});

test("付箋の棚が無効な構成では、会議まとめに付箋にするを出さない", async ({
  page,
}) => {
  await page.route("**/api/team-notes", (route) =>
    route.fulfill({ status: 404, json: { ok: false, error: "not_found" } }),
  );
  await setup(page);
  await expect(page.locator("#team-shelf")).toHaveAttribute("data-mode", "off");
  await meetings(page);
  await page.locator("#operations").click();
  await page.locator("#meeting-open").click();
  await page.locator("#meeting-text").fill("やること: フォームを直す");
  await page.locator("#meeting-run").click();
  await expect(page.locator(".meeting-headline")).toBeVisible();
  await expect(page.locator(".meeting-to-note")).toHaveCount(0);
});
