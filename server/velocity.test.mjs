import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { createHandler } from "./github.mjs";
import { endedSprints, sprintVelocity } from "./velocity.mjs";
import { env, req } from "../tests/github-fixture.mjs";

// 前回のベロシティ: 終わった Sprint の milestone から、CLOSED/COMPLETED の PBI の SP を数える。
// 契約: 読めない値を 0 にしない・公開確認で挟む・GitHub へ書かない・他 Project の値を拾わない。

const FIELD = "PVTF_lADOEYcVLM4Bb8yFzhnWjbg";
const pointsField = {
  __typename: "ProjectV2Field",
  id: FIELD,
  name: "Story points",
  dataType: "NUMBER",
  isIssueField: true,
  issueField: {
    __typename: "IssueFieldNumber",
    id: "IFN_kgDOAuy0Fw",
    fullDatabaseId: 49067031,
    name: "Story points",
    dataType: "NUMBER",
    visibility: "ALL",
  },
};
const marker = (start) =>
  `<!-- idea-boost-sprint:v2 ${JSON.stringify({ schema_version: 2, timezone: "Asia/Tokyo", assignment_start_date: start })} -->`;
const milestone = (number, start, due, state = "CLOSED") => ({
  number,
  title: `Sprint ${number}`,
  description: marker(start),
  dueOn: due,
  state,
  closedAt: null,
});
const catalog = [
  milestone(7, "2026-10-07", "2026-10-14T00:00:00Z"),
  milestone(8, "2026-10-14", "2026-10-21T00:00:00Z"),
  milestone(9, "2026-10-21", "2026-10-28T00:00:00Z"),
  milestone(10, "2026-10-28", "2026-11-04T00:00:00Z", "OPEN"),
  milestone(6, "2026-09-30", "2026-10-07T00:00:00Z"),
];
const point = (value) =>
  value === null
    ? null
    : {
        __typename: "ProjectV2ItemIssueFieldValue",
        field: { id: FIELD },
        issueFieldValue: {
          __typename: "IssueFieldNumberValue",
          value,
          field: { id: "IFN_kgDOAuy0Fw" },
        },
      };
const item = (value, project = 3, login = "engineer-first") => ({
  project: { number: project, owner: { login } },
  pointsValue: point(value),
});
const issue = (number, { type = "PBI", reason = "COMPLETED", items } = {}) => ({
  number,
  title: `PBI ${number}`,
  state: "CLOSED",
  stateReason: reason,
  repository: { nameWithOwner: "engineer-first/idea-boost" },
  issueType: type ? { name: type } : null,
  projectItems: { nodes: items ?? [item(3)], pageInfo: { hasNextPage: false } },
});
const scope = { owner: "engineer-first", repo: "idea-boost", project: 3 };

test("ended sprints are the newest finished v2 windows and never guess past broken metadata", () => {
  const rows = catalog.map((m) => ({
    number: m.number,
    title: m.title,
    hasAssignmentMetadata: true,
    assignmentWindow: {
      startAt: `${m.description.match(/\d{4}-\d{2}-\d{2}/)[0]}T00:00:00+09:00`,
      endAt: new Date(Date.parse(m.dueOn) - 9 * 3600000).toISOString(),
    },
  }));
  assert.deepEqual(
    endedSprints(rows, Date.parse("2026-10-28T00:00:00Z")).map((s) => s.number),
    [9, 8, 7],
  );
  // 割当メタデータを名乗るのに読めない milestone があれば、直前を決めつけない。
  assert.equal(
    endedSprints(
      [...rows, { number: 11, hasAssignmentMetadata: true }],
      Date.parse("2026-10-28T00:00:00Z"),
    ),
    null,
  );
  assert.deepEqual(endedSprints(rows, Date.parse("2026-09-01T00:00:00Z")), []);
});

test("velocity sums completed PBIs only and reports unset or off-project SP as a count, not zero", () => {
  assert.deepEqual(
    sprintVelocity(
      [
        issue(1, { items: [item(3)] }),
        issue(2, { items: [item(0.5), item(40, 5)] }),
        issue(3, { reason: "NOT_PLANNED", items: [item(8)] }),
        issue(4, { type: "Task", items: [item(8)] }),
        issue(5, { items: [item(null)] }),
        issue(6, { items: [item(13, 3, "someone-else")] }),
      ],
      scope,
    ),
    {
      velocity: 3.5,
      pbis: 4,
      unpointed: 2,
      // SP の見本（#167）は SP が読めた完了 PBI だけ。見送り・Task・未設定・他 Project は出さない。
      examples: [
        { number: 1, title: "PBI 1", points: 3 },
        { number: 2, title: "PBI 2", points: 0.5 },
      ],
    },
  );
  // 題が読めない PBI は見本にしないが、ベロシティには足す。
  assert.deepEqual(
    sprintVelocity([{ ...issue(7, { items: [item(5)] }), title: "  " }], scope),
    { velocity: 5, pbis: 1, unpointed: 0, examples: [] },
  );
  // 想定外の値・ページ切れは数えずに例外（その Sprint は「取得できません」）。
  for (const broken of [
    issue(1, { items: [{ ...item(3), pointsValue: { __typename: "Other" } }] }),
    {
      ...issue(1),
      projectItems: { nodes: [item(3)], pageInfo: { hasNextPage: true } },
    },
    { ...issue(1), repository: { nameWithOwner: "other/repo" } },
    issue(1, { items: [item(3), item(5)] }),
  ])
    assert.throws(() => sprintVelocity([broken], scope));
});

