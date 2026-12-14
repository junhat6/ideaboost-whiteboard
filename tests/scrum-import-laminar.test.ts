import test from "node:test";
import assert from "node:assert/strict";
import {
  itemPlan,
  sprintPlan,
  createOf,
  reconcileLaminar,
} from "../scripts/scrum-import-laminar.mjs";

// Laminar への取り込みの契約: ideaboost_ref で照らして、無ければ作り・違えば違う所だけ直し・同じなら何もしない
// （何度流しても二重にならない）。Status は Laminar の /bot/scrum と同じ対応。読み直しの照らし合わせが違いを見逃さない。
// データは作り物。
type Row = Record<string, unknown>;
const issue = (o: Row) => ({
  title: "見本",
  status: "backlog",
  statusKey: null,
  labels: [] as string[],
  assignees: [] as string[],
  sprintId: "sprint:1",
  parentId: null,
  ...o,
  customFields: {
    ideaboost_ref: o.externalRef,
    ...((o.customFields as Row) ?? {}),
  },
});
const doc = {
  sprints: [
    {
      externalRef: "sprint:1",
      name: "Sprint 1",
      status: "active",
      startDate: 10,
      endDate: 20,
    },
  ],
  issues: [
    issue({
      externalRef: "github:1",
      type: "story",
      statusKey: "discussing",
      labels: ["アプリ"],
      assignees: ["alice-dev", "bob-dev"],
      customFields: { story_points: 3 },
    }),
    issue({
      externalRef: "task-1",
      type: "task",
      parentId: "github:1",
      statusKey: "done",
      customFields: { estimate_hours: 2.5 },
    }),
    issue({
      externalRef: "task-2",
      type: "task",
      parentId: "github:1",
      statusKey: "dropped",
      customFields: { estimate_hours: 1 },
    }),
  ],
};
const statuses = [
  "backlog",
  "discussing",
  "todo",
  "in_progress",
  "in_review",
  "done",
  "dropped",
];
const category = (k: string) =>
  k === "done" ? "done" : k === "dropped" ? "cancelled" : "todo";
const ids = {
  statusIds: Object.fromEntries(statuses.map((k) => [k, `st-${k}`])),
  typeIds: { story: "ty-story", task: "ty-task" },
  sprintIds: { "sprint:1": "sp-1" },
  refIds: {},
};

/** 作る本文を、Laminar の list の 1 行の形にする（作り物の Laminar）。 */
function applyCreates(rows: Row[], plan: ReturnType<typeof itemPlan>) {
  for (const { issue: i, want } of plan.create) {
    const body = createOf(want) as Row;
    const key = Object.entries(ids.statusIds).find(
      ([, v]) => v === body.statusId,
    )![0];
    rows.push({
      id: `id-${i.externalRef}`,
      title: body.title,
      body: body.body ?? "",
      status_key: key,
      status_category: category(key),
      type_id: body.typeId,
      type_key: i.type,
      sprint_id: body.sprintId ?? null,
      parent_id: body.parentId ?? null,
      labels: JSON.stringify(body.labels ?? []),
      customFields: Object.entries(body.customFields as Row).map(([k, v]) => ({
        key: k,
        value: String(v),
      })),
    });
  }
}

/** 本番と同じ順（Story を作ってから Task を計画し直す）で全部を作る。 */
function importAll(d: typeof doc = doc) {
  const rows: Row[] = [];
  const first = itemPlan(d, rows, ids);
  applyCreates(rows, {
    ...first,
    create: first.create.filter((c: Row) => (c.issue as Row).type === "story"),
  });
  applyCreates(rows, itemPlan(d, rows, ids));
  return rows;
}

test("初回は全部作り、Story を先に作れば Task の親が引け、2 回目は何もしない", () => {
  const rows: Row[] = [];
  const first = itemPlan(doc, rows, ids);
  assert.equal(first.create.length, 3);
  // Story が無い時点の Task の親は未解決。Story を作ってから Task を計画し直す（本番の手順と同じ）。
  applyCreates(rows, {
    ...first,
    create: first.create.filter((c: Row) => (c.issue as Row).type === "story"),
  });
  const second = itemPlan(doc, rows, ids);
  assert.deepEqual(
    second.create.map((c: Row) => (c.want as Row).parentId),
    ["id-github:1", "id-github:1"],
  );
  applyCreates(rows, second);
  const again = itemPlan(doc, rows, ids);
  assert.deepEqual(
    [again.create.length, again.update.length, again.same],
    [0, 0, 3],
  );

  const story = rows[0];
  assert.equal(
    story.status_key,
    "discussing",
    "壁打ち中は discussing（Laminar の /bot/scrum と同じ。着手可能の todo と分ける）",
  );
  assert.deepEqual(
    Object.fromEntries(
      (story.customFields as Row[]).map((f) => [f.key, f.value]),
    ),
    {
      ideaboost_ref: "github:1",
      story_points: "3",
      github_assignees: "alice-dev,bob-dev",
    },
  );
  assert.equal(rows[2].status_key, "dropped");
});

