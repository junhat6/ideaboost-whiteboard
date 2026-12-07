import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, webcrypto } from "node:crypto";
import { createHandler, pemToPkcs8, fingerprint } from "./github.mjs";
import {
  privateKey,
  env,
  revision,
  makeIssue,
  fixture,
  req,
  originalFingerprint,
  parentFingerprint,
  patch,
} from "../tests/github-fixture.mjs";
test("PKCS1 and PKCS8 both import with WebCrypto", async () => {
  for (const type of ["pkcs1", "pkcs8"])
    await webcrypto.subtle.importKey(
      "pkcs8",
      pemToPkcs8(privateKey.export({ type, format: "pem" })),
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["sign"],
    );
});
test("auth and origin reject before external requests; health has no secrets", async () => {
  const f = fixture();
  assert.equal(
    (
      await f.handler(
        req("/api/issues/2", patch(), { "x-verified-user-id": "" }),
        env,
      )
    ).status,
    401,
  );
  assert.equal(
    (
      await f.handler(
        req("/api/issues/2", patch(), { origin: "https://evil.example" }),
        env,
      )
    ).status,
    403,
  );
  const r = await f.handler(req("/api/health"), env);
  assert.deepEqual(await r.json(), {
    configured: true,
    mode: "github",
    accessMode: "team",
  });
  assert.equal(r.headers.get("cache-control"), "no-store");
  assert.equal(f.calls.length, 0);
});
test("paginates, preserves null status and formal parent outside project; filter honest", async () => {
  const f = fixture({ paginate: true });
  const r = await f.handler(req(), env);
  assert.equal(r.status, 200);
  const b = await r.json();
  assert.equal(b.tasks[0].status, null);
  assert.equal(b.tasks[0].author.login, "creator");
  assert.equal(b.lanes[0].author.login, "creator");
  assert.equal(b.scope.statusColors[0].color, "YELLOW");
  assert.equal(b.tasks[0].lane, "I1");
  assert.equal(b.lanes[0].type, "PBI");
  assert.equal(b.lanes[0].projectItemId, null);
  assert.equal(b.scope.filterApplied, true);
  assert.equal(
    f.calls.find((c) => c.parsed?.query?.includes("BoardRows")).parsed.variables
      .filter,
    "milestone:Sprint",
  );
  assert.equal(
    f.calls.filter((c) =>
      /BoardItems|BoardBootstrap/.test(c.parsed?.query ?? ""),
    ).length,
    2,
  );
  assert.equal(JSON.stringify(b).includes("SECRET"), false);
});
test("board copies only readable comment totals for the card bubble (#72)", async () => {
  const f = fixture({ commentTotals: [0, 3] });
  const b = await (await f.handler(req(), env)).json();
  assert.equal(b.lanes[0].commentCount, 0);
  assert.equal(b.tasks[0].commentCount, 3);
  assert.ok(
    f.calls
      .filter((c) =>
        /query (ParentDetails|IssueDetails)/.test(c.parsed?.query ?? ""),
      )
      .every((c) => c.parsed.query.includes("comments { totalCount }")),
  );
  for (const bad of [-1, 1.5, "3", null]) {
    const g = fixture({ commentTotals: [bad, bad] });
    const d = await (await g.handler(req(), env)).json();
    assert.equal("commentCount" in d.tasks[0], false);
    assert.equal("commentCount" in d.lanes[0], false);
  }
  const none = await (await fixture().handler(req(), env)).json();
  assert.equal("commentCount" in none.tasks[0], false);
});
test("board copies the last comment's time, login and bot flag only (#327)", async () => {
  const at = "2026-12-01T03:00:00Z";
  const f = fixture({
    lastReplies: [
      { nodes: [] },
      {
        nodes: [
          {
            createdAt: at,
            author: { login: "asker", __typename: "User", name: "名前" },
          },
        ],
      },
    ],
  });
  const b = await (await f.handler(req(), env)).json();
  assert.equal(b.lanes[0].lastComment, null);
  assert.deepEqual(b.tasks[0].lastComment, {
    at,
    login: "asker",
    bot: false,
  });
  assert.ok(
    f.calls
      .filter((c) => /query IssueDetails/.test(c.parsed?.query ?? ""))
      .every((c) => c.parsed.query.includes("lastReply: comments(last:1)")),
  );
  const bot = await (
    await fixture({
      lastReplies: [
        { nodes: [{ createdAt: at, author: null }] },
        {
          nodes: [
            { createdAt: at, author: { login: "ci", __typename: "Bot" } },
          ],
        },
      ],
    }).handler(req(), env)
  ).json();
  assert.deepEqual(bot.lanes[0].lastComment, { at, login: null, bot: false });
  assert.equal(bot.tasks[0].lastComment.bot, true);
  // 読めない形は写さない（返事待ちでないと断定しない）。
  for (const bad of [
    { nodes: [{ createdAt: "x", author: null }] },
    { nodes: [{ createdAt: at, author: { login: 1 } }] },
    { nodes: [{}, {}] },
    null,
  ]) {
    const d = await (
      await fixture({ lastReplies: [bad, bad] }).handler(req(), env)
    ).json();
    assert.equal("lastComment" in d.tasks[0], false);
    assert.equal("lastComment" in d.lanes[0], false);
  }
});
test("board counts only open public PRs of the fixed repo in the same query (#333)", async () => {
  const pr = (
    state,
    isDraft,
    repo = "engineer-first/idea-boost",
    isPrivate = false,
  ) => ({
    state,
    isDraft,
    repository: { nameWithOwner: repo, isPrivate },
  });
  const connection = (nodes, hasNextPage = false) => ({
    nodes,
    pageInfo: { hasNextPage },
  });
  const f = fixture({
    linkedPrs: connection([
      pr("OPEN", false),
      pr("OPEN", true),
      pr("OPEN", true),
      pr("MERGED", false),
      pr("CLOSED", false),
      pr("OPEN", false, "other/repo"),
      pr("OPEN", false, "engineer-first/idea-boost", true),
    ]),
  });
  const b = await (await f.handler(req(), env)).json();
  assert.deepEqual(b.tasks[0].linkedPrs, { open: 1, draft: 2, more: false });
  const issueQueries = f.calls.filter((c) =>
    /query (ParentDetails|IssueDetails)/.test(c.parsed?.query ?? ""),
  );
  assert.ok(issueQueries.length > 0);
  assert.ok(
    issueQueries.every((c) =>
      c.parsed.query.includes(
        "closedByPullRequestsReferences(first:10,includeClosedPrs:false",
      ),
    ),
  );
  // Issue ごとの関連 PR の読み取り（LinkedPullRequests）は呼ばない。
  assert.equal(
    f.calls.some((c) => /LinkedPullRequests/.test(c.parsed?.query ?? "")),
    false,
  );
  const more = await (
    await fixture({ linkedPrs: connection([pr("OPEN", false)], true) }).handler(
      req(),
      env,
    )
  ).json();
  assert.deepEqual(more.tasks[0].linkedPrs, { open: 1, draft: 0, more: true });
  for (const bad of [
    { nodes: null, pageInfo: { hasNextPage: false } },
    connection([pr("OPEN", "yes")]),
    connection([{ state: "OPEN", isDraft: false }]),
    { nodes: [] },
  ]) {
    const d = await (
      await fixture({ linkedPrs: bad }).handler(req(), env)
    ).json();
    assert.equal("linkedPrs" in d.tasks[0], false);
  }
  const none = await (await fixture().handler(req(), env)).json();
  assert.equal("linkedPrs" in none.tasks[0], false);
});
test("board copies readable labels from the same query without extra reads (#334)", async () => {
  const connection = (nodes, hasNextPage = false) => ({
    nodes,
    pageInfo: { hasNextPage },
  });
  const f = fixture({
    labels: [
      connection([{ name: "bug", color: "D73A4A" }]),
      connection(
        [
          { name: "claimed", color: "0e8a16" },
          { name: "P2", color: "fbca04" },
        ],
        true,
      ),
    ],
  });
  const b = await (await f.handler(req(), env)).json();
  assert.deepEqual(b.lanes[0].labels, [{ name: "bug", color: "d73a4a" }]);
  assert.equal("labelsMore" in b.lanes[0], false);
  assert.deepEqual(b.tasks[0].labels, [
    { name: "claimed", color: "0e8a16" },
    { name: "P2", color: "fbca04" },
  ]);
  assert.equal(b.tasks[0].labelsMore, true);
  const issueQueries = f.calls.filter((c) =>
    /query IssueDetails/.test(c.parsed?.query ?? ""),
  );
  assert.ok(issueQueries.length > 0);
  assert.ok(
    issueQueries.every((c) => c.parsed.query.includes("labels(first:20)")),
  );
  // ラベルを読むために呼び出しを増やさない（ラベルの無いボードと同じ回数）。
  const plain = fixture();
  await plain.handler(req(), env);
  assert.equal(f.calls.length, plain.calls.length);
  assert.equal(
    f.calls.some((c) => String(c.url).includes("/labels")),
    false,
  );
  for (const bad of [
    { nodes: null, pageInfo: { hasNextPage: false } },
    { nodes: [] },
    connection([{ name: "bug", color: "red" }]),
    connection([{ name: "", color: "d73a4a" }]),
    connection([{ name: 1, color: "d73a4a" }]),
  ]) {
    const d = await (
      await fixture({ labels: [null, bad] }).handler(req(), env)
    ).json();
    assert.equal("labels" in d.tasks[0], false);
  }
  const none = await (
    await fixture({ labels: [null, connection([])] }).handler(req(), env)
  ).json();
  assert.deepEqual(none.tasks[0].labels, []);
  const unread = await (await fixture().handler(req(), env)).json();
  assert.equal("labels" in unread.tasks[0], false);
});
test("board copies only readable issue creation times for the review scope count (#82)", async () => {
  const f = fixture({
    createdAts: ["2026-10-20T01:00:00Z", "2026-10-29T03:00:00Z"],
  });
  const b = await (await f.handler(req(), env)).json();
  assert.equal(b.lanes[0].createdAt, "2026-10-20T01:00:00Z");
  assert.equal(b.tasks[0].createdAt, "2026-10-29T03:00:00Z");
  assert.ok(
    f.calls
      .filter((c) =>
        /query (ParentDetails|IssueDetails)/.test(c.parsed?.query ?? ""),
      )
      .every((c) => / createdAt /.test(c.parsed.query)),
  );
  for (const bad of ["not a date", 1700000000, null]) {
    const g = fixture({ createdAts: [bad, bad] });
    const d = await (await g.handler(req(), env)).json();
    assert.equal("createdAt" in d.tasks[0], false);
    assert.equal("createdAt" in d.lanes[0], false);
  }
});
test("rejects revision/status conflict without mutation", async () => {
  for (const change of [
    { expectedRevision: "2020-01-01T00:00:00Z" },
    { expectedStatus: "未整理" },
  ]) {
    const f = fixture();
    const r = await f.handler(req("/api/issues/2", patch(change)), env);
    assert.equal(r.status, 409);
    assert.equal(
      f.calls.some(
        (c) => c.method === "PATCH" || c.parsed?.query?.startsWith("mutation"),
      ),
      false,
    );
  }
});
test("saves changed fields only, confirms readback and deduplicates request", async () => {
  const f = fixture();
  let r = await f.handler(
    req("/api/issues/2", patch({ body: "original", assignees: [] })),
    env,
  );
  assert.equal(r.status, 200);
  assert.equal((await r.json()).issue.title, "Updated");
  assert.deepEqual(f.calls.find((c) => c.method === "PATCH").parsed, {
    title: "Updated",
  });
  r = await f.handler(
    req("/api/issues/2", patch({ body: "original", assignees: [] })),
    env,
  );
  assert.equal(r.status, 200);
  assert.equal(f.calls.filter((c) => c.method === "PATCH").length, 1);
  assert.equal(
    (await f.handler(req("/api/issues/2", patch({ title: "Different" })), env))
      .status,
    409,
  );
});
test("partial mutation explicit and actual data returned; does not rollback", async () => {
  const f = fixture({ statusFailure: true });
  const r = await f.handler(
    req("/api/issues/2", patch({ status: "作業中" })),
    env,
  );
  assert.equal(r.status, 502);
  const d = await r.json();
  assert.equal(d.partial, true);
  assert.equal(d.ambiguous, true);
  assert.equal(d.issue.title, "Updated");
  assert.equal(d.issue.status, null);
  assert.equal(f.calls.filter((c) => c.method === "PATCH").length, 1);
});
test("uncertain network write re-reads without replay even if data changed", async () => {
  const f = fixture({ networkPatch: true });
  const r = await f.handler(req("/api/issues/2", patch()), env);
  const d = await r.json();
  assert.equal(d.ambiguous, true);
  assert.equal(d.issue.title, "Updated");
  await f.handler(req("/api/issues/2", patch()), env);
  assert.equal(f.calls.filter((c) => c.method === "PATCH").length, 1);
});
test("strict inputs and scope cannot be overridden", async () => {
  for (const data of [
    patch({ state: "closed" }),
    patch({ repo: "other" }),
    patch({ status: "done" }),
    patch({ assignees: ["unknown"] }),
    patch({ title: "" }),
  ]) {
    const f = fixture();
    assert.equal(
      (await f.handler(req("/api/issues/2", data), env)).status,
      400,
    );
  }
  const f = fixture();
  assert.equal(
    (await f.handler(req("/api/board?repo=other"), env)).status,
    400,
  );
  assert.equal(
    (await f.handler(req("/api/issues/99", patch()), env)).status,
    404,
  );
});
test("same issue simultaneous request is rejected", async () => {
  const f = fixture();
  const a = f.handler(req("/api/issues/2", patch()), env);
  const b = f.handler(
    req("/api/issues/2", patch({ requestId: "request_second_012345" })),
    env,
  );
  const statuses = await Promise.all([a, b].map(async (p) => (await p).status));
  assert.deepEqual(statuses.sort(), [200, 409]);
});

