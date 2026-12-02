import test from "node:test";
import assert from "node:assert/strict";
import {
  MutationCoordinator,
  type Ledger,
  type LedgerValues,
} from "../worker/coordinator.ts";
import { createWorker } from "../worker/index.ts";
import { fixture, env, req } from "./github-fixture.mjs";

// コメントのリアクションの付け外し（#232）。GitHub 上は GitHub App 名義の 1 件（種類ごと）にまとまるので、
// 「誰が付けたか」はボードから付けたときに Issue の DO が利用者ごとに残す。守る契約:
// 付ける人が何人いても App の 1 件 / 他の人が付けている間は外しても GitHub から消さない / 最後の 1 人が外すと
// DELETE / 自分が付けていないものは外せない / 匿名は付け外ししない / 他 Issue のコメントは 400 /
// 画面から reactionId は送れない / 結果不明は再送せず DO の fence で後続を止める。
class MemoryLedger implements Ledger {
  rows = new Map<string, unknown>();
  async get<T>(key: string) {
    return structuredClone(this.rows.get(key)) as T | undefined;
  }
  async put<T>(key: string, value: T) {
    this.rows.set(key, structuredClone(value));
  }
  async delete(key: string) {
    return this.rows.delete(key);
  }
  async transaction<T>(f: (tx: LedgerValues) => Promise<T>) {
    const before = new Map(this.rows);
    try {
      return await f(this);
    } catch (e) {
      this.rows = before;
      throw e;
    }
  }
}
const ISSUE_URL = "https://api.github.com/repos/engineer-first/idea-boost";
const ghComment = (id: number, issue: number) => ({
  id,
  body: "この案で進めて良いですか？",
  html_url: `https://github.com/engineer-first/idea-boost/issues/${issue}#issuecomment-${id}`,
  issue_url: `${ISSUE_URL}/issues/${issue}`,
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-01T00:00:00Z",
  user: { login: "alice", type: "User" },
});
let seq = 0;
const react = (content: string, on: boolean, extra = {}) => ({
  content,
  on,
  requestId: `react_${String(++seq).padStart(12, "0")}`,
  ...extra,
});
const writes = (f: ReturnType<typeof fixture>) =>
  f.calls
    .filter((c: any) => c.url.includes("/reactions"))
    .map((c: any) => c.method);

function setup(options: Record<string, unknown> = {}) {
  const f = fixture({
    comments: [ghComment(99, 2)],
    issueComments: { 99: ghComment(99, 2), 77: ghComment(77, 5) },
    ...options,
  });
  const ledger = new MemoryLedger();
  const coordinator = new MutationCoordinator(ledger, (r) => f.handler(r, env));
  // entry.ts の IssueCoordinator と同じ振り分け。
  const stub = {
    fetch: async (r: Request) => {
      const url = new URL(r.url);
      if (url.pathname !== "/internal/comments-owned")
        return coordinator.fetch(r);
      const user = r.headers.get("x-verified-user-id") ?? "";
      return Response.json({
        ids: await coordinator.ownedComments(user),
        reactions: await coordinator.reactionsFor(
          user,
          (url.searchParams.get("ids") ?? "").split(",").map(Number),
        ),
      });
    },
  };
  const bindings = {
    ...env,
    APP_ORIGIN: "https://board.example",
    MUTATIONS: { getByName: () => stub },
    ASSETS: {},
  } as any;
  const as = (id: string) =>
    createWorker(
      async () => ({ id, email: "" }),
      (r: Request, e: any) => f.handler(r, e),
    );
  const send = (who: string, body: unknown, id = 99) =>
    as(who).fetch(
      req(`/api/issues/2/comments/${id}/reactions`, body),
      bindings,
    );
  const board = async (who: string) =>
    (
      (await (
        await as(who).fetch(req("/api/issues/2/comments?page=1"), bindings)
      ).json()) as any
    ).boardReactions;
  return { f, coordinator, ledger, send, board };
}

test("何人が付けても GitHub は App の 1 件で、最後の 1 人が外したときだけ消す", async () => {
  const { f, send, board } = setup();
  assert.equal((await send("alice", react("+1", true))).status, 200);
  assert.equal((await send("bob", react("+1", true))).status, 200);
  assert.equal(f.appReactions.size, 1);
  assert.deepEqual(await board("alice"), {
    99: { "+1": { count: 2, mine: true } },
  });
  assert.deepEqual(await board("carol"), {
    99: { "+1": { count: 2, mine: false } },
  });
  // 他の人が付けている間は、外しても GitHub からは消さない。
  assert.equal((await send("bob", react("+1", false))).status, 200);
  assert.equal(f.appReactions.size, 1);
  assert.deepEqual(writes(f), ["POST", "POST"]);
  // 最後の 1 人が外すと、記録した App のリアクションを DELETE する。
  assert.equal((await send("alice", react("+1", false))).status, 200);
  assert.equal(f.appReactions.size, 0);
  assert.deepEqual(writes(f), ["POST", "POST", "DELETE"]);
  assert.deepEqual(await board("alice"), {});
});

test("自分が付けていないものは外せず、匿名は付け外しせず、GitHub を呼ばない", async () => {
  const { f, send, coordinator } = setup();
  await send("alice", react("eyes", true));
  const denied = await send("bob", react("eyes", false));
  assert.equal(denied.status, 403);
  assert.equal(((await denied.json()) as any).error, "reaction_not_owned");
  const never = await send("bob", react("heart", false));
  assert.equal(never.status, 403);
  const anonymous = await coordinator.fetch(
    req("/api/issues/2/comments/99/reactions", react("+1", true), {
      "x-verified-user-id": "public-anonymous",
    }),
  );
  assert.equal(anonymous.status, 401);
  assert.deepEqual(writes(f), ["POST"]);
});

test("他 Issue のコメント・知らない種類・画面からの reactionId は GitHub に書かずに 400", async () => {
  const { f, send } = setup();
  const other = await send("alice", react("+1", true), 77);
  assert.equal(other.status, 400);
  assert.equal(((await other.json()) as any).error, "comment_out_of_scope");
  for (const bad of [
    react("thumbsup", true),
    react("+1", "yes" as any),
    react("+1", false, { reactionId: 500 }),
    { ...react("+1", true), extra: 1 },
  ])
    assert.equal((await send("alice", bad)).status, 400);
  assert.deepEqual(writes(f), []);
});

test("結果不明は ambiguous で返し、記録を変えず、DO の fence で後続を止めて再送しない", async () => {
  const { f, send, board } = setup({ reactionFailure: true });
  const first = await send("alice", react("rocket", true));
  assert.equal(first.status, 502);
  assert.equal(((await first.json()) as any).ambiguous, true);
  assert.deepEqual(await board("alice"), {});
  const next = await send("alice", react("rocket", true));
  assert.equal(next.status, 409);
  assert.equal(
    ((await next.json()) as any).error,
    "mutation_outcome_unresolved",
  );
  assert.deepEqual(writes(f), ["POST"]);
});

test("外した後に同じ requestId で送り直しても 403 ではなく処理済みで止め、2 回目の DELETE をしない", async () => {
  const { f, send } = setup();
  await send("alice", react("hooray", true));
  const off = react("hooray", false);
  assert.equal((await send("alice", off)).status, 200);
  const replay = await send("alice", off);
  assert.equal(replay.status, 409);
  assert.equal(
    ((await replay.json()) as any).error,
    "request_already_processed",
  );
  assert.deepEqual(writes(f), ["POST", "DELETE"]);
});
