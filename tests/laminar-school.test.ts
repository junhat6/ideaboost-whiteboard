import test from "node:test";
import assert from "node:assert/strict";
import {
  genreOrderPlan,
  genreOrderCheck,
  pushExtras,
  compareFlow,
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

test("日ごとの残り h は日の終わりの点を JST の日付で照らし、最後の「今」の点は比べない", () => {
  const end = (d: string) => Date.parse(`${d}T00:00:00+09:00`) + 86400_000;
  const board = [
    { at: end("2026-12-09"), remainingHours: 100 },
    { at: end("2026-12-10"), remainingHours: 90 },
    { at: Date.now(), remainingHours: 80 },
  ];
  const same = compareFlow(board, [
    ...board.slice(0, 2),
    { at: Date.now() + 5, remainingHours: 79 },
  ]);
  assert.equal(same.ok, true);
  assert.deepEqual(
    same.rows.map((r: Row) => r.day),
    ["2026-12-09", "2026-12-10"],
  );
  const off = compareFlow(board, [
    board[0],
    { ...board[1], remainingHours: 0 },
    board[2],
  ]);
  assert.equal(off.ok, false);
});