test("contextual view filter is explicitly not applied", async () => {
  const f = fixture({ viewFilter: "assignee:@me" });
  const d = await (await f.handler(req(), env)).json();
  assert.equal(d.scope.filterApplied, false);
  assert.equal(
    f.calls
      .find((c) => c.parsed?.query?.includes("BoardBootstrap"))
      .parsed.query.includes("query:$filter"),
    false,
  );
});
test("parent PBI outside project status write is rejected", async () => {
  const f = fixture();
  const r = await f.handler(
    req(
      "/api/issues/1",
      patch({ expectedFingerprint: parentFingerprint, status: "作業中" }),
    ),
    env,
  );
  assert.equal(r.status, 409);
  assert.equal((await r.json()).error, "issue_not_in_project_status");
});

test("formal parent outside project allows issue fields, not project writes", async () => {
  const f = fixture();
  const r = await f.handler(
    req("/api/issues/1", patch({ expectedFingerprint: parentFingerprint })),
    env,
  );
  assert.equal(r.status, 200);
  const d = await r.json();
  assert.equal(d.issue.title, "Updated");
  assert.equal(d.issue.statusEditable, false);
});

test("PBI outside filtered view preserves real project status and membership", async () => {
  const f = fixture({ parentInProject: true });
  const d = await (await f.handler(req(), env)).json();
  assert.equal(d.lanes[0].status, "レビュー中");
  assert.equal(d.lanes[0].projectItemId, "ITEM1");
  assert.equal(d.lanes[0].statusEditable, true);
});

