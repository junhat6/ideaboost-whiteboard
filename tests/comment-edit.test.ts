import test from "node:test";
import assert from "node:assert/strict";
import {
  MutationCoordinator,
  type Ledger,
  type LedgerValues,
} from "../worker/coordinator.ts";
import { createWorker } from "../worker/index.ts";
import { fixture, env, req } from "./github-fixture.mjs";

// 自分のコメントの編集（#184）。GitHub 上の投稿者は GitHub App なので、「自分のコメント」は
// ボードから投稿したときに Issue の DO が残した記録だけで決める。守る契約:
// 投稿者以外・匿名は GitHub を呼ばずに止める / 他 Issue のコメント id は 400 / 開いたときの
// updated_at と違えば 409 で最新を返す / 結果不明は再送せず、DO の fence で後続を止める。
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
const ghComment = (id: number, issue: number, updated: string) => ({
  id,
  body: "元の本文",
  html_url: `https://github.com/engineer-first/idea-boost/issues/${issue}#issuecomment-${id}`,
  issue_url: `${ISSUE_URL}/issues/${issue}`,
  created_at: "2026-12-01T00:00:00Z",
  updated_at: updated,
  user: { login: "test-app[bot]", type: "Bot" },
});
const edit = (updatedAt: string, requestId = "edit_0123456789abcd") => ({
  body: "直した本文",
  requestId,
  updatedAt,
});
const patches = (f: ReturnType<typeof fixture>) =>
  f.calls.filter(
    (c: any) => c.method === "PATCH" && c.url.includes("/comments/"),
  );

function setup(options: Record<string, unknown> = {}) {
  const f = fixture({
    comments: [ghComment(99, 2, "2026-12-01T00:00:00Z")],
    issueComments: {
      99: ghComment(99, 2, "2026-12-01T00:00:00Z"),
      77: ghComment(77, 5, "2026-12-01T00:00:00Z"),
    },
    ...options,
  });
  const ledger = new MemoryLedger();
  const coordinator = new MutationCoordinator(ledger, (r) => f.handler(r, env));
  // entry.ts の IssueCoordinator と同じ振り分け。
  const stub = {
    fetch: async (r: Request) =>
      new URL(r.url).pathname === "/internal/comments-owned"
        ? Response.json({
            ids: await coordinator.ownedComments(
              r.headers.get("x-verified-user-id") ?? "",
            ),
          })
        : coordinator.fetch(r),
  };
  const bindings = {
    ...env,
    APP_ORIGIN: "https://board.example",
    MUTATIONS: {
      getByName: (name: string) => {
        assert.equal(name, "engineer-first/idea-boost:2");
        return stub;
      },
    },
    ASSETS: {},
  } as any;
  const as = (id: string) =>
    createWorker(
      async () => ({ id, email: "" }),
      (r: Request, e: any) => f.handler(r, e),
    );
  return { f, ledger, coordinator, bindings, as };
}

