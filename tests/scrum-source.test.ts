/**
 * 読み元の切り替えと取り込み（ADR 032）の契約:
 * - 既定（未設定・"github"）は GitHub から読む。"board" のときだけ記録から読み、Issue の残りの経路（コメントなど）は閉じる
 * - 記録から作った板・バーンダウンの観測・今の Sprint・ベロシティは、今の画面と観測の検査が受け取る形で、数字が取り込み元と一致する
 * - 取り込みは GitHub の値（SP・見積もり時間・Status・開閉・親子・並び）をそのまま写し、取り込み直しても増えない
 */
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { ScrumStore, sprintSummary } from "../worker/scrum-store.ts";
import {
  scrumBoard,
  scrumBurndown,
  scrumCurrentSprint,
  scrumSource,
  scrumVelocity,
} from "../server/scrum-source.mjs";
import { toOps } from "../scripts/scrum-import.mjs";
import { validateBurnSource, summarizeBurn } from "../worker/burndown.ts";
import { createHandler } from "../server/github.mjs";

function store(now = () => Date.parse("2026-12-10T12:00:00+09:00")) {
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
    now,
  );
}

const field = (v: unknown) =>
  v === null ? null : { issueFieldValue: { value: v } };
function issue(
  number: number,
  type: "PBI" | "Task",
  o: {
    parent?: number;
    sp?: number | null;
    hours?: number | null;
    status?: string;
    closed?: "COMPLETED" | "NOT_PLANNED";
    login?: string;
  } = {},
) {
  return {
    number,
    title: `${type} ${number}`,
    body: `本文 ${number}`,
    state: o.closed ? "CLOSED" : "OPEN",
    stateReason: o.closed ?? null,
    createdAt: "2026-12-01T00:00:00Z",
    issueType: { name: type },
    assignees: { nodes: o.login ? [{ login: o.login }] : [] },
    parent: o.parent ? { number: o.parent } : null,
    subIssuesSummary: { total: 0 },
    projectItems: {
      nodes: [
        {
          project: { number: 3 },
          status: o.status ? { name: o.status } : null,
          sp: field(o.sp ?? null),
          hours: field(o.hours ?? null),
        },
      ],
    },
  };
}
const GITHUB = {
  meta: {
    number: 14,
    title: "Sprint 14",
    dueOn: "2026-12-17T00:00:00Z",
    description:
      '開始: 2026-12-09（JST）。\n<!-- idea-boost-sprint:v2\n{"schema_version":2,"timezone":"Asia/Tokyo","assignment_start_date":"2026-12-09"}\n-->',
  },
  issues: [
    issue(10, "PBI", { sp: 3, status: "作業中", login: "Noodle345" }),
    issue(20, "PBI", { sp: 5, status: "着手可能" }),
    issue(11, "Task", {
      parent: 10,
      hours: 2,
      status: "完了",
      closed: "COMPLETED",
    }),
    issue(12, "Task", { parent: 10, hours: 1.5, status: "作業中" }),
    issue(21, "Task", { parent: 20, hours: null, status: "着手可能" }),
    issue(22, "Task", { parent: 20, hours: 4, status: "見送り" }),
  ],
  order: [20, 10],
};

function imported() {
  const s = store();
  const { ops, expected } = toOps(GITHUB);
  const r = s.apply("import", "import-test-0001", ops);
  assert.equal(r.ok, true, JSON.stringify(r));
  return { s, expected };
}

test("取り込みは GitHub の値をそのまま写し、数字が一致し、取り込み直しても増えない", () => {
  const { s, expected } = imported();
  assert.deepEqual(expected, {
    sprint: 14,
    pbis: 2,
    points: 8,
    pointsUnset: 0,
    tasks: 4,
    hours: 3.5,
    hoursUnset: 1,
    closedTasks: 1,
  });
  const { doneHours, ...got } = sprintSummary(s.read({ sprint: 14 }), 14);
  assert.deepEqual(got, expected);
  assert.equal(doneHours, 2);
  const snap = s.read();
  assert.deepEqual(
    snap.pbis.map((p) => p.ref),
    ["github:20", "github:10"],
  );
  assert.deepEqual(snap.pbis.find((p) => p.ref === "github:10")!.assignees, [
    "noodle345",
  ]);
  assert.equal(snap.tasks.find((t) => t.ref === "github:22")!.status, "見送り");
  assert.deepEqual(snap.sprints[0], {
    ...snap.sprints[0],
    start: "2026-12-09",
    review: "2026-12-17",
  });
  // 取り込み直し: 何も増えず、変わる操作は無い。
  const again = s.apply("import", "import-test-0002", toOps(GITHUB).ops);
  assert.equal(again.ok, true);
  if (again.ok)
    assert.equal(again.results.filter((r) => r.changed.length).length, 0);
  assert.equal(s.read().tasks.length, 4);
});

