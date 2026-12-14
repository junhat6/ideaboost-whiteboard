/**
 * 学校のスクラムの記録（ADR 032）の契約:
 * - 1 回の書き込みで Sprint・PBI・Task・重み・閉じるまで書け、途中で 1 つでも誤れば何も残らない
 * - requestId の送り直しは二重に書かず、別の本文での使い回しは断る
 * - 変更の履歴から、バーンダウンの残りと「途中で増えた・抜けた」を後から計算できる
 * - PBI のジャンルと予定（節目・帯）を bot が書け、同じ ref は上書き・unplan で消せ、誤った形は何も残さない
 * - bot の口は合言葉が無ければ存在せず、違えば何も読めない。メンバーの口は読むだけ。公開モードでは存在しない
 */
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import {
  ScrumStore,
  sprintSummary,
  type ScrumStorage,
} from "../worker/scrum-store.ts";
import { createScrumApp } from "../worker/scrum-api.ts";
import { createWorker } from "../worker/index.ts";

/** Cloudflare の SqlStorage と transactionSync と同じ形を node:sqlite で作る。 */
function sqlite(): ScrumStorage {
  const db = new DatabaseSync(":memory:");
  return {
    sql: {
      exec: (query, ...b) => {
        const rows = db.prepare(query).all(...b) as Record<string, unknown>[];
        return { toArray: () => rows.map((r) => ({ ...r })) };
      },
    },
    transactionSync(fn) {
      db.exec("BEGIN");
      try {
        const v = fn();
        db.exec("COMMIT");
        return v;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
  };
}
const T0 = Date.parse("2026-12-18T09:00:00+09:00");
function store(clock = { t: T0 }) {
  return { s: new ScrumStore(sqlite(), () => clock.t), clock };
}
let n = 0;
const rid = () => `req-${String(++n).padStart(8, "0")}`;

const SPRINT_15 = [
  {
    op: "sprint",
    number: 15,
    title: "Sprint 15",
    start: "2026-12-18",
    review: "2026-12-24",
    goal: "目標",
  },
  { op: "pbi", ref: "p1", sprint: 15, title: "PBI 1", points: 3 },
  { op: "pbi", ref: "p2", sprint: 15, title: "PBI 2", points: 5 },
  { op: "task", ref: "t1", pbi: "p1", title: "作業 1", estimate: 2 },
  { op: "task", ref: "t2", pbi: "p1", title: "作業 2", estimate: 3.5 },
  { op: "task", ref: "t3", pbi: "p2", title: "作業 3", estimate: 4 },
];

test("1 回の呼び出しで Sprint を立て、PBI と Task と重みを書き、閉じて、数字をまとめて読める", () => {
  const { s } = store();
  const r = s.apply("bot", rid(), [
    ...SPRINT_15,
    { op: "close", ref: "t1" },
    { op: "order", sprint: 15, pbis: ["p2", "p1"] },
  ]);
  assert.equal(r.ok, true);
  const snap = s.read({ sprint: 15 });
  assert.deepEqual(
    snap.pbis.map((p) => p.ref),
    ["p2", "p1"],
  );
  const t1 = snap.tasks.find((t) => t.ref === "t1")!;
  assert.equal(t1.state, "closed");
  assert.equal(t1.status, "完了");
  assert.deepEqual(sprintSummary(snap, 15), {
    sprint: 15,
    pbis: 2,
    points: 8,
    pointsUnset: 0,
    tasks: 3,
    hours: 9.5,
    hoursUnset: 0,
    doneHours: 2,
    closedTasks: 1,
  });
  // ref で同じ PBI を書き直すと作り直さずに直す（まとめて書き直せる）。
  const again = s.apply("bot", rid(), [
    { op: "pbi", ref: "p1", points: 2, assignees: ["junhat6"] },
  ]);
  assert.equal(again.ok, true);
  if (again.ok)
    assert.deepEqual([...again.results[0].changed].sort(), [
      "assignees",
      "points",
    ]);
  assert.equal(s.read().pbis.find((p) => p.ref === "p1")!.points, 2);
});

test("PBI のジャンルと予定の節目・帯を書け、同じ ref は上書きし、誤った形は断る", () => {
  const { s } = store();
  assert.equal(
    s.apply("bot", rid(), [
      ...SPRINT_15,
      { op: "pbi", ref: "p1", genre: "ハッカソン" },
      {
        op: "plan",
        ref: "deadline",
        lane: "ハッカソン",
        title: "申込締切",
        date: "2027-01-10",
      },
      {
        op: "plan",
        ref: "dev",
        lane: "ハッカソン",
        title: "開発",
        start: "2027-01-16",
        end: "2027-01-22",
      },
    ]).ok,
    true,
  );
  let snap = s.read({ sprint: 15 });
  assert.equal(snap.pbis.find((p) => p.ref === "p1")!.genre, "ハッカソン");
  assert.equal(snap.pbis.find((p) => p.ref === "p2")!.genre, null);
  assert.deepEqual(
    snap.plan.map((e) => [e.ref, e.kind, e.start, e.end]),
    [
      ["deadline", "milestone", "2027-01-10", null],
      ["dev", "band", "2027-01-16", "2027-01-22"],
    ],
  );
  s.apply("bot", rid(), [
    {
      op: "plan",
      ref: "deadline",
      lane: "ハッカソン",
      title: "申込締切",
      date: "2027-01-12",
    },
    { op: "unplan", ref: "dev" },
  ]);
  snap = s.read({});
  assert.deepEqual(
    snap.plan.map((e) => [e.ref, e.start]),
    [["deadline", "2027-01-12"]],
  );
  for (const bad of [
    { op: "pbi", ref: "p1", genre: "趣味" },
    { op: "plan", ref: "x", lane: "趣味", title: "a", date: "2027-01-01" },
    {
      op: "plan",
      ref: "x",
      lane: "アプリ",
      title: "a",
      start: "2027-01-05",
      end: "2027-01-01",
    },
    {
      op: "plan",
      ref: "x",
      lane: "アプリ",
      title: "a",
      date: "2027-01-01",
      end: "2027-01-02",
    },
    { op: "unplan", ref: "none" },
  ]) {
    const r = s.apply("bot", rid(), [bad]);
    assert.equal(r.ok, false, JSON.stringify(bad));
  }
  assert.equal(s.read({}).plan.length, 1);
});

test("途中の 1 つが誤れば、前の操作も含めて何も残らない", () => {
  const { s } = store();
  const r = s.apply("bot", rid(), [
    ...SPRINT_15,
    { op: "task", ref: "t9", pbi: "nope", title: "親が無い" },
  ]);
  assert.equal(r.ok, false);
  if (!r.ok) {
    assert.equal(r.error, "pbi_not_found");
    assert.equal(r.index, SPRINT_15.length);
  }
  const snap = s.read();
  assert.equal(snap.sprints.length + snap.pbis.length + snap.tasks.length, 0);
  assert.equal(snap.revision, 0);
  // 形の誤り（知らない項目）も書く前に断る。
  const bad = s.apply("bot", rid(), [{ op: "pbi", title: "x", milestone: 3 }]);
  assert.equal(bad.ok, false);
});

test("同じ requestId の送り直しは二重に書かず、別の本文での使い回しは断る", () => {
  const { s } = store();
  const id = rid();
  const first = s.apply("bot", id, SPRINT_15);
  const second = s.apply("bot", id, SPRINT_15);
  assert.equal(first.ok && second.ok, true);
  assert.equal(
    (second as { alreadyProcessed?: boolean }).alreadyProcessed,
    true,
  );
  assert.equal(s.read().tasks.length, 3);
  const reused = s.apply("bot", id, [{ op: "close", ref: "t1" }]);
  assert.deepEqual(reused, { ok: false, error: "request_id_reused" });
  // 版の指定が今と違えば書かない（楽観的な競合の検出）。
  const conflict = s.apply("bot", rid(), [
    { op: "task", ref: "t1", estimate: 1, revision: 9 },
  ]);
  assert.equal(conflict.ok, false);
  if (!conflict.ok) assert.equal(conflict.error, "conflict");
});

test("履歴から、日ごとの残りと途中で増えた・抜けた Task を計算できる", () => {
  const clock = { t: Date.parse("2026-12-18T10:00:00+09:00") };
  const { s } = store(clock);
  s.apply("bot", rid(), SPRINT_15);
  // 2 日目: t1 が済み、t4 が途中で増える。
  clock.t = Date.parse("2026-12-19T15:00:00+09:00");
  s.apply("bot", rid(), [
    { op: "close", ref: "t1" },
    { op: "task", ref: "t4", pbi: "p2", title: "途中で増えた", estimate: 1 },
  ]);
  // 3 日目: t3 を次の Sprint へ出す（抜けた）。t2 の見積もりを直す。
  clock.t = Date.parse("2026-12-20T15:00:00+09:00");
  s.apply("bot", rid(), [
    { op: "sprint", number: 16, title: "Sprint 16" },
    { op: "task", ref: "t3", sprint: 16 },
    { op: "task", ref: "t2", estimate: 2.5 },
  ]);
  clock.t = Date.parse("2026-12-21T12:00:00+09:00");
  const flow = s.flow(15)!;
  const ids = new Map(s.read().tasks.map((t) => [t.id, t.ref]));
  const day = (i: number) => ({
    remaining: flow.points[i].remainingHours,
    total: flow.points[i].totalHours,
    added: flow.points[i].added.map((id) => ids.get(id)),
    removed: flow.points[i].removed.map((id) => ids.get(id)),
  });
  // 18 日の終わり・19 日の終わり・20 日の終わり・今（21 日の昼）
  assert.equal(flow.points.length, 4);
  assert.deepEqual(day(0), {
    remaining: 9.5,
    total: 9.5,
    added: [],
    removed: [],
  });
  assert.deepEqual(day(1), {
    remaining: 8.5,
    total: 10.5,
    added: ["t4"],
    removed: [],
  });
  assert.deepEqual(day(2), {
    remaining: 3.5,
    total: 5.5,
    added: [],
    removed: ["t3"],
  });
  // 最初の重みは、後から変えても残る。
  s.apply("bot", rid(), [{ op: "sprint", number: 17, title: "Sprint 17" }]);
  const b = s.apply("bot", rid(), [{ op: "baseline", sprint: 15 }]);
  assert.equal(b.ok, true);
  s.apply("bot", rid(), [{ op: "pbi", ref: "p1", points: 13 }]);
  const kept = s.baseline(15) as { pbis: { ref: string; points: number }[] };
  assert.equal(kept.pbis.find((p) => p.ref === "p1")!.points, 3);
  const once = s.apply("bot", rid(), [{ op: "baseline", sprint: 15 }]);
  assert.equal(once.ok && once.results[0].created, false);
});

const SECRET = "s".repeat(40);
function app(st = store().s) {
  const a = createScrumApp();
  return {
    st,
    bot: (
      path: string,
      init: RequestInit = {},
      secret: string | undefined = SECRET,
    ) => a.request(path, init, { store: () => st, botSecret: secret }),
    member: (path: string, init: RequestInit = {}) =>
      a.request(path, init, { store: () => st, member: "member:x" }),
  };
}
const post = (body: unknown, auth = `Bearer ${SECRET}`) => ({
  method: "POST",
  headers: { authorization: auth, "content-type": "application/json" },
  body: JSON.stringify(body),
});

test("bot の口は合言葉で 1 回に書いて読み直せ、合言葉が無ければ存在せず、違えば何も読めない", async () => {
  const a = app();
  const w = await a.bot(
    "/bot/scrum",
    post({ requestId: rid(), ops: SPRINT_15, read: { sprint: 15 } }),
  );
  assert.equal(w.status, 200);
  const body = (await w.json()) as any;
  assert.equal(body.snapshot.summary[0].points, 8);
  assert.equal(body.snapshot.pbis[0].body, "");
  const r = await a.bot("/bot/scrum?sprint=15", {
    headers: { authorization: `Bearer ${SECRET}` },
  });
  assert.equal(((await r.json()) as any).tasks.length, 3);
  assert.equal(
    (
      await a.bot(
        "/bot/scrum",
        post({ requestId: rid(), ops: [] }, "Bearer nope"),
      )
    ).status,
    401,
  );
  assert.equal((await a.bot("/bot/scrum/history")).status, 401);
  assert.equal((await a.bot("/bot/scrum", {}, "")).status, 404);
  assert.equal((await a.bot("/bot/scrum", {}, "short")).status, 404);
  const err = await a.bot(
    "/bot/scrum",
    post({ requestId: rid(), ops: [{ op: "close", ref: "none" }] }),
  );
  assert.equal(err.status, 404);
  const flow = await a.bot("/bot/scrum/flow?sprint=15", {
    headers: { authorization: `Bearer ${SECRET}` },
  });
  assert.equal(((await flow.json()) as any).points.at(-1).remainingHours, 9.5);
});

test("メンバーの口は読むだけで、書き込みは 405", async () => {
  const a = app();
  a.st.apply("bot", rid(), SPRINT_15);
  const r = await a.member("/api/scrum?sprint=15");
  assert.equal(r.status, 200);
  assert.equal(((await r.json()) as any).summary[0].hours, 9.5);
  const w = await a.member("/api/scrum", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ requestId: rid(), ops: SPRINT_15 }),
  });
  assert.equal(w.status, 405);
  assert.equal((await a.member("/api/scrum?nope=1")).status, 400);
});

