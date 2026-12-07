import test from "node:test";
import assert from "node:assert/strict";
import { guessWork, unguessed } from "../web/work-guess.js";
import {
  WorkTraceStore,
  handleWorkTrace,
  WORK_TRACE_AI_DAILY,
} from "../worker/work-trace.ts";

function memory() {
  const map = new Map<string, unknown>();
  return {
    map,
    get: async <T>(key: string) => map.get(key) as T | undefined,
    put: async <T>(key: string, value: T) =>
      void map.set(key, structuredClone(value)),
    delete: async (key: string) => map.delete(key),
    list: async <T>({ prefix }: { prefix: string }) =>
      new Map([...map].filter(([k]) => k.startsWith(prefix)) as [string, T][]),
  };
}

const lanes = [
  {
    id: "a",
    type: "PBI",
    number: 1,
    title: "ログイン",
    status: "作業中",
    assignees: [{ login: "x" }],
  },
  {
    id: "b",
    type: "PBI",
    number: 2,
    title: "検索",
    status: "未整理",
    assignees: [],
  },
  {
    id: "c",
    type: "PBI",
    number: 3,
    title: "通知",
    status: "未整理",
    assignees: [],
  },
];
const tasks = [
  {
    id: "t1",
    lane: "b",
    number: 21,
    status: "作業中",
    assignees: [{ login: "y" }],
  },
  {
    id: "t2",
    lane: "c",
    number: 31,
    status: "完了",
    assignees: [{ login: "y" }],
  },
];
const pr = (
  number: number,
  refs: { number: number; from: string }[] = [],
  login = "z",
) => ({
  number,
  author: { login },
  refs,
});

test("PR の推定: 人の直し > 本文・ブランチ・コミットの番号 > 積み重ねた PR > 作者の作業中が 1 つ > 保存済みの AI", () => {
  const prs = [
    pr(100, [
      { number: 21, from: "commit" },
      { number: 3, from: "body" },
    ]), // 本文が先
    pr(101, [{ number: 21, from: "branch" }]), // 子タスク → 親の PBI
    pr(102, [{ number: 100, from: "body" }]), // 積み重ね → #100 と同じ
    pr(103, [], "x"), // 作者 x の作業中は PBI #1 だけ
    pr(104, [], "y"), // y は作業中のタスクが #2 の下だけ（完了の #31 は数えない）
    pr(105, [{ number: 3, from: "body" }]), // 人が「結び付けない」に直した
    pr(106), // AI が #3 と推定済み
    pr(107), // 手がかりなし
    pr(108, [{ number: 999, from: "body" }]), // ボードに無い番号は使わない
  ];
  const links = {
    "105": { pbi: null, by: "human" as const },
    "106": { pbi: 3, by: "ai" as const },
  };
  const g = guessWork(prs, lanes, tasks, links);
  const view = Object.fromEntries(
    [...g].map(([n, v]) => [n, `${v.number}:${v.reason}`]),
  );
  assert.deepEqual(view, {
    100: "3:body",
    101: "2:branch",
    102: "3:chain",
    103: "1:assignee",
    104: "2:assignee",
    106: "3:ai",
  });
  // AI に聞くのは、規則で決まらず、人も AI もまだ触っていない PR だけ。
  assert.deepEqual(
    unguessed(prs, lanes, tasks, links).map(
      (p: { number: number }) => p.number,
    ),
    [107, 108],
  );
});

test("PR の推定: 作者の作業中の PBI が 2 つ以上なら決めない。人の直しは規則より強い", () => {
  const two = [
    ...lanes,
    {
      id: "d",
      type: "PBI",
      number: 4,
      title: "設定",
      status: "着手可能",
      assignees: [{ login: "x" }],
    },
  ];
  assert.equal(guessWork([pr(1, [], "x")], two, tasks).size, 0);
  const g = guessWork([pr(5, [{ number: 1, from: "body" }])], lanes, tasks, {
    "5": { pbi: 2, by: "human" },
  });
  assert.deepEqual(g.get(5), { lane: "b", number: 2, reason: "human" });
});

test("作業の跡の保存: AI の推定は保存済みの PR を上書きせず、1 日の回数を超えて呼ばせない", async () => {
  const store = new WorkTraceStore(memory(), () => 1000);
  await store.setLink(7, null);
  const links = await store.saveAiLinks([
    { pr: 7, pbi: 3 },
    { pr: 8, pbi: null },
  ]);
  assert.deepEqual(links["7"], { pbi: null, by: "human", at: 1000 });
  assert.deepEqual(links["8"], { pbi: null, by: "ai", at: 1000 });
  for (let i = 0; i < WORK_TRACE_AI_DAILY; i++)
    assert.equal(await store.reserveAi("2026-12-07"), true);
  assert.equal(await store.reserveAi("2026-12-07"), false);
  assert.equal(await store.reserveAi("2026-12-08"), true);
});