const ENV = {
  SCRUM_SOURCE: "board",
  STORY_POINTS_READ_ENABLED: "true",
  ESTIMATE_HOURS_READ_ENABLED: "true",
};
const NOW = Date.parse("2026-12-10T12:00:00+09:00");

test("記録から作った板とバーンダウンの観測は、今の画面と観測の検査が受け取る形で、数字が一致する", async () => {
  const { s, expected } = imported();
  const snap = s.read();
  const board = await scrumBoard(snap, ENV, { milestone: 14, now: NOW });
  assert.equal(board.lanes.length, expected.pbis);
  assert.equal(board.tasks.length, expected.tasks);
  assert.deepEqual(board.storyPoints.values, { 10: 3, 20: 5 });
  assert.equal(board.lanes[0].number, 20);
  // 取り込んだ項目も GitHub の Issue へつながない（元の Issue は移したときに not planned で閉じてあり、
  // 板から開くと見送りに見える）。番号は元の Issue 番号のまま。
  assert.ok(
    [...board.lanes, ...board.tasks].every((i: any) => i.url === null),
  );
  // 板の上で編集できる（画面は projectItemId が文字列のときだけ Status・親・並べ替えを出す）。
  assert.ok(
    [...board.lanes, ...board.tasks].every(
      (i: any) =>
        typeof i.projectItemId === "string" &&
        /^[0-9a-f]{64}$/.test(i.fingerprint),
    ),
  );
  assert.ok(
    board.tasks.every((t: any) =>
      board.lanes.some((l: any) => l.id === t.lane),
    ),
  );
  // Task は親 PBI の Sprint を引き継ぐ（取り込んだ Task は自分の Sprint を持たないが、画面で「Sprint 違い」にしない）。
  assert.ok(board.tasks.every((t: any) => t.milestone?.number === 14));
  const burn = scrumBurndown(snap, ENV, { now: NOW });
  assert.equal(validateBurnSource(burn), true);
  const sum = summarizeBurn(burn.tasks.filter((t: any) => t.milestone === 14));
  assert.equal(sum.estimatedHours, expected.hours);
  assert.equal(sum.remainingHours, 1.5);
  assert.equal(sum.unestimated, expected.hoursUnset);
  const current = scrumCurrentSprint(snap, NOW);
  assert.equal(current.status, "current");
  assert.equal(current.currentSprint.number, 14);
  // 記録だけの PBI は、取り込んだ番号（10〜22）と重ならない短い番号（最大 + 1）になる。
  s.apply("bot", "bot-test-00001", [
    { op: "pbi", sprint: 14, title: "記録だけ", points: 1 },
  ]);
  const lone = (
    await scrumBoard(s.read(), ENV, {
      milestone: 14,
      now: NOW,
    })
  ).lanes.find((l: any) => l.title === "記録だけ");
  assert.equal(lone.number, 23);
  assert.equal(lone.url, null);
});

test("ベロシティは終わった Sprint の completed で閉じた PBI の SP だけを数える", () => {
  const { s } = imported();
  s.apply("bot", "bot-test-00002", [{ op: "close", ref: "github:10" }]);
  const v = scrumVelocity(s.read(), Date.parse("2026-12-18T12:00:00+09:00"));
  assert.deepEqual(
    v.sprints.map((x: any) => [x.number, x.velocity, x.pbis]),
    [[14, 3, 1]],
  );
});

test("読み元は既定で GitHub。board のときだけ記録から読み、Issue のコメントなどの経路は閉じる", async () => {
  assert.equal(scrumSource({}), "github");
  assert.equal(scrumSource({ SCRUM_SOURCE: "github" }), "github");
  assert.equal(scrumSource({ SCRUM_SOURCE: "BOARD" }), "github");
  const { s } = imported();
  const calls: string[] = [];
  const handler = createHandler({
    fetch: (async (url: string) => {
      calls.push(String(url));
      return new Response("{}", { status: 500 });
    }) as never,
  });
  const env = {
    ...ENV,
    GITHUB_APP_ID: "1",
    GITHUB_INSTALLATION_ID: "2",
    GITHUB_APP_PRIVATE_KEY: "k",
    SCRUM: { getByName: () => s },
  };
  const req = (path: string, init: RequestInit = {}) =>
    new Request("https://board.example" + path, {
      ...init,
      headers: {
        "x-verified-user-id": "m",
        origin: "https://board.example",
        ...(init.headers ?? {}),
      },
    });
  const board = await handler(req("/api/board?milestone=14"), env);
  assert.equal(board!.status, 200);
  assert.equal(((await board!.json()) as any).lanes.length, 2);
  const burn = await handler(req("/api/burndown"), env);
  assert.equal(((await burn!.json()) as any).tasks.length, 4);
  // Issue の残りの経路（コメントなど）は記録に無いので閉じる。板の編集の経路は tests/scrum-writes.test.ts。
  const write = await handler(
    req("/api/issues/12/comments", { method: "POST", body: "{}" }),
    env,
  );
  assert.equal(write!.status, 409);
  assert.deepEqual(calls, []);
  // 記録が無ければ GitHub へ黙って戻さず、閉じる。
  const missing = await handler(req("/api/board"), {
    ...env,
    SCRUM: undefined,
  });
  assert.equal(missing!.status, 503);
  assert.deepEqual(calls, []);
});