test("JWT expiry/skew and token least privilege payload", async () => {
  const f = fixture();
  await f.handler(req(), env);
  const c = f.calls.find((c) => c.url.includes("/access_tokens"));
  const payload = JSON.parse(
    Buffer.from(c.headers.authorization.split(".")[1], "base64url"),
  );
  assert.equal(payload.exp - payload.iat, 600);
  assert.equal(payload.iss, "123");
  assert.deepEqual(c.parsed, {
    repositories: ["idea-boost"],
    permissions: { issues: "write", organization_projects: "write" },
  });
});
test("SP capability requests only Issue Fields read and separates token cache permissions", async () => {
  const f = fixture();
  await f.handler(req(), env);
  await f.handler(req(), { ...env, STORY_POINTS_READ_ENABLED: "true" });
  const calls = f.calls.filter((c) => c.url.includes("/access_tokens"));
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].parsed, {
    repositories: ["idea-boost"],
    permissions: {
      issues: "write",
      organization_projects: "write",
      issue_fields: "read",
    },
  });
});
test("dynamic status option mutation and null clearing", async () => {
  for (const [initialStatus, status] of [
    [null, "作業中"],
    ["作業中", null],
  ]) {
    const f = fixture({ initialStatus });
    const r = await f.handler(
      req(
        "/api/issues/2",
        patch({ title: "Issue 2", status, expectedStatus: initialStatus }),
      ),
      env,
    );
    assert.equal(r.status, 200);
    assert.equal((await r.json()).issue.status, status);
    assert.equal(
      f.calls.some((c) => c.method === "PATCH"),
      false,
    );
    const m = f.calls.find((c) => c.parsed?.query?.startsWith("mutation"));
    assert.equal(m.parsed.variables.input.fieldId, "STATUS");
    assert.equal(m.parsed.variables.input.itemId, "ITEM2");
    assert.equal(
      m.parsed.variables.input.value?.singleSelectOptionId,
      status ? "WORK" : undefined,
    );
  }
});
test("same request in flight is rejected, never replayed", async () => {
  const f = fixture();
  const responses = await Promise.all([
    f.handler(req("/api/issues/2", patch()), env),
    f.handler(req("/api/issues/2", patch()), env),
  ]);
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 409]);
  assert.equal(f.calls.filter((c) => c.method === "PATCH").length, 1);
});

