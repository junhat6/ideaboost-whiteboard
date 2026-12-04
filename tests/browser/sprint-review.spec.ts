import { test, expect, type Page } from "@playwright/test";
import { chooseToolbarOption, setup } from "./fixtures";
import { withRebase } from "./burndown-fixture";
import { readFileSync } from "node:fs";

async function openReview(page: Page) {
  if (
    (await page.locator("#operations").getAttribute("aria-expanded")) !== "true"
  )
    await page.locator("#operations").click();
  await page.locator("#sprint-review").click();
}

// スプリントレビューのまとめ: ボードで表示中の PBI だけを読み、GitHub へ何も書かず、
// 人が書いた理由ごとスライド用（HTML 表）と Markdown を同時にコピーする。
test("review summary reads displayed PBIs, writes nothing to GitHub and copies HTML and Markdown", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const f = await setup(page);
  (f.board as any).storyPoints = {
    values: { 1: 3, 2: 5, 3: 2, 4: 1, 5: 8, 6: null, 7: 13 },
  };
  f.board.lanes[0].status = "完了";
  // 体験と受け入れ条件の両方がある PBI（#185）。架空の文面。
  f.board.lanes[1].body =
    "## ユーザーに提供する体験\n- 予定を見られる\n\n## 受け入れ条件\n- [x] 一覧に出る\n- [ ] 並べ替えられる";
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await expect(page.locator('#board [data-story-points="p0"]')).toHaveText("3");
  const before = f.posts();
  await openReview(page);
  const dialog = page.locator("#sprint-review-dialog");
  await expect(dialog).toBeVisible();
  // 7 件目の PBI はボードの 6 件に入っていないので数えない（バーンダウンと同じ集合）。
  await expect(dialog.locator("[data-review-pbi]")).toHaveCount(6);
  await expect(dialog.locator(".review-stats")).toContainText("19 SP");
  await expect(dialog.locator(".review-stats")).toContainText("SP 未設定 1件");
  await expect(
    dialog.locator(".review-stat").filter({ hasText: "今回のベロシティ" }),
  ).toContainText("3 SP");
  await expect(dialog.locator(".review-goal").first()).toContainText(
    "原文の **Markdown** を保持する",
  );
  // 片方だけの PBI は小見出しを足さず、両方ある PBI は小見出し付きで並べ、チェックを ✓ / □ で示す。
  await expect(
    dialog.locator(".review-goal").first().locator("h5"),
  ).toHaveCount(0);
  const both = dialog.locator(".review-goal").nth(1);
  await expect(both.locator("h5")).toHaveText([
    "ユーザーに提供する体験",
    "受け入れ条件",
  ]);
  await expect(both.locator("p").nth(1)).toHaveText(
    "✓ 一覧に出る\n□ 並べ替えられる",
  );
  // 各 PBI の完了以外の 13 件（ToDo 5・Doing 4・Wait 4）が残りに並ぶ。
  await expect(dialog.locator("[data-review-reason]")).toHaveCount(6 * 13);
  await dialog.locator('[data-review-reason="t0-0-0"]').fill("仕様の確認待ち");
  await dialog.locator("#review-previous").fill("11");
  await dialog.locator("#sprint-review-copy").click();
  await expect(dialog.locator("#sprint-review-status")).toContainText(
    "コピーしました",
  );
  const copied = await page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    return {
      types: item.types,
      text: await (await item.getType("text/plain")).text(),
      html: await (await item.getType("text/html")).text(),
    };
  });
  expect(copied.types).toEqual(
    expect.arrayContaining(["text/plain", "text/html"]),
  );
  expect(copied.text).toContain(
    "| #1 | チームのアイデアを共有して育てる 1 | 検証担当者 | 3 | 完了 | 4/17 |",
  );
  // 担当は PBI 自身の担当者（ボードの PBI 行と同じ）。画面とスライド用 HTML にも同じ値を出す（#74）。
  await expect(dialog.locator('[data-review-pbi-people="p0"]')).toHaveText(
    "検証担当者",
  );
  expect(copied.html).toContain("<th>担当</th>");
  expect(copied.text).toContain("前回のベロシティ: 11 SP");
  expect(copied.text).toContain(
    "##### 受け入れ条件\n\n- ✓ 一覧に出る\n- □ 並べ替えられる",
  );
  expect(copied.html).toContain(
    "<h5>受け入れ条件</h5><p>✓ 一覧に出る<br>□ 並べ替えられる</p>",
  );
  expect(copied.text).toContain("— 理由: 仕様の確認待ち");
  expect(copied.html).toContain("<table");
  expect(copied.html).toContain("仕様の確認待ち");
  // 見積フィールドが無い間は、残り h の列も担当者別も出さない（0h と断定しない）。
  await expect(dialog.locator("[data-review-hours]")).toHaveCount(0);
  expect(copied.text).not.toContain("担当者別の残り");
  // 閉じて開き直しても、書きかけの理由はこのタブの中に残る。
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page.locator("#sprint-review")).toBeFocused();
  await openReview(page);
  await expect(dialog.locator('[data-review-reason="t0-0-0"]')).toHaveValue(
    "仕様の確認待ち",
  );
  expect(f.posts()).toBe(before);
});

// 前回のベロシティ: 終わった Sprint の値で自動入力し、推移も写す。人が書き換えた値は上書きしない。
// 読めないときは 0 にせず「取得できません」と出し、手入力欄を残す。
test("previous velocity fills from ended sprints, keeps manual edits and never shows unreadable as zero", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const f = await setup(page);
  const sprint = (number: number, velocity: number | null, unpointed = 0) => ({
    number,
    title: `Sprint ${number}`,
    startAt: "2026-10-13T15:00:00.000Z",
    endAt: "2026-10-20T15:00:00.000Z",
    ...(velocity === null ? { velocity } : { velocity, pbis: 3, unpointed }),
  });
  f.velocity.json = {
    ok: true,
    sprints: [sprint(9, 12), sprint(8, null), sprint(7, 10)],
    checkedAt: "2026-10-26T00:00:00Z",
  };
  const before = f.posts();
  await openReview(page);
  const dialog = page.locator("#sprint-review-dialog");
  await expect(dialog.locator("#review-previous")).toHaveValue("12");
  await expect(dialog.locator("#review-previous-hint")).toHaveText(
    "Sprint 9 の完了 PBI（自動）",
  );
  await expect(dialog.locator("#review-velocity-trend")).toHaveText(
    "これまでのベロシティ: Sprint 7 10 SP → Sprint 8 取得できません → Sprint 9 12 SP",
  );
  await dialog.locator("#sprint-review-copy").click();
  await expect(dialog.locator("#sprint-review-status")).toContainText(
    "コピーしました",
  );
  const text = await page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    return (await item.getType("text/plain")).text();
  });
  expect(text).toContain("前回のベロシティ: 12 SP");
  expect(text).toContain(
    "これまでのベロシティ: Sprint 7 10 SP → Sprint 8 取得できません → Sprint 9 12 SP",
  );
  // 人が書き換えた値は、開き直しても自動の値に戻さない。
  await dialog.locator("#review-previous").fill("11");
  await page.keyboard.press("Escape");
  await openReview(page);
  await expect(dialog.locator("#review-previous")).toHaveValue("11");
  await page.keyboard.press("Escape");

  // SP 未設定の完了 PBI がある Sprint は、未設定を 0 とした合計を自動で埋めない。
  f.velocity.json = {
    ok: true,
    sprints: [sprint(9, 12, 1)],
    checkedAt: "2026-10-26T00:00:00Z",
  };
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await openReview(page);
  await expect(dialog.locator("#review-previous-hint")).toHaveText(
    "Sprint 9 は 12 SP・SP 未設定 1件（手入力）",
  );
  await expect(dialog.locator("#review-previous")).toHaveValue("");
  await page.keyboard.press("Escape");

  // 読めないときは 0 にせず、手入力欄を残す。
  f.velocity.status = 503;
  f.velocity.json = { ok: false, error: "story_points_unavailable" };
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await openReview(page);
  await expect(dialog.locator("#review-previous-hint")).toHaveText(
    "取得できません（手入力）",
  );
  await expect(dialog.locator("#review-previous")).toHaveValue("");
  await expect(dialog.locator("#review-previous")).toBeEditable();
  await expect(dialog.locator("#review-velocity-trend")).toBeHidden();
  expect(f.posts()).toBe(before);
});

