import assert from "node:assert/strict";
import { test } from "node:test";
import {
  reviewHtml,
  reviewMarkdown,
  reviewModel,
} from "../web/sprint-review.js";

// スプリントレビューで読み上げる数字（ベロシティ・残タスク）の数え方を固定する。
// バーンダウンと同じ完了・取消の定義を使い、取消を完了にも残りにも数えない。
const lane = (id: string, number: number, extra = {}) => ({
  id,
  number,
  type: "PBI",
  title: `PBI ${number}`,
  body: "## ユーザーに提供する体験\n- 一覧で見られる\n\n## 補足\n内部メモ",
  status: "作業中",
  state: "OPEN",
  ...extra,
});
const task = (id: string, lane: string, extra = {}) => ({
  id,
  number: Number(id.replace(/\D/g, "")),
  lane,
  type: "Task",
  title: `タスク ${id}`,
  status: "作業中",
  state: "OPEN",
  assignees: [{ login: "a", name: "担当A" }],
  ...extra,
});
const goal = (body: string) =>
  body.split("## ユーザーに提供する体験\n")[1]?.split("\n\n")[0] ?? "";

test("velocity sums SP of completed PBIs only and never counts unset SP as zero", () => {
  const points: Record<number, number | null> = {
    1: 3,
    2: 0.1,
    3: 2,
    4: null,
    5: 8,
  };
  const m = reviewModel({
    lanes: [
      lane("p1", 1, { status: "完了" }),
      lane("p2", 2, {
        state: "CLOSED",
        stateReason: "COMPLETED",
        status: null,
      }),
      lane("p3", 3),
      lane("p4", 4),
      lane("p5", 5, { status: "見送り" }),
    ],
    tasks: [],
    points: (l: any) => points[l.number],
    goal,
  });
  assert.equal(m.plannedSp, 5.1);
  assert.equal(m.completedSp, 3.1);
  assert.equal(m.donePbis, 2);
  assert.equal(m.unpointed, 1);
  assert.equal(m.unknownSp, 0);
  assert.equal(m.spKnown, true);
  assert.equal(m.pbis[4].done, false);
});

