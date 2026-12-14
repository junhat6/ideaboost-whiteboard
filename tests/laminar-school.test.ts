import test from "node:test";
import assert from "node:assert/strict";
import {
  genreOrderPlan,
  genreOrderCheck,
  formatGenreOrder,
  pushExtras,
  compareFlow,
  laminarFlowCheck,
  formatFlow,
  boardFlow,
  EXTRAS,
  baselineOps,
  baselineCheck,
  weightsCheck,
  pushReviewNotes,
  formatReview,
  readSchedules,
  sprintDayPlan,
  sprintDayOps,
  sprintDayCheck,
  formatSprintDays,
} from "../scripts/laminar-school.mjs";
import { botRequests } from "../scripts/scrum-import-laminar.mjs";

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

test("Laminar で並べた後（get_scrum の order が laminar）は並びを送らず、照らし合わせも並びで落とさない", () => {
  const owned = {
    ...lam([
      { ref: "b", genre: null },
      { ref: "a", genre: null },
      { ref: "c", genre: "発信" },
    ]),
    order: "laminar",
  };
  const plan = genreOrderPlan(doc, owned);
  assert.deepEqual(plan.ops, [{ op: "pbi", ref: "a", genre: "アプリ" }]);
  assert.equal(plan.orderByLaminar, true);
  const fixed = {
    ...owned,
    pbis: owned.pbis.map((p) =>
      p.ref === "a" ? { ...p, genre: "アプリ" } : p,
    ),
  };
  const check = genreOrderCheck(doc, fixed);
  assert.equal(check.ok, true);
  assert.match(formatGenreOrder(check), /Laminar で並べる/);
  // board のまま（または古い Laminar で order が無い）なら今までどおり並べ直す。
  assert.equal(
    genreOrderPlan(doc, { ...owned, order: "board" }).ops.at(-1)?.op,
    "order",
  );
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

test("Laminar にだけある日（学校日程で前に延びた日）は違いに数えない", () => {
  const board = [
    ...boardFlow(history, 14, [end("2026-12-09"), end("2026-12-10")]),
    { at: Date.now(), remainingHours: 0, deferredHours: 2, openUnestimated: 1 },
  ];
  const extra = { ...board[0], at: end("2026-12-08"), remainingHours: 99 };
  const r = compareFlow(board, [extra, ...board]);
  assert.equal(r.ok, true);
  assert.deepEqual(
    r.rows.map((x: Row) => x.day),
    ["2026-12-09", "2026-12-10"],
  );
});

test("学校日程のある終わっていない Sprint は、開始日を最初の登校日の前の日、レビュー日を最後の登校日にする", async () => {
  const asked: string[] = [];
  const schedules = await readSchedules(
    async (path: string) => {
      asked.push(path);
      if (path.endsWith("=14"))
        return {
          ok: true,
          schoolDays: [
            "2026-12-15",
            "2026-12-08",
            "2026-12-09",
            "2026-12-10",
            "2026-12-11",
            "2026-12-14",
          ],
        };
      if (path.endsWith("=13")) return { ok: true, schoolDays: ["2026-12-02"] };
      return path.endsWith("=15") ? { ok: true, schoolDays: [] } : null;
    },
    [13, 14, 15, 16],
  );
  assert.deepEqual(asked, [
    "/schedule?sprint=13",
    "/schedule?sprint=14",
    "/schedule?sprint=15",
    "/schedule?sprint=16",
  ]);
  assert.deepEqual([...schedules.keys()], [13, 14]);
  const sprint = (n: number) => ({
    externalRef: `sprint:${n}`,
    status: "planned",
  });
  const doc = { sprints: [sprint(13), sprint(14), sprint(15)], issues: [] };
  const board = [
    { number: 13, start: "2026-12-01", review: "2026-12-09" },
    { number: 14, start: "2026-12-09", review: "2026-12-17" },
    { number: 15, start: "2026-12-17", review: "2026-12-25" },
  ];
  const plan = sprintDayPlan(doc, board, schedules, "2026-12-14");
  // 終わった Sprint 13 と、学校日程の無い Sprint 15 はそのまま。
  assert.deepEqual([...plan.want.keys()], [14]);
  assert.deepEqual(plan.changes, [
    {
      sprint: 14,
      from: { start: "2026-12-09", review: "2026-12-17" },
      to: { start: "2026-12-07", review: "2026-12-15" },
      days: [
        "2026-12-08",
        "2026-12-09",
        "2026-12-10",
        "2026-12-11",
        "2026-12-14",
        "2026-12-15",
      ],
    },
  ]);
  const s14 = plan.doc.sprints[1];
  assert.equal(s14.status, "active");
  assert.equal(s14.startDate, Date.parse("2026-12-07T00:00:00+09:00") / 1000);
  assert.equal(s14.endDate, Date.parse("2026-12-15T23:59:59+09:00") / 1000);
  assert.deepEqual(plan.doc.sprints[0], sprint(13));
  assert.deepEqual(doc.sprints[1], sprint(14));

  const lam = {
    sprints: [{ number: 14, start: "2026-12-09", review: "2026-12-17" }],
  };
  assert.deepEqual(sprintDayOps(lam, plan.want), [
    { op: "sprint", number: 14, start: "2026-12-07", review: "2026-12-15" },
  ]);
  assert.equal(sprintDayCheck(lam, plan.want)[0].ok, false);
  const fixed = {
    sprints: [{ number: 14, start: "2026-12-07", review: "2026-12-15" }],
  };
  assert.deepEqual(sprintDayOps(fixed, plan.want), []);
  const rows = sprintDayCheck(fixed, plan.want);
  assert.equal(rows[0].ok, true);
  assert.match(
    formatSprintDays(rows),
    /\| 14 \| 12\/08・12\/09・12\/10・12\/11・12\/14・12\/15（6 日） \| 2026-12-07 \| 2026-12-15 \| 一致 \|/,
  );
});

test("Sprint の初日に今のボードで取った baseline は、その日の同期で Laminar にも写り、2 回目は送らない", () => {
  const jst = (t: string) => Date.parse(`${t}+09:00`);
  // 今のボード: Sprint 15 の初日（12/15）の計画の後に baseline を取った。PBI 2・Task 2（見積なし 1）。
  const board = {
    extras: {
      itemIds: {
        "1": "ideaboost:1",
        "2": "github:9",
        "3": "ideaboost:3",
        "4": "ideaboost:4",
      },
      baselines: [
        {
          sprint: 15,
          at: jst("2026-12-15T12:00:00"),
          pbis: [
            { id: 1, ref: null, points: 5 },
            { id: 2, ref: "github:9", points: 3 },
          ],
          tasks: [
            { id: 3, ref: null, pbi: 1, estimate: 2 },
            { id: 4, ref: null, pbi: 2, estimate: null },
          ],
        },
      ],
    },
  };
  // 作り物の Laminar: 取り込みで値は今のボードと揃っている。baseline の op を受けたら、その時の値で写す（置き換えない）。
  const values = {
    pbis: [
      { ref: "ideaboost:1", points: 5, weights: [] },
      { ref: "github:9", points: 3, weights: [] },
    ],
    tasks: [
      { ref: "ideaboost:3", estimate: 2 },
      { ref: "ideaboost:4", estimate: null },
    ],
  };
  const laminar: Record<number, unknown> = {
    14: { at: jst("2026-12-10T08:00:00"), pbis: [], tasks: [] },
    15: null,
  };
  const syncAt = jst("2026-12-15T18:00:00");
  const ops = baselineOps(board, laminar);
  assert.deepEqual(ops, [{ op: "baseline", sprint: 15 }]);
  // 値を消す書き込みがあれば同じ回に、無ければ baseline だけで 1 回送る。
  const clear = { op: "task", ref: "ideaboost:4", estimate: null };
  assert.deepEqual(botRequests([clear], ops), [[clear, ...ops]]);
  assert.deepEqual(botRequests([], ops), [ops]);
  assert.deepEqual(botRequests(Array(200).fill(clear), ops).length, 2);
  for (const o of ops)
    laminar[o.sprint] ??= { at: syncAt, ...structuredClone(values) };

  const c = baselineCheck(board, laminar);
  assert.equal(c.ok, true);
  const r15 = c.rows.find((r: Row) => r.sprint === 15);
  assert.equal(r15.boardDay, "2026-12-15");
  assert.equal(r15.laminarDay, "2026-12-15");
  assert.deepEqual(r15.laminar, {
    pbis: 2,
    points: 8,
    tasks: 2,
    hours: 2,
    weighted: 0,
  });
  // 今のボードに無く Laminar が自動で写した Sprint は数えるだけ。
  assert.equal(c.rows.find((r: Row) => r.sprint === 14).laminarOnly, true);
  // 2 回目の同期は送らない（Laminar の写しは置き換えない）。
  assert.deepEqual(baselineOps(board, laminar), []);

  // 写しの値が違えば（写す前に見積が変わった）、項目の数で失敗にする。
  const late = structuredClone(laminar);
  (late[15] as { tasks: Row[] }).tasks[0].estimate = 3;
  const bad = baselineCheck(board, late);
  assert.equal(bad.ok, false);
  assert.equal(bad.rows.find((r: Row) => r.sprint === 15).diff, 1);
  // Laminar にまだ写っていなければ失敗。
  assert.equal(baselineCheck(board, { 15: null }).ok, false);
});

test("重みは付いている PBI と、合計が 100 でない PBI を数える", () => {
  const w = weightsCheck({
    pbis: [
      {
        ref: "a",
        weights: [
          { login: "alice-dev", share: 60 },
          { login: "bob-dev", share: 40 },
        ],
      },
      {
        ref: "b",
        weights: [
          { login: "alice-dev", share: 33.33 },
          { login: "bob-dev", share: 33.33 },
          { login: "carol-dev", share: 33.34 },
        ],
      },
      { ref: "c", weights: [{ login: "alice-dev", share: 90 }] },
      { ref: "d", weights: [] },
    ],
  });
  assert.deepEqual(w, { pbis: 4, weighted: 3, notHundred: 1, ok: false });
});

test("反省は欄を ref に直して違う欄だけ送り、Laminar だけの欄は残し、2 回目は何も送らない", async () => {
  const board: Record<number, Record<string, { text: string }>> = {
    14: {
      good: { text: "よかったこと" },
      change: { text: "" }, // 空は送らない
      "reason:scrum-7": { text: "残った理由" },
      "reason:scrum-8": { text: "Laminar に無い Task" },
      "reason:I_kwGitHub": { text: "GitHub の頃の理由" },
    },
    13: {},
  };
  // 作り物の Laminar: 欄の保存と、人が書いた欄（Laminar だけ）。
  const store: Record<number, Record<string, { text: string }>> = {
    14: { change: { text: "人が Laminar で書いた" } },
    13: {},
  };
  const posts: unknown[] = [];
  const api = {
    get: async (p: string) => ({
      notes: store[Number(p.split("sprint=")[1])],
    }),
    post: async (_p: string, body: { ops: Row[] }) => {
      posts.push(body);
      for (const o of body.ops)
        store[o.sprint as number][o.field as string] = {
          text: o.text as string,
        };
    },
  };
  const boardGet = async (p: string) => ({
    ok: true,
    notes: board[Number(p.split("sprint=")[1])],
  });
  const d = { extras: { itemIds: { "7": "ideaboost:7", "8": "ideaboost:8" } } };
  const l = { tasks: [{ ref: "ideaboost:7" }] };
  const quiet = { log: () => {} };

  const first = await pushReviewNotes(api, boardGet, d, l, [13, 14], quiet);
  assert.equal(first.sent, 2);
  assert.deepEqual(store[14], {
    change: { text: "人が Laminar で書いた" },
    good: { text: "よかったこと" },
    "reason:ideaboost:7": { text: "残った理由" },
  });
  const r14 = first.rows.find((r: Row) => r.sprint === 14);
  assert.deepEqual(
    { ...r14, board: r14.board, laminar: r14.laminar },
    {
      sprint: 14,
      board: { good: 1, change: 0, reason: 1 },
      laminar: { good: 1, change: 1, reason: 1 },
      unmapped: 2,
      laminarOnly: 1,
      diff: 0,
      ok: true,
      hidden: false,
    },
  );
  assert.doesNotMatch(
    formatReview(first.rows),
    /よかった|理由の文|Laminar で書いた/,
  );

  const second = await pushReviewNotes(api, boardGet, d, l, [13, 14], quiet);
  assert.equal(second.sent, 0);
  assert.equal(posts.length, 1);

  // 今のボードに読み口が無ければ（出す前）写さない。
  const none = await pushReviewNotes(api, async () => null, d, l, [14], quiet);
  assert.deepEqual(none, { rows: [], available: false, sent: 0 });
});

test("Laminar で跡から直した Sprint（corrected）は日ごとの数字を照らさず、それ以外は今までどおり照らす", () => {
  const board = [
    ...boardFlow(history, 14, [end("2026-12-09"), end("2026-12-10")]),
    { at: Date.now(), remainingHours: 0, deferredHours: 2, openUnestimated: 1 },
  ];
  const differs = [{ ...board[0], remainingHours: 99 }, board[1], board[2]];
  const skipped = laminarFlowCheck(board, { corrected: true, points: differs });
  assert.equal(skipped.ok, true);
  assert.equal(skipped.corrected, true);
  assert.equal(
    laminarFlowCheck(board, { corrected: false, points: differs }).ok,
    false,
  );
  assert.equal(laminarFlowCheck(board, { points: board }).ok, true);
});
