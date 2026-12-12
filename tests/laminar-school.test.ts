import test from "node:test";
import assert from "node:assert/strict";
import {
  genreOrderPlan,
  genreOrderCheck,
  pushExtras,
  compareFlow,
  formatFlow,
  boardFlow,
  EXTRAS,
} from "../scripts/laminar-school.mjs";

// Laminar の get_scrum のジャンル・並びを今のボードに合わせる契約と、履歴・予定は器があるときだけ送る契約、
// 日ごとの残り h の照らし方。データは作り物。
type Row = Record<string, unknown>;
const story = (ref: string, labels: string[] = []) => ({
  externalRef: ref,
  type: "story",
  labels,
});
const doc = {
  issues: [story("a", ["アプリ"]), story("b"), story("c", ["発信"])],
  extras: {
    order: [{ ref: "c" }, { ref: "a" }, { ref: "b" }],
    plan: [
      {
        ref: "p1",
        kind: "milestone",
        lane: "アプリ",
        title: "見本",
        start: "2026-12-20",
        end: null,
      },
    ],
    events: Array.from({ length: 250 }, (_, i) => ({
      seq: i + 1,
      at: 1000 + i,
      actor: "bot",
      item: 7,
      sprint: null,
      field: "status",
      old: null,
      new: "作業中",
    })),
    itemIds: { "7": "github:7" },
  },
};
const lam = (pbis: Row[]) => ({
  sprints: [{ number: 13 }, { number: 14 }],
  pbis,
});

test("ジャンルの違う PBI と並びの違いだけを op にし、同じなら何も送らない", () => {
  const off = lam([
    { ref: "a", genre: null },
    { ref: "b", genre: null },
    { ref: "c", genre: "発信" },
  ]);
  const plan = genreOrderPlan(doc, off);
  assert.deepEqual(plan.ops, [
    { op: "pbi", ref: "a", genre: "アプリ" },
    { op: "order", sprint: 14, pbis: ["c", "a", "b"] },
  ]);
  const same = lam([
    { ref: "c", genre: "発信" },
    { ref: "a", genre: "アプリ" },
    { ref: "b", genre: null },
  ]);
  assert.deepEqual(genreOrderPlan(doc, same).ops, []);
  const check = genreOrderCheck(doc, same);
  assert.equal(check.ok, true);
  assert.deepEqual(
    check.genres.find((g: Row) => g.genre === "なし"),
    { genre: "なし", board: 1, laminar: 1 },
  );
  assert.equal(genreOrderCheck(doc, off).ok, false);
});

test("履歴・予定は Laminar に器が無ければ送らず、あれば ref に直して 200 件ずつ送る", async () => {
  const posts: Row[] = [];
  const api = { post: async (_p: string, b: Row) => void posts.push(b) };
  const none = {
    ...(await import("../scripts/laminar-school.mjs")).EXTRAS,
    supports: async () => ({ plan: false, events: false }),
  };
  await pushExtras(api, doc, lam([]), { adapter: none, log: () => {} });
  assert.equal(posts.length, 0);

  const both = {
    ...none,
    supports: async () => ({ plan: true, events: true }),
  };
  const r = await pushExtras(api, doc, lam([]), {
    adapter: both,
    log: () => {},
  });
  assert.deepEqual(r.sent, { plan: 1, events: 250 });
  assert.deepEqual(
    posts.map((p) => (p.ops as Row[]).length),
    [1, 200, 50],
  );
  assert.equal(((posts[1].ops as Row[])[0] as Row).ref, "github:7");
  assert.match(String(posts[0].requestId), /^[A-Za-z0-9_.:-]{12,80}$/);
});