test("Worker: bot の口は認証の前に合言葉だけで通り、公開モードでは存在せず、ほかの経路へは進めない", async () => {
  const st = store().s;
  const calls: string[] = [];
  const env = {
    APP_ORIGIN: "https://board.example",
    SCRUM_BOT_SECRET: SECRET,
    SCRUM: { getByName: () => st },
  } as never;
  const w = createWorker(async () => {
    calls.push("auth");
    throw new Error("denied");
  });
  const ok = await w.fetch(
    new Request(
      "https://w.example/bot/scrum",
      post({ requestId: rid(), ops: SPRINT_15 }),
    ),
    env,
  );
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("Cache-Control"), "private, no-store");
  assert.deepEqual(calls, []);
  const pub = await w.fetch(
    new Request("https://w.example/bot/scrum", {
      headers: { authorization: `Bearer ${SECRET}` },
    }),
    { ...(env as object), AUTH_MODE: "public-temporary" } as never,
  );
  assert.notEqual(pub.status, 200);
  // メンバーの口は認証を通る（ここでは認証が断るので読めない）。
  const member = await w.fetch(
    new Request("https://board.example/api/scrum"),
    env,
  );
  assert.notEqual(member.status, 200);
  assert.deepEqual(calls, ["auth"]);
});

// 2026-12-10: メンバーの呼び名と Discord の ID、アイコンの控え。値は作り物。
const webp = (fill: number, n = 64) => {
  const b = new Uint8Array(n).fill(fill);
  b.set(new TextEncoder().encode("RIFF"), 0);
  b.set(new TextEncoder().encode("WEBP"), 8);
  return b;
};
const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");