// 読めていない SP（undefined）は未設定（null）と分け、計画とベロシティを数字で断定しない（#68）。
test("unreadable SP is not counted as unset and keeps totals unasserted", () => {
  const points: Record<number, number | null> = { 1: 3, 2: null };
  const m = reviewModel({
    lanes: [lane("p1", 1, { status: "完了" }), lane("p2", 2), lane("p3", 3)],
    tasks: [],
    points: (l: any) => points[l.number],
    goal,
  });
  assert.equal(m.unpointed, 1);
  assert.equal(m.unknownSp, 1);
  assert.equal(m.spKnown, false);
  const md = reviewMarkdown(m);
  assert.match(
    md,
    /- 計画: 確認できません（SP を確認できない PBI 1件・SP 未設定 1件）/,
  );
  assert.match(md, /- 今回のベロシティ（完了した PBI の SP）: 確認できません/);
  assert.match(md, /\| #3 \| PBI 3 \| — \|/);
  assert.match(md, /#### #3 PBI 3（SP 確認できません）/);
  assert.doesNotMatch(reviewHtml(m), /計画: 3 SP/);
});

test("remaining tasks exclude completed and cancelled work under the listed PBIs", () => {
  const m = reviewModel({
    lanes: [lane("p1", 1)],
    tasks: [
      task("t11", "p1"),
      task("t12", "p1", { status: "完了" }),
      task("t13", "p1", { state: "CLOSED", stateReason: "COMPLETED" }),
      task("t14", "p1", { status: "見送り" }),
      task("t15", "p1", { state: "CLOSED", stateReason: "NOT_PLANNED" }),
      task("t16", "p1", { status: "レビュー中", estimateHours: 2 }),
      task("t17", "other"),
    ],
    points: () => undefined,
    goal,
  });
  assert.equal(m.pbis[0].taskTotal, 4);
  assert.equal(m.pbis[0].taskDone, 2);
  assert.deepEqual(
    m.pbis[0].remaining.map((t) => t.id),
    ["t11", "t16"],
  );
  assert.equal(m.remainingTasks, 2);
});

test("markdown carries PBI numbers, SP, demo goals and the reasons people wrote", () => {
  const m = reviewModel({
    lanes: [lane("p1", 12, { title: "検索 | 一覧" })],
    tasks: [task("t30", "p1", { estimateHours: 1 })],
    points: () => 5,
    goal,
    sprint: "Sprint 12",
    period: "11/24–12/2",
  });
  const md = reviewMarkdown(m, {
    previous: "8",
    reasons: new Map([["t30", "レビュー待ち"]]),
  });
  assert.match(md, /^## Sprint 12 レビュー（11\/24–12\/2）/);
  assert.match(md, /前回のベロシティ: 8 SP/);
  assert.match(md, /\| #12 \| 検索 \\\| 一覧 \| 5 \| 作業中 \| 0\/1 \|/);
  assert.match(md, /#### #12 検索 \| 一覧（5 SP）\n\n- 一覧で見られる/);
  assert.doesNotMatch(md, /内部メモ/);
  assert.match(
    md,
    /- #30 タスク t30（作業中・担当 担当A・1h）— 理由: レビュー待ち/,
  );
});

// 反省はスライドの最後の 1 枚。人が書いた 2 欄を Markdown と HTML の末尾に入れ、空なら（記入）と出す。
test("reflection lands at the end of both copies and reads （記入） when empty", () => {
  const m = reviewModel({
    lanes: [lane("p1", 12)],
    tasks: [task("t30", "p1")],
    points: () => 5,
    goal,
    sprint: "Sprint 12",
  });
  const reflection = { good: "毎日デモできた\n<b>早めの共有</b>", change: "" };
  const md = reviewMarkdown(m, { reflection });
  assert.match(
    md,
    /### 反省\n\n#### 良かったこと\n\n毎日デモできた\n<b>早めの共有<\/b>\n\n#### 次に変えること\n\n（記入）\n$/,
  );
  const html = reviewHtml(m, { reflection });
  assert.match(
    html,
    /<h3>反省<\/h3><h4>良かったこと<\/h4><p>毎日デモできた<br>&lt;b&gt;早めの共有&lt;\/b&gt;<\/p><h4>次に変えること<\/h4><p>（記入）<\/p>$/,
  );
  const empty = reviewMarkdown(m);
  assert.match(
    empty,
    /#### 良かったこと\n\n（記入）\n\n#### 次に変えること\n\n（記入）\n$/,
  );
  assert.match(reviewHtml(m), /<h4>良かったこと<\/h4><p>（記入）<\/p>/);
});

// 残りの見積時間はボードの PBI 行・担当者候補の値を写すだけ。見積が使えないときは列も節も出さず
// （0h と断定しない）、確認できない人は値で並べずに「確認できません」と書く。
test("remaining hours per PBI and per person appear only when estimates are available", () => {
  const base = {
    lanes: [lane("p1", 1), lane("p2", 2)],
    tasks: [task("t1", "p1")],
    points: () => 3,
    goal,
  };
  const without = reviewModel(base);
  assert.equal(without.hoursAvailable, false);
  const plain = reviewMarkdown(without);
  assert.match(plain, /\| # \| PBI \| SP \| 状態 \| タスク完了 \|\n/);
  assert.doesNotMatch(plain, /担当者別|残り h/);
  assert.doesNotMatch(reviewHtml(without), /担当者別|残り h/);

  const m = reviewModel({
    ...base,
    hours: {
      lane: (l: any) =>
        l.id === "p1" ? { total: 10.5, remaining: 4, unestimated: 1 } : null,
      people: [
        { login: "c", name: "担当C", value: null },
        { login: "a", name: "担当A", value: { remaining: 2, unestimated: 0 } },
        {
          login: "b",
          name: "担当B",
          value: { remaining: 6.25, unestimated: 2 },
        },
      ],
    },
  });
  assert.deepEqual(
    m.people.map((p) => p.login),
    ["b", "a", "c"],
  );
  const md = reviewMarkdown(m);
  assert.match(md, /\| # \| PBI \| SP \| 状態 \| タスク完了 \| 残り h \|/);
  assert.match(
    md,
    /\| #1 \| PBI 1 \| 3 \| 作業中 \| 0\/1 \| 4 \/ 10\.5h（未見積 1件） \|/,
  );
  assert.match(md, /\| #2 \| PBI 2 \| 3 \| 作業中 \| 0\/0 \| — \|/);
  assert.match(
    md,
    /### 担当者別の残り（見積）\n\n- 担当B: 残り 6\.25h（未見積 2件）\n- 担当A: 残り 2h\n- 担当C: 確認できません\n\n（複数担当の作業は各人に全量を数える）\n\n### 反省\n/,
  );
  const html = reviewHtml(m);
  assert.match(html, /<th>残り h<\/th>/);
  assert.match(html, /<td>担当B<\/td><td>残り 6\.25h（未見積 2件）<\/td>/);
});