test("type:PBI view selects rows, expands formal children and descendants, excludes unrelated tasks", async () => {
  const filter = "repo:engineer-first/idea-boost is:issue type:PBI is:open";
  const f = fixture({ viewFilter: filter, extraTasks: true });
  const d = await (await f.handler(req(), env)).json();
  assert.deepEqual(
    d.lanes.map((i) => i.id),
    ["I1"],
  );
  assert.deepEqual(
    d.tasks.map((i) => i.id),
    ["I2", "I3"],
  );
  assert.equal(d.tasks[1].lane, "I1");
  assert.equal(d.tasks[1].status, "作業中");
  assert.equal(d.scope.filterTarget, "PBI rows");
  assert.equal(d.scope.childTasksExpanded, true);
  assert.equal(d.scope.filterApplied, true);
  assert.equal(
    f.calls.find((c) => c.parsed?.query?.includes("BoardRows")).parsed.variables
      .filter,
    filter,
  );
  assert.equal(
    f.calls
      .find((c) => c.parsed?.query?.includes("BoardBootstrap"))
      .parsed.query.includes("query:$filter"),
    false,
  );
});

test("all API reads require verified identity", async () => {
  const f = fixture();
  for (const path of ["/api/health", "/api/board", "/api/assignees"])
    assert.equal(
      (await f.handler(req(path, null, { "x-verified-user-id": "" }), env))
        .status,
      401,
    );
  assert.equal(f.calls.length, 0);
});

test("same-second external body change conflicts by content fingerprint", async () => {
  const f = fixture();
  f.issue.body = "changed within same second";
  const r = await f.handler(req("/api/issues/2", patch()), env);
  assert.equal(r.status, 409);
  assert.equal(
    f.calls.some((c) => c.method === "PATCH"),
    false,
  );
});

test("independent reads overlap, cold token is single-flight, and parent hydration is deduplicated", async () => {
  const f = fixture({ extraTasks: true });
  let releaseItems;
  const itemsGate = new Promise((resolve) => {
    releaseItems = resolve;
  });
  const started = new Set();
  const handler = createHandler({
    fetch: async (url, opt) => {
      const query = opt.body ? JSON.parse(opt.body).query || "" : "";
      if (query.includes("BoardRelations")) {
        started.add("items");
        await itemsGate;
      }
      if (query.includes("BoardRows")) started.add("rows");
      if (url.includes("/assignees")) started.add("assignees");
      if (started.has("rows") && started.has("assignees")) releaseItems();
      return f.fetch(url, opt);
    },
  });
  const response = await handler(req(), env);
  assert.equal(response.status, 200);
  assert.equal(started.size, 3);
  assert.equal(
    f.calls.filter((c) => c.url.includes("/access_tokens")).length,
    1,
  );
  const parents = f.calls.filter((c) =>
    c.parsed?.query?.includes("ParentDetails"),
  );
  assert.equal(parents.length, 1);
  assert.deepEqual(parents[0].parsed.variables.ids, ["I1"]);
  assert.match(response.headers.get("server-timing"), /relations;dur=/);
  assert.equal((await response.json()).lanes[0].body, "original");
});

test("lean Project index hydrates only selected formal descendants and never emits missing content", async () => {
  const f = fixture({ extraTasks: true });
  const handler = createHandler({
    fetch: async (url, opt) => {
      const query = opt.body ? JSON.parse(opt.body).query || "" : "";
      const response = await f.fetch(url, opt);
      if (!query.includes("BoardBootstrap") && !query.includes("BoardItems"))
        return response;
      assert.equal(query.includes("body"), false);
      assert.equal(query.includes("assignees"), false);
      assert.equal(query.includes("fieldValueByName"), false);
      const data = await response.json();
      for (const item of data.data.organization.projectV2.items.nodes) {
        delete item.content.body;
        delete item.content.title;
        delete item.content.assignees;
      }
      return Response.json(data);
    },
  });
  const r = await handler(req(), env);
  assert.equal(r.status, 200);
  const b = await r.json();
  assert.deepEqual(
    b.tasks.map((t) => t.id),
    ["I2", "I3"],
  );
  for (const i of [...b.lanes, ...b.tasks]) {
    assert.equal(i.body, "original");
    assert.ok(i.title);
    assert.match(i.fingerprint, /^[a-f0-9]{64}$/);
  }
  const details = f.calls.filter((c) =>
    c.parsed?.query?.includes("IssueDetails"),
  );
  assert.deepEqual(details[0].parsed.variables.ids, ["I1", "I2", "I3"]);
});

