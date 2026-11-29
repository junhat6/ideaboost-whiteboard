import assert from "node:assert/strict";
import { test } from "node:test";
import { reviewMarkdown, reviewModel } from "../web/sprint-review.js";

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
  const points: Record<number, number | null> = { 1: 3, 2: 0.1, 3: 2, 5: 8 };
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
  assert.equal(m.pbis[4].done, false);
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
