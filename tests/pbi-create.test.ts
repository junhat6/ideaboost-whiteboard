// ツールバーから付箋を経ずに PBI を作る契約（#225、ADR 027）。
// 守るもの: 欄と本文の形は付箋からの PBI と同じ・種類は PBI に固定・Sprint（milestone）は開いたものだけで
// 作成と同じ要求で付けて読み直す・下書きごとの DO で 1 つの下書きから 1 件だけ（同じ requestId は受領、
// 別の requestId も前の PBI を返す）・結果不明は fence・部分保存は番号と未完了の段を返して自動でやり直さない・
// 書き込み停止・Origin・作成専用の枠（付箋の Issue 化と共有、無ければ閉じる）・付箋の機能フラグに依らない。
import test from "node:test";
import assert from "node:assert/strict";
import { validateNoteIssue, validatePbiCreate } from "../server/note-issue.mjs";
import { MutationCoordinator } from "../worker/coordinator.ts";
import { createWorker } from "../worker/index.ts";
import { env } from "./github-fixture.mjs";
import { MemoryLedger, github } from "./issue-create-fixture.ts";

const DRAFT = "d_0123456789abcdef";
const PATH = `/api/pbi-drafts/${DRAFT}/issue`;
const pbi = (extra: Record<string, unknown> = {}) => ({
  requestId: "pbi_create_0000001",
  draftId: DRAFT,
  title: "当日受付：参加者が名札をすぐ受け取れる",
  status: "未整理",
  story: "参加者として、受付で待たずに名札を受け取りたい。",
  why: "受付に列ができ、開始が遅れている。",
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

test("欄は付箋からの PBI と同じ。種類・親・付箋 ID・Task の欄・見積 h・担当者は受け付けない", () => {
  const code = (v: unknown, draft = DRAFT) => {
    try {
      validatePbiCreate(v, draft);
      return "ok";
    } catch (e: any) {
      return e.code;
    }
  };
  assert.equal(code(pbi({ experience: "e", notes: "n", milestone: 3 })), "ok");
  const v = validatePbiCreate(pbi(), DRAFT);
  assert.equal(v.type, "PBI");
  assert.equal(v.parent, null);
  assert.equal(v.noteId, null);
  assert.equal(Object.hasOwn(v, "milestone"), false);
  assert.equal(validatePbiCreate(pbi({ milestone: 3 }), DRAFT).milestone, 3);
  assert.equal(code(pbi({ story: " " })), "required_story");
  assert.equal(code(pbi({ why: "" })), "required_why");
  assert.equal(code(pbi({ title: "" })), "invalid_title");
  assert.equal(code(pbi({ status: "完了" })), "invalid_status");
  for (const extra of [
    { type: "Task" },
    { parent: 7 },
    { noteId: "n_abcdef012345" },
    { how: "h" },
    { estimateHours: 2 },
    { assignees: ["alice"] },
  ])
    assert.equal(code(pbi(extra)), "invalid_fields", JSON.stringify(extra));
  for (const milestone of [0, -1, 1.5, "3", null])
    assert.equal(code(pbi({ milestone })), "invalid_milestone");
  // 経路と本文の下書き ID が食い違えば作らない。
  assert.equal(code(pbi(), "d_ffffffffffffffff"), "invalid_draft");
  assert.equal(code(pbi({ draftId: "x" }), "x"), "invalid_draft");
});

test("PBI を作り、Sprint を作成と同じ要求で付け、Project・Status と一緒に読み直す", async () => {
  const g = github();
  const r = await g.handler(post(pbi({ status: "作業中", milestone: 3 })), env);
  assert.equal(r!.status, 200, JSON.stringify(await r!.clone().json()));
  assert.equal(((await r!.json()) as any).issue.number, 42);
  assert.deepEqual(g.creates()[0].body, {
    title: "当日受付：参加者が名札をすぐ受け取れる",
    body: "参加者として、受付で待たずに名札を受け取りたい。\n\n## Why\n\n受付に列ができ、開始が遅れている。",
    type: "PBI",
    milestone: 3,
  });
  // Sprint を選ばなければ milestone を確かめも送りもしない（付箋からの PBI と同じ要求）。
  const plain = github();
  assert.equal((await plain.handler(post(pbi()), env))!.status, 200);
  assert.equal(Object.hasOwn(plain.creates()[0].body, "milestone"), false);
  assert.equal(
    plain.calls.some((c) => c.body?.query?.includes("MilestoneTarget")),
    false,
  );
  // 書き込み停止（dev）では GitHub を読む前に止める。
  const stopped = github();
  const s = await stopped.handler(post(pbi()), {
    ...env,
    GITHUB_WRITES: "disabled",
  });
  assert.equal(s!.status, 403);
  assert.equal(stopped.calls.length, 0);
});

test("Sprint が無い・閉じていれば作らない。付かなければ部分保存の段に出し、作り直さない", async () => {
  for (const [milestone, error] of [
    [9, "milestone_not_found"],
    [2, "milestone_closed"],
  ] as const) {
    const g = github();
    const r = await g.handler(post(pbi({ milestone })), env);
    assert.equal(r!.status, 400);
    assert.equal(((await r!.json()) as any).error, error);
    assert.equal(g.creates().length, 0);
  }
  for (const [options, failed] of [
    [{ dropMilestone: true }, ["milestone"]],
    [{ projectFailure: true }, ["project", "status"]],
  ] as const) {
    const g = github(options);
    const data = (await (await g.handler(
      post(pbi({ milestone: 3 })),
      env,
    ))!.json()) as any;
    assert.equal(data.error, "partial_issue");
    assert.equal(data.partial, true);
    assert.equal(data.issue.number, 42);
    assert.deepEqual(data.failed, failed);
    assert.equal(g.creates().length, 1);
  }
});

// #240: PBI を作るときに SP も一緒に決める。守るもの: 尺度はボードの SP 入力と同じ・Task には受けない・
// 書けない構成（SP の読み取りが無効・欄が非公開）なら作る前に断る・書いた値は Issue の欄を読み直して確かめ、
// 合わなければ部分保存の段に出して作り直さない・選ばなければ欄を確かめも書きもしない。
test("PBI の SP: 作成後に Story points の欄へ書き、読み直して確かめる。書けない構成では作らない", async () => {
  const code = (v: unknown) => {
    try {
      validatePbiCreate(v, DRAFT);
      return "ok";
    } catch (e: any) {
      return e.code;
    }
  };
  assert.equal(
    validatePbiCreate(pbi({ storyPoints: 0.1 }), DRAFT).storyPoints,
    0.1,
  );
  assert.equal(
    Object.hasOwn(validatePbiCreate(pbi(), DRAFT), "storyPoints"),
    false,
  );
  for (const storyPoints of [0, 4, -1, "3", null, 21, Number.NaN])
    assert.equal(
      code(pbi({ storyPoints })),
      "invalid_story_points",
      String(storyPoints),
    );
  // 付箋からの PBI も同じ判定。Task には受けない（見積は h で持つ）。
  const note = {
    requestId: "note_issue_0000001",
    noteId: "n_abcdef012345",
    title: "t",
    status: "未整理",
    why: "w",
  };
  assert.equal(
    validateNoteIssue({ ...note, type: "PBI", story: "s", storyPoints: 5 })
      .storyPoints,
    5,
  );
  assert.throws(
    () => validateNoteIssue({ ...note, type: "Task", storyPoints: 5 }),
    (e: any) => e.code === "invalid_fields",
  );

  const g = github();
  const r = await g.handler(post(pbi({ storyPoints: 3 })), {
    ...env,
    STORY_POINTS_READ_ENABLED: "true",
  });
  assert.equal(r!.status, 200, JSON.stringify(await r!.clone().json()));
  assert.equal(g.creates().length, 1);
  // 作成の要求そのものは今までと同じ（SP は作った後に Issue の欄へ書く）。
  assert.equal(Object.hasOwn(g.creates()[0].body, "storyPoints"), false);
  assert.deepEqual(
    g.pointWrites().map((c) => [c.url.split("/issues/")[1], c.body]),
    [
      [
        "42/issue-field-values",
        { issue_field_values: [{ field_id: 49067031, value: 3 }] },
      ],
    ],
  );

  // 選ばなければ欄を確かめも書きもしない。
  const plain = github();
  assert.equal(
    (await plain.handler(post(pbi()), {
      ...env,
      STORY_POINTS_READ_ENABLED: "true",
    }))!.status,
    200,
  );
  assert.equal(plain.pointWrites().length, 0);
  assert.equal(
    plain.calls.some((c) => c.url.endsWith("/issue-fields")),
    false,
  );

  // 書けない構成では作る前に断る。
  for (const [options, extraEnv, status, error] of [
    [{}, {}, 503, "story_points_unavailable"],
    [
      { pointsPrivate: true },
      { STORY_POINTS_READ_ENABLED: "true" },
      403,
      "story_points_not_public",
    ],
  ] as const) {
    const n = github(options);
    const res = await n.handler(post(pbi({ storyPoints: 3 })), {
      ...env,
      ...extraEnv,
    });
    assert.equal(res!.status, status);
    assert.equal(((await res!.json()) as any).error, error);
    assert.equal(n.creates().length, 0);
  }

  // 作った後に書けなかったら、番号と未完了の段を返して作り直さない。
  const failing = github({ pointsFailure: true });
  const data = (await (await failing.handler(post(pbi({ storyPoints: 3 })), {
    ...env,
    STORY_POINTS_READ_ENABLED: "true",
  }))!.json()) as any;
  assert.equal(data.error, "partial_issue");
  assert.equal(data.issue.number, 42);
  assert.deepEqual(data.failed, ["storyPoints"]);
  assert.equal(failing.creates().length, 1);
  assert.equal(failing.pointWrites().length, 1);

  // 書き込みが成功を返しても、読み直した値が違えば書けたと言わない。
  const dropped = github({ pointsDrop: true });
  const d = (await (await dropped.handler(post(pbi({ storyPoints: 3 })), {
    ...env,
    STORY_POINTS_READ_ENABLED: "true",
  }))!.json()) as any;
  assert.equal(d.error, "partial_issue");
  assert.deepEqual(d.failed, ["storyPoints"]);

  // 欄の定義を読めなければ作らない。
  const unread = github({ fieldsFailure: true });
  const u = await unread.handler(post(pbi({ storyPoints: 3 })), {
    ...env,
    STORY_POINTS_READ_ENABLED: "true",
  });
  assert.notEqual(u!.status, 200);
  assert.equal(unread.creates().length, 0);
});

test("下書きごとの DO: 1 つの下書きから 1 件だけ。同じ requestId は受領、別の requestId も前の PBI を返す。結果不明は fence", async () => {
  const g = github();
  const ledger = new MemoryLedger();
  const coordinator = new MutationCoordinator(ledger, (r) => g.handler(r, env));
  assert.equal((await coordinator.fetch(post(pbi()))).status, 200);
  const again = (await (await coordinator.fetch(post(pbi()))).json()) as any;
  assert.equal(again.alreadyProcessed, true);
  assert.equal(again.issue.number, 42);
  // 押し直し（別の requestId）でも 2 件目を作らず、前の PBI を返す。
  const pressed = await coordinator.fetch(
    post(pbi({ requestId: "pbi_create_0000002" })),
  );
  assert.equal(pressed.status, 409);
  const pressedData = (await pressed.json()) as any;
  assert.equal(pressedData.error, "draft_already_issued");
  assert.equal(pressedData.issue.number, 42);
  assert.equal(g.creates().length, 1);
  // 記録に Issue の内容（タイトル・本文）を残さない。
  const stored = JSON.stringify([...ledger.rows.values()]);
  assert.equal(stored.includes("受付"), false);
  assert.equal(stored.includes("名札"), false);

  // 部分保存の再送は部分保存だったことを落とさない。
  const partial = github({ projectFailure: true });
  const p = new MutationCoordinator(new MemoryLedger(), (r) =>
    partial.handler(r, env),
  );
  await p.fetch(post(pbi()));
  const replay = (await (await p.fetch(post(pbi()))).json()) as any;
  assert.equal(replay.partial, true);
  assert.deepEqual(replay.failed, ["project", "status"]);
  assert.equal(partial.creates().length, 1);

  // 送信が通信エラー: 結果不明。この下書きからの次の作成は GitHub に送らない。
  const lost = github({ createFailure: "network" });
  const fenced = new MutationCoordinator(new MemoryLedger(), (r) =>
    lost.handler(r, env),
  );
  assert.equal(
    ((await (await fenced.fetch(post(pbi()))).json()) as any).ambiguous,
    true,
  );
  const blocked = await fenced.fetch(
    post(pbi({ requestId: "pbi_create_0000003" })),
  );
  assert.equal(
    ((await blocked.json()) as any).error,
    "mutation_outcome_unresolved",
  );
  assert.equal(lost.creates().length, 1);
  // 本文の形が誤り・経路と下書き ID が違うなら DO の記録にも入れない。
  const fresh = new MutationCoordinator(new MemoryLedger(), (r) =>
    g.handler(r, env),
  );
  for (const bad of [
    pbi({ requestId: "pbi_create_0000004", type: "Task" }),
    pbi({ requestId: "pbi_create_0000005", draftId: "d_ffffffffffffffff" }),
  ])
    assert.equal((await fresh.fetch(post(bad))).status, 400);
  assert.equal(g.creates().length, 1);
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

test("Worker: 下書きごとの DO へ転送し、作成専用の枠は付箋の Issue 化と共有。止める条件では DO に届かない", async () => {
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
  const send = (
    e: any,
    origin = "https://board.example",
    method = "POST",
    path = PATH,
  ) =>
    worker.fetch(
      new Request("https://board.example" + publicPath + path, {
        method,
        headers: { Origin: origin, "content-type": "application/json" },
        ...(method === "POST" ? { body: "{}" } : {}),
      }),
      e,
    );
  // 付箋の機能フラグとは独立（付箋の棚が無くてもツールバーから作れる）。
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
  assert.deepEqual(names, [`engineer-first/idea-boost:pbi-create:${DRAFT}`]);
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
  // 形の違う下書き ID は DO を作らない（任意の名前の DO を増やさない）。
  const odd = await send(
    workerEnv({ MUTATIONS: mutations }),
    "https://board.example",
    "POST",
    "/api/pbi-drafts/d_SHORT/issue",
  );
  assert.notEqual(odd.status, 200);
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