// 途中で増えた作業（#82）: 現在 Sprint の開始以降に起票した PBI・タスクを件数と #番号で画面とコピーに出す。
// Sprint の目標（#122）も同じ現在 Sprint から写す。現在 Sprint が無いときはどちらも出さない。読み取りだけで GitHub へ書かない。
test("review summary lists work created after the current sprint started and hides it without a current sprint", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const stamp = "2026-10-28T02:00:00.000Z";
  await page.clock.install({ time: new Date(stamp) });
  let sprintStatus: "current" | "none" = "current";
  await page.route("**/api/current-sprint", (r) =>
    r.fulfill({
      json:
        sprintStatus === "current"
          ? {
              ok: true,
              status: "current",
              checkedAt: stamp,
              currentSprint: {
                number: 10,
                title: "Sprint 10",
                startAt: "2026-10-27T15:00:00.000Z",
                endAt: "2026-11-08T15:00:00.000Z",
                policy: "sprint-v2-exclusive-jst",
                goal: "予約を 3 クリックで終える\nデモ: 空き枠から予約",
              },
            }
          : { ok: true, status: "none", currentSprint: null, checkedAt: stamp },
    }),
  );
  const f = await setup(page, { customCurrentSprint: true });
  for (const issue of [...f.board.lanes, ...f.board.tasks])
    (issue as any).createdAt = "2026-10-20T00:00:00Z";
  (f.board.lanes[1] as any).createdAt = "2026-10-28T01:00:00Z";
  (f.board.tasks[0] as any).createdAt = "2026-10-27T15:00:00.000Z";
  // 見送りの作業は増えた作業に数えない。
  Object.assign(f.board.tasks[1], {
    createdAt: "2026-10-28T01:00:00Z",
    status: "見送り",
  });
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await page.locator("#operations").click();
  await expect(page.locator("#current-sprint-label")).toHaveText(
    "現在：Sprint 10",
  );
  const before = f.posts();
  await page.locator("#sprint-review").click();
  const dialog = page.locator("#sprint-review-dialog");
  const added = dialog.locator("#review-added");
  await expect(added).toContainText(
    "途中で増えた作業 2件（PBI 1件・タスク 1件）",
  );
  await expect(added).toContainText(
    "開始前に起票して途中で入れた作業は含まない",
  );
  // Sprint の目標（#122）は PBI 一覧の前に milestone の説明の原文で出る。
  await expect(dialog.locator("#review-sprint-goal")).toHaveText(
    "予約を 3 クリックで終える\nデモ: 空き枠から予約",
  );
  await expect(
    added.getByRole("link", { name: "#2", exact: true }),
  ).toHaveAttribute("href", f.board.lanes[1].url);
  await expect(
    added.getByRole("link", { name: "#100", exact: true }),
  ).toBeVisible();
  await expect(
    added.getByRole("link", { name: "#101", exact: true }),
  ).toHaveCount(0);
  await dialog.locator("#sprint-review-copy").click();
  await expect(dialog.locator("#sprint-review-status")).toContainText(
    "コピーしました",
  );
  const copied = await page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    return {
      text: await (await item.getType("text/plain")).text(),
      html: await (await item.getType("text/html")).text(),
    };
  });
  expect(copied.text).toContain(
    "- 途中で増えた作業（Sprint 開始以降に起票）: 2件（PBI 1件・タスク 1件）: #2 #100",
  );
  expect(copied.html).toContain(
    "途中で増えた作業（Sprint 開始以降に起票）: 2件",
  );
  expect(copied.text).toContain(
    "### Sprint の目標\n\n予約を 3 クリックで終える\nデモ: 空き枠から予約\n\n### PBI 一覧",
  );
  expect(copied.html).toContain(
    "<h3>Sprint の目標</h3><p>予約を 3 クリックで終える<br>デモ: 空き枠から予約</p>",
  );
  await page.keyboard.press("Escape");

  // 現在 Sprint が無ければ基準が無いので出さない（0件と断定しない）。
  sprintStatus = "none";
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await page.locator("#operations").click();
  await expect(page.locator("#current-sprint-label")).toHaveText(
    "現在のSprintなし",
  );
  await page.locator("#sprint-review").click();
  await expect(dialog).toBeVisible();
  await expect(dialog.locator("#review-added")).toHaveCount(0);
  await expect(dialog.locator("#review-sprint-goal")).toHaveCount(0);
  expect(f.posts()).toBe(before);
});

// 途中で Sprint に入れた作業（#85）: バーンダウンの記録で初日に無かったタスクを、開始前に起票したものも含めて出す。
// 記録の Sprint がまとめの現在 Sprint と違えば使わず、起票日時だけの数え方に戻る。読み取りだけで GitHub へ書かない。
test("review summary adds tasks missing from the first-day record and ignores another sprint's record", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const stamp = "2026-10-28T02:00:00.000Z";
  await page.clock.install({ time: new Date(stamp) });
  await page.route("**/api/current-sprint", (r) =>
    r.fulfill({
      json: {
        ok: true,
        status: "current",
        checkedAt: stamp,
        currentSprint: {
          number: 10,
          title: "Sprint 10",
          startAt: "2026-10-27T15:00:00.000Z",
          endAt: "2026-11-08T15:00:00.000Z",
          policy: "sprint-v2-exclusive-jst",
        },
      },
    }),
  );
  const f = await setup(page, { customCurrentSprint: true });
  let recordTitle = "Sprint 10";
  await page.route(/\/api\/burndown(?:\?.*)?$/, (r) =>
    r.fulfill({
      json: {
        ok: true,
        milestone: 10,
        milestones: [
          { number: 10, title: recordTitle, dueOn: null },
          { number: 11, title: "Sprint 11", dueOn: null },
        ],
        entered: {
          planDay: "2026-10-28",
          baselineDay: "2026-10-28",
          baselineAt: "2026-10-28T01:00:00.000Z",
          ids: ["t0-0-1"],
          // #176: 初日の記録で Sprint に作業が無かった PBI の候補。p0 の作業 #101 は 10/20 起票なので
          // 途中で入れた PBI に数える。p1 の候補は作業がボードに無く起票日時を確かめられないので数えない。
          pbis: [
            { id: "p0", tasks: ["t0-0-1"] },
            { id: "p1", tasks: ["missing"] },
          ],
        },
        left: {
          planDay: "2026-10-28",
          baselineDay: "2026-10-28",
          baselineAt: "2026-10-28T01:00:00.000Z",
          items: [
            { id: "gone", kind: "out", number: null },
            { id: "moved", kind: "moved", number: 301, milestone: 11 },
            // #174: 初日より後に入れて抜いた作業。
            {
              id: "later",
              kind: "cancelled",
              number: 302,
              transient: true,
            },
          ],
        },
        // デイリーの時間（#156）。日付の古い順に並べ、15 分以上は「超過」と文言で出す。
        dailyLog: {
          limitMs: 15 * 60000,
          items: [
            { day: "2026-10-29", durationMs: 9 * 60000, done: 6, total: 6 },
            {
              day: "2026-10-28",
              durationMs: 17 * 60000 + 30000,
              done: 5,
              total: 6,
            },
          ],
        },
        // Sprint 中の停滞（#151）。ボードに無いタスク（gone）は出さない。
        stalls: {
          planDay: "2026-10-28",
          items: [
            {
              id: "t0-0-1",
              status: "作業中",
              days: 3,
              since: "2026-10-28",
              until: "2026-10-31",
              ongoing: true,
              number: 101,
            },
            {
              id: "gone",
              status: "レビュー中",
              days: 2,
              since: "2026-10-28",
              until: "2026-10-30",
              ongoing: false,
              number: null,
            },
          ],
        },
      },
    }),
  );
  for (const issue of [...f.board.lanes, ...f.board.tasks])
    (issue as any).createdAt = "2026-10-20T00:00:00Z";
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await page.locator("#operations").click();
  await expect(page.locator("#current-sprint-label")).toHaveText(
    "現在：Sprint 10",
  );
  const before = f.posts();
  await page.locator("#sprint-review").click();
  const dialog = page.locator("#sprint-review-dialog");
  const added = dialog.locator("#review-added");
  // 開始前（10/20）に起票した #101 も、初日の記録に無ければ途中で増えた作業。
  await expect(added).toContainText(
    "途中で増えた作業 2件（PBI 1件・タスク 1件・うち開始前に起票した PBI 1件）",
  );
  await expect(added).toContainText("開始前に起票して途中で入れた作業も含む");
  await expect(added).toContainText(
    "作業の無い PBI と、作業をすべて後から起票した PBI は含まない",
  );
  await expect(
    added.getByRole("link", { name: "#1", exact: true }),
  ).toHaveAttribute("href", f.board.lanes[0].url);
  await expect(
    added.getByRole("link", { name: "#101", exact: true }),
  ).toHaveAttribute("href", f.board.tasks[1].url);
  // 途中で抜けた作業（#91）: 記録が届いたら、増えた作業の下に件数と移った先を出す。
  const left = dialog.locator("#review-left");
  await expect(left).toContainText(
    "途中で抜けた作業 3件（別の Sprint へ 1件・見送り・取消 1件・Sprint 外 1件・うち初日より後に入れた 1件） #301→Sprint 11 #302（後）",
  );
  await expect(
    left.getByRole("link", { name: "#301", exact: true }),
  ).toHaveAttribute(
    "href",
    "https://github.com/engineer-first/idea-boost/issues/301",
  );
  // 反省の先頭に、記録から Sprint 中の停滞を並べる。
  const stalls = dialog.locator("#review-stalls");
  await expect(stalls).toContainText("Sprint 中の停滞（1件）");
  await expect(stalls.locator("[data-review-stall]")).toHaveCount(1);
  // 記録が届く前の描画で、節の場所に余計な文字を残さない。
  await expect(dialog.locator("#sprint-review-body")).not.toContainText("null");
  await expect(stalls.locator('[data-review-stall="t0-0-1"]')).toContainText(
    "作業中 のまま 3 学校日（10/28〜10/31・今も）",
  );
  await expect(stalls.getByRole("link", { name: /^#101 / })).toHaveAttribute(
    "href",
    f.board.tasks[1].url,
  );
  // 停滞の次に、記録したデイリーの時間を並べる（#156）。
  const dailies = dialog.locator("#review-dailies");
  await expect(dailies).toContainText(
    "デイリーの時間（記録）（2回・15分超過 1回）",
  );
  await expect(dailies.locator("[data-review-daily]")).toHaveText([
    "10/28 17:30（15分を 2:30 超過）・話した 5/6人",
    "10/29 9:00・話した 6/6人",
  ]);
  expect(
    await dialog.evaluate(
      (root) =>
        !!(
          root
            .querySelector("#review-stalls")!
            .compareDocumentPosition(root.querySelector("#review-dailies")!) &
          Node.DOCUMENT_POSITION_FOLLOWING
        ),
    ),
  ).toBe(true);
  await dialog.locator("#sprint-review-copy").click();
  await expect(dialog.locator("#sprint-review-status")).toContainText(
    "コピーしました",
  );
  const text = await page.evaluate(() => navigator.clipboard.readText());
  expect(text).toContain(
    "#### デイリーの時間（記録）（2回・15分超過 1回）\n\n- 10/28 17:30（15分を 2:30 超過）・話した 5/6人\n- 10/29 9:00・話した 6/6人\n",
  );
  expect(text).toMatch(
    /### 反省\n\n#### Sprint 中の停滞（1件）\n\n- #101 .+ — 作業中 のまま 3 学校日（10\/28〜10\/31・今も）\n/,
  );
  expect(text).toContain(
    "- 途中で増えた作業（PBI は Sprint 開始以降に起票か途中で入れたもの・タスクは初日 10/28 の記録に無かったもの）: 2件（PBI 1件・タスク 1件・うち開始前に起票した PBI 1件）: #1 #101",
  );
  expect(text).toContain(
    "- 途中で抜けた作業（初日 10/28 の記録で Sprint にあったか、その後に入れたタスク）: 3件（別の Sprint へ 1件・見送り・取消 1件・Sprint 外 1件・うち初日より後に入れた 1件）: #301→Sprint 11 #302（後）",
  );
  await page.keyboard.press("Escape");

  // 別の Sprint の記録は使わない（起票日時だけで数え、開始前起票の #101 は出ない）。
  recordTitle = "Sprint 9";
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await page.locator("#operations").click();
  await expect(page.locator("#current-sprint-label")).toHaveText(
    "現在：Sprint 10",
  );
  await page.locator("#sprint-review").click();
  await expect(added).toContainText("途中で増えた作業 0件");
  await expect(added).toContainText(
    "開始前に起票して途中で入れた作業は含まない",
  );
  // 別の Sprint の記録なら、抜けた作業も停滞も 0件と断定せず出さない。
  await expect(dialog.locator("#review-left")).toHaveCount(0);
  await expect(dialog.locator("#review-stalls")).toHaveCount(0);
  await expect(dialog.locator("#review-dailies")).toHaveCount(0);
  expect(f.posts()).toBe(before);
});

// 残りの見積時間: ボードの PBI 行・担当者候補と同じ値を、まとめの表・担当者別・コピーへ写す。
test("review summary copies remaining hours per PBI and per person matching the board", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const f = await setup(page);
  await page.route(/\/api\/burndown(?:\?.*)?$/, (route) =>
    route.fulfill({ status: 404, json: { error: "sprint_unavailable" } }),
  );
  (f.board.scope as any).estimateHoursField = true;
  const other = { login: "other", name: "別の担当者" };
  f.board.assigneeOptions = [...f.board.assigneeOptions, other as any];
  for (const task of f.board.tasks as any[])
    Object.assign(task, {
      subIssueCount: 0,
      parentId: task.lane,
      estimateHours: 1,
    });
  const p0 = (f.board.tasks as any[]).filter((t) => t.lane === "p0");
  p0[0].assignees = [other];
  p0[0].estimateHours = null;
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await expect(page.locator('[data-lane-hours="p0"]')).toHaveText(
    "残り 12h / 16h · 未見積 1件",
  );
  const before = f.posts();
  await openReview(page);
  const dialog = page.locator("#sprint-review-dialog");
  await expect(dialog.locator('[data-review-hours="p0"]')).toHaveText(
    "12 / 16h（未見積 1件）",
  );
  await expect(dialog.locator('[data-review-hours="p1"]')).toHaveText(
    "13 / 17h",
  );
  // 残りの多い順。tester は 6 PBI の残り 13 件ずつから other へ移した 1 件を除く 77 件。
  const people = dialog.locator("[data-review-person]");
  await expect(people).toHaveCount(2);
  // 完了件数は未見積の作業も数え、担当者候補と同じ対象・完了の定義で写す（#76）。
  await expect(people.nth(0)).toContainText("残り 77h・完了 24/101件");
  await expect(people.nth(1)).toHaveText(
    /別の担当者\s*残り 0h（未見積 1件）・完了 0\/1件/,
  );
  await people.nth(1).scrollIntoViewIfNeeded();
  await page.screenshot({
    path: `test-results/review-hours-${page.viewportSize()!.width}.png`,
  });
  await dialog.locator("#sprint-review-copy").click();
  await expect(dialog.locator("#sprint-review-status")).toContainText(
    "コピーしました",
  );
  const copied = await page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    return {
      text: await (await item.getType("text/plain")).text(),
      html: await (await item.getType("text/html")).text(),
    };
  });
  expect(copied.text).toContain("| 4/17 | 13 / 17h |");
  expect(copied.text).toContain(
    "- 別の担当者: 残り 0h（未見積 1件）・完了 0/1件",
  );
  expect(copied.html).toContain("<th>残り h</th>");
  expect(copied.html).toContain("担当者別の残り（見積）");
  expect(f.posts()).toBe(before);
});