test("ボードから投稿した本人にだけ mine を返し、本人以外の編集は GitHub を呼ばずに 403", async () => {
  const { f, bindings, as } = setup();
  const owner = as("owner"),
    other = as("other");
  const posted = await owner.fetch(
    req("/api/issues/2/comments", {
      body: "投稿",
      requestId: "comment_0123456789",
    }),
    bindings,
  );
  assert.equal(posted.status, 201);
  const mine = async (w: typeof owner) =>
    (
      (await (
        await w.fetch(req("/api/issues/2/comments?page=1"), bindings)
      ).json()) as any
    ).mine;
  assert.deepEqual(await mine(owner), [99]);
  assert.deepEqual(await mine(other), []);
  const denied = await other.fetch(
    req("/api/issues/2/comments/99", edit("2026-12-01T00:00:00Z")),
    bindings,
  );
  assert.equal(denied.status, 403);
  assert.equal(((await denied.json()) as any).error, "comment_not_owned");
  assert.equal(patches(f).length, 0);

  // 古い updated_at では 409 で止め、最新の本文を返す。PATCH はしない。
  const stale = await owner.fetch(
    req("/api/issues/2/comments/99", edit("2026-11-30T00:00:00Z")),
    bindings,
  );
  assert.equal(stale.status, 409);
  const conflict = (await stale.json()) as any;
  assert.equal(conflict.error, "comment_conflict");
  assert.equal(conflict.comment.body, "元の本文");
  assert.equal(conflict.comment.updatedAt, "2026-12-01T00:00:00Z");
  assert.equal(patches(f).length, 0);

  const saved = await owner.fetch(
    req(
      "/api/issues/2/comments/99",
      edit("2026-12-01T00:00:00Z", "edit_second_0123456789"),
    ),
    bindings,
  );
  assert.equal(saved.status, 200);
  const result = (await saved.json()) as any;
  assert.equal(result.comment.body, "直した本文");
  assert.equal(result.comment.updatedAt, "2026-12-02T00:00:00Z");
  assert.equal(patches(f).length, 1);
  // 同じ requestId の再送は処理済みとして止め、2 回目の PATCH をしない。
  const replay = await owner.fetch(
    req(
      "/api/issues/2/comments/99",
      edit("2026-12-01T00:00:00Z", "edit_second_0123456789"),
    ),
    bindings,
  );
  assert.equal(replay.status, 409);
  assert.equal(patches(f).length, 1);
});

test("対象 Issue に属さないコメント id・存在しない id は 400 で、PATCH しない", async () => {
  const { f } = setup();
  for (const id of [77, 12345]) {
    const r = await f.handler(
      req(`/api/issues/2/comments/${id}`, edit("2026-12-01T00:00:00Z")),
      env,
    );
    assert.equal(r.status, 400, String(id));
    assert.equal(((await r.json()) as any).error, "comment_out_of_scope");
  }
  for (const bad of [
    { ...edit("2026-12-01T00:00:00Z"), extra: 1 },
    { ...edit("not a date") },
    { ...edit("2026-12-01T00:00:00Z"), body: " " },
  ]) {
    const r = await f.handler(req("/api/issues/2/comments/99", bad), env);
    assert.equal(r.status, 400);
  }
  assert.equal(patches(f).length, 0);
});

test("編集の結果不明は ambiguous で返し、DO の fence で後続を止め、再送しない", async () => {
  const { f, coordinator, ledger } = setup({ commentEditFailure: true });
  await ledger.put(
    "comments-by:" +
      [
        ...new Uint8Array(
          await crypto.subtle.digest(
            "SHA-256",
            new TextEncoder().encode("owner"),
          ),
        ),
      ]
        .map((n) => n.toString(16).padStart(2, "0"))
        .join(""),
    [99],
  );
  const first = await coordinator.fetch(
    req("/api/issues/2/comments/99", edit("2026-12-01T00:00:00Z")),
  );
  assert.equal(first.status, 502);
  assert.equal(((await first.json()) as any).ambiguous, true);
  const next = await coordinator.fetch(
    req(
      "/api/issues/2/comments/99",
      edit("2026-12-01T00:00:00Z", "edit_next_0123456789"),
    ),
  );
  assert.equal(next.status, 409);
  assert.equal(
    ((await next.json()) as any).error,
    "mutation_outcome_unresolved",
  );
  assert.equal(patches(f).length, 1);
});

test("匿名（public-temporary の主体）は投稿者として記録せず、編集も GitHub を呼ばずに止める", async () => {
  const { f, coordinator } = setup();
  const anonymous = { "x-verified-user-id": "public-anonymous" };
  const posted = await coordinator.fetch(
    req(
      "/api/issues/2/comments",
      { body: "匿名の投稿", requestId: "comment_anon_0123456789" },
      anonymous,
    ),
  );
  assert.equal(posted.status, 201);
  assert.deepEqual(await coordinator.ownedComments("public-anonymous"), []);
  const r = await coordinator.fetch(
    req("/api/issues/2/comments/99", edit("2026-12-01T00:00:00Z"), anonymous),
  );
  assert.equal(r.status, 401);
  assert.equal(patches(f).length, 0);
});