test("missing Issue hydration fails closed instead of returning an incomplete editable card", async () => {
  const f = fixture();
  const handler = createHandler({
    fetch: async (url, opt) => {
      if (opt.body && JSON.parse(opt.body).query?.includes("IssueDetails"))
        return Response.json({ data: { nodes: [] } });
      return f.fetch(url, opt);
    },
  });
  const r = await handler(req(), env);
  assert.equal(r.status, 502);
  assert.equal((await r.json()).error, "issue_details_unavailable");
});

test("opaque index pages stay sequential while relation batches overlap and preserve source order", async () => {
  const f = fixture();
  const parent = makeIssue(1, "PBI");
  const issues = Array.from({ length: 201 }, (_, n) =>
    makeIssue(n + 2, "Task", parent),
  );
  let active = 0,
    peak = 0;
  const handler = createHandler({
    fetch: async (url, opt) => {
      const b = opt.body ? JSON.parse(opt.body) : {};
      const q = b.query || "";
      if (/BoardBootstrap|BoardItems/.test(q)) {
        const base = await (await f.fetch(url, opt)).json();
        const start = Number(b.variables?.after || 0);
        base.data.organization.projectV2.items = {
          nodes: issues.slice(start, start + 100).map((i) => ({
            id: "ITEM" + i.number,
            isArchived: false,
            content: { id: i.id, repository: i.repository },
          })),
          pageInfo: {
            hasNextPage: start + 100 < issues.length,
            endCursor: String(start + 100),
          },
        };
        return Response.json(base);
      }
      if (q.includes("BoardRelations")) {
        active++;
        peak = Math.max(peak, active);
        await new Promise((resolve) =>
          setTimeout(resolve, b.variables.ids[0] === "I2" ? 20 : 1),
        );
        active--;
        return Response.json({
          data: { nodes: issues.filter((i) => b.variables.ids.includes(i.id)) },
        });
      }
      if (q.includes("IssueDetails"))
        return Response.json({
          data: {
            nodes: [parent, ...issues].filter((i) =>
              b.variables.ids.includes(i.id),
            ),
            statuses: b.variables.items.map((id) => ({
              id,
              fieldValueByName: { name: "未整理" },
            })),
          },
        });
      return f.fetch(url, opt);
    },
  });
  const r = await handler(req(), env);
  assert.equal(r.status, 200);
  const data = await r.json();
  assert.equal(peak, 3);
  assert.deepEqual(
    data.tasks.map((i) => i.number),
    issues.map((i) => i.number),
  );
  assert.equal(
    data.tasks.every((i) => i.lane === "I1"),
    true,
  );
  assert.equal(
    data.tasks.every((i) => i.status === "未整理"),
    true,
  );
});

test("simultaneous cold board requests share one installation token exchange", async () => {
  const f = fixture();
  const handler = f.newHandler();
  const responses = await Promise.all([
    handler(req(), env),
    handler(req(), env),
  ]);
  assert.equal(
    responses.every((r) => r.status === 200),
    true,
  );
  assert.equal(
    f.calls.filter((c) => c.url.includes("/access_tokens")).length,
    1,
  );
});

// 親 PBI の無いタスク（#238）。今後守る契約: Sprint にあり Project にも入っているのに PBI の祖先が
// 無い作業は、行の組み立てで落ちても別枠で返る（行・tasks には混ぜない）。読めないときは 0 件と断定しない。
test("type:PBI view returns Sprint tasks without a PBI ancestor separately instead of dropping them", async () => {
  const f = fixture({ viewFilter: "type:PBI is:open", extraTasks: true });
  const d = await (await f.handler(req("/api/board?milestone=1"), env)).json();
  assert.deepEqual(
    d.tasks.map((i) => i.id),
    ["I2", "I3"],
  );
  assert.equal(d.unparented.complete, true);
  assert.deepEqual(
    d.unparented.tasks.map((t) => [t.number, t.lane, t.parentId, t.status]),
    [[4, null, null, "作業中"]],
  );
  // 詳細から既存の親付け替えへ進めるよう、Project 項目と競合検出の前提を持つ。
  assert.equal(d.unparented.tasks[0].projectItemId, "ITEM4");
  assert.equal(
    d.unparented.tasks[0].fingerprint,
    await fingerprint(makeIssue(4)),
  );
  // 候補は行にも子にも出なかった Project 項目だけ（PBI の子孫は読み直さない）。
  const query = f.calls.find((c) => c.parsed?.query?.includes("Unparented"));
  assert.deepEqual(query.parsed.variables.ids, ["I4"]);

  const other = await (
    await f.handler(req("/api/board?milestone=2"), env)
  ).json();
  assert.deepEqual(other.unparented, { complete: true, tasks: [] });

  const broken = fixture({
    viewFilter: "type:PBI is:open",
    extraTasks: true,
    unparentedFailure: true,
  });
  const res = await broken.handler(req("/api/board?milestone=1"), env);
  assert.equal(res.status, 200);
  const partial = await res.json();
  assert.deepEqual(partial.unparented, { complete: false, tasks: [] });
  assert.deepEqual(
    partial.tasks.map((i) => i.id),
    ["I2", "I3"],
  );
});