// ページ送りがあっても、まとめは表示中の PBI 全部の SP を数える（#68）。
// 同梱 SP はページ外の値も持つので未設定と数えない。読めない SP は未設定と分け、合計を断定しない。
test("review summary counts off-page PBI points and never reports unreadable SP as unset", async ({
  page,
}) => {
  const f = await setup(page);
  (f.board as any).storyPoints = {
    values: { 1: 3, 2: 5, 3: 2, 4: 1, 5: 8, 6: null },
  };
  f.board.lanes[0].status = "完了";
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await page.locator("#operations").click();
  await chooseToolbarOption(page, "fit-mode", "3");
  await expect(page.locator(".pbi-title")).toHaveCount(3);
  // 見出しの合計もページ外を含む（ページ送りで消えない）。
  await expect(page.locator(".board-head .board-totals")).toContainText(
    "計 19 SP（未設定 1件）",
  );
  const before = f.posts();
  await openReview(page);
  const dialog = page.locator("#sprint-review-dialog");
  await expect(dialog.locator("[data-review-pbi]")).toHaveCount(6);
  const stats = dialog.locator(".review-stats");
  await expect(stats).toContainText("19 SP");
  await expect(stats).toContainText("SP 未設定 1件");
  await expect(stats).not.toContainText("確認できません");
  await expect(dialog.locator('[data-review-pbi="p4"] td').nth(3)).toHaveText(
    "8",
  );
  await page.keyboard.press("Escape");
  // p5 の SP が欠落（未取得）: 未設定とは数えず、計画とベロシティを 0 や部分和で断定しない。
  delete (f.board as any).storyPoints.values[5];
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(3);
  await openReview(page);
  await expect(stats).toContainText("SP を確認できない PBI 1件");
  await expect(stats).toContainText("SP 未設定 1件");
  await expect(
    dialog.locator(".review-stat").filter({ hasText: "計画" }),
  ).toContainText("確認できません");
  await expect(
    dialog.locator(".review-stat").filter({ hasText: "今回のベロシティ" }),
  ).toContainText("確認できません");
  await expect(dialog.locator('[data-review-pbi="p4"] td').nth(3)).toHaveText(
    "—",
  );
  expect(f.posts()).toBe(before);
});

// 反省（良かったこと / 次に変えること）: 人が書き、キーボードで欄を移れ、コピーの末尾に入る。
// GitHub へは書かず、閉じて開き直しても残り、表示範囲（Sprint）を変えると消える。
test("reflection is typed by keyboard, copied at the end and cleared when the sprint changes", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const f = await setup(page);
  Object.assign(f.board.scope, {
    milestones: [
      { number: 9, title: "Sprint 9" },
      { number: 10, title: "Sprint 10" },
    ],
    selectedMilestone: "9",
  });
  await page.route("**/api/board?milestone=10", (r) => {
    Object.assign(f.board.scope, { selectedMilestone: "10" });
    return r.fulfill({ json: f.board });
  });
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  const before = f.posts();
  await openReview(page);
  const dialog = page.locator("#sprint-review-dialog");
  const good = dialog.locator('[data-review-reflection="good"]');
  const change = dialog.locator('[data-review-reflection="change"]');
  await expect(good).toHaveAccessibleName("良かったこと");
  await expect(change).toHaveAccessibleName("次に変えること");
  await good.focus();
  await page.keyboard.type("毎日デモできた");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("早めに共有した");
  await page.keyboard.press("Tab");
  await expect(change).toBeFocused();
  await page.keyboard.type("見積を先に書く");
  await dialog.locator("#sprint-review-copy").click();
  await expect(dialog.locator("#sprint-review-status")).toContainText(
    "コピーしました",
  );
  const copied = await page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    return {
      text: await (await item.getType("text/plain")).text(),
      html: await (await item.getType("text/html")).text(),
    };
  });
  expect(copied.text).toMatch(
    /### 反省\n\n#### 良かったこと\n\n毎日デモできた\n早めに共有した\n\n#### 次に変えること\n\n見積を先に書く\n$/,
  );
  expect(copied.html).toContain(
    "<h3>反省</h3><h4>良かったこと</h4><p>毎日デモできた<br>早めに共有した</p>",
  );
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await openReview(page);
  await expect(change).toHaveValue("見積を先に書く");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  if (
    (await page.locator("#operations").getAttribute("aria-expanded")) !== "true"
  )
    await page.locator("#operations").click();
  await chooseToolbarOption(page, "milestone-filter", "10");
  await expect(page.locator("#milestone-filter")).toHaveValue("10");
  await openReview(page);
  await expect(good).toHaveValue("");
  await expect(change).toHaveValue("");
  expect(f.posts()).toBe(before);
});

