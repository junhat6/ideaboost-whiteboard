// PBI からその場で子タスクを作る契約（ADR 025）。
// 守るもの: 欄と本文の形は付箋からの Task と同じ・親は経路の PBI に固定・PBI ごとの DO で
// 同じ requestId を二重に作らず、結果不明は fence・部分保存は番号と未完了の段を返して自動でやり直さない・
// 書き込み停止・Origin・作成専用の枠（付箋の Issue 化と共有、無ければ閉じる）。
// 見積 h・担当者（#194）: 任意。書けないと分かるものは作る前に断り、作った後の失敗は部分保存の段に出す。
import test from "node:test";
import assert from "node:assert/strict";
import { validatePbiTask } from "../server/note-issue.mjs";
import { MutationCoordinator } from "../worker/coordinator.ts";
import { createWorker } from "../worker/index.ts";
import { env } from "./github-fixture.mjs";
import { MemoryLedger, github } from "./issue-create-fixture.ts";

const PATH = "/api/issues/7/tasks";
const task = (extra: Record<string, unknown> = {}) => ({
  requestId: "pbi_task_000000001",
  title: "会場の電源を確認する",
  status: "未整理",
  why: "当日の電源が足りるか分からない。",
  ...extra,
});
const post = (data: unknown, path = PATH) =>
  new Request("https://board.example" + path, {
    method: "POST",
    headers: {
      "x-verified-user-id": "owner",
      "content-type": "application/json",
      origin: "https://board.example",
    },
    body: JSON.stringify(data),
  });

test("欄は付箋からの Task と同じ。親・種類・付箋 ID・PBI の欄は本文で受け付けない", () => {
  const code = (v: unknown, pbi = 7) => {
    try {
      validatePbiTask(v, pbi);
      return "ok";
    } catch (e: any) {
      return e.code;
    }
  };
  assert.equal(code(task({ how: "仮", acceptance: "a", notes: "n" })), "ok");
  const v = validatePbiTask(task(), 7);
  assert.equal(v.type, "Task");
  assert.equal(v.parent, 7);
  assert.equal(v.noteId, null);
  assert.equal(code(task({ why: " " })), "required_why");
  assert.equal(code(task({ title: "" })), "invalid_title");
  assert.equal(code(task({ status: "完了" })), "invalid_status");
  // 経路と食い違う親や種類を黙って選ばない。
  for (const extra of [
    { parent: 8 },
    { type: "PBI" },
    { noteId: "n_abcdef012345" },
    { story: "s" },
  ])
    assert.equal(code(task(extra)), "invalid_fields", JSON.stringify(extra));
  assert.equal(code(task(), 0), "invalid_parent");
});

test("経路の PBI を親にした Task を作り、Project・Status を付けて読み直す", async () => {
  const g = github();
  const r = await g.handler(post(task({ status: "作業中" })), env);
  assert.equal(r!.status, 200);
  assert.equal(((await r!.json()) as any).issue.number, 42);
  assert.deepEqual(g.creates()[0].body, {
    title: "会場の電源を確認する",
    body: "## Why\n\n当日の電源が足りるか分からない。",
    type: "Task",
    parent_issue_id: 1001,
  });
  // 書き込み停止（dev）では GitHub を読む前に止める。
  const stopped = github();
  const s = await stopped.handler(post(task()), {
    ...env,
    GITHUB_WRITES: "disabled",
  });
  assert.equal(s!.status, 403);
  assert.equal(stopped.calls.length, 0);
});

test("親が PBI でない・閉じている・部分保存: 理由と未完了の段を返し、作り直さない", async () => {
  for (const [options, error] of [
    [{ parentType: "Task" }, "parent_not_pbi"],
    [{ parentState: "closed" }, "parent_closed"],
  ] as const) {
    const g = github(options);
    const r = await g.handler(post(task()), env);
    assert.equal(r!.status, 400);
    assert.equal(((await r!.json()) as any).error, error);
    assert.equal(g.creates().length, 0);
  }
  const g = github({ projectFailure: true });
  const data = (await (await g.handler(post(task()), env))!.json()) as any;
  assert.equal(data.error, "partial_issue");
  assert.equal(data.issue.number, 42);
  assert.deepEqual(data.failed, ["project", "status"]);
  assert.equal(g.creates().length, 1);
});