function upstream({
  sprintIssues = {},
  isPrivate = false,
  failSprint = 0,
} = {}) {
  const calls = [];
  const fetch = async (url, options) => {
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ url, method: options.method, query: body?.query ?? null });
    if (url.includes("/access_tokens"))
      return Response.json({
        token: "SECRET",
        expires_at: "2099-01-01T00:00:00Z",
      });
    const q = body?.query ?? "";
    if (q.startsWith("query PublicScope"))
      return Response.json({
        data: {
          repository: { isPrivate },
          organization: {
            projectV2: {
              public: true,
              ...(q.includes("pointsField") ? { pointsField } : {}),
            },
          },
        },
      });
    if (q.includes("ObservationMilestones"))
      return Response.json({
        data: {
          repository: {
            nameWithOwner: "engineer-first/idea-boost",
            isPrivate,
            milestones: {
              totalCount: catalog.length,
              nodes: catalog,
              pageInfo: { hasNextPage: false, endCursor: null },
            },
          },
        },
      });
    if (q.includes("query SprintVelocity")) {
      const { number, after } = body.variables;
      if (number === failSprint)
        return Response.json({ errors: [{ message: "boom" }] });
      const all = sprintIssues[number] ?? [];
      // 2 件ずつのページで返し、cursor をたどることを確かめる。
      const start = after ? Number(after) : 0;
      const nodes = all.slice(start, start + 2);
      const next = start + 2 < all.length;
      return Response.json({
        data: {
          repository: {
            nameWithOwner: "engineer-first/idea-boost",
            isPrivate,
            milestone: {
              number,
              issues: {
                totalCount: all.length,
                nodes,
                pageInfo: {
                  hasNextPage: next,
                  endCursor: next ? String(start + 2) : null,
                },
              },
            },
          },
        },
      });
    }
    return Response.json({ message: "unexpected" }, { status: 500 });
  };
  return { fetch, calls };
}
const read = (u, config = {}) =>
  createHandler({
    crypto: webcrypto,
    fetch: u.fetch,
    now: () => Date.parse("2026-10-28T00:00:00Z"),
  })(req("/api/velocity"), {
    ...env,
    AUTH_MODE: "public-temporary",
    STORY_POINTS_READ_ENABLED: "true",
    ...config,
  });

test("velocity endpoint reads the last three ended sprints between fresh public guards and writes nothing", async () => {
  const u = upstream({
    sprintIssues: {
      9: [
        issue(1),
        issue(2, { items: [item(5)] }),
        issue(3, { items: [item(null)] }),
      ],
      8: [issue(4, { items: [item(8)] })],
    },
    failSprint: 7,
  });
  const response = await read(u);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), {
    ok: true,
    sprints: [
      {
        number: 9,
        title: "Sprint 9",
        startAt: "2026-10-20T15:00:00.000Z",
        endAt: "2026-10-27T15:00:00.000Z",
        velocity: 8,
        pbis: 3,
        unpointed: 1,
        examples: [
          { number: 1, title: "PBI 1", points: 3 },
          { number: 2, title: "PBI 2", points: 5 },
        ],
      },
      {
        number: 8,
        title: "Sprint 8",
        startAt: "2026-10-13T15:00:00.000Z",
        endAt: "2026-10-20T15:00:00.000Z",
        velocity: 8,
        pbis: 1,
        unpointed: 0,
        examples: [{ number: 4, title: "PBI 4", points: 8 }],
      },
      // 読めなかった Sprint は 0 ではなく null。
      {
        number: 7,
        title: "Sprint 7",
        startAt: "2026-10-06T15:00:00.000Z",
        endAt: "2026-10-13T15:00:00.000Z",
        velocity: null,
      },
    ],
    checkedAt: "2026-10-28T00:00:00.000Z",
  });
  const names = u.calls
    .filter((c) => c.query)
    .map((c) => c.query.match(/query (\w+)/)[1]);
  assert.equal(names[0], "PublicScope");
  assert.equal(names.at(-1), "PublicScope");
  assert.equal(names[1], "ObservationMilestones");
  assert.equal(
    u.calls.some(
      (c) =>
        (c.method !== "POST" && c.method !== undefined && c.method !== "GET") ||
        /\bmutation\b/.test(c.query ?? ""),
    ),
    false,
  );
});

test("velocity endpoint fails closed: disabled points, private scope, or bad query", async () => {
  const disabled = await read(upstream(), { STORY_POINTS_READ_ENABLED: "" });
  assert.equal(disabled.status, 503);
  assert.equal((await disabled.json()).error, "story_points_unavailable");
  const hidden = await read(upstream({ isPrivate: true }));
  assert.equal(hidden.status, 403);
  const handler = createHandler({ crypto: webcrypto, fetch: upstream().fetch });
  const query = await handler(req("/api/velocity?sprint=1"), {
    ...env,
    STORY_POINTS_READ_ENABLED: "true",
  });
  assert.equal(query.status, 400);
});

test("velocity endpoint reuses ended sprint results briefly but re-checks public scope every time", async () => {
  const u = upstream({ sprintIssues: { 9: [issue(1)] } });
  const handler = createHandler({
    crypto: webcrypto,
    fetch: u.fetch,
    now: () => Date.parse("2026-10-28T00:00:00Z"),
  });
  const config = {
    ...env,
    AUTH_MODE: "public-temporary",
    STORY_POINTS_READ_ENABLED: "true",
  };
  const count = (name) =>
    u.calls.filter((c) => c.query?.includes(`query ${name}`)).length;
  assert.equal((await handler(req("/api/velocity"), config)).status, 200);
  const reads = count("SprintVelocity");
  assert.equal((await handler(req("/api/velocity"), config)).status, 200);
  assert.equal(count("SprintVelocity"), reads);
  assert.equal(count("PublicScope"), 4);
});
