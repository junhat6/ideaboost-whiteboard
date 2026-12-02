import { test, expect, type Page } from "@playwright/test";
import { setup } from "./fixtures";

// PBI を閉じる前の残り（#244）。今後守る契約:
// - Open な PBI の詳細で、ボードにある Open の子タスク（Done・見送り以外）と未チェックの受け入れ条件を
//   Close の上に出す。タスク・残りの無い PBI では出さない
// - 残りがあるとき、完了の Close は確認を挟み、やめれば何も送らない。確かめたら今と同じ 1 回だけ送る
// - 見送りの Close は子タスクが残るときだけ確かめる
const BODY = [
  "## 受け入れ条件",
  "- [x] 担当者で絞れる",
  "- [ ] 番号で探せる",
  "",
  "## 詳細",
  "- [ ] 節の外は数えない",
].join("\n");

async function ready(page: Page, lane: number) {
  const s = await setup(page);
  const target = s.board.lanes[lane];
  const posts: any[] = [];
  await page.route(`**/api/issues/${target.number}`, (r) => {
    if (r.request().method() !== "POST")
      return r.fulfill({ json: { ok: true, issue: { ...target } } });
    const patch = r.request().postDataJSON();
    posts.push(patch);
    Object.assign(target, {
      state: "CLOSED",
      stateReason: String(patch.closeReason ?? "completed").toUpperCase(),
      revision: `rev-${posts.length}`,
    });
    return r.fulfill({ json: { ok: true, issue: { ...target } } });
  });
  return { ...s, target, posts };
}

const note = (page: Page) => page.locator("#close-readiness");

test("残りを Close の上に出し、確認をやめれば送らず、確かめれば 1 回だけ完了で送る", async ({
  page,
}) => {
  const s = await ready(page, 0);
  s.target.body = BODY;
  // 見送りの子タスクは残りに数えない。
  Object.assign(
    s.board.tasks.find((t) => t.number === 104)!,
    {
      status: "見送り",
    },
  );
  await page.reload();
  await page.locator('[data-open="t0-0-0"]').click();
  await expect(page.locator("#close-issue")).toBeVisible();
  await expect(note(page)).toBeHidden();
  await page.locator("#close-detail").click();

  await page.locator('.pbi-title[data-pbi="p0"]').click();
  await expect(note(page)).toBeVisible();
  await expect(note(page)).toHaveText(
    "未完了の子タスク 12 件（#100 #101 #102 #103 #105 ほか 7 件）と未チェックの受け入れ条件 1 件が残っています。完了で Close すると、この PBI の SP がベロシティに入ります。",
  );
  const messages: string[] = [];
  page.once("dialog", (d) => {
    messages.push(d.message());
    void d.dismiss();
  });
  await page.locator("#close-issue").click();
  await expect.poll(() => messages.length).toBe(1);
  expect(messages[0]).toContain("それでも完了として Close しますか？");
  expect(messages[0]).toContain("未チェックの受け入れ条件 1 件");
  await expect(page.locator("#issue-state")).toHaveText("Open");
  expect(s.posts).toHaveLength(0);

  page.once("dialog", (d) => void d.accept());
  await page.locator("#close-issue").click();
  await expect.poll(() => s.posts.length).toBe(1);
  expect(s.posts[0].close).toBe(true);
  expect(s.posts[0]).not.toHaveProperty("closeReason");
  expect(s.posts[0]).not.toHaveProperty("body");
  await expect(page.locator("#issue-state")).toHaveText("Closed · 完了");
  await expect(note(page)).toBeHidden();
  expect(s.posts).toHaveLength(1);
});

test("受け入れ条件だけが残る PBI を見送りで閉じるときは確かめない", async ({
  page,
}) => {
  const s = await ready(page, 1);
  // p1: 子タスクはすべて完了、受け入れ条件は 1 件未チェック。
  s.target.body = BODY;
  for (const t of s.board.tasks.filter((t) => t.lane === "p1"))
    t.status = "完了";
  await page.reload();
  const dialogs: string[] = [];
  page.on("dialog", (d) => {
    dialogs.push(d.message());
    void d.dismiss();
  });

  await page.locator('.pbi-title[data-pbi="p1"]').click();
  await expect(note(page)).toHaveText(
    "未チェックの受け入れ条件 1 件が残っています。完了で Close すると、この PBI の SP がベロシティに入ります。",
  );
  // 見送りでは受け入れ条件は関係ないので、子タスクが無ければ確かめない。
  await page.getByRole("button", { name: "Close理由を選ぶ" }).click();
  await page.getByRole("menuitem", { name: "見送りとしてClose" }).click();
  await expect.poll(() => s.posts.length).toBe(1);
  expect(s.posts[0].closeReason).toBe("not_planned");
  await expect(page.locator("#issue-state")).toHaveText("Closed · 見送り");
  expect(dialogs).toEqual([]);
});

test("見送りでも子タスクが残るなら確かめ、やめれば送らない。残りの無い PBI は確認なしで完了にする", async ({
  page,
}) => {
  const s = await ready(page, 2);
  s.target.body = "## ユーザーに提供する体験\n- 一覧で絞り込める";
  const dialogs: string[] = [];
  page.on("dialog", (d) => {
    dialogs.push(d.message());
    void d.dismiss();
  });
  await page.reload();
  await page.locator('.pbi-title[data-pbi="p2"]').click();
  await expect(note(page)).toHaveText(/^未完了の子タスク 13 件（#140 /);
  await page.getByRole("button", { name: "Close理由を選ぶ" }).click();
  await page.getByRole("menuitem", { name: "見送りとしてClose" }).click();
  await expect.poll(() => dialogs.length).toBe(1);
  expect(dialogs[0]).toContain("それでも見送りとして Close しますか？");
  expect(s.posts).toHaveLength(0);
  await page.locator("#close-detail").click();

  for (const t of s.board.tasks.filter((t) => t.lane === "p2"))
    t.status = "完了";
  await page.reload();
  await page.locator('.pbi-title[data-pbi="p2"]').click();
  await expect(page.locator("#close-issue")).toBeEnabled();
  await expect(note(page)).toBeHidden();
  await page.locator("#close-issue").click();
  await expect.poll(() => s.posts.length).toBe(1);
  await expect(page.locator("#issue-state")).toHaveText("Closed · 完了");
  expect(dialogs).toHaveLength(1);
});
