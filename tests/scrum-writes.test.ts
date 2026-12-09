/**
 * 板の上の編集を記録へ書く（ADR 032 第 2 段、SCRUM_SOURCE=board）の契約:
 * - 画面が今送っている要求（POST /api/issues/:n・/tasks・/position・/api/pbi-drafts/:id/issue）を受け、記録へ 1 回で書く。GitHub へは送らない
 * - 前提（版・Status・題/本文/担当の印・SP など）が今の記録と違えば書かずに 409 conflict と今の値を返す
 * - 同じ requestId の送り直しは二重に書かない。記録だけの PBI・Task は短い番号で返る
 * - 並べ替えは見えている順が今の記録と違えば lane_order_changed
 */
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { ScrumStore } from "../worker/scrum-store.ts";
import { createHandler } from "../server/github.mjs";

function store() {
  const db = new DatabaseSync(":memory:");
  return new ScrumStore(
    {
      sql: {
        exec: (q, ...b) => {
          const rows = db.prepare(q).all(...b) as Record<string, unknown>[];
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
    },
    () => Date.parse("2026-12-10T12:00:00+09:00"),
  );
}

function setup() {
  const s = store();
  const r = s.apply("test", "setup-000000001", [
    {
      op: "sprint",
      number: 9999,
      title: "試験 Sprint",
      start: "2026-12-09",
      review: "2026-12-17",
    },
    { op: "pbi", ref: "github:10", sprint: 9999, title: "PBI A", points: 3 },
    { op: "pbi", ref: "github:20", sprint: 9999, title: "PBI B", points: 5 },
    {
      op: "task",
      ref: "github:11",
      pbi: "github:10",
      title: "Task A1",
      estimate: 2,
      status: "着手可能",
    },
  ]);
  assert.equal(r.ok, true, JSON.stringify(r));
  const calls: string[] = [];
  const handler = createHandler({
    fetch: (async (url: string) => {
      calls.push(String(url));
      return new Response("{}", { status: 500 });
    }) as never,
  });
  const env = {
    SCRUM_SOURCE: "board",
    STORY_POINTS_READ_ENABLED: "true",
    ESTIMATE_HOURS_READ_ENABLED: "true",
    GITHUB_APP_ID: "1",
    GITHUB_INSTALLATION_ID: "2",
    GITHUB_APP_PRIVATE_KEY: "k",
    SCRUM: { getByName: () => s },
  };
  const call = async (path: string, body?: unknown) => {
    const res = await handler(
      new Request("https://board.example" + path, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          "x-verified-user-id": "member-1",
          origin: "https://board.example",
          "content-type": "application/json",
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      env,
    );
    return { status: res!.status, data: (await res!.json()) as any };
  };
  const board = async () => (await call("/api/board?milestone=9999")).data;
  const item = async (number: number) => {
    const b = await board();
    return [...b.lanes, ...b.tasks].find((i: any) => i.number === number);
  };
  return { s, calls, call, board, item };
}

const pre = (t: any) => ({
  expectedRevision: t.revision,
  expectedStatus: t.status,
  expectedFingerprint: t.fingerprint,
});
let seq = 0;
const rid = () => `req-${String(++seq).padStart(12, "0")}`;

test("Status・見積もり・担当・Close を板と同じ要求で記録へ書き、GitHub へは送らない", async () => {
  const { s, calls, call, item } = setup();
  let t = await item(11);
  let r = await call("/api/issues/11", {
    ...pre(t),
    status: "作業中",
    estimateHours: 3.5,
    expectedEstimateHours: 2,
    assignees: ["Noodle345"],
    requestId: rid(),
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.issue.status, "作業中");
  assert.equal(r.data.issue.estimateHours, 3.5);
  const saved = s.read().tasks[0];
  assert.deepEqual(
    [saved.status, saved.estimate, saved.assignees],
    ["作業中", 3.5, ["noodle345"]],
  );
  // 完了にすると閉じる（GitHub の書き込みと同じ意味）。
  t = await item(11);
  r = await call("/api/issues/11", {
    ...pre(t),
    status: "完了",
    expectedState: "OPEN",
    expectedStateReason: null,
    requestId: rid(),
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(
    [r.data.issue.state, r.data.issue.stateReason, r.data.issue.status],
    ["CLOSED", "COMPLETED", "完了"],
  );
  assert.deepEqual(calls, []);
});

test("前提が今の記録と違えば書かずに 409 conflict と今の値を返す。同じ requestId の送り直しは二重に書かない", async () => {
  const { s, call, item } = setup();
  const t = await item(10);
  const body = {
    ...pre(t),
    storyPoints: 8,
    expectedStoryPoints: 3,
    requestId: rid(),
  };
  assert.equal((await call("/api/issues/10", body)).status, 200);
  const before = s.read().revision;
  // 同じ requestId の送り直し: 記録は変わらない（画面への前の結果は手前の DO の台帳が返す）。
  await call("/api/issues/10", body);
  assert.equal(s.read().revision, before);
  // 古い前提（読んだ後に誰かが変えた）: 書かない。
  const stale = await call("/api/issues/10", {
    ...pre(t),
    title: "上書き",
    requestId: rid(),
  });
  assert.equal(stale.status, 409);
  assert.equal(stale.data.error, "conflict");
  assert.equal(stale.data.issue.number, 10);
  assert.equal(
    s.read().pbis.find((p) => p.ref === "github:10")!.title,
    "PBI A",
  );
  assert.equal(s.read().revision, before);
});

test("タスク・PBI の作成は記録へ書き、短い番号と source: scrum で返す", async () => {
  const { s, calls, call, item } = setup();
  const task = await call("/api/issues/10/tasks", {
    requestId: rid(),
    title: "新しいタスク",
    status: "着手可能",
    why: "試験",
    estimateHours: 1,
  });
  assert.equal(task.status, 200, JSON.stringify(task.data));
  assert.deepEqual(
    [task.data.issue.number, task.data.issue.url, task.data.issue.source],
    [21, null, "scrum"],
  );
  const made = await item(21);
  assert.equal(made.type, "Task");
  assert.equal(made.parentId, (await item(10)).id);
  const pbi = await call("/api/pbi-drafts/d_abcdefabcdefabcdef/issue", {
    requestId: rid(),
    draftId: "d_abcdefabcdefabcdef",
    title: "新しい PBI",
    story: "試験の利用者として、試験したい",
    why: "試験",
    status: "未整理",
    milestone: 9999,
    storyPoints: 2,
  });
  assert.equal(pbi.status, 200, JSON.stringify(pbi.data));
  assert.equal(pbi.data.issue.number, 22);
  assert.equal(s.read().pbis.find((p) => p.title === "新しい PBI")!.points, 2);
  assert.deepEqual(calls, []);
});

test("PBI の並べ替えは記録の順を入れ替え、見えている順が古ければ lane_order_changed", async () => {
  const { call, board } = setup();
  const order = (await board()).lanes.map((l: any) => l.id);
  const moved = await call("/api/issues/20/position", {
    direction: "up",
    expectedOrder: order,
    requestId: rid(),
  });
  assert.equal(moved.status, 200, JSON.stringify(moved.data));
  assert.deepEqual(moved.data.lanes, [order[1], order[0]]);
  assert.deepEqual(
    (await board()).lanes.map((l: any) => l.number),
    [20, 10],
  );
  const stale = await call("/api/issues/20/position", {
    direction: "down",
    expectedOrder: order,
    requestId: rid(),
  });
  assert.equal(stale.status, 409);
  assert.equal(stale.data.error, "lane_order_changed");
});