test("メンバーの呼び名と Discord の ID を bot が書け、書かなかった項目は残し、誤った形は断る", () => {
  const { s } = store();
  const w = s.apply("bot", rid(), [
    { op: "member", login: "alice", callNames: ["ありす", "アリス"] },
    { op: "member", login: "alice", discord: "123456789012345678" },
  ]);
  assert.equal(w.ok, true);
  assert.deepEqual(s.read().members, [
    {
      login: "alice",
      callNames: ["ありす", "アリス"],
      discord: "123456789012345678",
      avatar: null,
    },
  ]);
  for (const bad of [
    { op: "member", login: "Alice" },
    { op: "member", login: "alice", callNames: ["あり す"] },
    { op: "member", login: "alice", callNames: ["a", "a"] },
    { op: "member", login: "alice", discord: "not-a-number" },
    { op: "member", login: "alice", name: "x" },
  ])
    assert.equal(s.apply("bot", rid(), [bad]).ok, false, JSON.stringify(bad));
  assert.equal(
    (s.apply("bot", rid(), [{ op: "unmember", login: "bob" }]) as any).error,
    "member_not_found",
  );
});

test("アイコンは名簿の人の WebP だけを控え、同じ絵は書かず、bot の口から置き換え・外せる", async () => {
  const a = app();
  a.st.apply("bot", rid(), [{ op: "member", login: "alice", callNames: [] }]);
  const put = (login: string, images: Record<string, string>) =>
    a.bot(`/bot/scrum/avatar/${login}`, {
      method: "PUT",
      headers: {
        authorization: `Bearer ${SECRET}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ images }),
    });
  const first = await put("alice", { 96: b64(webp(1)), 192: b64(webp(2)) });
  assert.equal(first.status, 200);
  const one = (await first.json()) as any;
  assert.equal(one.changed, true);
  assert.match(one.hash, /^[0-9a-f]{16}$/);
  const again = (await (
    await put("alice", { 96: b64(webp(1)), 192: b64(webp(2)) })
  ).json()) as any;
  assert.deepEqual([again.changed, again.hash], [false, one.hash]);
  assert.equal(a.st.read().members[0].avatar, one.hash);
  assert.deepEqual(a.st.avatar("alice", 192)?.data, webp(2));
  // 名簿に無い人・WebP でない絵・大きさが欠けたものは断る。
  assert.equal(
    (await put("bob", { 96: b64(webp(1)), 192: b64(webp(2)) })).status,
    404,
  );
  const png = new Uint8Array(64).fill(3);
  assert.equal(
    (await put("alice", { 96: b64(png), 192: b64(webp(2)) })).status,
    400,
  );
  assert.equal((await put("alice", { 96: b64(webp(1)) })).status, 400);
  // メンバーの口（Access の内側）からは書けない。
  assert.equal(
    (
      await a.member("/api/scrum/avatar/alice", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: "{}",
      })
    ).status,
    404,
  );
  const del = await a.bot("/bot/scrum/avatar/alice", {
    method: "DELETE",
    headers: { authorization: `Bearer ${SECRET}` },
  });
  assert.equal(((await del.json()) as any).changed, true);
  assert.equal(a.st.avatar("alice", 96), null);
});

test("bot の学校日程の読み取りは合言葉で読むだけで、日付でない値は返さない", async () => {
  const a = createScrumApp();
  const asked: number[] = [];
  const env = (
    secret: string | undefined,
    days: unknown = ["2026-12-09", "2026-12-08"],
  ) => ({
    store: () => store().s,
    botSecret: secret,
    schedule: async (sprint: number) => {
      asked.push(sprint);
      return Response.json({
        ok: true,
        schedule: { schoolDays: days, revision: "1" },
      });
    },
  });
  const auth = { headers: { authorization: `Bearer ${SECRET}` } };
  const ok = await a.request(
    "/bot/scrum/schedule?sprint=14",
    auth,
    env(SECRET),
  );
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), {
    ok: true,
    sprint: 14,
    schoolDays: ["2026-12-08", "2026-12-09"],
  });
  assert.deepEqual(asked, [14]);
  assert.equal(
    (
      await a.request(
        "/bot/scrum/schedule?sprint=14",
        auth,
        env(SECRET, ["12/8"]),
      )
    ).status,
    503,
  );
  assert.equal(
    (
      await a.request("/bot/scrum/schedule?sprint=14", auth, {
        store: () => store().s,
        botSecret: SECRET,
      })
    ).status,
    503,
  );
  const before = asked.length;
  assert.equal(
    (
      await a.request(
        "/bot/scrum/schedule?sprint=14",
        { headers: { authorization: "Bearer nope" } },
        env(SECRET),
      )
    ).status,
    401,
  );
  assert.equal(
    (await a.request("/bot/scrum/schedule", auth, env(SECRET))).status,
    400,
  );
  assert.equal(
    (
      await a.request(
        "/bot/scrum/schedule?sprint=14",
        { method: "POST", ...auth },
        env(SECRET),
      )
    ).status,
    404,
  );
  assert.equal(
    (
      await a.request(
        "/api/scrum/schedule?sprint=14",
        {},
        { ...env(SECRET), member: "member:x" },
      )
    ).status,
    404,
  );
  assert.equal(asked.length, before);
});

test("bot の反省・理由の読み取りは合言葉で読むだけ、合言葉が無ければ存在せず、違えば読めない", async () => {
  const a = createScrumApp();
  const asked: number[] = [];
  const notes = {
    good: { text: "見本", revision: "r1" },
    "reason:scrum-3": { text: "見本", revision: "r2" },
  };
  const env = (secret: string | undefined) => ({
    store: () => store().s,
    botSecret: secret,
    reviewNotes: async (sprint: number) => {
      asked.push(sprint);
      return sprint === 99
        ? Response.json({ error: "sprint_unavailable" }, { status: 404 })
        : Response.json({ ok: true, milestone: sprint, fields: notes });
    },
  });
  const auth = { headers: { authorization: `Bearer ${SECRET}` } };
  const ok = await a.request(
    "/bot/scrum/review-notes?sprint=14",
    auth,
    env(SECRET),
  );
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { ok: true, sprint: 14, notes });
  assert.equal(
    (await a.request("/bot/scrum/review-notes?sprint=99", auth, env(SECRET)))
      .status,
    404,
  );
  // 合言葉が違う・無い（今の /bot/scrum と同じ拒み方）。DO には届かない。
  const before = asked.length;
  assert.equal(
    (
      await a.request(
        "/bot/scrum/review-notes?sprint=14",
        { headers: { authorization: "Bearer nope" } },
        env(SECRET),
      )
    ).status,
    401,
  );
  assert.equal(
    (await a.request("/bot/scrum/review-notes?sprint=14", {}, env(SECRET)))
      .status,
    401,
  );
  assert.equal(
    (await a.request("/bot/scrum/review-notes?sprint=14", auth, env(undefined)))
      .status,
    404,
  );
  assert.equal(
    (await a.request("/bot/scrum/review-notes?sprint=14", auth, env("short")))
      .status,
    404,
  );
  assert.equal(asked.length, before);
  // 書き込みの道は無い。Sprint の指定が無い・余計な項目は 400。メンバーの口には置かない。
  assert.equal(
    (
      await a.request(
        "/bot/scrum/review-notes",
        { method: "POST", ...auth },
        env(SECRET),
      )
    ).status,
    404,
  );
  assert.equal(
    (await a.request("/bot/scrum/review-notes", auth, env(SECRET))).status,
    400,
  );
  assert.equal(
    (
      await a.request(
        "/bot/scrum/review-notes?sprint=14&x=1",
        auth,
        env(SECRET),
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await a.request(
        "/api/scrum/review-notes?sprint=14",
        {},
        {
          ...env(SECRET),
          member: "member:x",
        },
      )
    ).status,
    404,
  );
});
