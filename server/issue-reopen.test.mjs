import test from "node:test";
import assert from "node:assert/strict";
import {
  fixture,
  env,
  req,
  patch,
  parentFingerprint,
} from "../tests/github-fixture.mjs";

// 契約（#253）: 閉じた Issue を「Issueを再開」で開き直す。Issue の state だけを open にし、
// Project Status・本文・題は変えない。前提（Closed と理由）が違えば書かずに競合を返し、
// 既知失敗と結果不明を区別して、どちらも自動では再送しない。
const reopenPatch = (extra = {}) => {
  const input = patch({
    reopen: true,
    expectedState: "CLOSED",
    expectedStateReason: "COMPLETED",
  });
  delete input.title;
  return { ...input, ...extra };
};
const writes = (f) =>
  f.calls.filter(
    (c) => c.method === "PATCH" || c.parsed?.query?.startsWith("mutation"),
  );
const closed = (f, reason = "COMPLETED", number = 2) =>
  Object.assign(number === 1 ? f.issue.parent : f.issue, {
    state: "CLOSED",
    stateReason: reason,
  });

test("再開はTask/PBIのIssue状態だけをopenにし、Project Statusを維持する", async () => {
  for (const reason of ["COMPLETED", "NOT_PLANNED", "DUPLICATE"]) {
    for (const number of [1, 2]) {
      const f = fixture({ parentInProject: true, initialStatus: "完了" });
      closed(f, reason, number);
      const input = reopenPatch({
        expectedStateReason: reason,
        expectedStatus: number === 1 ? "レビュー中" : "完了",
        ...(number === 1 ? { expectedFingerprint: parentFingerprint } : {}),
      });
      const response = await f.handler(
        req(`/api/issues/${number}`, input),
        env,
      );
      assert.equal(response.status, 200);
      const { issue } = await response.json();
      assert.equal(issue.state, "OPEN");
      assert.equal(issue.status, input.expectedStatus);
      assert.deepEqual(
        writes(f).map((c) => c.parsed),
        [{ state: "open" }],
      );
      // 同じ requestId の再送は前回の結果を返し、二重に書かない。
      await f.handler(req(`/api/issues/${number}`, input), env);
      assert.equal(writes(f).length, 1);
    }
  }
});

test("再開はtrueと閉じた前提だけを受け付け、ほかの変更と同時に送れない", async () => {
  for (const extra of [
    { reopen: false },
    { reopen: "true" },
    { reopen: null },
    { expectedState: "OPEN" },
    { expectedState: undefined },
    { expectedStateReason: undefined },
    { expectedStateReason: "REOPENED" },
    { expectedStateReason: "UNKNOWN" },
    { close: true },
    { status: "作業中" },
    { status: "完了" },
    { title: "題を変える" },
    { body: "本文" },
    { assignees: [] },
    { milestone: 2, expectedMilestone: 1 },
  ]) {
    const f = fixture();
    closed(f);
    const response = await f.handler(
      req("/api/issues/2", reopenPatch(extra)),
      env,
    );
    assert.equal(response.status, 400, JSON.stringify(extra));
    assert.equal(writes(f).length, 0);
  }
});

test("再開の前提（state/理由/revision/Status/fingerprint）が違えば書込前に拒否する", async () => {
  for (const [change, setup] of [
    [{}, () => {}], // 既に Open（画面は Closed を見ていた）
    [{ expectedStateReason: "NOT_PLANNED" }, closed],
    [{ expectedRevision: "2026-10-25T00:00:00Z" }, closed],
    [{ expectedStatus: "完了" }, closed],
    [{ expectedFingerprint: "0".repeat(64) }, closed],
  ]) {
    const f = fixture();
    setup(f);
    assert.equal(
      (await f.handler(req("/api/issues/2", reopenPatch(change)), env)).status,
      409,
      JSON.stringify(change),
    );
    assert.equal(writes(f).length, 0);
  }
});

test("再開の既知失敗と結果不明を区別し、どちらも自動再送しない", async () => {
  for (const uncertain of [false, true]) {
    const f = fixture(
      uncertain ? { reopenUncertain: true } : { reopenFailure: true },
    );
    closed(f);
    const input = reopenPatch();
    const response = await f.handler(req("/api/issues/2", input), env);
    assert.equal(response.status, 502);
    const result = await response.json();
    assert.equal(result.ambiguous, uncertain);
    assert.equal(result.issue.state, uncertain ? "OPEN" : "CLOSED");
    await f.handler(req("/api/issues/2", input), env);
    assert.equal(writes(f).length, 1);
  }
});

test("再開もOrigin/対象scopeの認可を省略しない", async () => {
  const f = fixture();
  closed(f);
  assert.equal(
    (
      await f.handler(
        req("/api/issues/2", reopenPatch(), {
          origin: "https://other.example",
        }),
        env,
      )
    ).status,
    403,
  );
  assert.equal(f.calls.length, 0);
  assert.equal(
    (await f.handler(req("/api/issues/99", reopenPatch()), env)).status,
    404,
  );
  assert.equal(writes(f).length, 0);
});
