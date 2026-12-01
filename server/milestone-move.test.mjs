// 詳細画面からの Sprint（milestone）の付け替え（#186）。今後守る契約:
// - 書くのは Issue の milestone（正本の GitHub）だけ。開いたときの milestone が前提と違えば
//   （読み込み時・送る直前とも）書かずに競合を返す
// - 付け替え先はこのリポジトリの開いた milestone か「なし」だけ。closed・存在しない番号は書かない
// - 書き込み範囲は他の項目と同じ（Project 内、または PBI の子孫）。範囲外は書かない
// - 結果不明・読み直しの不一致は再送させない。同じ requestId では二度書かない
// - 候補の読み取り（GET /api/milestones）は開いた milestone だけを返す
import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { createHandler, fingerprint, validateMutation } from "./github.mjs";
import { env, makeIssue, revision, req } from "../tests/github-fixture.mjs";

const MILESTONES = {
  1: { number: 1, title: "Sprint 1", state: "OPEN", dueOn: null },
  2: { number: 2, title: "Sprint 2", state: "OPEN", dueOn: null },
  3: { number: 3, title: "Sprint 0", state: "CLOSED", dueOn: null },
};

function world({
  inProject = [1, 2],
  patchResult = "ok", // ok | lost | ignore
  changeDuringPreflight = null,
} = {}) {
  const issues = new Map(
    [makeIssue(1, "PBI"), makeIssue(2, "Task"), makeIssue(8, "Task")].map(
      (i) => [i.number, i],
    ),
  );
  const calls = [];
  const fetch = async (url, opt) => {
    const body = opt.body ? JSON.parse(opt.body) : null;
    calls.push({ url, method: opt.method, body });
    if (url.includes("/access_tokens"))
      return Response.json({ token: "T", expires_at: "2099-01-01T00:00:00Z" });
    if (opt.method === "PATCH") {
      const n = Number(url.split("/").pop());
      if (patchResult === "lost") throw Error("connection lost");
      if (patchResult === "ok") {
        const m = body.milestone;
        issues.get(n).milestone = m === null ? null : MILESTONES[m];
        issues.get(n).updatedAt = "2026-10-26T00:00:09Z";
      }
      return Response.json({});
    }
    const q = body.query;
    const n = body.variables?.number;
    if (q.includes("query MutationContext")) {
      const i = issues.get(n);
      return Response.json({
        data: {
          repository: {
            isPrivate: false,
            issue: i && {
              ...i,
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
          repository: {
            isPrivate: false,
            issue: {
              id: "I" + n,
              number: n,
              issueType: { name: "Task" },
              repository: { nameWithOwner: "engineer-first/idea-boost" },
              projectItems: { nodes: [], pageInfo: { hasNextPage: false } },
            },
          },
          organization: { projectV2: { id: "P3", public: true } },
        },
      });
    if (q.includes("query MilestoneTarget")) {
      const m = MILESTONES[n];
      return Response.json({
        data: {
          repository: {
            milestone: m ? { number: m.number, state: m.state } : null,
          },
        },
      });
    }
    if (q.includes("query SavePreflight")) {
      if (changeDuringPreflight !== undefined && changeDuringPreflight !== null)
        issues.get(n).milestone = MILESTONES[changeDuringPreflight];
      return Response.json({
        data: {
          repository: { issue: issues.get(n) },
          node: { id: "ITEM" + n, fieldValueByName: { name: "作業中" } },
        },
      });
    }
    if (q.includes("query ObservationMilestones"))
      return Response.json({
        data: {
          repository: {
            nameWithOwner: "engineer-first/idea-boost",
            isPrivate: false,
            milestones: {
              totalCount: 3,
              nodes: Object.values(MILESTONES).map((m) => ({
                ...m,
                description: null,
                closedAt: m.state === "CLOSED" ? "2026-10-01T00:00:00Z" : null,
              })),
              pageInfo: { hasNextPage: false, endCursor: null },
            },
          },
        },
      });
    if (q.includes("isPrivate") || q.includes("public"))
      return Response.json({
        data: {
          repository: { isPrivate: false },
          organization: { projectV2: { id: "P3", public: true } },
        },
      });
    throw Error("unexpected " + q.slice(0, 40));
  };
  return {
    handler: createHandler({ fetch, crypto: webcrypto }),
    calls,
    patches: () => calls.filter((c) => c.method === "PATCH"),
  };
}
const move = async (extra = {}, n = 2) => ({
  milestone: 2,
  expectedMilestone: 1,
  expectedFingerprint: await fingerprint(makeIssue(n)),
  expectedRevision: revision,
  expectedStatus: "作業中",
  requestId: "request_milestone_01",
  ...extra,
});
const send = async (w, body, n = 2) => {
  const r = await w.handler(req(`/api/issues/${n}`, body), env);
  return { status: r.status, data: await r.json() };
};

test("付け替え先と前提の形を検証し、同じ値・前提なし・前提だけは受け付けない", async () => {
  const base = await move();
  validateMutation(base);
  validateMutation({ ...base, milestone: null });
  validateMutation({ ...base, expectedMilestone: null });
  for (const wrong of [
    { milestone: 0 },
    { milestone: "2" },
    { milestone: 1.5 },
    { milestone: 1 },
    { expectedMilestone: "1" },
    { expectedMilestone: undefined },
  ]) {
    const v = { ...base, ...wrong };
    if ("expectedMilestone" in wrong && wrong.expectedMilestone === undefined)
      delete v.expectedMilestone;
    assert.throws(
      () => validateMutation(v),
      /invalid_milestone/,
      JSON.stringify(wrong),
    );
  }
  const onlyExpected = { ...base, title: "x" };
  delete onlyExpected.milestone;
  assert.throws(() => validateMutation(onlyExpected), /invalid_milestone/);
});

test("タスクと PBI の milestone を 1 回の PATCH で書き、読み直して確かめる", async () => {
  for (const n of [2, 1]) {
    const w = world();
    const r = await send(w, await move({}, n), n);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.issue.milestone.number, 2);
    const patches = w.patches();
    assert.equal(patches.length, 1);
    assert.match(patches[0].url, new RegExp(`/issues/${n}$`));
    // 本文・タイトル・担当者を便乗して書かない。
    assert.deepEqual(patches[0].body, { milestone: 2 });
  }
});

test("「なし」は milestone: null で外し、開いた milestone の確認は読まない", async () => {
  const w = world();
  const r = await send(w, await move({ milestone: null }));
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.issue.milestone, null);
  assert.deepEqual(w.patches()[0].body, { milestone: null });
  assert.equal(
    w.calls.some((c) => c.body?.query?.includes("MilestoneTarget")),
    false,
  );
});

test("開いたときの milestone が前提と違えば（読み込み時・送る直前とも）書かずに競合を返す", async () => {
  let w = world();
  let r = await send(w, await move({ expectedMilestone: 3 }));
  assert.equal(r.status, 409);
  assert.equal(r.data.error, "conflict");
  assert.equal(w.patches().length, 0);
  w = world({ changeDuringPreflight: 3 });
  r = await send(w, await move());
  assert.equal(r.status, 409);
  assert.equal(r.data.error, "conflict");
  assert.equal(w.patches().length, 0);
});

test("closed・存在しない milestone へは書かない", async () => {
  for (const [milestone, code] of [
    [3, "milestone_closed"],
    [99, "milestone_not_found"],
  ]) {
    const w = world();
    const r = await send(w, await move({ milestone }));
    assert.equal(r.status, 400, code);
    assert.equal(r.data.error, code);
    assert.equal(w.patches().length, 0, code);
  }
});

test("書き込み範囲の外（Project 外で PBI の子孫でない作業）は書かない", async () => {
  const w = world({ inProject: [1] });
  const r = await send(w, await move());
  assert.equal(r.status, 403);
  assert.equal(r.data.error, "issue_out_of_scope");
  assert.equal(w.patches().length, 0);
});

test("通信が切れた・読み直しで確かめられないときは結果不明で返し、同じ requestId で二度書かない", async () => {
  let w = world({ patchResult: "lost" });
  let r = await send(w, await move());
  assert.equal(r.status, 502);
  assert.equal(r.data.ambiguous, true);
  w = world({ patchResult: "ignore" });
  r = await send(w, await move());
  assert.equal(r.status, 502);
  assert.equal(r.data.error, "readback_mismatch");
  assert.equal(r.data.ambiguous, true);
  await send(w, await move());
  assert.equal(w.patches().length, 1);
});

test("候補の読み取りは開いた milestone だけを返し、問い合わせ文字列は受け付けない", async () => {
  const w = world();
  let r = await w.handler(req("/api/milestones"), env);
  assert.equal(r.status, 200);
  assert.deepEqual((await r.json()).milestones, [
    { number: 1, title: "Sprint 1", dueOn: null },
    { number: 2, title: "Sprint 2", dueOn: null },
  ]);
  r = await w.handler(req("/api/milestones?state=closed"), env);
  assert.equal(r.status, 400);
  assert.equal(w.patches().length, 0);
});
