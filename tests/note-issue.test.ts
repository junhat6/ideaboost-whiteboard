// 付箋を GitHub Issue にする契約（ADR 019）。
// 守るもの: 必須欄と本文の形・付箋 1 枚に Issue 1 件・部分保存と結果不明を自動でやり直さない・
// GitHub 書き込み停止と機能フラグ・付箋への結び付けは人だけ。
import test from "node:test";
import assert from "node:assert/strict";
import {
  buildNoteIssueBody,
  validateNoteIssue,
} from "../server/note-issue.mjs";
import { MutationCoordinator } from "../worker/coordinator.ts";
import { createWorker } from "../worker/index.ts";
import { TeamNotesStore, issueUrl } from "../worker/team-notes.ts";
import { env } from "./github-fixture.mjs";
import { MemoryLedger, github } from "./issue-create-fixture.ts";

const NOTE = "n_abcdef0123456789";
const PATH = `/api/team-notes/${NOTE}/issue`;
const task = (extra: Record<string, unknown> = {}) => ({
  requestId: "note_issue_00000001",
  noteId: NOTE,
  type: "Task",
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

test("本文は Issue 記述ルールの形にする: PBI は冒頭ストーリー → Why、空の任意欄は見出しごと出さない", () => {
  const pbi = validateNoteIssue(
    task({
      type: "PBI",
      title: "付箋の連続入力：続けて案を書ける",
      story: "参加者として、続けて書きたい。なぜなら忘れるからだ。",
      why: "入力先を探して流れが止まる。",
      experience: "",
      notes: "対象外: 共有画面",
    }),
  );
  assert.equal(
    buildNoteIssueBody(pbi),
    "参加者として、続けて書きたい。なぜなら忘れるからだ。\n\n## Why\n\n入力先を探して流れが止まる。\n\n## 補足\n\n対象外: 共有画面",
  );
  const t = validateNoteIssue(task({ how: "仮: 既存処理を使う\r\n2 行目" }));
  assert.equal(
    buildNoteIssueBody(t),
    "## Why\n\n当日の電源が足りるか分からない。\n\n## How\n\n仮: 既存処理を使う\n2 行目",
  );
});

test("必須欄・種類に無い欄・親 PBI・Status を検証し、黙って捨てない", () => {
  const code = (v: unknown) => {
    try {
      validateNoteIssue(v);
      return "ok";
    } catch (e: any) {
      return e.code;
    }
  };
  assert.equal(code(task()), "ok");
  assert.equal(code(task({ why: "  " })), "required_why");
  assert.equal(
    code(task({ type: "PBI", why: "w", story: undefined })),
    "required_story",
  );
  assert.equal(code(task({ title: " " })), "invalid_title");
  // Task に PBI の欄（story）を送ったら拒否（本文から黙って落とさない）。
  assert.equal(code(task({ story: "x" })), "invalid_fields");
  assert.equal(
    code(task({ type: "PBI", story: "s", parent: 7 })),
    "parent_task_only",
  );
  assert.equal(code(task({ parent: 0 })), "invalid_parent");
  assert.equal(code(task({ status: "完了" })), "invalid_status");
  assert.equal(code(task({ type: "Bug" })), "invalid_type");
  assert.equal(code(task({ noteId: "x" })), "invalid_note");
  assert.equal(code(task({ why: "a".repeat(10001) })), "field_too_long");
});

test("作成は種類と親 PBI を同時に指定し、Project へ追加して Status を付け、読み直して確かめる", async () => {
  const g = github();
  const r = await g.handler(post(task({ parent: 7, status: "作業中" })), env);
  assert.equal(r!.status, 200);
  const data = (await r!.json()) as any;
  assert.deepEqual(data.issue, {
    number: 42,
    url: "https://github.com/engineer-first/idea-boost/issues/42",
    title: "会場の電源を確認する",
    type: "Task",
  });
  const create = g.creates();
  assert.equal(create.length, 1);
  assert.deepEqual(create[0].body, {
    title: "会場の電源を確認する",
    body: "## Why\n\n当日の電源が足りるか分からない。",
    type: "Task",
    parent_issue_id: 1001,
  });
});

test("親が PBI でない・無い・閉じているなら、理由を 400 で返して GitHub に作らない", async () => {
  for (const [options, error] of [
    [{ parentType: "Task" }, "parent_not_pbi"],
    [{ parentState: "missing" }, "parent_not_pbi"],
    [{ parentState: "closed" }, "parent_closed"],
  ] as const) {
    const g = github(options);
    const r = await g.handler(post(task({ parent: 7 })), env);
    assert.equal(r!.status, 400, error);
    assert.equal(((await r!.json()) as any).error, error);
    assert.equal(g.creates().length, 0);
  }
});

test("作成後の段の失敗は部分保存として Issue 番号と未完了の段を返し、自動でやり直さない", async () => {
  const g = github({ projectFailure: true });
  const r = await g.handler(post(task()), env);
  assert.equal(r!.status, 502);
  const data = (await r!.json()) as any;
  assert.equal(data.error, "partial_issue");
  assert.equal(data.ambiguous, false);
  assert.equal(data.issue.number, 42);
  assert.deepEqual(data.failed, ["project", "status"]);
  assert.equal(g.creates().length, 1);
  assert.equal(
    g.calls.filter((c) => c.body?.query?.includes("AddNoteIssue")).length,
    1,
  );
  // 種類が黙って落とされた（権限不足など）ことも読み直しで見つける。
  const dropped = github({ dropType: true });
  const d = (await (await dropped.handler(post(task()), env))!.json()) as any;
  assert.deepEqual(d.failed, ["type"]);
});

// 見積 h・担当者（#196）: Task のときだけ任意で受け、「＋タスク」（#194）と同じ判定・書く順・部分保存。
const hoursEnv = {
  ...env,
  ESTIMATE_HOURS_READ_ENABLED: "true",
  ESTIMATE_HOURS_FIELD_ID: "123",
  ESTIMATE_HOURS_NODE_ID: "IFN_test",
  ESTIMATE_HOURS_PROJECT_FIELD_ID: "PVTF_test",
};

test("付箋からの Task も見積 h・担当者を決めて作れる。PBI では受けず、未指定は今までと同じ要求", async () => {
  const code = (v: unknown) => {
    try {
      validateNoteIssue(v);
      return "ok";
    } catch (e: any) {
      return e.code;
    }
  };
  // PBI の見積は SP で別。種類に無い欄として断る（黙って捨てない）。
  for (const extra of [{ estimateHours: 2 }, { assignees: ["alice"] }])
    assert.equal(
      code(task({ type: "PBI", story: "s", ...extra })),
      "invalid_fields",
    );
  assert.equal(code(task({ estimateHours: -1 })), "invalid_estimate_hours");
  assert.equal(code(task({ assignees: [] })), "invalid_assignees");
  const g = github();
  const r = await g.handler(
    post(task({ parent: 7, estimateHours: 3, assignees: ["Alice"] })),
    hoursEnv,
  );
  assert.equal(r!.status, 200, JSON.stringify(await r!.clone().json()));
  assert.deepEqual(g.creates()[0].body.assignees, ["Alice"]);
  assert.deepEqual(
    g.hourWrites().map((c) => c.body),
    [{ issue_field_values: [{ field_id: 123, value: 3 }] }],
  );
  const plain = github();
  await plain.handler(post(task()), hoursEnv);
  assert.equal(Object.hasOwn(plain.creates()[0].body, "assignees"), false);
  assert.equal(
    plain.calls.some((c) => /assignees|issue-field/.test(c.url)),
    false,
  );
  // 書けないと分かれば作らない。作った後の失敗は部分保存の段に出す。
  const unassignable = github();
  const denied = (await (await unassignable.handler(
    post(task({ assignees: ["mallory"] })),
    hoursEnv,
  ))!.json()) as any;
  assert.equal(denied.error, "assignee_not_assignable");
  assert.equal(unassignable.creates().length, 0);
  const failing = github({ hoursFailure: true });
  const partial = (await (await failing.handler(
    post(task({ estimateHours: 2 })),
    hoursEnv,
  ))!.json()) as any;
  assert.equal(partial.error, "partial_issue");
  assert.deepEqual(partial.failed, ["estimateHours"]);
  assert.equal(
    Object.hasOwn(validateNoteIssue(task()), "estimateHours"),
    false,
  );
  assert.equal(Object.hasOwn(validateNoteIssue(task()), "assignees"), false);

  // 付箋ごとの DO: 同じ requestId の再送は作り直さず見積も書き直さない。別の requestId でも 1 枚から 1 件だけ。
  const once = github();
  const c = new MutationCoordinator(new MemoryLedger(), (r) =>
    once.handler(r, hoursEnv),
  );
  const body = task({ estimateHours: 4, assignees: ["alice"] });
  assert.equal((await c.fetch(post(body))).status, 200);
  const replay = (await (await c.fetch(post(body))).json()) as any;
  assert.equal(replay.alreadyProcessed, true);
  const changed = (await (
    await c.fetch(post({ ...body, estimateHours: 5 }))
  ).json()) as any;
  assert.equal(changed.error, "request_id_reused");
  const another = (await (
    await c.fetch(post({ ...body, requestId: "note_issue_00000009" }))
  ).json()) as any;
  assert.equal(another.error, "note_already_issued");
  assert.equal(once.creates().length, 1);
  assert.equal(once.hourWrites().length, 1);
});

// #240: 付箋からの PBI も「＋PBI」と同じく SP を作成後に書いて読み直す。
test("付箋からの PBI も SP を作成後に書いて読み直す。読み直しで違えば部分保存の段に出す", async () => {
  const pbi = task({
    type: "PBI",
    story: "参加者として、続けて書きたい。",
    storyPoints: 2,
  });
  const enabled = { ...env, STORY_POINTS_READ_ENABLED: "true" };
  const g = github();
  const r = await g.handler(post(pbi), enabled);
  assert.equal(r!.status, 200, JSON.stringify(await r!.clone().json()));
  assert.deepEqual(
    g.pointWrites().map((c) => c.body),
    [{ issue_field_values: [{ field_id: 49067031, value: 2 }] }],
  );
  const dropped = github({ pointsDrop: true });
  const d = (await (await dropped.handler(post(pbi), enabled))!.json()) as any;
  assert.equal(d.error, "partial_issue");
  assert.deepEqual(d.failed, ["storyPoints"]);
  assert.equal(dropped.creates().length, 1);
});

test("付箋ごとの DO: 結果不明は fence で止め、作れたら別の requestId でも二重に作らず同じ Issue を返す", async () => {
  // 作成の送信が通信エラー: 結果不明。同じ付箋からの次の作成は GitHub に送らない。
  const lost = github({ createFailure: "network" });
  const fenced = new MutationCoordinator(new MemoryLedger(), (r) =>
    lost.handler(r, env),
  );
  const first = await fenced.fetch(post(task()));
  assert.equal(((await first.json()) as any).ambiguous, true);
  const again = await fenced.fetch(
    post(task({ requestId: "note_issue_00000002" })),
  );
  assert.equal(
    ((await again.json()) as any).error,
    "mutation_outcome_unresolved",
  );
  assert.equal(lost.creates().length, 1);

  // 作れた（部分保存を含む）後は、受領を返し続ける。
  const g = github({ projectFailure: true });
  const ledger = new MemoryLedger();
  const coordinator = new MutationCoordinator(ledger, (r) => g.handler(r, env));
  assert.equal((await coordinator.fetch(post(task()))).status, 502);
  const same = (await (await coordinator.fetch(post(task()))).json()) as any;
  assert.equal(same.alreadyProcessed, true);
  assert.equal(same.issue.number, 42);
  // 部分保存だった要求の再送は、部分保存だったことを落とさない。
  assert.equal(same.partial, true);
  assert.deepEqual(same.failed, ["project", "status"]);
  // 受領に Issue の内容（タイトルなど）は残さない。
  assert.deepEqual(await ledger.get("issued"), {
    number: 42,
    url: "https://github.com/engineer-first/idea-boost/issues/42",
  });
  assert.deepEqual((await coordinator.issued())?.number, 42);
  const other = await coordinator.fetch(
    post(task({ requestId: "note_issue_00000003", title: "別の題" })),
  );
  assert.equal(other.status, 409);
  const body = (await other.json()) as any;
  assert.equal(body.error, "note_already_issued");
  assert.equal(body.issue.number, 42);
  assert.equal(g.creates().length, 1);

  // 既知の失敗（422）は記録を閉じ、内容を直して作り直せる。
  const rejected = github({ createFailure: 422 });
  const retry = new MutationCoordinator(new MemoryLedger(), (r) =>
    rejected.handler(r, env),
  );
  assert.equal(
    ((await (await retry.fetch(post(task()))).json()) as any).ambiguous,
    false,
  );
  const second = await retry.fetch(
    post(task({ requestId: "note_issue_00000004" })),
  );
  assert.notEqual(
    ((await second.json()) as any).error,
    "mutation_outcome_unresolved",
  );
  // 経路の付箋 ID と本文の付箋 ID が違えば DO で拒否する。
  const mismatch = await retry.fetch(
    post(task({ requestId: "note_issue_00000005", noteId: "n_other00000000" })),
  );
  assert.equal(mismatch.status, 400);
});

const publicPath = "/b/" + "a".repeat(48);
const workerEnv = (extra: Record<string, unknown> = {}) =>
  ({
    TEAM_NOTES_ENABLED: "true",
    AUTH_MODE: "public-temporary",
    APP_ORIGIN: "https://board.example",
    PUBLIC_PATH: publicPath,
    ASSETS: { fetch: async () => new Response("asset") },
    PUBLIC_LIMITER: { limit: async () => ({ success: true }) },
    NOTE_ISSUE_LIMITER: { limit: async () => ({ success: true }) },
    ...extra,
  }) as any;

test("Worker: 付箋ごとの DO へ転送し、付箋が無効・書き込み停止・他 Origin では DO に届かない", async () => {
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
  const send = (e: any, origin = "https://board.example") =>
    worker.fetch(
      new Request("https://board.example" + publicPath + PATH, {
        method: "POST",
        headers: { Origin: origin, "content-type": "application/json" },
        body: "{}",
      }),
      e,
    );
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
  assert.deepEqual(names, [`engineer-first/idea-boost:note-issue:${NOTE}`]);
  // 公開の入口の枠（public-write）に加えて、匿名全体で 1 つの Issue 作成専用の低い枠でも数える。
  assert.deepEqual(keys, ["public-write", "public-note-issue"]);
  const full = { limit: async () => ({ success: false }) };
  assert.equal(
    (await send(workerEnv({ MUTATIONS: mutations, NOTE_ISSUE_LIMITER: full })))
      .status,
    429,
  );
  // 作成の枠が無い構成では閉じる（fail closed）。
  assert.equal(
    (
      await send(
        workerEnv({ MUTATIONS: mutations, NOTE_ISSUE_LIMITER: undefined }),
      )
    ).status,
    503,
  );
  assert.equal(
    (
      await send(
        workerEnv({ MUTATIONS: mutations, TEAM_NOTES_ENABLED: "false" }),
      )
    ).status,
    404,
  );
  assert.equal(
    (await send(workerEnv({ MUTATIONS: mutations, GITHUB_WRITES: "disabled" })))
      .status,
    403,
  );
  assert.equal(
    (await send(workerEnv({ MUTATIONS: mutations }), "https://evil.example"))
      .status,
    403,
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

const notePost = (data: unknown, ai = false) =>
  new Request("https://board.example/api/team-notes", {
    method: "POST",
    headers: {
      "x-verified-user-id": "owner",
      "content-type": "application/json",
      ...(ai ? { "x-team-notes-actor": "ai" } : {}),
    },
    body: JSON.stringify(data),
  });

test("付箋に Issue を結び付けると済みになる。同じ Issue は何度でも、別の Issue は拒否、AI は結び付けられない", async () => {
  const store = new TeamNotesStore(new MemoryLedger(), () => NOTE);
  await store.fetch(
    notePost({ requestId: "create_000000001", op: "create", texts: ["電源"] }),
  );
  const link = (
    number: number,
    requestId: string,
    ai = false,
    url = issueUrl(number),
  ) =>
    store.fetch(
      notePost({ requestId, op: "issue", id: NOTE, number, url }, ai),
    );
  assert.equal((await link(42, "issue_from_ai_01", true)).status, 403);
  assert.equal(
    (await link(42, "issue_bad_url_01", false, "https://evil.example/42"))
      .status,
    400,
  );
  const first = (await (await link(42, "issue_link_00001")).json()) as any;
  assert.equal(first.note.done, true);
  assert.deepEqual(
    { number: first.note.issue.number, url: first.note.issue.url },
    {
      number: 42,
      url: "https://github.com/engineer-first/idea-boost/issues/42",
    },
  );
  assert.equal((await link(42, "issue_link_00002")).status, 200);
  const other = await link(43, "issue_link_00003");
  assert.equal(other.status, 409);
  assert.equal(((await other.json()) as any).error, "note_already_issued");
});

test("Worker: 付箋への結び付けは、その付箋の DO に残った受領と同じ番号だけ通す", async () => {
  let receipt: unknown = null;
  const forwarded: unknown[] = [];
  const env = workerEnv({
    MUTATIONS: {
      getByName: (name: string) => {
        assert.equal(name, `engineer-first/idea-boost:note-issue:${NOTE}`);
        return {
          fetch: async (r: Request) => {
            assert.equal(new URL(r.url).pathname, "/internal/note-issued");
            return Response.json({ issued: receipt });
          },
        };
      },
    },
    TEAM_NOTES: {
      getByName: () => ({
        fetch: async (r: Request) => {
          forwarded.push(await r.json());
          return Response.json({ ok: true });
        },
      }),
    },
  });
  const worker = createWorker(async () => {
    throw Error("must not require Access");
  });
  const link = (number: number) =>
    worker.fetch(
      new Request("https://board.example" + publicPath + "/api/team-notes", {
        method: "POST",
        headers: {
          Origin: "https://board.example",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          requestId: "issue_link_00001",
          op: "issue",
          id: NOTE,
          number,
          url: issueUrl(number),
        }),
      }),
      env,
    );
  // まだ作っていない付箋には、任意の番号を結び付けられない。
  assert.equal((await link(42)).status, 409);
  receipt = { number: 42, url: issueUrl(42) };
  assert.equal((await link(41)).status, 409);
  assert.equal(forwarded.length, 0);
  assert.equal((await link(42)).status, 200);
  assert.equal((forwarded[0] as any).number, 42);
});