test("PBI ごとの DO: 同じ requestId は受領を返して二重に作らず、別の requestId なら次のタスクを作る。結果不明は fence", async () => {
  const g = github();
  const ledger = new MemoryLedger();
  const coordinator = new MutationCoordinator(ledger, (r) => g.handler(r, env));
  assert.equal((await coordinator.fetch(post(task()))).status, 200);
  const again = (await (await coordinator.fetch(post(task()))).json()) as any;
  assert.equal(again.alreadyProcessed, true);
  assert.equal(again.issue.number, 42);
  assert.equal(g.creates().length, 1);
  // 1 つの PBI から何件でも作る（付箋の「1 枚に 1 件」は持ち込まない）。
  const next = await coordinator.fetch(
    post(task({ requestId: "pbi_task_000000002", title: "次" })),
  );
  assert.equal(next.status, 200);
  assert.equal(g.creates().length, 2);
  assert.equal(await ledger.get("issued"), undefined);
  // 記録に Issue の内容（タイトル・本文）を残さない。
  const stored = JSON.stringify([...ledger.rows.values()]);
  assert.equal(stored.includes("会場"), false);
  assert.equal(stored.includes("電源"), false);

  // 部分保存の再送は部分保存だったことを落とさない。
  const partial = github({ projectFailure: true });
  const p = new MutationCoordinator(new MemoryLedger(), (r) =>
    partial.handler(r, env),
  );
  await p.fetch(post(task()));
  const replay = (await (await p.fetch(post(task()))).json()) as any;
  assert.equal(replay.partial, true);
  assert.deepEqual(replay.failed, ["project", "status"]);
  assert.equal(partial.creates().length, 1);

  // 送信が通信エラー: 結果不明。この PBI からの次の作成は GitHub に送らない。
  const lost = github({ createFailure: "network" });
  const fenced = new MutationCoordinator(new MemoryLedger(), (r) =>
    lost.handler(r, env),
  );
  assert.equal(
    ((await (await fenced.fetch(post(task()))).json()) as any).ambiguous,
    true,
  );
  const blocked = await fenced.fetch(
    post(task({ requestId: "pbi_task_000000003" })),
  );
  assert.equal(
    ((await blocked.json()) as any).error,
    "mutation_outcome_unresolved",
  );
  assert.equal(lost.creates().length, 1);
  // 本文の形が誤りなら DO の記録にも入れない。
  const bad = await coordinator.fetch(
    post(task({ requestId: "pbi_task_000000004", parent: 8 })),
  );
  assert.equal(bad.status, 400);
});

const hoursEnv = {
  ...env,
  ESTIMATE_HOURS_READ_ENABLED: "true",
  ESTIMATE_HOURS_FIELD_ID: "123",
  ESTIMATE_HOURS_NODE_ID: "IFN_test",
  ESTIMATE_HOURS_PROJECT_FIELD_ID: "PVTF_test",
};

test("見積 h・担当者の欄: 未指定は欄ごと無く、指定は形を確かめる", () => {
  const code = (v: unknown) => {
    try {
      validatePbiTask(v, 7);
      return "ok";
    } catch (e: any) {
      return e.code;
    }
  };
  const plain = validatePbiTask(task(), 7);
  assert.equal(Object.hasOwn(plain, "estimateHours"), false);
  assert.equal(Object.hasOwn(plain, "assignees"), false);
  const v = validatePbiTask(
    task({ estimateHours: 0.5, assignees: ["alice"] }),
    7,
  );
  assert.equal(v.estimateHours, 0.5);
  assert.deepEqual(v.assignees, ["alice"]);
  for (const estimateHours of [null, -1, 1001, "2", Number.NaN])
    assert.equal(code(task({ estimateHours })), "invalid_estimate_hours");
  for (const assignees of [[], ["a b"], ["alice", "Alice"], "alice", [1]])
    assert.equal(code(task({ assignees })), "invalid_assignees");
});

test("見積 h・担当者を決めて作る: 作成と同じ要求で担当者、続けて見積 h を書き、読み直して確かめる", async () => {
  const g = github();
  const r = await g.handler(
    post(task({ estimateHours: 3, assignees: ["Alice"] })),
    hoursEnv,
  );
  assert.equal(r!.status, 200, JSON.stringify(await r!.clone().json()));
  assert.deepEqual(g.creates()[0].body.assignees, ["Alice"]);
  assert.deepEqual(
    g.hourWrites().map((c) => c.body),
    [{ issue_field_values: [{ field_id: 123, value: 3 }] }],
  );
  // 未指定なら今までと同じ要求（担当者の確認・見積の欄の確認・見積の書き込みをしない）。
  const plain = github();
  await plain.handler(post(task()), hoursEnv);
  assert.equal(Object.hasOwn(plain.creates()[0].body, "assignees"), false);
  assert.equal(
    plain.calls.some((c) => /assignees|issue-field/.test(c.url)),
    false,
  );
});

test("見積 h・担当者: 書けないと分かれば作らず、作った後の失敗は部分保存の段に出す", async () => {
  for (const [options, e, body, error] of [
    [{}, env, { estimateHours: 2 }, "estimate_hours_unavailable"],
    [
      { hoursPrivate: true },
      hoursEnv,
      { estimateHours: 2 },
      "estimate_hours_not_public",
    ],
    [{}, hoursEnv, { assignees: ["mallory"] }, "assignee_not_assignable"],
  ] as const) {
    const g = github(options);
    const r = await g.handler(post(task(body)), e);
    assert.equal(((await r!.json()) as any).error, error);
    assert.equal(g.creates().length, 0, error);
  }
  for (const [options, failed] of [
    [{ hoursFailure: true }, ["estimateHours"]],
    [{ dropAssignees: true }, ["assignees"]],
  ] as const) {
    const g = github(options);
    const data = (await (await g.handler(
      post(task({ estimateHours: 2, assignees: ["bob"] })),
      hoursEnv,
    ))!.json()) as any;
    assert.equal(data.error, "partial_issue");
    assert.equal(data.issue.number, 42);
    assert.deepEqual(data.failed, failed);
    assert.equal(g.creates().length, 1);
  }
});