test("違う所だけを直し、元で消した custom field は /bot/scrum の op で消す", () => {
  const rows = importAll();
  const changed = structuredClone(doc);
  changed.issues[0].title = "見本（直した）";
  changed.issues[0].customFields = { ideaboost_ref: "github:1" } as never; // SP を消した
  const plan = itemPlan(changed, rows, ids);
  assert.equal(plan.update.length, 1);
  assert.deepEqual(plan.update[0].patch, { title: "見本（直した）" });
  // REST は null を読み飛ばすので、消す向きは Laminar の /bot/scrum の op にする。
  assert.deepEqual(plan.update[0].clear, {
    op: "pbi",
    ref: "github:1",
    points: null,
  });
  const noAssignee = structuredClone(doc);
  noAssignee.issues[0].assignees = [];
  assert.deepEqual(itemPlan(noAssignee, rows, ids).update[0].clear, {
    op: "pbi",
    ref: "github:1",
    assignees: [],
  });
});

test("今のボードに無い項目は消さず、数えるだけで照らし合わせを落とさない", () => {
  const rows = importAll();
  const gone = structuredClone(doc);
  gone.issues = gone.issues.filter((i) => i.externalRef !== "task-2");
  const plan = itemPlan(gone, rows, ids);
  assert.deepEqual(plan.notOnBoard, { pbis: 0, tasks: 1 });
  assert.equal(plan.update.length + plan.create.length, 0);
  const r = reconcileLaminar(
    gone,
    rows,
    [{ id: "sp-1", externalRef: "sprint:1" }],
    ids,
  );
  assert.equal(r.ok, true, r.problems.join());
  assert.equal(r.notOnBoard.tasks, 1);
});

test("同じ ideaboost_ref が 2 つあれば止まる", () => {
  const rows: Row[] = [];
  applyCreates(rows, itemPlan(doc, rows, ids));
  rows.push({ ...rows[0], id: "dup" });
  assert.throws(() => itemPlan(doc, rows, ids), /重なる/);
});

test("Sprint は名前で照らし、違う値だけ直す", () => {
  const plan = sprintPlan(doc, [
    {
      id: "sp-1",
      name: "Sprint 1",
      goal: null,
      start_date: 10,
      end_date: 20,
      status: "planned",
    },
  ]);
  assert.deepEqual(plan[0].patch, { status: "active" });
  assert.equal(sprintPlan(doc, [])[0].create, true);
});

test("読み直しの照らし合わせは、件数・SP・時間・完了と項目の値の違いで失敗にする", () => {
  const rows = importAll();
  const sprints = [{ id: "sp-1", externalRef: "sprint:1" }];
  const ok = reconcileLaminar(doc, rows, sprints, ids);
  assert.equal(ok.ok, true, ok.problems.join());
  assert.deepEqual(ok.rows[0].export, {
    pbis: 1,
    points: 3,
    tasks: 2,
    hours: 3.5,
    donePbis: 0,
    doneTasks: 1,
  });

  const off = structuredClone(rows);
  (off[1].customFields as Row[]).find(
    (f) => f.key === "estimate_hours",
  )!.value = "9";
  const bad = reconcileLaminar(doc, off, sprints, ids);
  assert.equal(bad.ok, false);
  assert.match(bad.problems.join(), /数字が合いません/);
  assert.match(bad.problems.join(), /値の違う項目が 1 件/);
});

test("PBI の親（Laminar のジャンルの Epic）は作らず・直さず・照らし合わせで違いにしない", () => {
  const rows = importAll();
  // Laminar の側で PBI をジャンルの Epic の子にした（今のボードに PBI の親は無い）。
  rows[0].parent_id = "id-epic-app";
  const plan = itemPlan(doc, rows, ids);
  assert.deepEqual([plan.create.length, plan.update.length], [0, 0]);
  const r = reconcileLaminar(
    doc,
    rows,
    [{ id: "sp-1", externalRef: "sprint:1" }],
    ids,
  );
  assert.equal(r.ok, true, r.problems.join());
  // Task の親（PBI）はこれまでどおり直す。
  rows[1].parent_id = null;
  assert.deepEqual(itemPlan(doc, rows, ids).update[0].patch, {
    parentId: "id-github:1",
  });
});
