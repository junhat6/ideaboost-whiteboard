// タスクの親 PBI の付け替え（#65）。今後守る契約:
// - 書くのは GitHub の sub-issue（正本）だけ。移す前の親が前提と違えば書かずに競合を返す
// - 付け替え先は Project 3 にある開いた PBI だけ。作業 Issue 以外（PBI）は付け替えない
// - 古い親から外れて新しい親に付いていない（部分保存）・結果不明は再送せず、状態を返す
import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { createHandler, fingerprint, validateMutation } from "./github.mjs";
import { env, makeIssue, revision, req } from "../tests/github-fixture.mjs";

const REPO = "engineer-first/idea-boost";

function world({
  parentOf = 1,
  subIssue = "ok", // ok | fail | lost | detach | ignore
  inProject = [1, 2, 5, 6],
  closed = [6],
  moveDuringPreflight = null,
} = {}) {
  const issues = new Map(
    [
      makeIssue(1, "PBI"),
      makeIssue(2, "Task"),
      makeIssue(5, "PBI"),
      makeIssue(6, "PBI"),
      makeIssue(7, "Task"),
    ].map((i) => [i.number, i]),
  );
  for (const n of closed) issues.get(n).state = "CLOSED";
  let parent = parentOf,
    preflightReads = 0;
  const calls = [];
  const ref = (n) =>
    n === null
      ? null
      : {
          id: "I" + n,
          number: n,
          repository: { nameWithOwner: REPO },
          issueType: issues.get(n)?.issueType ?? null,
        };
  const fetch = async (url, opt) => {
    const body = opt.body ? JSON.parse(opt.body) : null;
    calls.push({ url, method: opt.method, body });
    if (url.includes("/access_tokens"))
      return Response.json({ token: "T", expires_at: "2099-01-01T00:00:00Z" });
    if (url.endsWith("/issues/2/sub_issues") || /\/sub_issues$/.test(url)) {
      if (subIssue === "fail")
        return Response.json({ message: "no" }, { status: 422 });
      if (subIssue === "lost") throw Error("connection lost");
      if (subIssue === "detach") parent = null;
      else if (subIssue !== "ignore")
        parent = Number(url.match(/issues\/(\d+)\/sub_issues/)[1]);
      return Response.json({}, { status: 201 });
    }
    if (opt.method === "GET" && /\/issues\/\d+$/.test(url)) {
      const n = Number(url.split("/").pop());
      return Response.json({ id: 1000 + n, node_id: "I" + n, number: n });
    }
    const q = body.query;
    const n = body.variables?.number;
    if (q.includes("query TaskParent")) {
      if (q && moveDuringPreflight !== null && ++preflightReads === 2)
        parent = moveDuringPreflight;
      return Response.json({
        data: { repository: { issue: { id: "I" + n, parent: ref(parent) } } },
      });
    }
    if (q.includes("query MutationContext")) {
      const i = issues.get(n);
      return Response.json({
        data: {
          repository: {
            isPrivate: false,
            issue: i && {
              ...i,
              parent: n === 2 ? ref(parent) : null,
              projectItems: {
                nodes: inProject.includes(n)
                  ? [
                      {
                        id: "ITEM" + n,
                        isArchived: false,
                        project: { id: "P3" },
                        fieldValueByName: { name: "作業中" },
                      },
                    ]
                  : [],
                pageInfo: { hasNextPage: false },
              },
            },
          },
          organization: {
            projectV2: {
              id: "P3",
              public: true,
              field: { id: "STATUS", options: [] },
              view: { filter: "" },
            },
          },
        },
      });
    }
    if (q.includes("query CommentScope"))
      return Response.json({
        data: {
          repository: { isPrivate: false, issue: null },
          organization: { projectV2: { id: "P3", public: true } },
        },
      });
    if (q.includes("query SavePreflight"))
      return Response.json({
        data: {
          repository: { issue: issues.get(n) },
          node: { id: "ITEM" + n, fieldValueByName: { name: "作業中" } },
        },
      });
    throw Error("unexpected " + q.slice(0, 40));
  };
  return {
    handler: createHandler({ fetch, crypto: webcrypto }),
    calls,
    writes: () => calls.filter((c) => /\/sub_issues$/.test(c.url)),
    parent: () => parent,
  };
}
const move = async (extra = {}) => ({
  parent: 5,
  expectedParent: 1,
  expectedFingerprint: await fingerprint(makeIssue(2)),
  expectedRevision: revision,
  expectedStatus: "作業中",
  requestId: "request_parent_0001",
  ...extra,
});
const send = async (w, body, n = 2) => {
  const r = await w.handler(req(`/api/issues/${n}`, body), env);
  return { status: r.status, data: await r.json() };
};