test("focused PBI path matches full-scan hierarchy, full editor data and milestone semantics", async () => {
  const fast = fixture({
    viewFilter: "type:PBI",
    extraTasks: true,
    parentInProject: true,
  });
  const scan = fixture({
    viewFilter: "milestone:Sprint",
    extraTasks: true,
    parentInProject: true,
  });
  const a = await (await fast.handler(req(), env)).json();
  const b = await (await scan.handler(req(), env)).json();
  // Focused traversal additionally exposes complete direct-child counts for leaf observations.
  const core = (items) =>
    items.map(({ subIssueCount: _count, ...item }) => item);
  assert.deepEqual(core(a.lanes), core(b.lanes));
  assert.deepEqual(core(a.tasks), core(b.tasks));
  assert.equal(a.lanes[0].subIssueCount, 1);
  assert.equal(a.tasks[0].subIssueCount, 1);
  assert.deepEqual(a.scope.milestones, b.scope.milestones);
  assert.equal(
    fast.calls.some((c) =>
      /BoardRelations|ParentDetails|IssueDetails/.test(c.parsed?.query || ""),
    ),
    false,
  );
  const empty = await (
    await fast.handler(req("/api/board?milestone=2"), env)
  ).json();
  assert.deepEqual(empty.lanes, []);
  assert.deepEqual(empty.tasks, []);
});

test("focused hierarchy paginates each level, rejects unrelated/foreign/archived cards and keeps Project order", async () => {
  const f = fixture({ viewFilter: "type:PBI", extraTasks: true });
  const handler = createHandler({
    fetch: async (url, opt) => {
      const body = opt.body ? JSON.parse(opt.body) : {};
      const q = body.query || "";
      const response = await f.fetch(url, opt);
      if (!/BoardBootstrap|BoardChildren/.test(q)) return response;
      const data = await response.json();
      const c = data.data.organization.projectV2.items;
      if (q.includes("BoardBootstrap"))
        c.nodes.sort((a, b) =>
          a.content.id === "I3" ? -1 : b.content.id === "I3" ? 1 : 0,
        );
      if (q.includes("BoardChildren")) {
        if (!body.variables.after)
          return Response.json({
            data: {
              organization: {
                projectV2: {
                  items: {
                    nodes: [],
                    pageInfo: { hasNextPage: true, endCursor: "second" },
                  },
                },
              },
            },
          });
        c.nodes.push({
          id: "BAD",
          content: makeIssue(99, "Task"),
          isArchived: false,
        });
        c.nodes.push({
          id: "FOREIGN",
          content: {
            ...makeIssue(98, "Task"),
            repository: { nameWithOwner: "other/repo" },
          },
          isArchived: false,
        });
        c.nodes.push({
          id: "ARCHIVED",
          content: makeIssue(97, "Task"),
          isArchived: true,
        });
        // Missing child-summary is invalid even on an unrelated same-repo card: provide a complete upstream shape.
        for (const item of c.nodes)
          item.content.subIssuesSummary ??= { total: 0 };
      }
      return Response.json(data);
    },
  });
  const r = await handler(req(), env);
  assert.equal(r.status, 200);
  const data = await r.json();
  assert.deepEqual(
    data.tasks.map((i) => i.id),
    ["I3", "I2"],
  );
  assert.equal(
    data.tasks.every((i) => i.lane === "I1"),
    true,
  );
  assert.equal(
    f.calls.filter((c) => c.parsed?.query?.includes("BoardChildren")).length,
    4,
  );
});

test("focused full data never silently truncates assignees at the GitHub limit", async () => {
  const f = fixture({ viewFilter: "type:PBI" });
  const handler = createHandler({
    fetch: async (url, opt) => {
      const r = await f.fetch(url, opt);
      if (!opt.body || !JSON.parse(opt.body).query?.includes("BoardRowsFull"))
        return r;
      const data = await r.json();
      data.data.organization.projectV2.items.nodes[0].content.assignees.pageInfo.hasNextPage = true;
      return Response.json(data);
    },
  });
  const r = await handler(req(), env);
  assert.equal(r.status, 502);
  assert.equal((await r.json()).error, "assignees_truncated");
});

test("PBI points writes touch only canonical field, support decimal and deletion, preserve unknown original until explicit edit", async () => {
  const f = fixture({ storyPoints: 4 });
  const e = { ...env, STORY_POINTS_READ_ENABLED: "true" };
  const change = (value, old, requestId) =>
    patch({
      storyPoints: value,
      expectedStoryPoints: old,
      title: "Issue 1",
      expectedFingerprint: parentFingerprint,
      requestId,
    });
  let response = await f.handler(
    req("/api/issues/1", change(0.1, 4, "points-request-0001")),
    e,
  );
  assert.equal(response.status, 200);
  assert.equal((await response.json()).issue.storyPoints, 0.1);
  response = await f.handler(
    req("/api/issues/1", change(null, 0.1, "points-request-0002")),
    e,
  );
  assert.equal(response.status, 200);
  assert.equal((await response.json()).issue.storyPoints, null);
  const writes = f.calls.filter(
    (c) =>
      c.url.includes("issue-field-values") &&
      ["POST", "DELETE", "PUT"].includes(c.method),
  );
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[0].parsed, {
    issue_field_values: [{ field_id: 49067031, value: 0.1 }],
  });
  assert.ok(writes[1].url.endsWith("/issue-field-values/49067031"));
  assert.equal(writes[1].method, "DELETE");
});
test("points conflict, definition denial and Task input never cause writes", async () => {
  for (const [opts, number, value, expected] of [
    [{ storyPoints: 8 }, 1, 5, 3],
    [{ fieldsDenied: true }, 1, 5, null],
    [{}, 2, 5, null],
  ]) {
    const f = fixture(opts);
    const r = await f.handler(
      req(
        `/api/issues/${number}`,
        patch({
          storyPoints: value,
          expectedStoryPoints: expected,
          expectedFingerprint:
            number === 1 ? parentFingerprint : originalFingerprint,
        }),
      ),
      { ...env, STORY_POINTS_READ_ENABLED: "true" },
    );
    assert.ok(r.status >= 400);
    assert.equal(
      f.calls.filter(
        (c) => c.url.includes("issue-field-values") && c.method !== "GET",
      ).length,
      0,
    );
  }
});
test("save uses bounded single-Issue context instead of loading the entire board twice", async () => {
  const f = fixture();
  const r = await f.handler(
    req("/api/issues/2", patch({ title: "Focused save" })),
    env,
  );
  assert.equal(r.status, 200);
  assert.equal(
    f.calls.filter((c) => c.parsed?.query?.includes("MutationContext")).length,
    2,
  );
  assert.equal(
    f.calls.filter((c) =>
      /BoardItems|BoardRelations|IssueDetails|BoardBootstrap/.test(
        c.parsed?.query || "",
      ),
    ).length,
    0,
  );
  assert.equal(f.calls.filter((c) => c.url.includes("/assignees")).length, 0);
});

