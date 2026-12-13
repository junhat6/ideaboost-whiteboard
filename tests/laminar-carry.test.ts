import test from "node:test";
import assert from "node:assert/strict";
import {
  carryDoc,
  carryEvents,
  withEvents,
} from "../scripts/laminar-carry.mjs";
import { boardFlow } from "../scripts/laminar-school.mjs";

// Laminar の自動の繰り越し（junhat6/laminar の carry.ts）と同じ決まりを、同期で送る形に当てる。
// レビューの日が終わり、次の Sprint が始まっていれば、開いた PBI・Task だけが今の Sprint へ移る。データは作り物。
type Row = Record<string, unknown>;
const item = (o: Row) => ({
  title: "見本",
  labels: [],
  assignees: [],
  parentId: null,
  customFields: {},
  ...o,
});
const doc = (withNext = true) => ({
  sprints: [],
  issues: [
    item({
      externalRef: "open",
      type: "story",
      statusKey: "doing",
      sprintId: "sprint:5",
    }),
    item({
      externalRef: "t-done",
      type: "task",
      statusKey: "done",
      sprintId: "sprint:5",
      parentId: "open",
    }),
    item({
      externalRef: "t-open",
      type: "task",
      statusKey: "doing",
      sprintId: "sprint:5",
      parentId: "open",
    }),
    item({
      externalRef: "done",
      type: "story",
      statusKey: "done",
      sprintId: "sprint:5",
    }),
    item({
      externalRef: "drop",
      type: "story",
      statusKey: "dropped",
      sprintId: "sprint:5",
    }),
    item({
      externalRef: "none",
      type: "story",
      statusKey: "ready",
      sprintId: null,
    }),
  ],
  extras: {
    sprintDates: [
      { sprint: "sprint:5", start: "2026-12-01", review: "2026-12-08" },
      ...(withNext
        ? [{ sprint: "sprint:6", start: "2026-12-08", review: "2026-12-15" }]
        : []),
    ],
    itemIds: {
      1: "open",
      2: "t-done",
      3: "t-open",
      4: "done",
      5: "drop",
      6: "none",
    },
    events: [],
  },
});
const sprints = (d: Row) =>
  Object.fromEntries(
    (d.issues as Row[]).map((i) => [i.externalRef, i.sprintId]),
  );

test("レビューの日のうちは何も移さず、次の日に開いた PBI・Task だけを今の Sprint へ移す", () => {
  assert.deepEqual(carryDoc(doc(), "2026-12-08").moved, []);
  const { doc: after, moved, to } = carryDoc(doc(), "2026-12-09");
  assert.equal(to, 6);
  assert.deepEqual(
    moved.map((m: Row) => [m.ref, m.from, m.to]),
    [
      ["open", 5, 6],
      ["t-open", 5, 6],
    ],
  );
  assert.deepEqual(sprints(after), {
    open: "sprint:6",
    "t-done": "sprint:5",
    "t-open": "sprint:6",
    done: "sprint:5",
    drop: "sprint:5",
    none: null,
  });
  // 元の書き出しは変えない（今のボードとの照らし合わせに使う）。
  assert.equal(sprints(doc()).open, "sprint:5");
});

test("次の Sprint が無いうちは何も移さない", () => {
  const r = carryDoc(doc(false), "2026-12-20");
  assert.deepEqual([r.to, r.moved.length], [5, 0]);
});

test("繰り越しの分を今のボードの履歴の再生に足すと、次の Sprint の日の終わりの数字に入る", () => {
  const d = doc();
  const at0 = Date.parse("2026-12-01T10:00:00+09:00");
  const create = (id: number, o: Row) => ({
    at: at0,
    item: id,
    field: "create",
    new: o,
  });
  d.extras.events = [
    create(1, { kind: "pbi", sprint: 5, status: "作業中", state: "open" }),
    create(2, {
      kind: "task",
      pbi: 1,
      sprint: null,
      estimate: 2,
      status: "完了",
      state: "closed",
      reason: "completed",
    }),
    create(3, {
      kind: "task",
      pbi: 1,
      sprint: null,
      estimate: 4,
      status: "作業中",
      state: "open",
    }),
  ] as never;
  const { moved } = carryDoc(d, "2026-12-09");
  const events = withEvents(d.extras.events as Row[], carryEvents(d, moved));
  const endOf = (day: string) =>
    Date.parse(`${day}T00:00:00+09:00`) + 86_400_000;
  const [day0, day1] = boardFlow(events, 6, [
    endOf("2026-12-08"),
    endOf("2026-12-09"),
  ]);
  // 次の Sprint の 0 日目（前のレビューの日）にはまだ無く、1 日目に残りの 4h だけが入る（済んだ 2h は前の Sprint に残る）。
  assert.deepEqual(
    [day0.totalHours, day1.totalHours, day1.remainingHours],
    [0, 4, 4],
  );
  const [five] = boardFlow(events, 5, [endOf("2026-12-09")]);
  assert.deepEqual([five.totalHours, five.remainingHours], [2, 0]);
});