// 人が書く欄は、同じ表示範囲・同じ Sprint ならこの端末で再読み込み後も戻る。範囲を変えれば出ず、
// 空にすれば保存からも消え、公開範囲が失効したら保存ごと消す。GitHub へは何も書かない。
test("review notes survive reload per sprint, stay apart across scopes and vanish when the scope stops being public", async ({
  page,
}) => {
  const f = await setup(page);
  Object.assign(f.board.scope, {
    milestones: [
      { number: 9, title: "Sprint 9" },
      { number: 10, title: "Sprint 10" },
    ],
    selectedMilestone: "9",
  });
  await page.route("**/api/board?milestone=10", (r) => {
    Object.assign(f.board.scope, { selectedMilestone: "10" });
    return r.fulfill({ json: f.board });
  });
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  const before = f.posts();
  const dialog = page.locator("#sprint-review-dialog");
  const good = dialog.locator('[data-review-reflection="good"]');
  const previous = dialog.locator("#review-previous");
  const saved = () =>
    page.evaluate(() => localStorage.getItem("ideaboost-review-notes"));
  await openReview(page);
  await good.focus();
  await page.keyboard.type("毎日デモできた");
  await previous.focus();
  await page.keyboard.type("7");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await openReview(page);
  await expect(good).toHaveValue("毎日デモできた");
  await expect(previous).toHaveValue("7");
  await page.keyboard.press("Escape");

  if (
    (await page.locator("#operations").getAttribute("aria-expanded")) !== "true"
  )
    await page.locator("#operations").click();
  await chooseToolbarOption(page, "milestone-filter", "10");
  await expect(page.locator("#milestone-filter")).toHaveValue("10");
  await openReview(page);
  await expect(good).toHaveValue("");
  await expect(previous).toHaveValue("");
  await page.keyboard.press("Escape");

  // 欄を空にしたら、その Sprint の保存も消える。
  f.board.scope.selectedMilestone = "9";
  await page.reload();
  await expect(page.locator("#milestone-filter")).toHaveValue("9");
  await openReview(page);
  await expect(good).toHaveValue("毎日デモできた");
  await good.fill("");
  await previous.fill("");
  await page.keyboard.press("Escape");
  expect(await saved()).toBeNull();
  await page.reload();
  await openReview(page);
  await expect(good).toHaveValue("");
  await good.fill("見積を先に書く");
  await page.keyboard.press("Escape");
  expect(await saved()).toContain("見積を先に書く");

  // 公開範囲の失効を受けたら、書きかけと一緒に保存も消す。
  f.velocity.status = 403;
  f.velocity.json = { error: "scope_not_public" };
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await openReview(page);
  await expect(page.locator("#empty")).toContainText("公開範囲");
  await expect(dialog).toBeHidden();
  expect(await saved()).toBeNull();
  expect(f.posts()).toBe(before);
});

// レトロで前回の Try を見返す（#115）: 前回の Sprint（前回のベロシティと同じ選び方）に同じボード（Milestone の選択は問わない）で書いた
// 「次に変えること」を、反省の上に読み取り専用で出し、コピーにも入れる。前回の Sprint 自身のまとめには出さない。
test("retro shows the previous sprint's next change above the reflection and copies it", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const f = await setup(page);
  Object.assign(f.board.scope, {
    milestones: [
      { number: 9, title: "Sprint 9" },
      { number: 10, title: "Sprint 10" },
    ],
    selectedMilestone: "9",
  });
  f.velocity.json = {
    ok: true,
    sprints: [
      {
        number: 9,
        title: "Sprint 9",
        startAt: "2026-10-13T15:00:00.000Z",
        endAt: "2026-10-20T15:00:00.000Z",
        velocity: 12,
        pbis: 3,
        unpointed: 0,
      },
    ],
    checkedAt: "2026-10-26T00:00:00Z",
  };
  await page.route("**/api/board?milestone=10", (r) => {
    Object.assign(f.board.scope, { selectedMilestone: "10" });
    return r.fulfill({ json: f.board });
  });
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  const before = f.posts();
  const dialog = page.locator("#sprint-review-dialog");
  const carried = dialog.locator("#review-carried");
  await openReview(page);
  await expect(dialog.locator("#review-previous-hint")).toHaveText(
    "終わった Sprint がありません",
  );
  await expect(carried).toBeHidden();
  await dialog.locator('[data-review-reflection="change"]').focus();
  await page.keyboard.type("見積を先に書く");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("Wait を毎朝見る");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  if (
    (await page.locator("#operations").getAttribute("aria-expanded")) !== "true"
  )
    await page.locator("#operations").click();
  await chooseToolbarOption(page, "milestone-filter", "10");
  await expect(page.locator("#milestone-filter")).toHaveValue("10");
  await openReview(page);
  await expect(carried).toBeVisible();
  await expect(carried).toContainText(
    "前回（Sprint 9）に決めた「次に変えること」",
  );
  await expect(carried.locator(".review-carried-text")).toHaveText(
    "見積を先に書く\nWait を毎朝見る",
  );
  await expect(dialog.locator('[data-review-reflection="change"]')).toHaveValue(
    "",
  );
  await dialog.locator("#sprint-review-copy").click();
  await expect(dialog.locator("#sprint-review-status")).toContainText(
    "コピーしました",
  );
  const copied = await page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    return {
      text: await (await item.getType("text/plain")).text(),
      html: await (await item.getType("text/html")).text(),
    };
  });
  expect(copied.text).toContain(
    "### 反省\n\n#### 前回（Sprint 9）に決めた「次に変えること」\n\n見積を先に書く\nWait を毎朝見る\n\n#### 良かったこと",
  );
  expect(copied.html).toContain(
    "<h3>反省</h3><h4>前回（Sprint 9）に決めた「次に変えること」</h4><p>見積を先に書く<br>Wait を毎朝見る</p>",
  );
  expect(f.posts()).toBe(before);
});

// ボードを 1 枚の画像でコピーする（#118）。担当者で絞り込んでいても、まとめと同じ PBI の
// 全作業を描き、PNG をクリップボードへ入れる。GitHub へは書かず、拒否されたら文で伝える。
test("board image copies every displayed PBI regardless of the assignee filter", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const f = await setup(page);
  const alice = { login: "alice", name: "アリス", avatarUrl: "" };
  f.board.assigneeOptions = [...f.board.assigneeOptions, alice];
  f.board.tasks[0].assignees = [alice];
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await page.locator("#board").focus();
  await page.keyboard.press("a");
  await page.keyboard.press("a");
  await expect(page.locator("#assignee-filter")).toHaveValue("alice");
  await expect(page.locator("#board [data-task]")).toHaveCount(1);
  // 画像の元の SVG を、PNG へ変換するときの blob から読む（画素は比べない）。
  await page.evaluate(() => {
    const create = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (blob: Blob) => {
      if (blob.type.startsWith("image/svg"))
        (window as any).boardSvg = blob.text();
      return create(blob);
    };
  });
  const before = f.posts();
  await openReview(page);
  const dialog = page.locator("#sprint-review-dialog");
  const copy = dialog.getByRole("button", { name: "ボードを画像でコピー" });
  await copy.click();
  await expect(dialog.locator("#sprint-review-status")).toContainText(
    "ボードを画像でコピーしました",
  );
  const image = await page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    const bitmap = await createImageBitmap(await item.getType("image/png"));
    return {
      types: item.types,
      width: bitmap.width,
      height: bitmap.height,
      svg: (await (window as any).boardSvg) as string,
    };
  });
  expect(image.types).toContain("image/png");
  expect(image.width).toBe(2880);
  expect(image.svg.match(/data-board-pbi=/g)).toHaveLength(6);
  // 絞り込み前の全作業（各 PBI の ToDo 5・Doing 4・Wait 4・Done 4）を描き、5 件のセルは省いた件数を出す。
  expect(image.svg).toContain(">ToDo  30<");
  expect(image.svg).toContain(">Doing  24<");
  expect(image.svg.match(/ほか 2件（計 5件）/g)).toHaveLength(6);
  expect(f.posts()).toBe(before);
  // クリップボードが拒否されたら、まとめの status に理由を文で出す。
  await page.evaluate(() => {
    navigator.clipboard.write = () =>
      Promise.reject(new DOMException("denied", "NotAllowedError"));
  });
  await copy.click();
  await expect(dialog.locator("#sprint-review-status")).toContainText(
    "画像をコピーできませんでした",
  );
  await expect(dialog.locator("#sprint-review-status")).toHaveAttribute(
    "data-state",
    "error",
  );
});

// ベロシティの推移を 1 枚の画像でコピーする（#125）。終わった Sprint の値が届くまでは押せず、
// 届いたら古い順＋今回の棒グラフを PNG でクリップボードへ入れる。取得できないときは押せない。GitHub へは書かない。
test("velocity image waits for ended sprints and copies them oldest first with this sprint", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const f = await setup(page);
  (f.board as any).storyPoints = {
    values: { 1: 3, 2: 5, 3: 2, 4: 1, 5: 8, 6: 2 },
  };
  f.board.lanes[0].status = "完了";
  const sprint = (number: number, velocity: number | null) => ({
    number,
    title: `Sprint ${number}`,
    startAt: "2026-10-13T15:00:00.000Z",
    endAt: "2026-10-20T15:00:00.000Z",
    ...(velocity === null ? { velocity } : { velocity, pbis: 3, unpointed: 0 }),
  });
  f.velocity.json = {
    ok: true,
    sprints: [sprint(9, 12), sprint(8, null), sprint(7, 10)],
    checkedAt: "2026-10-26T00:00:00Z",
  };
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/velocity", async (route) => {
    await held;
    await route.fallback();
  });
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await page.evaluate(() => {
    const create = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (blob: Blob) => {
      if (blob.type.startsWith("image/svg"))
        (window as any).velocitySvg = blob.text();
      return create(blob);
    };
  });
  const before = f.posts();
  await openReview(page);
  const dialog = page.locator("#sprint-review-dialog");
  const copy = dialog.getByRole("button", { name: "ベロシティを画像でコピー" });
  await expect(copy).toBeDisabled();
  release();
  await expect(copy).toBeEnabled();
  await copy.click();
  await expect(dialog.locator("#sprint-review-status")).toContainText(
    "ベロシティの推移を画像でコピーしました",
  );
  const image = await page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    const bitmap = await createImageBitmap(await item.getType("image/png"));
    return {
      types: item.types,
      width: bitmap.width,
      svg: (await (window as any).velocitySvg) as string,
    };
  });
  expect(image.types).toContain("image/png");
  expect(image.width).toBe(1920);
  const order = ["Sprint 7", "Sprint 8", "Sprint 9", "今回"].map((s) =>
    image.svg.indexOf(`>${s}<`),
  );
  expect(order.every((i) => i > 0)).toBe(true);
  expect([...order].sort((a, b) => a - b)).toEqual(order);
  expect(image.svg).toContain(">10 SP<");
  expect(image.svg).toContain(">12 SP<");
  expect(image.svg).toContain(">取得できません<");
  // 今回は「今回のベロシティ」と同じ値（完了した PBI #1 の 3 SP）。
  expect(image.svg).toContain(">3 SP<");
  expect(f.posts()).toBe(before);
  await page.keyboard.press("Escape");

  // 読めないときは押せない（0 の棒にしない）。
  f.velocity.status = 503;
  f.velocity.json = { ok: false, error: "story_points_unavailable" };
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await openReview(page);
  await expect(dialog.locator("#review-previous-hint")).toHaveText(
    "取得できません（手入力）",
  );
  await expect(copy).toBeDisabled();
});