test("履歴は item と親（create の new.pbi・field pbi の new）を ref に直して送る", () => {
  const ops = EXTRAS.eventOps(
    [
      {
        seq: 1,
        at: 5,
        actor: "bot",
        item: 2,
        sprint: null,
        field: "create",
        old: null,
        new: { kind: "task", pbi: 1, estimate: 2 },
      },
      {
        seq: 2,
        at: 6,
        actor: "bot",
        item: 2,
        sprint: null,
        field: "pbi",
        old: 1,
        new: 3,
      },
      {
        seq: 3,
        at: 7,
        actor: "bot",
        item: null,
        sprint: 14,
        field: "baseline",
        old: null,
        new: { pbis: 1 },
      },
    ],
    { "1": "github:1", "2": "task-x", "3": "github:3" },
  );
  assert.deepEqual(ops[0], {
    op: "event",
    seq: 1,
    at: 5,
    actor: "bot",
    ref: "task-x",
    sprint: null,
    field: "create",
    old: null,
    new: { kind: "task", pbi: "github:1", estimate: 2 },
  });
  assert.equal(ops[1].new, "github:3");
  assert.equal(ops[2].ref, null);
});

// 作り物の履歴: Sprint 14 の PBI 1 つに Task 3 つ（見積 4h・見積なし・見積 2h）。2 日目に 2h を見送り、4h を完了。
const end = (d: string) => Date.parse(`${d}T00:00:00+09:00`) + 86400_000;
const t0 = Date.parse("2026-12-09T10:00:00+09:00");
const t1 = Date.parse("2026-12-10T10:00:00+09:00");
const ev = (
  seq: number,
  at: number,
  item: number,
  field: string,
  value: unknown,
) => ({
  seq,
  at,
  actor: "bot",
  item,
  sprint: null,
  field,
  old: null,
  new: value,
});
const history = [
  ev(1, t0, 1, "create", {
    kind: "pbi",
    pbi: null,
    sprint: 14,
    estimate: null,
    points: 3,
    status: null,
    state: "open",
    reason: null,
    title: "x",
  }),
  ev(2, t0, 2, "create", {
    kind: "task",
    pbi: 1,
    sprint: null,
    estimate: 4,
    points: null,
    status: null,
    state: "open",
    reason: null,
    title: "x",
  }),
  ev(3, t0, 3, "create", {
    kind: "task",
    pbi: 1,
    sprint: null,
    estimate: null,
    points: null,
    status: null,
    state: "open",
    reason: null,
    title: "x",
  }),
  ev(4, t0, 4, "create", {
    kind: "task",
    pbi: 1,
    sprint: null,
    estimate: 2,
    points: null,
    status: null,
    state: "open",
    reason: null,
    title: "x",
  }),
  ev(5, t1, 4, "status", "見送り"),
  ev(6, t1, 2, "state", "closed"),
  ev(7, t1, 2, "reason", "completed"),
];

test("今のボードの履歴の再生は、残り・見送りの h・見積なしの未完了を日ごとに数える", () => {
  const pts = boardFlow(history, 14, [end("2026-12-09"), end("2026-12-10")]);
  assert.deepEqual(
    pts.map((p: Row) => [
      p.remainingHours,
      p.totalHours,
      p.unestimated,
      p.deferredHours,
      p.openUnestimated,
    ]),
    [
      [6, 6, 1, 0, 1],
      [0, 4, 1, 2, 1],
    ],
  );
});

test("日ごとの数字は日の終わりの点を JST の日付で照らし、「今」の点と Laminar の null の日は一致にしない", () => {
  const board = [
    ...boardFlow(history, 14, [end("2026-12-09"), end("2026-12-10")]),
    { at: Date.now(), remainingHours: 0, deferredHours: 2, openUnestimated: 1 },
  ];
  const same = compareFlow(board, [
    ...board.slice(0, 2),
    { ...board[2], at: Date.now() + 5, remainingHours: 9 },
  ]);
  assert.equal(same.ok, true);
  assert.deepEqual(
    same.rows.map((r: Row) => r.day),
    ["2026-12-09", "2026-12-10"],
  );
  const off = compareFlow(board, [
    board[0],
    { ...board[1], deferredHours: 0 },
    board[2],
  ]);
  assert.equal(off.ok, false);
  assert.match(formatFlow(off), /2 → 0/);
  assert.equal(compareFlow(board, [null, board[1], board[2]]).ok, false);
});