test("external body edit during final points read is caught by the subsequent body preflight", async () => {
  const f = fixture({ storyPoints: 3 });
  let reads = 0,
    changed = false;
  const handler = createHandler({
    crypto: webcrypto,
    fetch: async (url, options) => {
      if (
        url.includes("issue-field-values") &&
        (!options.method || options.method === "GET")
      ) {
        reads++;
        if (reads === 2) changed = true;
      }
      const response = await f.fetch(url, options);
      if (
        changed &&
        options.body &&
        JSON.parse(options.body).query?.includes("SavePreflight")
      ) {
        const data = await response.json();
        data.data.repository.issue.body =
          "External body changed during points latency";
        return Response.json(data);
      }
      return response;
    },
  });
  const response = await handler(
    req(
      "/api/issues/1",
      patch({
        storyPoints: 5,
        expectedStoryPoints: 3,
        expectedFingerprint: parentFingerprint,
      }),
    ),
    { ...env, STORY_POINTS_READ_ENABLED: "true" },
  );
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, "conflict");
  assert.equal(
    f.calls.filter(
      (c) =>
        c.method === "PATCH" ||
        (c.url.includes("issue-field-values") && c.method === "POST"),
    ).length,
    0,
  );
});

test("explicit Done closes only its Task or PBI as completed and repeats do not write again", async () => {
  for (const number of [1, 2]) {
    const f = fixture({ parentInProject: true });
    const input = patch({
      title: `Issue ${number}`,
      expectedStatus: number === 1 ? "レビュー中" : null,
      status: "完了",
      expectedFingerprint:
        number === 1 ? parentFingerprint : originalFingerprint,
    });
    const response = await f.handler(req(`/api/issues/${number}`, input), env);
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.issue.state, "CLOSED");
    assert.equal(result.issue.stateReason, "COMPLETED");
    const closes = () =>
      f.calls.filter((c) => c.method === "PATCH" && c.parsed?.state);
    assert.equal(closes().length, 1);
    assert.ok(closes()[0].url.endsWith(`/issues/${number}`));
    assert.deepEqual(closes()[0].parsed, {
      state: "closed",
      state_reason: "completed",
    });
    await f.handler(req(`/api/issues/${number}`, input), env);
    assert.equal(closes().length, 1);
  }
});
test("closed Issue stays closed on Done and on returning to Doing; existing Done body save does not close", async () => {
  for (const [status, closed] of [
    ["完了", true],
    ["作業中", true],
    [undefined, false],
  ]) {
    const f = fixture({ initialStatus: status === undefined ? "完了" : null });
    if (closed) {
      f.issue.state = "CLOSED";
      f.issue.stateReason = "NOT_PLANNED";
    }
    const response = await f.handler(
      req(
        "/api/issues/2",
        patch({
          ...(status ? { status } : {}),
          expectedState: closed ? "CLOSED" : "OPEN",
          expectedStateReason: closed ? "NOT_PLANNED" : null,
          expectedStatus: status === undefined ? "完了" : null,
        }),
      ),
      env,
    );
    assert.equal(response.status, 200);
    assert.equal(
      f.calls.filter(
        (c) => c.method === "PATCH" && Object.hasOwn(c.parsed, "state"),
      ).length,
      0,
    );
    assert.equal(
      (await response.json()).issue.state,
      closed ? "CLOSED" : "OPEN",
    );
  }
});
test("Done success plus failed or uncertain close is partial and never a successful save", async () => {
  for (const options of [
    { closeFailure: true },
    { closeUncertain: true },
    { statusFailure: true },
  ]) {
    const f = fixture(options);
    const input = patch({ title: "Issue 2", status: "完了" });
    const response = await f.handler(req("/api/issues/2", input), env);
    assert.equal(response.status, 502);
    const result = await response.json();
    assert.equal(result.ok, false);
    if (!options.statusFailure) {
      assert.equal(result.partial, true);
      assert.ok(result.completed.includes("status"));
    }
    assert.equal(
      result.ambiguous,
      !!(options.closeUncertain || options.statusFailure),
    );
    const count = f.calls.filter(
      (c) => c.method === "PATCH" && c.parsed.state,
    ).length;
    if (options.statusFailure) assert.equal(count, 0);
    await f.handler(req("/api/issues/2", input), env);
    assert.equal(
      f.calls.filter((c) => c.method === "PATCH" && c.parsed.state).length,
      count,
    );
  }
});