const facts = {
  sprint: "Sprint 7",
  goal: "体験を通す",
  pbis: [{ title: "ログイン", done: true, taskDone: 3, taskTotal: 3 }],
  completedSp: 3,
  plannedSp: 5,
  remaining: [{ title: "検索の画面", status: "作業中" }],
  stalls: [{ title: "検索の画面", status: "作業中", days: 3 }],
  left: { moved: 1, cancelled: 1, out: 0 },
  added: 2,
};
function deps(store: WorkTraceStore, calls: string[]) {
  return {
    store,
    now: () => Date.parse("2026-12-07T03:00:00Z"),
    openWork: async () => Response.json({ ok: true, prs: [pr(50)] }),
    board: async () => Response.json({ lanes, tasks }),
    generate: (async (_env: unknown, opts: { prompt: string }) => {
      calls.push(opts.prompt);
      return opts.prompt.startsWith("PBI:")
        ? { matches: [{ pr: 50, pbi: 2 }] }
        : {
            worked: "小さく出せた",
            didNot: "検索が止まった",
            tryNext: "止まったら翌日に声をかける",
          };
    }) as never,
  };
}
const env = { GEMINI_API_KEY: "k".repeat(30) };
const post = (path: string, body: unknown) =>
  new Request(`https://app${path}`, {
    method: "POST",
    body: JSON.stringify(body),
  });

test("振り返りの 3 行: 同じ Sprint・同じ日は AI を呼ばず保存済みを返す。名前など決めた形の外の項目は受け取らない", async () => {
  const calls: string[] = [];
  const d = deps(new WorkTraceStore(memory(), () => 1), calls);
  const first = await (await handleWorkTrace(
    post("/api/work-trace/retro", { milestone: 7, facts }),
    env,
    d,
  ))!.json();
  assert.equal(first.ok, true);
  assert.deepEqual(first.retro.lines, [
    "小さく出せた",
    "検索が止まった",
    "止まったら翌日に声をかける",
  ]);
  const again = await (await handleWorkTrace(
    post("/api/work-trace/retro", { milestone: 7, facts }),
    env,
    d,
  ))!.json();
  assert.deepEqual(again.retro, first.retro);
  assert.equal(calls.length, 1, "作り直さない");
  const named = await handleWorkTrace(
    post("/api/work-trace/retro", {
      milestone: 8,
      facts: {
        ...facts,
        remaining: [{ title: "検索", status: "作業中", people: "x" }],
      },
    }),
    env,
    d,
  );
  // 余分な項目は捨て、名前は AI に渡さない。
  assert.equal(named!.status, 200);
  assert.doesNotMatch(calls[1], /\bx\b/);
  assert.equal(
    (await handleWorkTrace(
      post("/api/work-trace/retro", {
        milestone: 9,
        facts: { ...facts, people: ["x"] },
      }),
      env,
      d,
    ))!.status,
    400,
  );
  // 行ごとの「試す / 見送る」は、その日の 3 行にだけ付く。
  const v = await handleWorkTrace(
    post("/api/work-trace/retro/verdict", {
      milestone: 7,
      day: "2026-12-06",
      index: 2,
      verdict: "adopt",
    }),
    env,
    d,
  );
  assert.equal(v!.status, 409);
});

test("PR の推定の AI: 聞く PR が無ければ呼ばない。聞いた PR は該当なしも保存し、聞き直さない", async () => {
  const calls: string[] = [];
  const store = new WorkTraceStore(memory(), () => 1);
  const d = deps(store, calls);
  const r = await (await handleWorkTrace(
    post("/api/work-trace/guess", {}),
    env,
    d,
  ))!.json();
  assert.equal(r.asked, 1);
  assert.deepEqual(r.links["50"], { pbi: 2, by: "ai", at: 1 });
  const again = await (await handleWorkTrace(
    post("/api/work-trace/guess", {}),
    env,
    d,
  ))!.json();
  assert.equal(again.asked, 0);
  assert.equal(calls.length, 1);
  // キーが無ければ閉じる。
  assert.equal(
    (await handleWorkTrace(post("/api/work-trace/guess", {}), {}, d))!.status,
    503,
  );
});

test("公開モードでは作業の跡の経路は存在しない（匿名で AI の回数を使わせず、書かせない）", async () => {
  const { createWorker } = await import("../worker/index.ts");
  const path = "/b/" + "a".repeat(48);
  const env = {
    AUTH_MODE: "public-temporary",
    APP_ORIGIN: "https://board.example",
    PUBLIC_PATH: path,
    ASSETS: { fetch: async () => new Response("page") },
    PUBLIC_LIMITER: { limit: async () => ({ success: true }) },
    WORK_TRACE: {
      getByName: () => {
        throw Error("must not reach");
      },
    },
  } as never;
  const w = createWorker(
    async () => {
      throw Error("no auth in public");
    },
    async () => null,
  );
  for (const p of [
    "/api/work-trace",
    "/api/work-trace/guess",
    "/api/work-trace/retro?milestone=1",
  ])
    assert.equal(
      (await w.fetch(new Request("https://board.example" + path + p), env))
        .status,
      404,
      p,
    );
});