// PBI 一覧と SP を 1 枚の表画像でコピーする（#137）。キーボードで届き、Markdown の PBI 一覧と
// 同じ PBI・SP を PNG でクリップボードへ入れる。SP 未設定は合計に数えない。拒否されたら成功と出さない。
test("PBI table image is reachable by keyboard and copies the same PBIs and SP as the summary", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const f = await setup(page);
  (f.board as any).storyPoints = {
    values: { 1: 3, 2: 5, 3: 2, 4: 1, 5: 8, 6: null },
  };
  f.board.lanes[0].status = "完了";
  f.board.lanes[5].status = "完了";
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await page.evaluate(() => {
    const create = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (blob: Blob) => {
      if (blob.type.startsWith("image/svg"))
        (window as any).pbiSvg = blob.text();
      return create(blob);
    };
  });
  const before = f.posts();
  await openReview(page);
  const dialog = page.locator("#sprint-review-dialog");
  const copy = dialog.getByRole("button", { name: "PBI 一覧を画像でコピー" });
  await expect(copy).toBeEnabled();
  // 画像コピーの並び（ボード → ベロシティ → PBI 一覧）を Tab でたどって届く。
  await dialog
    .getByRole("button", { name: "ベロシティを画像でコピー" })
    .focus();
  await page.keyboard.press("Tab");
  await expect(copy).toBeFocused();
  await page.keyboard.press("Enter");
  const status = dialog.locator("#sprint-review-status");
  await expect(status).toContainText("PBI 一覧を画像でコピーしました");
  await expect(status).toHaveAttribute("data-state", "done");
  const image = await page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    const bitmap = await createImageBitmap(await item.getType("image/png"));
    return {
      types: item.types,
      width: bitmap.width,
      svg: (await (window as any).pbiSvg) as string,
    };
  });
  expect(image.types).toContain("image/png");
  expect(image.width).toBe(2400);
  const rows = [
    ...image.svg.matchAll(/data-number="(\d+)" data-sp="([^"]*)"/g),
  ].map(([, n, sp]) => `#${n} ${sp}`);
  // まとめの PBI 一覧と同じ 6 件・同じ SP（#6 は未設定）。
  const shown = await page
    .locator(".pbi-title")
    .evaluateAll((els) => els.length);
  expect(rows).toHaveLength(shown);
  expect(rows).toContain("#1 3");
  expect(rows).toContain("#6 未設定");
  // 完了は #1（3 SP）と #6（未設定）。未設定は合計に数えない。
  expect(image.svg).toContain("完了した SP の合計: 3 SP（計画 19 SP）");
  expect(image.svg).toContain("SP 未設定 1件は合計に数えない");
  expect(f.posts()).toBe(before);

  await page.evaluate(() => {
    navigator.clipboard.write = () =>
      Promise.reject(new DOMException("denied", "NotAllowedError"));
  });
  await page.keyboard.press("Enter");
  await expect(status).toContainText("画像をコピーできませんでした");
  await expect(status).toHaveAttribute("data-state", "error");
  await expect(status).not.toContainText("コピーしました");
});

// デモゴールと受け入れ基準を 1 枚の画像でコピーする（#154）。キーボードで届き、まとめと同じ PBI の
// 体験を 16:9 の PNG でクリップボードへ入れる。拒否されたら成功と出さない。
test("goal image is reachable by keyboard and copies every listed PBI's goal as one 16:9 image", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const f = await setup(page);
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await page.evaluate(() => {
    const create = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (blob: Blob) => {
      if (blob.type.startsWith("image/svg"))
        (window as any).goalSvg = blob.text();
      return create(blob);
    };
  });
  const before = f.posts();
  await openReview(page);
  const dialog = page.locator("#sprint-review-dialog");
  const copy = dialog.getByRole("button", { name: "デモゴールを画像でコピー" });
  await expect(copy).toBeEnabled();
  // 画像コピーの並び（… → PBI 一覧 → デモゴール）を Tab でたどって届く。
  await dialog.getByRole("button", { name: "PBI 一覧を画像でコピー" }).focus();
  await page.keyboard.press("Tab");
  await expect(copy).toBeFocused();
  await page.keyboard.press("Enter");
  const status = dialog.locator("#sprint-review-status");
  await expect(status).toContainText("デモゴールを画像でコピーしました");
  await expect(status).toHaveAttribute("data-state", "done");
  const image = await page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    const bitmap = await createImageBitmap(await item.getType("image/png"));
    return {
      types: item.types,
      width: bitmap.width,
      height: bitmap.height,
      svg: (await (window as any).goalSvg) as string,
    };
  });
  expect(image.types).toContain("image/png");
  expect([image.width, image.height]).toEqual([3200, 1800]);
  const cards = [
    ...image.svg.matchAll(/data-goal-card="\d+" data-number="(\d+)"/g),
  ].map(([, n]) => `#${n}`);
  const shown = await page
    .locator(".pbi-title")
    .evaluateAll((els) => els.length);
  expect(cards).toHaveLength(shown);
  expect(f.posts()).toBe(before);

  await page.evaluate(() => {
    navigator.clipboard.write = () =>
      Promise.reject(new DOMException("denied", "NotAllowedError"));
  });
  await page.keyboard.press("Enter");
  await expect(status).toContainText("画像をコピーできませんでした");
  await expect(status).toHaveAttribute("data-state", "error");
  await expect(status).not.toContainText("コピーしました");
});

// 残ったタスクと理由を 1 枚の表画像でコピーする（#155）。キーボードで届き、画面で記入した理由を
// そのまま、未記入は「（記入）」で 16:9 の PNG に描く。拒否されたら成功と出さない。
test("remaining-task image is reachable by keyboard and carries the reasons written on screen", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const f = await setup(page);
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await page.evaluate(() => {
    const create = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (blob: Blob) => {
      if (blob.type.startsWith("image/svg"))
        (window as any).remainingSvg = blob.text();
      return create(blob);
    };
  });
  const before = f.posts();
  await openReview(page);
  const dialog = page.locator("#sprint-review-dialog");
  const reasons = dialog.locator("[data-review-reason]");
  // 6 PBI × 13 件の残りは 1 枚に入らないので、切った件数も確かめる。
  const count = 6 * 13;
  await expect(reasons).toHaveCount(count);
  await reasons.first().fill("レビュー待ちで止まった");
  const copy = dialog.getByRole("button", {
    name: "残ったタスクを画像でコピー",
  });
  await expect(copy).toBeEnabled();
  // 画像コピーの並び（… → デモゴール → 残ったタスク）を Tab でたどって届く。
  await dialog
    .getByRole("button", { name: "デモゴールを画像でコピー" })
    .focus();
  await page.keyboard.press("Tab");
  await expect(copy).toBeFocused();
  await page.keyboard.press("Enter");
  const status = dialog.locator("#sprint-review-status");
  await expect(status).toContainText("残ったタスクを画像でコピーしました");
  await expect(status).toHaveAttribute("data-state", "done");
  const image = await page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    const bitmap = await createImageBitmap(await item.getType("image/png"));
    return {
      types: item.types,
      width: bitmap.width,
      height: bitmap.height,
      svg: (await (window as any).remainingSvg) as string,
    };
  });
  expect(image.types).toContain("image/png");
  expect([image.width, image.height]).toEqual([3200, 1800]);
  expect(image.svg).toContain(">レビュー待ちで止まった<");
  expect(image.svg).toContain(">（記入）<");
  const drawn = [...image.svg.matchAll(/data-remaining-task=/g)].length;
  const hidden = Number(
    image.svg.match(/data-remaining-hidden="">ほか (\d+)件/)?.[1],
  );
  expect(hidden).toBeGreaterThan(0);
  expect(drawn + hidden).toBe(count);
  expect(f.posts()).toBe(before);

  await page.evaluate(() => {
    navigator.clipboard.write = () =>
      Promise.reject(new DOMException("denied", "NotAllowedError"));
  });
  await page.keyboard.press("Enter");
  await expect(status).toContainText("画像をコピーできませんでした");
  await expect(status).toHaveAttribute("data-state", "error");
  await expect(status).not.toContainText("コピーしました");
});