test("same-revision external state/reason changes reject explicit Done before writing", async () => {
  for (const [state, reason] of [
    ["CLOSED", "NOT_PLANNED"],
    ["OPEN", "REOPENED"],
  ]) {
    const f = fixture();
    f.issue.state = state;
    f.issue.stateReason = reason;
    const response = await f.handler(
      req("/api/issues/2", patch({ status: "完了" })),
      env,
    );
    assert.equal(response.status, 409);
    assert.equal(
      f.calls.filter(
        (c) => c.method === "PATCH" || c.parsed?.query?.startsWith("mutation"),
      ).length,
      0,
    );
  }
});

test("an explicit Done request can close an open existing Done Issue, but a body-only request never does", async () => {
  const f = fixture({ initialStatus: "完了" });
  const response = await f.handler(
    req(
      "/api/issues/2",
      patch({ title: "Issue 2", status: "完了", expectedStatus: "完了" }),
    ),
    env,
  );
  assert.equal(response.status, 200);
  assert.equal((await response.json()).issue.state, "CLOSED");
  assert.equal(
    f.calls.filter((c) => c.parsed?.query?.startsWith("mutation")).length,
    0,
  );
  assert.equal(
    f.calls.filter((c) => c.method === "PATCH" && c.parsed.state === "closed")
      .length,
    1,
  );
});

test("external reopen after a previously closed Done request is reported as unmet without reclosing", async () => {
  const f = fixture();
  f.issue.state = "CLOSED";
  f.issue.stateReason = "NOT_PLANNED";
  let reads = 0;
  const handler = createHandler({
    crypto: webcrypto,
    fetch: async (url, opt) => {
      if (
        opt.body &&
        JSON.parse(opt.body).query?.includes("MutationContext") &&
        ++reads === 2
      ) {
        f.issue.state = "OPEN";
        f.issue.stateReason = "REOPENED";
      }
      return f.fetch(url, opt);
    },
  });
  const response = await handler(
    req(
      "/api/issues/2",
      patch({
        title: "Issue 2",
        status: "完了",
        expectedState: "CLOSED",
        expectedStateReason: "NOT_PLANNED",
      }),
    ),
    env,
  );
  assert.equal(response.status, 502);
  const result = await response.json();
  assert.equal(result.ok, false);
  assert.equal(result.issue.state, "OPEN");
  assert.equal(
    f.calls.filter((c) => c.method === "PATCH" && c.parsed.state).length,
    0,
  );
});

test("open-work returns only open public PRs of the fixed repo without any Issue link, no bots, cached 5 minutes", async () => {
  const pr = (number, extra = {}) => ({
    number,
    title: `PR ${number}`,
    url: `https://github.com/engineer-first/idea-boost/pull/${number}`,
    isDraft: false,
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-06T00:00:00Z",
    headRefName: `feature/${number}`,
    author: { login: "dev", avatarUrl: "https://avatars.githubusercontent.com/u/1", __typename: "User" },
    repository: { nameWithOwner: "engineer-first/idea-boost", isPrivate: false },
    closingIssuesReferences: { totalCount: 0 },
    ...extra,
  });
  const f = fixture({
    openWork: {
      isPrivate: false,
      pullRequests: {
        totalCount: 5,
        nodes: [
          pr(10),
          pr(11, { closingIssuesReferences: { totalCount: 1 } }),
          pr(12, { author: { login: "renovate", __typename: "Bot" } }),
          pr(13, { repository: { nameWithOwner: "other/repo", isPrivate: false } }),
          pr(14, { isDraft: true, closingIssuesReferences: null }),
        ],
      },
    },
  });
  const r = await f.handler(req("/api/open-work"), env);
  assert.equal(r.status, 200);
  const b = await r.json();
  assert.deepEqual(
    b.prs.map((p) => p.number),
    [10],
  );
  assert.equal(b.prs[0].url, "https://github.com/engineer-first/idea-boost/pull/10");
  assert.equal(b.prs[0].branch, "feature/10");
  assert.equal(Object.hasOwn(b.prs[0], "body"), false);
  assert.equal(b.truncated, false);
  const reads = f.calls.filter((c) => /query OpenWork/.test(c.parsed?.query ?? "")).length;
  await f.handler(req("/api/open-work"), env);
  assert.equal(
    f.calls.filter((c) => /query OpenWork/.test(c.parsed?.query ?? "")).length,
    reads,
    "5 分の間は GitHub を読み直さない",
  );
  assert.equal((await f.handler(req("/api/open-work?x=1"), env)).status, 400);
});

test("open-work returns only the numbers written in the PR body, branch and commits as refs, never the text", async () => {
  const f = fixture({
    openWork: {
      isPrivate: false,
      pullRequests: {
        totalCount: 1,
        nodes: [
          {
            number: 20,
            title: "PR 20",
            isDraft: false,
            createdAt: "2026-12-01T00:00:00Z",
            updatedAt: "2026-12-06T00:00:00Z",
            headRefName: "dev/31-board",
            author: { login: "dev", __typename: "User" },
            repository: { nameWithOwner: "engineer-first/idea-boost", isPrivate: false },
            closingIssuesReferences: { totalCount: 0 },
            body: "#7 の続き。色は #334155。自分 #20。https://github.com/engineer-first/idea-boost/issues/8 も見る。a#9 は数えない",
            commits: { nodes: [{ commit: { message: "ボード (#40)" } }, { commit: { message: "秘密の文" } }] },
          },
        ],
      },
    },
  });
  const b = await (await f.handler(req("/api/open-work"), env)).json();
  assert.deepEqual(b.prs[0].refs, [
    { number: 8, from: "body" },
    { number: 7, from: "body" },
    { number: 31, from: "branch" },
    { number: 40, from: "commit" },
  ]);
  assert.doesNotMatch(JSON.stringify(b), /秘密の文|色は/);
});