test("付け替え先と移す前の親の形を検証し、親を外すだけ・同じ親・前提なしは受け付けない", async () => {
  const base = await move();
  validateMutation(base);
  validateMutation({ ...base, expectedParent: null });
  for (const wrong of [
    { parent: null },
    { parent: 0 },
    { parent: "5" },
    { parent: 1.5 },
    { parent: 1 },
    { expectedParent: "1" },
    { expectedParent: undefined },
  ]) {
    const v = { ...base, ...wrong };
    if (wrong.expectedParent === undefined && "expectedParent" in wrong)
      delete v.expectedParent;
    assert.throws(
      () => validateMutation(v),
      /invalid_parent/,
      JSON.stringify(wrong),
    );
  }
  const onlyExpected = { ...base };
  delete onlyExpected.parent;
  onlyExpected.title = "x";
  assert.throws(() => validateMutation(onlyExpected), /invalid_parent/);
});

test("前提の親から別の PBI へ、sub-issue を replace_parent で 1 回だけ書いて読み直す", async () => {
  const w = world();
  const r = await send(w, await move());
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.issue.parentId, "I5");
  assert.equal(r.data.issue.parentNumber, 5);
  const writes = w.writes();
  assert.equal(writes.length, 1);
  assert.match(
    writes[0].url,
    /\/repos\/engineer-first\/idea-boost\/issues\/5\/sub_issues$/,
  );
  assert.deepEqual(writes[0].body, {
    sub_issue_id: 1002,
    replace_parent: true,
  });
  // 本文・タイトル・Status を便乗して書かない。
  assert.equal(w.calls.filter((c) => c.method === "PATCH").length, 0);
});

test("親なしのタスクは replace_parent を付けずに新しい親へ付ける", async () => {
  const w = world({ parentOf: null });
  const r = await send(w, await move({ expectedParent: null }));
  assert.equal(r.status, 200);
  assert.deepEqual(w.writes()[0].body, { sub_issue_id: 1002 });
});

test("移す前の親が前提と違えば（読み込み時・送る直前とも）書かずに競合を返す", async () => {
  let w = world({ parentOf: 6 });
  let r = await send(w, await move());
  assert.equal(r.status, 409);
  assert.equal(r.data.error, "conflict");
  assert.equal(w.writes().length, 0);
  w = world({ moveDuringPreflight: 6 });
  r = await send(w, await move());
  assert.equal(r.status, 409);
  assert.equal(w.writes().length, 0);
});

test("付け替え先が閉じた PBI・PBI でない・Project 外なら書かない。PBI 自身の親は変えない", async () => {
  for (const [body, n, opts, code] of [
    [{ parent: 6 }, 2, {}, "parent_closed"],
    [{ parent: 7 }, 2, {}, "parent_not_pbi"],
    [{ parent: 5 }, 2, { inProject: [1, 2] }, "parent_not_pbi"],
    [{ parent: 5, expectedParent: null }, 1, {}, "parent_work_only"],
  ]) {
    const w = world(opts);
    const r = await send(
      w,
      await move({
        ...body,
        expectedFingerprint: await fingerprint(makeIssue(n)),
      }),
      n,
    );
    assert.equal(r.status, 400, code);
    assert.equal(r.data.error, code);
    assert.equal(w.writes().length, 0, code);
  }
});

test("古い親から外れて新しい親に付かなければ、部分保存として返し再送させない", async () => {
  const w = world({ subIssue: "detach" });
  const r = await send(w, await move());
  assert.equal(r.status, 502);
  assert.equal(r.data.error, "parent_detached");
  assert.equal(r.data.partial, true);
  assert.equal(r.data.issue.parentId, null);
  assert.equal(w.writes().length, 1);
  // 同じ requestId を送り直しても GitHub へ二度目を書かない。
  await send(w, await move());
  assert.equal(w.writes().length, 1);
});

test("GitHub が断れば親は前のまま、通信が切れたら結果不明として返す", async () => {
  let w = world({ subIssue: "fail" });
  let r = await send(w, await move());
  assert.equal(r.status, 502);
  assert.equal(r.data.ambiguous, false);
  assert.equal(r.data.issue.parentNumber, 1);
  w = world({ subIssue: "lost" });
  r = await send(w, await move());
  assert.equal(r.status, 502);
  assert.equal(r.data.ambiguous, true);
  // 受け付けたのに親が変わっていない（読み直しで確かめられない）も結果不明。
  w = world({ subIssue: "ignore" });
  r = await send(w, await move());
  assert.equal(r.status, 502);
  assert.equal(r.data.error, "readback_mismatch");
  assert.equal(r.data.ambiguous, true);
});

test("書き込み停止中の Worker では sub-issue を書かない", async () => {
  const w = world();
  const r = await w.handler(req("/api/issues/2", await move()), {
    ...env,
    GITHUB_WRITES: "disabled",
  });
  assert.equal(r.status, 403);
  assert.equal(w.writes().length, 0);
});