// 反省を 1 枚の画像でコピーする（#160）。キーボードで届き、画面で書いた良かったこと / 次に変えることを
// そのまま、未記入は「（記入）」で 16:9 の PNG に描く。通信せず、拒否されたら成功と出さない。
test("reflection image is reachable by keyboard and carries what was written on screen", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const f = await setup(page);
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await page.evaluate(() => {
    const create = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (blob: Blob) => {
      if (blob.type.startsWith("image/svg"))
        (window as any).reflectionSvg = blob.text();
      return create(blob);
    };
  });
  const before = f.posts();
  await openReview(page);
  const dialog = page.locator("#sprint-review-dialog");
  await dialog
    .locator('[data-review-reflection="good"]')
    .fill("毎日デモできた\n早めに共有した");
  const copy = dialog.getByRole("button", { name: "反省を画像でコピー" });
  await expect(copy).toBeEnabled();
  // 7 つの画像コピーは「画像でコピー」の group に 1 行で並ぶ（#162）。2 行目は見落とされ、本文も押し下げる。
  const imageGroup = dialog.getByRole("group", { name: "画像でコピー" });
  const tops = await imageGroup
    .getByRole("button")
    .evaluateAll((buttons) =>
      buttons.map((b) => Math.round(b.getBoundingClientRect().top)),
    );
  expect(tops).toHaveLength(7);
  expect(new Set(tops).size).toBe(1);
  // 画像コピーの並び（… → 残ったタスク → 次の Sprint の候補 → 反省）を Tab でたどって届く。
  await dialog
    .getByRole("button", { name: "次の Sprint の候補を画像でコピー" })
    .focus();
  await page.keyboard.press("Tab");
  await expect(copy).toBeFocused();
  await page.keyboard.press("Enter");
  const status = dialog.locator("#sprint-review-status");
  await expect(status).toContainText("反省を画像でコピーしました");
  await expect(status).toHaveAttribute("data-state", "done");
  const image = await page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    const bitmap = await createImageBitmap(await item.getType("image/png"));
    return {
      types: item.types,
      width: bitmap.width,
      height: bitmap.height,
      svg: (await (window as any).reflectionSvg) as string,
    };
  });
  expect(image.types).toContain("image/png");
  expect([image.width, image.height]).toEqual([3200, 1800]);
  expect(image.svg).toContain(">毎日デモできた<");
  expect(image.svg).toContain(">早めに共有した<");
  expect(image.svg).toMatch(
    /data-reflection-card="change" data-reflection="unset"/,
  );
  expect(image.svg).toContain(">（記入）<");
  expect(f.posts()).toBe(before);

  await page.evaluate(() => {
    navigator.clipboard.write = () =>
      Promise.reject(new DOMException("denied", "NotAllowedError"));
  });
  await page.keyboard.press("Enter");
  await expect(status).toContainText("画像をコピーできませんでした");
  await expect(status).toHaveAttribute("data-state", "error");
  await expect(status).not.toContainText("コピーしました");
});

// スライドの 9 枚（表紙 #235・次の Sprint の候補 #312 を含む）をスライドの順の名前で一度に保存する（#169）。ベロシティを読み込み中は押せず、
// まとめと同じ Sprint のバーンダウンだけを入れ、作れない画像は飛ばして理由を出す。GitHub へは書かない。
test("save-all writes the nine slide images in slide order and names what it skipped", async ({
  page,
}) => {
  const stamp = "2026-10-28T02:00:00.000Z";
  await page.clock.install({ time: new Date(stamp) });
  await page.route("**/api/current-sprint", (r) =>
    r.fulfill({
      json: {
        ok: true,
        status: "current",
        checkedAt: stamp,
        currentSprint: {
          number: 10,
          title: "Sprint 10",
          startAt: "2026-10-27T15:00:00.000Z",
          endAt: "2026-11-08T15:00:00.000Z",
          policy: "sprint-v2-exclusive-jst",
        },
      },
    }),
  );
  const f = await setup(page, { customCurrentSprint: true });
  let recordTitle = "Sprint 10";
  const point = (day: string, remainingHours: number) => ({
    at: `${day}T08:00:00Z`,
    day,
    remainingHours,
    estimatedHours: 8,
    estimated: 3,
    unestimated: 0,
    total: 3,
  });
  await page.route(/\/api\/burndown(?:\?.*)?$/, (r) =>
    r.fulfill({
      json: withRebase({
        ok: true,
        scope: "view16",
        observedAt: "2026-10-28T08:00:00Z",
        milestone: 10,
        milestones: [{ number: 10, title: recordTitle, dueOn: null }],
        current: {
          remainingHours: 5,
          estimatedHours: 8,
          estimated: 3,
          unestimated: 0,
          total: 3,
          cancelled: 0,
          excludedChildren: 0,
        },
        observations: [point("2026-10-27", 8), point("2026-10-28", 5)],
      }),
    }),
  );
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/velocity", async (route) => {
    await held;
    await route.fallback();
  });
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await page.evaluate(() => {
    const create = URL.createObjectURL.bind(URL);
    (window as any).svgs = [];
    URL.createObjectURL = (blob: Blob) => {
      if (blob.type.startsWith("image/svg"))
        (window as any).svgs.push(blob.text());
      return create(blob);
    };
  });
  const before = f.posts();
  await openReview(page);
  const dialog = page.locator("#sprint-review-dialog");
  const save = dialog.getByRole("button", { name: "画像をまとめて保存" });
  await expect(save).toBeDisabled();
  release();
  await expect(save).toBeEnabled();

  const names: string[] = [];
  const pngs: boolean[] = [];
  page.on("download", async (download) => {
    names.push(download.suggestedFilename());
    const path = await download.path();
    const bytes = readFileSync(path);
    pngs.push(bytes.subarray(1, 4).toString() === "PNG");
  });
  await save.focus();
  await page.keyboard.press("Enter");
  const status = dialog.locator("#sprint-review-status");
  await expect(status).toHaveText("9 枚の画像をスライドの順に保存しました。");
  await expect(status).toHaveAttribute("data-state", "done");
  await expect.poll(() => pngs.length).toBe(9);
  expect(names).toEqual(
    [
      "表紙",
      "ボード",
      "バーンダウン",
      "ベロシティ",
      "PBI_一覧",
      "デモゴール",
      "残ったタスク",
      "次の_Sprint_の候補",
      "反省",
    ].map((label, i) => `Sprint_10-0${i + 1}-${label}.png`),
  );
  expect(pngs.every(Boolean)).toBe(true);
  const svgs = await page.evaluate(() =>
    Promise.all((window as any).svgs as Promise<string>[]),
  );
  // 表紙は 1 枚目。現在 Sprint の名前と、目標の欄（fixture の milestone は説明が空なので未記入）を描く。
  expect(svgs[0]).toContain(">Sprint 10 スプリントレビュー<");
  expect(svgs[0]).toContain('data-cover-goal="unset"');
  expect(svgs[2]).toContain(">Sprint 10 バーンダウン<");
  expect(svgs[2]).toContain(">残り：5h<");
  // 次の Sprint の候補（#312）は、ボードに出していない 7 件目の PBI。
  expect(svgs[7]).toContain('data-number="7"');
  // 7 つの画像コピーの行（#162）は崩さない。
  const tops = await dialog
    .getByRole("group", { name: "画像でコピー" })
    .getByRole("button")
    .evaluateAll((buttons) =>
      buttons.map((b) => Math.round(b.getBoundingClientRect().top)),
    );
  expect(new Set(tops).size).toBe(1);

  // 別の Sprint の記録はバーンダウンに使わず、飛ばした理由を消さずに出す。番号は詰めない。
  recordTitle = "Sprint 9";
  names.length = 0;
  pngs.length = 0;
  await save.click();
  await expect(status).toContainText(
    "8 枚の画像をスライドの順に保存しました。",
  );
  await expect(status).toContainText(
    "飛ばした画像: バーンダウン（この Sprint の記録がありません）",
  );
  await expect.poll(() => pngs.length).toBe(8);
  expect(names[2]).toBe("Sprint_10-04-ベロシティ.png");

  // 1 枚も作れなければ失敗と出す（保存したとは出さない）。
  await page.evaluate(() => {
    HTMLCanvasElement.prototype.toDataURL = () => "data:,";
  });
  await save.click();
  await expect(status).toContainText("画像を保存できませんでした。");
  await expect(status).toHaveAttribute("data-state", "error");
  await expect(status).not.toContainText("保存しました");
  expect(f.posts()).toBe(before);
});

// 平均に収まる線（#221）: ボードの線（#219）と同じ PBI の下に、まとめの PBI 一覧でも点線と文を出し、
// コピーにも 1 行で載せる。ベロシティが読めないときは出さない。GitHub へは書かない。
test("review PBI list marks the same average-velocity cut as the board and copies it", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const f = await setup(page);
  const sprint = (n: number, velocity: number) => ({
    number: n,
    title: `Sprint ${n}`,
    startAt: "2026-10-13T15:00:00.000Z",
    endAt: "2026-10-20T15:00:00.000Z",
    velocity,
    pbis: 3,
    unpointed: 0,
  });
  (f.board as any).storyPoints = {
    values: { 1: 3, 2: 5, 3: 2, 4: 1, 5: 8, 6: 2 },
  };
  f.velocity.json = {
    ok: true,
    sprints: [sprint(9, 12), sprint(8, 13), sprint(7, 15)],
    checkedAt: "2026-10-26T00:00:00Z",
  };
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await expect(
    page.locator('#board .board-row.velocity-cut [data-pbi-row="p3"]'),
  ).toHaveCount(1);
  const before = f.posts();
  await openReview(page);
  const dialog = page.locator("#sprint-review-dialog");
  // 3 + 5 + 2 + 1 = 11 ≤ 13.3 → ボードと同じ 4 件目（p3）の下。
  await expect(dialog.locator("tr.review-cut")).toHaveCount(1);
  await expect(
    dialog.locator('tr.review-cut[data-review-pbi="p3"]'),
  ).toHaveCount(1);
  const line = dialog.locator("#review-cut");
  await expect(line).toBeVisible();
  await expect(line).toContainText(
    "平均に収まる線: 直近 3 Sprint の平均 13.3 SP に収まるのは #",
  );
  await expect(line).toContainText("（計 11 SP）・そのうち完了");
  const text = (await line.textContent()) || "";
  await dialog.locator("#sprint-review-copy").click();
  await expect(dialog.locator("#sprint-review-status")).toContainText(
    "コピーしました",
  );
  const markdown = await page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    return (await item.getType("text/plain")).text();
  });
  expect(markdown).toContain(`- ${text}\n`);
  await page.keyboard.press("Escape");

  // ベロシティが読めないときは線も文も出さない。
  f.velocity.status = 503;
  f.velocity.json = { ok: false, error: "story_points_unavailable" };
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await openReview(page);
  await expect(dialog.locator("#review-previous-hint")).toHaveText(
    "取得できません（手入力）",
  );
  await expect(dialog.locator("tr.review-cut")).toHaveCount(0);
  await expect(dialog.locator("#review-cut")).toBeHidden();
  expect(f.posts()).toBe(before);
});