test("見積 h・担当者つきの要求も、同じ requestId の再送で作り直さず見積も書き直さない", async () => {
  const g = github();
  const c = new MutationCoordinator(new MemoryLedger(), (r) =>
    g.handler(r, hoursEnv),
  );
  const body = task({ estimateHours: 4, assignees: ["alice"] });
  assert.equal((await c.fetch(post(body))).status, 200);
  const again = (await (await c.fetch(post(body))).json()) as any;
  assert.equal(again.alreadyProcessed, true);
  assert.equal(g.creates().length, 1);
  assert.equal(g.hourWrites().length, 1);
  // 同じ requestId で見積だけ変えた要求は別の要求として断る（黙って書き直さない）。
  const changed = (await (
    await c.fetch(post({ ...body, estimateHours: 5 }))
  ).json()) as any;
  assert.equal(changed.error, "request_id_reused");
  assert.equal(g.hourWrites().length, 1);
  // 見積の段が失敗した部分保存も、再送で書き直さない。
  const p = github({ hoursFailure: true });
  const pc = new MutationCoordinator(new MemoryLedger(), (r) =>
    p.handler(r, hoursEnv),
  );
  await pc.fetch(post(body));
  const replay = (await (await pc.fetch(post(body))).json()) as any;
  assert.equal(replay.partial, true);
  assert.deepEqual(replay.failed, ["estimateHours"]);
  assert.equal(p.hourWrites().length, 1);
  assert.equal(p.creates().length, 1);
});

const publicPath = "/b/" + "a".repeat(48);
const workerEnv = (extra: Record<string, unknown> = {}) =>
  ({
    AUTH_MODE: "public-temporary",
    APP_ORIGIN: "https://board.example",
    PUBLIC_PATH: publicPath,
    ASSETS: { fetch: async () => new Response("asset") },
    PUBLIC_LIMITER: { limit: async () => ({ success: true }) },
    NOTE_ISSUE_LIMITER: { limit: async () => ({ success: true }) },
    ...extra,
  }) as any;

test("Worker: PBI ごとの DO へ転送し、作成専用の枠は付箋の Issue 化と共有。止める条件では DO に届かない", async () => {
  const names: string[] = [];
  const keys: string[] = [];
  const mutations = {
    getByName: (name: string) => {
      names.push(name);
      return { fetch: async () => Response.json({ ok: true }) };
    },
  };
  const limiter = {
    limit: async ({ key }: { key: string }) => {
      keys.push(key);
      return { success: true };
    },
  };
  const worker = createWorker(async () => {
    throw Error("must not require Access");
  });
  const send = (e: any, origin = "https://board.example", method = "POST") =>
    worker.fetch(
      new Request("https://board.example" + publicPath + PATH, {
        method,
        headers: { Origin: origin, "content-type": "application/json" },
        ...(method === "POST" ? { body: "{}" } : {}),
      }),
      e,
    );
  // 付箋の機能フラグとは独立（付箋の棚が無くても PBI から作れる）。
  assert.equal(
    (
      await send(
        workerEnv({
          MUTATIONS: mutations,
          PUBLIC_LIMITER: limiter,
          NOTE_ISSUE_LIMITER: limiter,
        }),
      )
    ).status,
    200,
  );
  // PBI 自身の編集の DO（engineer-first/idea-boost:7）とは分ける。
  assert.deepEqual(names, ["engineer-first/idea-boost:pbi-task:7"]);
  assert.deepEqual(keys, ["public-write", "public-note-issue"]);
  const full = { limit: async () => ({ success: false }) };
  for (const [e, status] of [
    [workerEnv({ MUTATIONS: mutations, NOTE_ISSUE_LIMITER: full }), 429],
    [workerEnv({ MUTATIONS: mutations, NOTE_ISSUE_LIMITER: undefined }), 503],
    [workerEnv({ MUTATIONS: mutations, GITHUB_WRITES: "disabled" }), 403],
    [workerEnv({ MUTATIONS: undefined }), 503],
  ] as const)
    assert.equal((await send(e)).status, status);
  assert.equal(
    (await send(workerEnv({ MUTATIONS: mutations }), "https://evil.example"))
      .status,
    403,
  );
  assert.equal(
    (
      await send(
        workerEnv({ MUTATIONS: mutations }),
        "https://board.example",
        "GET",
      )
    ).status,
    405,
  );
  assert.equal(names.length, 1);
  // DO への転送が落ちたら、作れたかもしれないので結果不明。
  const broken = {
    getByName: () => ({
      fetch: async () => {
        throw new Error("transport");
      },
    }),
  };
  const r = await send(workerEnv({ MUTATIONS: broken }));
  assert.equal(r.status, 503);
  assert.equal(((await r.json()) as any).ambiguous, true);
});
