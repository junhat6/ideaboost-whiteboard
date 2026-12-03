import { test, expect } from "@playwright/test";
import { setup } from "./fixtures";

// #311: 子タスクが全て Done（または見送り）なのに PBI が Done でない行に「子タスク完了」の印を出す。
// PBI の Status を完了へ動かし忘れると SP がベロシティに入らないため。子タスクを全部は読めていない
// PBI・子タスク 0 件・Done/Close 済みの PBI には推測で出さない。表示だけで書き込みはしない。
test("子タスクが全て完了で PBI が未完了の行にだけ「子タスク完了」を出し、全画面でも読め、子が戻れば消える", async ({
  page,
}) => {
  const f = await setup(page);
  const lanes = f.board.lanes as any[],
    tasks = f.board.tasks as any[];
  for (const t of tasks) t.parentId = t.lane;
  const done = (id: string) => {
    for (const t of tasks) if (t.lane === id) t.status = "完了";
  };
  // p0: 全て完了、受け入れ条件 1 件未チェック。p1: 1 件見送り・残り完了、チェック全て済み。
  // p2: 全て完了だが GitHub の件数と読めた子の数が合わない。p3: PBI 自身が完了。
  // p4: PBI が Close 済み。p5: 未完了の子が残る（既定のまま）。
  for (const id of ["p0", "p1", "p2", "p3", "p4"]) done(id);
  tasks.find((t) => t.lane === "p1").status = "見送り";
  lanes[0].body = "## 受け入れ条件\n- [x] 一つ目\n- [ ] 二つ目";
  lanes[1].body = "## 受け入れ条件\n- [x] 一つ目";
  lanes[3].status = "完了";
  lanes[4].state = "CLOSED";
  for (const lane of lanes)
    lane.subIssueCount = tasks.filter((t) => t.lane === lane.id).length;
  lanes[2].subIssueCount += 1;
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  const row = (id: string) => page.locator(`#board [data-pbi-row="${id}"]`);
  const posts = f.posts();

  await expect(page.locator("#board .children-done-cue")).toHaveCount(2);
  const cue = row("p0").locator(".children-done-cue");
  await expect(cue).toHaveText("子タスク完了");
  await expect(cue).toHaveAttribute(
    "aria-label",
    /未チェックの受け入れ条件 1 件/,
  );
  await expect(row("p1").locator(".children-done-cue")).toHaveAttribute(
    "title",
    /受け入れ条件は全てチェック済み/,
  );
  for (const id of ["p2", "p3", "p4", "p5"])
    await expect(row(id).locator(".children-done-cue")).toHaveCount(0);
  // 印は PBI セルの中に収まり、担当者や SP と重ならない。
  expect(
    await cue.evaluate((n) => {
      const c = n.closest(".pbi-cell")!.getBoundingClientRect(),
        r = n.getBoundingClientRect(),
        a = n
          .closest(".pbi-context")!
          .querySelector(".pbi-assignees")!
          .getBoundingClientRect();
      return (
        r.width > 0 &&
        r.left >= c.left &&
        r.right <= c.right &&
        r.right <= a.left
      );
    }),
  ).toBe(true);

  await page.evaluate(() => document.documentElement.requestFullscreen());
  await expect
    .poll(() => page.evaluate(() => !!document.fullscreenElement))
    .toBe(true);
  await expect(cue).toBeVisible();
  await page.evaluate(() => document.exitFullscreen());

  // 子タスクが Done 以外へ戻ると、次の更新で消える。
  tasks.find((t) => t.lane === "p0").status = "作業中";
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await expect(row("p0").locator(".children-done-cue")).toHaveCount(0);
  await expect(row("p1").locator(".children-done-cue")).toHaveCount(1);
  expect(f.posts()).toBe(posts);
});