// 次の Sprint の候補（#312）: ボードに出していない Open の PBI を共有手動順で並べ、プランニングと同じ平均に
// 収まる位置に線を引き、画像でコピーできる。ボードを Sprint で絞っているときは既定の読み取りを 1 回だけ読み、
// ボードの選択中の Sprint は変えない。GitHub へは書かない。
test("review lists next sprint candidates in shared order with the average cut and copies them as an image", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const f = await setup(page);
  const extra = (n: number) => ({
    ...f.board.lanes[6],
    id: `p${n - 1}`,
    nodeId: `p${n - 1}`,
    number: n,
    title: `次に取り組む候補 ${n}`,
  });
  f.board.lanes.push(extra(8), extra(9));
  (f.board as any).storyPoints = {
    values: { 1: 3, 2: 5, 3: 2, 4: 1, 5: 8, 6: 2, 7: 5, 8: 13, 9: null },
  };
  const sprint = (n: number, velocity: number) => ({
    number: n,
    title: `Sprint ${n}`,
    startAt: "2026-10-13T15:00:00.000Z",
    endAt: "2026-10-20T15:00:00.000Z",
    velocity,
    pbis: 3,
    unpointed: 0,
  });
  f.velocity.json = {
    ok: true,
    sprints: [sprint(9, 12), sprint(8, 13), sprint(7, 15)],
    checkedAt: "2026-10-26T00:00:00Z",
  };
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  const before = f.posts(),
    reads = f.reads();
  await openReview(page);
  const dialog = page.locator("#sprint-review-dialog");
  const items = dialog.locator("[data-review-next]");
  await expect(items).toHaveText([/#7 .*5 SP$/, /#8 .*13 SP$/, /#9 .*未設定$/]);
  // 5 ≤ 13.3、次の 13 で超える → 1 件目の下。SP 未設定の #9 は 0 として足さない。
  await expect(
    dialog.locator('li.review-cut[data-review-next="p6"]'),
  ).toHaveCount(1);
  await expect(dialog.locator("#review-next-text")).toHaveText(
    "直近 3 Sprint の平均 13.3 SP に収まるのは上から 1件（#7 まで）・線より上の計 5 SP",
  );
  // 絞っていないボードは表示中の読み取りを使い、読み直さない。
  expect(f.reads()).toBe(reads);
  const copy = dialog.getByRole("button", {
    name: "次の Sprint の候補を画像でコピー",
  });
  await copy.click();
  await expect(dialog.locator("#sprint-review-status")).toContainText(
    "次の Sprint の候補を画像でコピーしました",
  );
  const size = await page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    const bitmap = await createImageBitmap(await item.getType("image/png"));
    return [bitmap.width, bitmap.height];
  });
  expect(size[0] * 9).toBe(size[1] * 16);
  await page.keyboard.press("Escape");

  // Sprint で絞ったボード: 既定の読み取りから候補を読み、絞り込み（選択中の Sprint）はそのまま。
  f.board.lanes.forEach((l: any, i: number) => {
    if (i < 6) l.milestone = { number: 9, title: "Sprint 9" };
  });
  Object.assign(f.board.scope, {
    milestones: [{ number: 9, title: "Sprint 9" }],
    selectedMilestone: "9",
  });
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  const filtered = f.reads();
  await openReview(page);
  await expect(items).toHaveCount(3);
  expect(f.reads()).toBe(filtered + 1);
  await expect(page.locator("#milestone-filter")).toHaveValue("9");
  expect(f.posts()).toBe(before);
});

// スライドで映す（#223）: 保存と同じ 9 枚（表紙 #235 が先頭）を同じ順で 1 枚ずつ映し、キーで送り、Esc でまとめの入口へ戻る。
// 作れない画像は飛ばして status に理由を残す。GitHub へは書かない。
test("slides show the summary images in slide order, step by keyboard and return focus on Escape", async ({
  page,
}) => {
  const f = await setup(page);
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  const before = f.posts();
  await openReview(page);
  const dialog = page.locator("#sprint-review-dialog");
  const open = dialog.getByRole("button", { name: "スライドで映す" });
  await expect(open).toBeEnabled();
  await dialog
    .getByRole("heading", { name: "スプリントレビュー用まとめ" })
    .click();
  await page.keyboard.press("s");
  const stage = page.locator("#sprint-review-slides");
  const count = page.locator("#sprint-review-slide-count");
  await expect(stage).toBeVisible();
  await expect(stage).toBeFocused();
  const status = dialog.locator("#sprint-review-status");
  // サンプル表示にはバーンダウンの記録が無いので飛ばし、理由を出す。
  await expect(status).toContainText("8 枚をスライドで映しています。");
  await expect(status).toContainText("飛ばした画像: バーンダウン");
  const labels: string[] = [];
  await expect(count).toHaveText("表紙 1 / 8");
  for (let i = 0; i < 8; i++) {
    labels.push((await count.textContent())!.split(" ").slice(0, -3).join(" "));
    await expect(page.locator("#sprint-review-slide-image")).toHaveAttribute(
      "src",
      /^blob:/,
    );
    await page.keyboard.press(i % 2 ? "ArrowRight" : "PageDown");
  }
  expect(labels).toEqual([
    "表紙",
    "ボード",
    "ベロシティ",
    "PBI 一覧",
    "デモゴール",
    "残ったタスク",
    "次の Sprint の候補",
    "反省",
  ]);
  // 最後の次は回り込まない。←・PageUp で戻り、Home / End で先頭と最後へ。
  await expect(count).toHaveText("反省 8 / 8");
  await page.keyboard.press("ArrowLeft");
  await expect(count).toHaveText("次の Sprint の候補 7 / 8");
  await page.keyboard.press("PageUp");
  await expect(count).toHaveText("残ったタスク 6 / 8");
  await page.keyboard.press("Home");
  await expect(count).toHaveText("表紙 1 / 8");
  await page.keyboard.press("ArrowLeft");
  await expect(count).toHaveText("表紙 1 / 8");
  await page.keyboard.press(" ");
  await expect(count).toHaveText("ボード 2 / 8");
  await page.keyboard.press("End");
  await expect(count).toHaveText("反省 8 / 8");
  // Esc はスライドだけを閉じ、まとめは開いたまま入口へフォーカスを戻す。
  await page.keyboard.press("Escape");
  await expect(stage).toBeHidden();
  await expect(dialog).toBeVisible();
  await expect(open).toBeFocused();
  await expect
    .poll(() => page.evaluate(() => document.fullscreenElement === null))
    .toBe(true);
  expect(f.posts()).toBe(before);
});

// 理由と反省のチーム共有（#224）: 別の端末で書いた共有の内容が出て、欄ごとに revision 付きで送り、
// 競合・結果不明は自動で送り直さず「読み直す」で利用者に判断させる。GitHub へは書かない。
async function sharedSprint9(page: Page) {
  const f = await setup(page);
  Object.assign(f.board.scope, {
    milestones: [
      { number: 9, title: "Sprint 9" },
      { number: 10, title: "Sprint 10" },
    ],
    selectedMilestone: "9",
  });
  await page.route("**/api/board?milestone=10", (r) => {
    Object.assign(f.board.scope, { selectedMilestone: "10" });
    return r.fulfill({ json: f.board });
  });
  return f;
}
test("review reasons and reflection are shared per sprint, sent per field and never resent after a conflict or unknown result", async ({
  page,
}) => {
  const f = await sharedSprint9(page);
  // この端末だけの保存（共有を読めない間に書いた）。共有に中身があれば使わない。
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  const dialog = page.locator("#sprint-review-dialog");
  const good = dialog.locator('[data-review-reflection="good"]');
  const change = dialog.locator('[data-review-reflection="change"]');
  const reason = dialog.locator('[data-review-reason="t0-0-0"]');
  const shared = dialog.locator("#sprint-review-shared");
  const reload = dialog.locator("#sprint-review-shared-reload");
  await openReview(page);
  await expect(shared).toContainText("この端末にだけ残ります");
  await good.fill("この端末の下書き");
  await page.keyboard.press("Escape");
  expect(f.reviewNotes.writes).toHaveLength(0);

  const before = f.posts();
  f.reviewNotes.status = 200;
  f.reviewNotes.store.set(9, {
    good: { text: "別の端末で書いた良かったこと", revision: "r1" },
    "reason:t0-0-0": { text: "仕様の確認待ち", revision: "r2" },
  });
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await openReview(page);
  await expect(shared.locator("#sprint-review-shared-text")).toHaveText(
    "理由と反省はチームで共有しています。",
  );
  await expect(good).toHaveValue("別の端末で書いた良かったこと");
  await expect(reason).toHaveValue("仕様の確認待ち");
  await expect(change).toHaveValue("");

  // 欄を離れたら、その欄だけを今の revision 付きで送る。
  await change.fill("見積を先に書く");
  await change.blur();
  await expect.poll(() => f.reviewNotes.writes.length).toBe(1);
  expect(f.reviewNotes.writes[0]).toMatchObject({
    milestone: 9,
    field: "change",
    text: "見積を先に書く",
    expectedRevision: "0",
  });
  expect(f.reviewNotes.store.get(9)!.change.text).toBe("見積を先に書く");
  await expect(shared.locator("#sprint-review-shared-text")).toHaveText(
    "理由と反省はチームで共有しています。",
  );

  // ほかの人が先に書き換えた欄は上書きしない。書いた内容は欄に残し、送り直さない。
  f.reviewNotes.store.get(9)!.good = { text: "ほかの人の文", revision: "r9" };
  await good.fill("あとから書いた文");
  await good.blur();
  await expect(shared).toContainText("ほかの人が先に書き換えた欄があり");
  await expect(shared).toHaveAttribute("data-state", "error");
  await expect(good).toHaveValue("あとから書いた文");
  await reason.fill("レビュー待ち");
  await reason.blur();
  await page.waitForTimeout(1500);
  expect(f.reviewNotes.writes).toHaveLength(2);
  // 読み直すと共有の内容に置き換わる（利用者が選ぶ）。
  await reload.click();
  await expect(good).toHaveValue("ほかの人の文");
  await expect(reason).toHaveValue("仕様の確認待ち");
  await expect(shared.locator("#sprint-review-shared-text")).toHaveText(
    "理由と反省はチームで共有しています。",
  );
  await expect(reload).toBeHidden();

  // 応答が無いときは保存できたか分からないと示し、自動で送り直さない。
  f.reviewNotes.post = "abort";
  await reason.fill("レビュー待ち");
  await reason.press("Tab");
  await expect(shared).toContainText("保存できたか分かりません");
  await expect(reload).toBeVisible();
  await page.waitForTimeout(1500);
  expect(f.reviewNotes.writes).toHaveLength(3);
  expect(f.reviewNotes.store.get(9)!["reason:t0-0-0"].text).toBe(
    "仕様の確認待ち",
  );
  // GitHub へは何も書かない。
  expect(f.posts()).toBe(before);
});