test("最終形: board の間は GitHub の Issue・Project を読まず、板の写しの鍵は記録が変わると変わる", async () => {
  const { s } = imported();
  const calls: string[] = [];
  const handler = createHandler({
    fetch: (async (url: string) => {
      calls.push(String(url));
      return new Response("{}", { status: 500 });
    }) as never,
  });
  const env = {
    ...ENV,
    GITHUB_APP_ID: "1",
    GITHUB_INSTALLATION_ID: "2",
    GITHUB_APP_PRIVATE_KEY: "k",
    SCRUM: { getByName: () => s },
  };
  const get = (path: string) =>
    handler(
      new Request("https://board.example" + path, {
        headers: { "x-verified-user-id": "m" },
      }),
      env,
    );
  for (const path of [
    "/api/issues/12/comments?page=1",
    "/api/issues/12/pull-requests",
  ])
    assert.equal((await get(path))!.status, 404, path);
  const sp = (await (await get(
    "/api/story-points?issues=10,20",
  ))!.json()) as any;
  assert.deepEqual(sp.values, { 10: 3, 20: 5 });
  const ms = (await (await get("/api/milestones"))!.json()) as any;
  assert.deepEqual(
    ms.milestones.map((m: any) => m.number),
    [14],
  );
  const who = (await (await get("/api/assignees"))!.json()) as any;
  assert.deepEqual(
    who.assigneeOptions.map((a: any) => a.login),
    ["noodle345"],
  );
  // worker/reader.ts は板の scope から同じ並びを作って /api/scope の鍵と比べる。
  const key = async () =>
    ((await (await get("/api/scope"))!.json()) as any).scopeKey;
  const board = (await (await get("/api/board"))!.json()) as any;
  const composed = JSON.stringify([
    board.scope.viewFilter,
    board.scope.statusOptions,
    board.scope.statusColors,
    board.scope.storyPointsField,
    board.scope.estimateHoursField,
  ]);
  assert.equal(await key(), composed);
  s.apply("bot", "bot-test-00003", [
    { op: "pbi", ref: "github:10", points: 8 },
  ]);
  assert.notEqual(await key(), composed);
  assert.deepEqual(calls, []);
});

test("終わった Sprint のベロシティの分だけの取り込みは、完了で閉じた PBI の題と SP だけを写し、板のベロシティが GitHub と同じに数える", () => {
  // 終わりの日は次の Sprint の始まりで決まるので、今の Sprint（14）も入れておく。
  const { s } = imported();
  const done = {
    ...GITHUB,
    meta: {
      ...GITHUB.meta,
      number: 13,
      title: "Sprint 13",
      dueOn: "2026-12-09T00:00:00Z",
      description: GITHUB.meta.description.replaceAll(
        "2026-12-09",
        "2026-12-01",
      ),
    },
    issues: [
      issue(30, "PBI", { sp: 3, status: "完了", closed: "COMPLETED" }),
      issue(31, "PBI", { sp: 5, status: "見送り", closed: "NOT_PLANNED" }),
      issue(32, "PBI", { sp: 2, status: "作業中" }),
      issue(33, "Task", { parent: 30, hours: 1, closed: "COMPLETED" }),
    ],
  };
  const { ops, expected } = toOps(done, { doneOnly: true });
  assert.deepEqual([expected.pbis, expected.points, expected.tasks], [1, 3, 0]);
  assert.ok(ops.every((o: any) => !("body" in o)));
  assert.equal(s.apply("import", "import-done-0001", ops).ok, true);
  const v = scrumVelocity(s.read(), Date.parse("2026-12-10T12:00:00+09:00"));
  assert.deepEqual(
    v.sprints.map((x: any) => [x.number, x.velocity, x.pbis]),
    [[13, 3, 1]],
  );
});