test("an empty shared sprint shows this device's notes as an unsent draft and the previous sprint's change comes from the shared notes", async ({
  page,
}) => {
  const f = await sharedSprint9(page);
  f.velocity.json = {
    ok: true,
    sprints: [
      {
        number: 9,
        title: "Sprint 9",
        startAt: "2026-10-13T15:00:00.000Z",
        endAt: "2026-10-20T15:00:00.000Z",
        velocity: 12,
        pbis: 3,
        unpointed: 0,
      },
    ],
    checkedAt: "2026-10-26T00:00:00Z",
  };
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  const dialog = page.locator("#sprint-review-dialog");
  const good = dialog.locator('[data-review-reflection="good"]');
  const shared = dialog.locator("#sprint-review-shared");
  await openReview(page);
  await good.fill("この端末の下書き");
  await page.keyboard.press("Escape");

  f.reviewNotes.status = 200;
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await openReview(page);
  await expect(good).toHaveValue("この端末の下書き");
  await expect(shared).toContainText(
    "この端末だけの下書きが 1 欄あります（まだ共有していません）",
  );
  await page.waitForTimeout(1500);
  expect(f.reviewNotes.writes).toHaveLength(0);
  await page.keyboard.press("Escape");

  // 前回（Sprint 9）の「次に変えること」は、別の端末で書いた共有の内容から読む。
  f.reviewNotes.store.set(9, {
    change: { text: "Wait を毎朝見る", revision: "r1" },
  });
  if (
    (await page.locator("#operations").getAttribute("aria-expanded")) !== "true"
  )
    await page.locator("#operations").click();
  await chooseToolbarOption(page, "milestone-filter", "10");
  await expect(page.locator("#milestone-filter")).toHaveValue("10");
  await openReview(page);
  const carried = dialog.locator("#review-carried");
  await expect(carried.locator(".review-carried-text")).toHaveText(
    "Wait を毎朝見る",
  );
  await expect(carried).toContainText("チームで共有している内容です。");
  await expect(good).toHaveValue("");
  expect(f.reviewNotes.writes).toHaveLength(0);
});

// 共有を読めない間に書いた欄は、読めたときに共有と違えば黙って置き換えず・送らず、競合として残す（#224）。
test("notes written while the shared store is unreadable are kept as a conflict instead of being replaced or sent", async ({
  page,
}) => {
  const f = await sharedSprint9(page);
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  const dialog = page.locator("#sprint-review-dialog");
  const reason = dialog.locator('[data-review-reason="t0-0-0"]');
  const shared = dialog.locator("#sprint-review-shared");
  const reload = dialog.locator("#sprint-review-shared-reload");
  await openReview(page);
  await expect(shared).toContainText("この端末にだけ残ります");
  await reason.fill("レビュー待ち");
  await reason.blur();
  f.reviewNotes.status = 200;
  f.reviewNotes.store.set(9, {
    "reason:t0-0-0": { text: "仕様の確認待ち", revision: "r1" },
  });
  // 読み直しは利用者が選ぶ（キーボードで押せる）。
  await reload.focus();
  await page.keyboard.press("Enter");
  await expect(shared).toContainText("ほかの人が先に書き換えた欄があり");
  await expect(reason).toHaveValue("レビュー待ち");
  await page.waitForTimeout(1500);
  expect(f.reviewNotes.writes).toHaveLength(0);
  await reload.click();
  await expect(reason).toHaveValue("仕様の確認待ち");
  expect(f.reviewNotes.writes).toHaveLength(0);
});

// PBI と子タスクを閉じる PR（#326）: 表示中の PBI と子タスクだけを 3 件ずつ読み、マージ済みを題の下に並べ、
// オープン / ドラフトは件数だけ。読めなかった PBI は 0 件と区別し、Markdown にリンク、画像には件数だけ載せる。
test("review PBI list shows PRs closing the PBI or its tasks, keeps read failures apart and never widens the image", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const f = await setup(page);
  const pr = (number: number, state: string, isDraft = false) => ({
    number,
    title: `デモの変更 ${number}`,
    url: `https://github.com/engineer-first/idea-boost/pull/${number}`,
    state,
    isDraft,
  });
  const asked: number[] = [];
  let active = 0,
    peak = 0;
  await page.route("**/api/issues/*/pull-requests*", async (r) => {
    const number = Number(
      r
        .request()
        .url()
        .match(/issues\/(\d+)\//)![1],
    );
    asked.push(number);
    active++;
    peak = Math.max(peak, active);
    await new Promise((done) => setTimeout(done, 5));
    active--;
    // #1 の子タスク #100 にマージ済みとドラフト、#2 は PBI 自身の読み取りが失敗する。
    if (number === 100)
      return r.fulfill({
        json: {
          prs: [pr(900, "MERGED"), pr(901, "OPEN", true), pr(902, "CLOSED")],
          nextCursor: null,
        },
      });
    if (number === 2)
      return r.fulfill({
        status: 502,
        json: { error: "github_request_failed" },
      });
    return r.fulfill({ json: { prs: [], nextCursor: null } });
  });
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await page.evaluate(() => {
    const create = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (blob: Blob) => {
      if (blob.type.startsWith("image/svg"))
        (window as any).pbiSvg = blob.text();
      return create(blob);
    };
  });
  const before = f.posts();
  await openReview(page);
  const dialog = page.locator("#sprint-review-dialog");
  const first = dialog.locator('[data-review-prs="p0"]');
  await expect(first.locator("a")).toHaveText(["#900 デモの変更 900"]);
  await expect(first.locator("a")).toHaveAttribute("target", "_blank");
  await expect(first).toContainText("ドラフト 1件");
  await expect(first).not.toContainText("902");
  await expect(dialog.locator('[data-review-prs="p1"]')).toHaveText(
    "PR を読めませんでした",
  );
  // 全 PBI を読み終えるまで待つ（PR の無い PBI は空のまま）。
  await expect(dialog.locator(".review-prs", { hasText: "PR…" })).toHaveCount(
    0,
  );
  await expect(dialog.locator('[data-review-prs="p2"]')).toBeEmpty();
  // 表示中の 6 PBI とその子タスクだけを読み、同時に 3 件までしか読まない。7 件目の PBI（#7）は読まない。
  expect(asked).not.toContain(7);
  expect(asked).toContain(100);
  expect(peak).toBeLessThanOrEqual(3);
  await dialog.locator("#sprint-review-copy").click();
  await expect(dialog.locator("#sprint-review-status")).toContainText(
    "コピーしました",
  );
  const text = await page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    return (await item.getType("text/plain")).text();
  });
  expect(text).toContain(
    "#### マージした PR\n\n- #1 チームのアイデアを共有して育てる 1: [#900 デモの変更 900](https://github.com/engineer-first/idea-boost/pull/900)（ドラフト 1件）\n- #2 ",
  );
  expect(text).toContain(": PR を読めませんでした");
  expect(text).not.toContain("読み込み中");
  // 開き直しても 5 分の間は読めた Issue を読み直さない（読めなかった #2 だけ読み直す）。
  const reads = asked.length;
  await page.keyboard.press("Escape");
  await openReview(page);
  await expect(first.locator("a")).toHaveCount(1);
  await expect(dialog.locator(".review-prs", { hasText: "PR…" })).toHaveCount(
    0,
  );
  expect(asked.slice(reads)).toEqual([2]);
  await dialog.getByRole("button", { name: "PBI 一覧を画像でコピー" }).click();
  await expect(dialog.locator("#sprint-review-status")).toContainText(
    "PBI 一覧を画像でコピーしました",
  );
  const image = await page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    const bitmap = await createImageBitmap(await item.getType("image/png"));
    return {
      width: bitmap.width,
      svg: (await (window as any).pbiSvg) as string,
    };
  });
  expect(image.width).toBe(2400);
  expect(image.svg).toContain('data-pbi-prs="PR 1件"');
  expect(image.svg).toContain('data-pbi-prs="PR 不明"');
  await page.screenshot({
    path: `.wrangler/review-prs-${page.viewportSize()!.width}.png`,
  });
  expect(f.posts()).toBe(before);
});
