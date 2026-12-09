import {
  readScrum,
  scrumBoard,
  scrumBurndown,
  scrumCurrentSprint,
  scrumSource,
  scrumVelocity,
  scrumScope,
  scrumMilestones,
  scrumAssignees,
  scrumStoryPoints,
} from "./scrum-source.mjs";
import { scrumCreate, scrumMoveLane, scrumMutation } from "./scrum-writes.mjs";
import {
  HOURS_META,
  HOURS_VALUE,
  hoursContract,
  hoursVisibility,
  publicHours,
  projectHours,
  validHours,
} from "./estimate-hours.mjs";
import {
  POINT_META,
  POINT_VALUE,
  publicProjectPoints,
  projectPoint,
} from "./project-points.mjs";
import {
  readPublicPbiStoryPoints,
  storyPointsNextPage,
} from "./story-points.mjs";
import { normalizeLinkedPrs } from "./linked-prs.mjs";
import {
  createCommentEdit,
  createCommentReaction,
  createComments,
  validateComment,
  validateCommentEdit,
  validateCommentReaction,
} from "./comments.mjs";
import {
  buildNoteIssueBody,
  validateNoteIssue,
  validatePbiTask,
  validatePbiCreate,
} from "./note-issue.mjs";
import {
  currentSprintAssignmentWindow,
  currentSprintSelection,
  sprintAssignmentWindow,
  sprintGoal,
  validCatalogMilestone,
} from "./sprint-boundary.mjs";
import { endedSprints, sprintVelocity } from "./velocity.mjs";
import {
  LaneOrderError,
  laneMoveApplied,
  planLaneMove,
  validateLaneMove,
} from "./lane-order.mjs";
const OWNER = "engineer-first",
  REPO = "idea-boost",
  PROJECT = 3;
const STATUSES = [
  "未整理",
  "壁打ち中",
  "着手可能",
  "作業中",
  "レビュー中",
  "完了",
  "見送り",
];
const BASE = "https://api.github.com";
// デイリーの変化の強調（#81）だけが使う。前の学校日の最終観測より後にコメントが付いたかを
// 最終コメントの作成時刻で判定する。通常の board と 45 秒更新には足さない。
const LAST_COMMENT = ` lastComment: comments(last:1) { nodes { createdAt } }`;
// 付箋の「返事待ち」の印（#327）。ボードの読み取り（/api/board と 45 秒更新）だけが最終コメントの
// 時刻と作者の login・種別を読む。観測（バーンダウン・alarm）の query は変えない（#81 の契約）。
const LAST_REPLY = ` lastReply: comments(last:1) { nodes { createdAt author { login __typename } } }`;
// 付箋の「オープンな PR あり」の印（#333）。ボードの同じクエリに項目を足すだけで、Issue ごとの
// /api/issues/N/pull-requests は呼ばない。includeClosedPrs:false でマージ済み・閉じた PR は返させない。
const LINKED_PRS = `linkedPrs: closedByPullRequestsReferences(first:10,includeClosedPrs:false,excludeUserLinked:false) { nodes { state isDraft repository { nameWithOwner isPrivate } } pageInfo { hasNextPage } }`;
// Issue のラベル（#334）。詳細に読み取り専用で並べ、ボードの検索でも名前に当てる。同じクエリに項目を
// 足すだけで、Issue ごとのラベルの読み取り（REST /labels）は呼ばない。付け外しはしない。
// 返事待ち（#327）と同じくボードの読み取りだけで、観測（バーンダウン・alarm）の query には足さない。
const LABELS = `labels(first:20) { nodes { name color } pageInfo { hasNextPage } }`;
const CORE = `id number url title body createdAt updatedAt state stateReason author { login avatarUrl url __typename ... on User { name } } repository { nameWithOwner } issueType { name } milestone { number title state dueOn } assignees(first:10) { nodes { login name avatarUrl } pageInfo { hasNextPage } } comments { totalCount } ${LINKED_PRS}`;
const ISSUE = `id repository { nameWithOwner } issueType { name } milestone { number title state dueOn } parent { id repository { nameWithOwner } }`;
const VISIBILITY = `query PublicScope { repository(owner:"${OWNER}",name:"${REPO}") { isPrivate } organization(login:"${OWNER}") { projectV2(number:${PROJECT}) { public } } }`;
// Project-wide shared manual order, not a view sort or a legacy priority field.
const PROJECT_ORDER = "orderBy:{field:POSITION,direction:ASC}";
const INDEX = `nodes { id isArchived content { ... on Issue { id state issueType { name } repository { nameWithOwner } milestone { number title state dueOn } } } } pageInfo { hasNextPage endCursor }`;
const META_FIELDS = `id public url field(name:"Status") { ... on ProjectV2SingleSelectField { id name options { id name color } } } view(number:16) { filter }`;
const BOOTSTRAP = `query BoardBootstrap { repository(owner:"${OWNER}",name:"${REPO}") { isPrivate } organization(login:"${OWNER}") { projectV2(number:${PROJECT}) { ${META_FIELDS} items(first:100,${PROJECT_ORDER}) { ${INDEX} } } } }`;
// Closed PBIs leave view 16 (`is:open`). Sprint reviews still need recently
// completed rows, so an explicit opt-in adds only a bounded recent window.
export const RECENT_CLOSED_DAYS = 10;
const OPEN_QUALIFIER = /(^|\s)is:open(?=\s|$)/gi;
export function recentClosedFilter(filter, at) {
  if (typeof filter !== "string" || !filter.match(OPEN_QUALIFIER)) return null;
  const since = new Date(at - RECENT_CLOSED_DAYS * 86400000)
    .toISOString()
    .slice(0, 10);
  return filter.replace(OPEN_QUALIFIER, `$1is:closed closed:>=${since}`);
}
// Burndown observations keep PBIs closed during a running sprint. Otherwise a
// finished PBI takes its completed work out of the sprint the day it closes.
// The UTC date of the earliest running sprint start (JST 00:00) covers that
// whole JST day; earlier closes belong to the previous sprint.
export function activeSprintClosedFilter(filter, milestones, at) {
  if (typeof filter !== "string" || !filter.match(OPEN_QUALIFIER)) return null;
  const starts = (milestones ?? [])
    .map((m) => m.assignmentWindow)
    .filter((w) => w && Date.parse(w.startAt) <= at && at < Date.parse(w.endAt))
    .map((w) => Date.parse(w.startAt));
  if (!starts.length) return null;
  const since = new Date(Math.min(...starts)).toISOString().slice(0, 10);
  return filter.replace(OPEN_QUALIFIER, `$1is:closed closed:>=${since}`);
}
// 親 PBI の無いタスク（#238）を見分けるための祖先の鎖。assertWorkScope と同じ 8 段まで読み、
// 9 段目に親が残っていれば「分からない」とする（PBI が無いと断定しない）。
const ANCESTRY = (() => {
  let fields = "parent { id }";
  for (let n = 0; n < 8; n++)
    fields = `parent { id issueType { name } repository { nameWithOwner } ${fields} }`;
  return fields;
})();
// 一覧の候補（表示中の Sprint の Project 項目のうち、行にも子にも出なかったもの）の上限。
// 越えたら読みきらずに「分からない」と返す（45 秒更新ごとの読み取りを抑える）。
export const UNPARENTED_LIMIT = 200;
const ITEMS = `query BoardItems($after:String) { organization(login:"${OWNER}") { projectV2(number:${PROJECT}) { items(first:100,after:$after,${PROJECT_ORDER}) { ${INDEX} } } } }`;
// Reject incomplete/obviously inconsistent scans instead of silently inventing an
// order. GitHub does not promise a snapshot across cursor requests: this detects
// duplicates and cursor cycles, not every possible concurrent Project edit.
function projectPages() {
  const cursors = new Set(),
    identities = new Set();
  return (connection) => {
    if (
      !Array.isArray(connection?.nodes) ||
      typeof connection.pageInfo?.hasNextPage !== "boolean"
    )
      throw new ApiError(502, "project_order_unavailable");
    for (const item of connection.nodes) {
      const id = item?.id || item?.content?.id;
      if (id && identities.has(id))
        throw new ApiError(502, "project_order_unavailable");
      if (id) identities.add(id);
    }
    if (connection.pageInfo.hasNextPage) {
      const cursor = connection.pageInfo.endCursor;
      if (typeof cursor !== "string" || !cursor || cursors.has(cursor))
        throw new ApiError(502, "project_order_unavailable");
      cursors.add(cursor);
    }
  };
}

class ApiError extends Error {
  constructor(status, code, extra = {}) {
    super(code);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}
function reply(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      vary: "Origin, x-verified-user-id",
    },
  });
}
const bytes = (s) => new TextEncoder().encode(s);
export async function fingerprint(issue) {
  const users = (
    Array.isArray(issue.assignees) ? issue.assignees : issue.assignees.nodes
  )
    .map((a) => a.login.toLowerCase())
    .sort();
  const value = JSON.stringify([issue.title, issue.body, users]);
  return [
    ...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes(value))),
  ]
    .map((n) => n.toString(16).padStart(2, "0"))
    .join("");
}
const b64 = (b) =>
  btoa(String.fromCharCode(...b))
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
function der(tag, body) {
  let n = body.length,
    a = [];
  do {
    a.unshift(n & 255);
    n >>>= 8;
  } while (n);
  return Uint8Array.from([
    tag,
    ...(body.length < 128 ? [body.length] : [128 | a.length, ...a]),
    ...body,
  ]);
}
export function pemToPkcs8(pem) {
  const match = pem
    .replace(/\\n/g, "\n")
    .trim()
    .match(
      /^-----BEGIN (RSA PRIVATE KEY|PRIVATE KEY)-----\s+([A-Za-z0-9+/=\s]+)-----END \1-----$/,
    );
  if (!match) throw new ApiError(503, "invalid_private_key");
  let data = Uint8Array.from(atob(match[2].replace(/\s/g, "")), (c) =>
    c.charCodeAt(0),
  );
  if (match[1] === "RSA PRIVATE KEY")
    data = der(48, [
      2,
      1,
      0,
      48,
      13,
      6,
      9,
      42,
      134,
      72,
      134,
      247,
      13,
      1,
      1,
      1,
      5,
      0,
      ...der(4, data),
    ]);
  return data;
}
// GitHub App JWT. Installation tokens are always narrowed per caller
// (repositories + permissions); this only proves the App identity.
export async function appJwt(
  env,
  { crypto: crypt = globalThis.crypto, now = () => Date.now() } = {},
) {
  const t = Math.floor(now() / 1000),
    head = b64(bytes(JSON.stringify({ alg: "RS256", typ: "JWT" }))),
    body = b64(
      bytes(
        JSON.stringify({
          iat: t - 60,
          exp: t + 540,
          iss: String(env.GITHUB_APP_ID),
        }),
      ),
    );
  let privateKey;
  try {
    privateKey = await crypt.subtle.importKey(
      "pkcs8",
      pemToPkcs8(env.GITHUB_APP_PRIVATE_KEY),
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["sign"],
    );
  } catch {
    throw new ApiError(503, "invalid_private_key");
  }
  const sig = await crypt.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    privateKey,
    bytes(head + "." + body),
  );
  return `${head}.${body}.${b64(new Uint8Array(sig))}`;
}
export function validateMutation(v) {
  if (
    !v ||
    typeof v !== "object" ||
    Array.isArray(v) ||
    Object.keys(v).some(
      (k) =>
        ![
          "title",
          "body",
          "author",
          "assignees",
          "status",
          "close",
          "closeReason",
          "reopen",
          "storyPoints",
          "expectedStoryPoints",
          "estimateHours",
          "expectedEstimateHours",
          "expectedRevision",
          "expectedStatus",
          "expectedState",
          "expectedStateReason",
          "expectedFingerprint",
          "parent",
          "expectedParent",
          "milestone",
          "expectedMilestone",
          "requestId",
        ].includes(k),
    )
  )
    throw new ApiError(400, "invalid_fields");
  if (
    (v.status === "完了" || v.close === true) &&
    (!["OPEN", "CLOSED"].includes(v.expectedState) ||
      ![null, "COMPLETED", "NOT_PLANNED", "REOPENED", "DUPLICATE"].includes(
        v.expectedStateReason,
      ))
  )
    throw new ApiError(400, "invalid_precondition");
  if ("close" in v && v.close !== true)
    throw new ApiError(400, "invalid_close");
  // 再開（#253）。閉じた Issue を開くだけで、ほかの変更とは同時に送らない（Close・完了とは意図が逆になり、
  // 本文などと一緒だと片方だけ済む部分保存の余地が生まれるため）。
  // 前提は画面で見ていた Closed とその理由。Open に戻した後の Project Status は推測で変えない。
  if (
    "reopen" in v &&
    (v.reopen !== true ||
      [
        "title",
        "body",
        "assignees",
        "status",
        "close",
        "closeReason",
        "storyPoints",
        "estimateHours",
        "parent",
        "milestone",
      ].some((k) => k in v) ||
      v.expectedState !== "CLOSED" ||
      ![null, "COMPLETED", "NOT_PLANNED", "DUPLICATE"].includes(
        v.expectedStateReason,
      ))
  )
    throw new ApiError(400, "invalid_reopen");
  if (
    "closeReason" in v &&
    (v.close !== true ||
      !["completed", "not_planned", "duplicate"].includes(v.closeReason) ||
      (v.status === "完了" && v.closeReason !== "completed"))
  )
    throw new ApiError(400, "invalid_close_reason");
  if (
    typeof v.expectedFingerprint !== "string" ||
    !/^[a-f0-9]{64}$/.test(v.expectedFingerprint)
  )
    throw new ApiError(400, "invalid_precondition");
  if (
    typeof v.expectedRevision !== "string" ||
    v.expectedRevision.length > 64 ||
    !Number.isFinite(Date.parse(v.expectedRevision)) ||
    !Object.hasOwn(v, "expectedStatus") ||
    (v.expectedStatus !== null &&
      (typeof v.expectedStatus !== "string" ||
        v.expectedStatus.length > 100)) ||
    typeof v.requestId !== "string" ||
    !/^[A-Za-z0-9_-]{16,100}$/.test(v.requestId)
  )
    throw new ApiError(400, "invalid_precondition");
  if (
    "title" in v &&
    (typeof v.title !== "string" || !v.title.trim() || v.title.length > 256)
  )
    throw new ApiError(400, "invalid_title");
  if (
    "body" in v &&
    (typeof v.body !== "string" || bytes(v.body).length > 60000)
  )
    throw new ApiError(400, "invalid_body");
  if (
    "assignees" in v &&
    (!Array.isArray(v.assignees) ||
      v.assignees.length > 10 ||
      v.assignees.some(
        (a) =>
          typeof a !== "string" ||
          !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(a),
      ) ||
      new Set(v.assignees.map((a) => a.toLowerCase())).size !==
        v.assignees.length)
  )
    throw new ApiError(400, "invalid_assignees");
  if ("status" in v && v.status !== null && !STATUSES.includes(v.status))
    throw new ApiError(400, "invalid_status");
  if (
    "storyPoints" in v &&
    (![null, 0.1, 1, 2, 3, 5, 8, 13].includes(v.storyPoints) ||
      !Object.hasOwn(v, "expectedStoryPoints") ||
      (v.expectedStoryPoints !== null &&
        (typeof v.expectedStoryPoints !== "number" ||
          !Number.isFinite(v.expectedStoryPoints))))
  )
    throw new ApiError(400, "invalid_story_points");
  if (
    "estimateHours" in v &&
    (!validHours(v.estimateHours) ||
      !Object.hasOwn(v, "expectedEstimateHours") ||
      !validHours(v.expectedEstimateHours))
  )
    throw new ApiError(400, "invalid_estimate_hours");
  if ("expectedEstimateHours" in v && !("estimateHours" in v))
    throw new ApiError(400, "invalid_estimate_hours");
  if ("expectedStoryPoints" in v && !("storyPoints" in v))
    throw new ApiError(400, "invalid_story_points");
  // 親 PBI の付け替え（#65）。外すことは扱わない（付け替え先は必ず番号）。移す前の親を前提として送る。
  const issueNumber = (n) =>
    Number.isSafeInteger(n) && n >= 1 && n <= 999999999;
  if (
    "parent" in v &&
    (!issueNumber(v.parent) ||
      !Object.hasOwn(v, "expectedParent") ||
      (v.expectedParent !== null && !issueNumber(v.expectedParent)) ||
      v.parent === v.expectedParent)
  )
    throw new ApiError(400, "invalid_parent");
  if ("expectedParent" in v && !("parent" in v))
    throw new ApiError(400, "invalid_parent");
  // Sprint（milestone）の付け替え（#186）。「なし」は null。開いたときの milestone を前提として送る。
  if (
    "milestone" in v &&
    ((v.milestone !== null && !issueNumber(v.milestone)) ||
      !Object.hasOwn(v, "expectedMilestone") ||
      (v.expectedMilestone !== null && !issueNumber(v.expectedMilestone)) ||
      v.milestone === v.expectedMilestone)
  )
    throw new ApiError(400, "invalid_milestone");
  if ("expectedMilestone" in v && !("milestone" in v))
    throw new ApiError(400, "invalid_milestone");
  if (
    ![
      "title",
      "body",
      "assignees",
      "status",
      "close",
      "reopen",
      "storyPoints",
      "estimateHours",
      "parent",
      "milestone",
    ].some((k) => k in v)
  )
    throw new ApiError(400, "no_changes");
}
/**
 * dev など、実チームの Issue へ書いてはいけない Worker では GITHUB_WRITES を置く。
 * 未設定（本番）だけが従来どおり書ける。値が "enabled" 以外なら、綴り違いも含めて止める（fail closed）。
 */
export function githubWritesDisabled(env = {}) {
  return env.GITHUB_WRITES !== undefined && env.GITHUB_WRITES !== "enabled";
}
/**
 * GitHub へ送る要求が確実に読み取りかを判定する。書き込み停止中は、これが false のものを全て止める。
 * GraphQL は文書を構文解析せず、疑わしいものは書き込みとみなす（誤って止めてよい、fail closed）:
 * query が文字列でない・`query` で始まらない・mutation / subscription という語がどこかにある
 * （大文字小文字・コメント・文字列の中を問わない）・query と variables 以外の項目（operationName など）がある。
 * 例: `query A { … } mutation B { … }` に operationName "B" を付けると B が実行されるため、止める。
 */
export function isGithubRead(method, path, body) {
  if (method === "GET") return true;
  if (path !== "/graphql" || method !== "POST") return false;
  if (!body || typeof body !== "object" || Array.isArray(body)) return false;
  if (Object.keys(body).some((k) => k !== "query" && k !== "variables"))
    return false;
  const { query } = body;
  return (
    typeof query === "string" &&
    /^\s*query\b/.test(query) &&
    !/\b(?:mutation|subscription)\b/i.test(query)
  );
}
function assertGithubWritable(env) {
  // GitHub を呼ぶ前に止めるので、書き込みは 1 件も起きず、結果不明（uncertain）にもならない。
  if (githubWritesDisabled(env))
    throw new ApiError(403, "github_writes_disabled");
}
export function createHandler({
  fetch: fetcher = globalThis.fetch,
  crypto: crypt = globalThis.crypto,
  now = () => Date.now(),
} = {}) {
  const tokenFlights = new Map();
  const velocityCache = new Map();
  const tokens = new Map(),
    locks = new Set(),
    requests = new Map();
  async function token(env) {
    const key =
      env.GITHUB_APP_ID +
      ":" +
      env.GITHUB_INSTALLATION_ID +
      ":" +
      env.GITHUB_APP_PRIVATE_KEY +
      ":" +
      (env.STORY_POINTS_READ_ENABLED === "true" || hoursContract(env)
        ? "issue-fields-read"
        : "base");
    const old = tokens.get(key);
    if (old && old.until > now() + 60000) return old.value;
    if (tokenFlights.has(key)) return tokenFlights.get(key);
    const flight = issueToken(env, key);
    tokenFlights.set(key, flight);
    try {
      return await flight;
    } finally {
      if (tokenFlights.get(key) === flight) tokenFlights.delete(key);
    }
  }
  async function issueToken(env, key) {
    const jwt = await appJwt(env, { crypto: crypt, now });
    const r = await fetcher(
      `${BASE}/app/installations/${env.GITHUB_INSTALLATION_ID}/access_tokens`,
      {
        method: "POST",
        headers: headers(jwt),
        body: JSON.stringify({
          repositories: [REPO],
          permissions: {
            issues: "write",
            organization_projects: "write",
            ...(env.STORY_POINTS_READ_ENABLED === "true" || hoursContract(env)
              ? { issue_fields: "read" }
              : {}),
          },
        }),
        signal: AbortSignal.timeout(15000),
      },
    );
    if (!r.ok) throw new ApiError(502, "github_auth_failed");
    const data = await r.json();
    if (!data.token || !Number.isFinite(Date.parse(data.expires_at)))
      throw new ApiError(502, "github_auth_failed");
    tokens.clear();
    tokens.set(key, { value: data.token, until: Date.parse(data.expires_at) });
    return data.token;
  }
  function headers(t) {
    return {
      authorization: `Bearer ${t}`,
      accept: "application/vnd.github+json",
      "content-type": "application/json",
      "x-github-api-version": "2026-03-10",
      "user-agent": "idea-boost-private-board",
    };
  }
  async function api(
    env,
    path,
    { method = "GET", body, withHeaders = false } = {},
  ) {
    // 送り先でも書き込みを止める（ADR 017）。経路の判定を通らない将来の呼び出し（/mcp など）も
    // ここを必ず通る。installation token の取得（access_tokens）は fetcher を直接使うのでここを通らない。
    if (!isGithubRead(method, path, body)) assertGithubWritable(env);
    const t = await token(env);
    let r;
    try {
      r = await fetcher(BASE + path, {
        method,
        headers: headers(t),
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(20000),
      });
    } catch {
      throw new ApiError(502, "github_network_error", {
        uncertain: method !== "GET",
      });
    }
    let data;
    try {
      data = r.status === 204 ? null : await r.json();
    } catch {
      throw new ApiError(502, "github_invalid_response", {
        uncertain: method !== "GET",
      });
    }
    if (!r.ok)
      throw new ApiError(502, "github_request_failed", {
        upstreamStatus: r.status,
        uncertain: method !== "GET" && r.status >= 500,
      });
    return withHeaders ? { data, link: r.headers.get("link") } : data;
  }
  async function gql(env, query, variables = {}) {
    const r = await api(env, "/graphql", {
      method: "POST",
      body: { query, variables },
    });
    if (r.errors?.length)
      throw new ApiError(502, "github_graphql_error", {
        uncertain: query.startsWith("mutation"),
      });
    return r.data;
  }
  async function optionalPointsQuery(env, base, enhanced, variables = {}) {
    if (env.STORY_POINTS_READ_ENABLED !== "true" && !hoursContract(env))
      return gql(env, base, variables);
    try {
      return await gql(env, enhanced, variables);
    } catch (error) {
      if (error.code !== "github_graphql_error") throw error;
      // Optional field/schema permission failure must not prevent the board read.
      // The base query cannot return a point value; absent evidence fails closed.
      return gql(env, base, variables);
    }
  }
  async function observationMilestones(env, { assignmentState = false } = {}) {
    const milestones = new Map(),
      cursors = new Set();
    let after = null,
      total = null;
    for (let page = 0; page < 100; page++) {
      const repository = (
        await gql(
          env,
          `query ObservationMilestones($after:String) { repository(owner:"${OWNER}",name:"${REPO}") { nameWithOwner isPrivate milestones(first:100,after:$after,states:[OPEN,CLOSED]) { totalCount nodes { number title description dueOn state closedAt } pageInfo { hasNextPage endCursor } } } }`,
          { after },
        )
      )?.repository;
      if (
        env.AUTH_MODE === "public-temporary" &&
        repository?.isPrivate === true
      )
        throw new ApiError(403, "scope_not_public");
      const connection = repository?.milestones;
      if (
        repository?.nameWithOwner !== `${OWNER}/${REPO}` ||
        typeof repository?.isPrivate !== "boolean" ||
        !Array.isArray(connection?.nodes) ||
        !Number.isSafeInteger(connection.totalCount) ||
        connection.totalCount < 0 ||
        connection.totalCount > 100 ||
        (total !== null && total !== connection.totalCount) ||
        typeof connection.pageInfo?.hasNextPage !== "boolean" ||
        !(
          connection.pageInfo.endCursor === null ||
          typeof connection.pageInfo.endCursor === "string"
        )
      )
        throw new ApiError(503, "observation_incomplete");
      total = connection.totalCount;
      for (const milestone of connection.nodes) {
        if (
          !validCatalogMilestone(milestone) ||
          milestones.has(milestone.number)
        )
          throw new ApiError(503, "observation_incomplete");
        const assignmentWindow = assignmentState
          ? currentSprintAssignmentWindow(milestone)
          : sprintAssignmentWindow(milestone);
        milestones.set(milestone.number, {
          number: milestone.number,
          title: milestone.title,
          dueOn: milestone.dueOn,
          ...(assignmentWindow ? { assignmentWindow } : {}),
          ...(assignmentState
            ? {
                state: milestone.state,
                hasAssignmentMetadata:
                  milestone.description?.includes("idea-boost-sprint:") ??
                  false,
                goal: sprintGoal(milestone.description),
              }
            : {}),
        });
      }
      if (milestones.size > total)
        throw new ApiError(503, "observation_incomplete");
      if (!connection.pageInfo.hasNextPage) {
        if (milestones.size !== total)
          throw new ApiError(503, "observation_incomplete");
        return [...milestones.values()].sort((a, b) => a.number - b.number);
      }
      const cursor = connection.pageInfo.endCursor;
      if (
        !connection.nodes.length ||
        !cursor ||
        cursors.has(cursor) ||
        milestones.size >= total
      )
        throw new ApiError(503, "observation_incomplete");
      cursors.add(cursor);
      after = cursor;
    }
    throw new ApiError(503, "observation_incomplete");
  }
  // 終わった Sprint の milestone に入った CLOSED の Issue を全ページ読む（読み取りだけ）。
  async function milestoneClosedIssues(env, number) {
    const nodes = [],
      cursors = new Set();
    let after = null,
      total = null;
    for (let page = 0; page < 10; page++) {
      const repository = (
        await gql(
          env,
          `query SprintVelocity($number:Int!,$after:String) { repository(owner:"${OWNER}",name:"${REPO}") { nameWithOwner isPrivate milestone(number:$number) { number issues(first:50,after:$after,states:[CLOSED]) { totalCount nodes { number title state stateReason repository { nameWithOwner } issueType { name } projectItems(first:10,includeArchived:true) { nodes { project { number owner { ... on Organization { login } } } ${POINT_VALUE} } pageInfo { hasNextPage } } } pageInfo { hasNextPage endCursor } } } } }`,
          { number, after },
        )
      )?.repository;
      if (
        env.AUTH_MODE === "public-temporary" &&
        repository?.isPrivate !== false
      )
        throw new ApiError(403, "scope_not_public");
      const c = repository?.milestone?.issues;
      if (
        repository?.nameWithOwner !== `${OWNER}/${REPO}` ||
        repository.milestone?.number !== number ||
        !Array.isArray(c?.nodes) ||
        !Number.isSafeInteger(c.totalCount) ||
        (total !== null && total !== c.totalCount) ||
        typeof c.pageInfo?.hasNextPage !== "boolean"
      )
        throw new ApiError(502, "velocity_incomplete");
      total = c.totalCount;
      nodes.push(...c.nodes);
      if (!c.pageInfo.hasNextPage) {
        if (nodes.length !== total)
          throw new ApiError(502, "velocity_incomplete");
        return nodes;
      }
      const cursor = c.pageInfo.endCursor;
      if (typeof cursor !== "string" || !cursor || cursors.has(cursor))
        throw new ApiError(502, "velocity_incomplete");
      cursors.add(cursor);
      after = cursor;
    }
    throw new ApiError(502, "velocity_incomplete");
  }
  // Issue に紐づかない作業中の PR（2026-12-07、計画を跡から自動で見せる第一歩）。固定 repo の公開・オープンな PR の
  // うち、closing/手動のどちらの Issue 紐づけも無いもの。bot の PR は除く。人の入力は使わず、読み取り 1 回を 5 分覚える。
  // 返すのは番号・題・URL・Draft・ブランチ名・作者の login と avatar・時刻だけ（本文は返さない）。
  let openWorkCache = null;
  // PBI への推定（web/work-guess.js）の手がかり。本文・ブランチ名・コミットに書かれた番号だけを返し、本文・メッセージは返さない。
  // 6 桁以上は色の指定（#334155 など）と重なるので数えない。自分自身の番号は除く。どの Issue・PR かの照合は画面側で行う。
  function workRefs(p) {
    const refs = [],
      seen = new Set();
    const add = (from, n) => {
      const key = `${from}:${n}`;
      if (n === p.number || n < 1 || seen.has(key) || refs.length >= 12) return;
      seen.add(key);
      refs.push({ number: n, from });
    };
    const hash = /(?<![\w/&])#([1-9]\d{0,4})(?!\d)/g,
      url = new RegExp(
        `github\\.com/${OWNER}/${REPO}/(?:issues|pull)/([1-9]\\d{0,4})(?!\\d)`,
        "g",
      );
    const scan = (from, text) => {
      if (typeof text !== "string") return;
      const t = text.slice(0, 20_000);
      for (const m of t.matchAll(url)) add(from, Number(m[1]));
      for (const m of t.matchAll(hash)) add(from, Number(m[1]));
    };
    scan("body", p.body);
    if (typeof p.headRefName === "string")
      for (const m of p.headRefName.matchAll(
        /(?:^|[/_-])([1-9]\d{0,4})(?=$|[/_-])/g,
      ))
        add("branch", Number(m[1]));
    for (const c of Array.isArray(p.commits?.nodes) ? p.commits.nodes : [])
      scan("commit", c?.commit?.message);
    return refs;
  }
  /**
   * 「今」の画面の「昨日からの動き」（2026-12-09）。直近 3 日の PR（作った・マージした）と既定のブランチのコミットを、
   * チーム全体で読む（GitHub は読むだけ。Issue は読まない）。人を比べる数は返さない。5 分使い回す。
   */
  let recentWorkCache = null;
  async function recentWork(env) {
    if (recentWorkCache && recentWorkCache.until > now())
      return recentWorkCache.value;
    const since = new Date(now() - 3 * 86400_000).toISOString();
    const data = await gql(
      env,
      `query RecentWork($since: GitTimestamp!) { repository(owner:"${OWNER}",name:"${REPO}") { isPrivate pullRequests(states:[OPEN,MERGED],first:40,orderBy:{field:UPDATED_AT,direction:DESC}) { nodes { number title isDraft createdAt mergedAt author { login avatarUrl __typename } } } defaultBranchRef { target { ... on Commit { history(first:100,since:$since) { nodes { committedDate messageHeadline author { user { login } } } } } } } } }`,
      { since },
    );
    if (data?.repository?.isPrivate !== false)
      throw new ApiError(403, "scope_not_public");
    const repo = data.repository;
    if (!Array.isArray(repo.pullRequests?.nodes))
      throw new ApiError(502, "recent_work_unavailable");
    const after = Date.parse(since);
    const recent = (v) =>
      typeof v === "string" &&
      Number.isFinite(Date.parse(v)) &&
      Date.parse(v) >= after;
    const login = (a) =>
      typeof a?.login === "string" && /^[A-Za-z0-9-]{1,39}$/.test(a.login)
        ? a.login
        : null;
    const prs = repo.pullRequests.nodes
      .filter(
        (p) =>
          p &&
          Number.isSafeInteger(p.number) &&
          typeof p.title === "string" &&
          p.author?.__typename !== "Bot" &&
          (recent(p.createdAt) || recent(p.mergedAt)),
      )
      .map((p) => ({
        number: p.number,
        title: p.title.slice(0, 200),
        url: `https://github.com/${OWNER}/${REPO}/pull/${p.number}`,
        author: login(p.author),
        avatarUrl:
          typeof p.author?.avatarUrl === "string" ? p.author.avatarUrl : null,
        draft: p.isDraft === true,
        createdAt: recent(p.createdAt) ? p.createdAt : null,
        mergedAt: recent(p.mergedAt) ? p.mergedAt : null,
      }));
    const nodes = repo.defaultBranchRef?.target?.history?.nodes;
    const commits = (Array.isArray(nodes) ? nodes : [])
      .filter((c) => recent(c?.committedDate))
      .map((c) => ({
        at: c.committedDate,
        title: String(c.messageHeadline ?? "").slice(0, 200),
        author: login(c.author?.user),
      }));
    await assertPublic(env);
    const value = {
      ok: true,
      since,
      prs,
      commits,
      fetchedAt: new Date(now()).toISOString(),
    };
    recentWorkCache = { value, until: now() + 5 * 60_000 };
    return value;
  }
  async function openWork(env) {
    if (openWorkCache && openWorkCache.until > now())
      return openWorkCache.value;
    const data = await gql(
      env,
      `query OpenWork { repository(owner:"${OWNER}",name:"${REPO}") { isPrivate pullRequests(states:OPEN,first:50,orderBy:{field:UPDATED_AT,direction:DESC}) { totalCount nodes { number title url isDraft createdAt updatedAt headRefName author { login avatarUrl __typename } repository { nameWithOwner isPrivate } closingIssuesReferences(first:1) { totalCount } body commits(last:20) { nodes { commit { message } } } } } } }`,
    );
    if (data?.repository?.isPrivate !== false)
      throw new ApiError(403, "scope_not_public");
    const page = data.repository.pullRequests;
    if (!page || !Array.isArray(page.nodes))
      throw new ApiError(502, "open_work_unavailable");
    const time = (v) => typeof v === "string" && Number.isFinite(Date.parse(v));
    const prs = page.nodes
      .filter(
        (p) =>
          p &&
          Number.isSafeInteger(p.number) &&
          p.number > 0 &&
          typeof p.title === "string" &&
          p.repository?.nameWithOwner === `${OWNER}/${REPO}` &&
          p.repository?.isPrivate === false &&
          Number.isSafeInteger(p.closingIssuesReferences?.totalCount) &&
          p.closingIssuesReferences.totalCount === 0 &&
          p.author?.__typename !== "Bot" &&
          time(p.updatedAt),
      )
      .map((p) => ({
        number: p.number,
        title: p.title.slice(0, 200),
        url: `https://github.com/${OWNER}/${REPO}/pull/${p.number}`,
        draft: p.isDraft === true,
        branch:
          typeof p.headRefName === "string" ? p.headRefName.slice(0, 120) : "",
        author:
          typeof p.author?.login === "string"
            ? {
                login: p.author.login,
                avatarUrl:
                  typeof p.author.avatarUrl === "string"
                    ? p.author.avatarUrl
                    : null,
              }
            : null,
        createdAt: time(p.createdAt) ? p.createdAt : null,
        updatedAt: p.updatedAt,
        refs: workRefs(p),
      }));
    await assertPublic(env);
    const value = {
      ok: true,
      prs,
      // 50 件を超えるオープン PR は読みきらない（0 件と断定しない印）。
      truncated: Number.isSafeInteger(page.totalCount)
        ? page.totalCount > page.nodes.length
        : true,
      fetchedAt: new Date(now()).toISOString(),
    };
    openWorkCache = { value, until: now() + 5 * 60_000 };
    return value;
  }
  async function assertPublic(env, points = false) {
    const includePoints =
      points &&
      (env.STORY_POINTS_READ_ENABLED === "true" || !!hoursContract(env));
    if (env.AUTH_MODE !== "public-temporary" && !includePoints) return;
    const data = await (includePoints
      ? optionalPointsQuery(
          env,
          VISIBILITY,
          VISIBILITY.replace(
            "{ public }",
            `{ public ${POINT_META} ${hoursContract(env) ? HOURS_META : ""} }`,
          ),
        )
      : gql(env, VISIBILITY));
    if (
      env.AUTH_MODE === "public-temporary" &&
      (data?.repository?.isPrivate !== false ||
        data?.organization?.projectV2?.public !== true)
    )
      throw new ApiError(403, "scope_not_public");
    return data?.organization?.projectV2;
  }
  async function assignees(env) {
    let result = [];
    for (let page = 1; page <= 100; page++) {
      const rows = await api(
        env,
        `/repos/${OWNER}/${REPO}/assignees?per_page=100&page=${page}`,
      );
      if (!Array.isArray(rows)) throw new ApiError(502, "invalid_assignees");
      result.push(
        ...rows.map((a) => ({
          login: a.login,
          name: a.name ?? null,
          avatarUrl: a.avatar_url,
        })),
      );
      if (rows.length < 100) return result;
    }
    throw new ApiError(502, "assignees_limit");
  }
  function linkedPrCounts(connection) {
    if (
      !Array.isArray(connection?.nodes) ||
      typeof connection.pageInfo?.hasNextPage !== "boolean"
    )
      return {};
    let open = 0,
      draft = 0;
    for (const p of connection.nodes) {
      if (
        !p ||
        typeof p.isDraft !== "boolean" ||
        typeof p.repository?.isPrivate !== "boolean" ||
        typeof p.repository?.nameWithOwner !== "string" ||
        typeof p.state !== "string"
      )
        return {};
      if (
        p.repository.isPrivate !== false ||
        p.repository.nameWithOwner !== `${OWNER}/${REPO}` ||
        p.state !== "OPEN"
      )
        continue;
      if (p.isDraft) draft++;
      else open++;
    }
    return {
      linkedPrs: { open, draft, more: connection.pageInfo.hasNextPage },
    };
  }
  // ラベル（#334）。名前と 6 桁の色だけを写す。読めない形は写さない（「ラベル無し」と断定しない）。
  // 20 件を超える分は読まず、more で「ほかにもある」とだけ伝える。
  function labelsField(connection) {
    if (
      !Array.isArray(connection?.nodes) ||
      typeof connection.pageInfo?.hasNextPage !== "boolean"
    )
      return {};
    const labels = [];
    for (const l of connection.nodes) {
      if (
        typeof l?.name !== "string" ||
        !l.name.trim() ||
        l.name.length > 100 ||
        typeof l.color !== "string" ||
        !/^[0-9a-f]{6}$/i.test(l.color)
      )
        return {};
      labels.push({ name: l.name, color: l.color.toLowerCase() });
    }
    return {
      labels,
      ...(connection.pageInfo.hasNextPage ? { labelsMore: true } : {}),
    };
  }
  // 最後のコメント（#327）。時刻・login・bot かだけを写し、本文や名前は読まない。コメント無しは null、
  // 読めない形は写さない（「返事待ちではない」と断定しない）。作者が消えたアカウントなら login は null。
  function lastReplyField(connection) {
    if (!Array.isArray(connection?.nodes) || connection.nodes.length > 1)
      return {};
    const node = connection.nodes[0];
    if (!node) return { lastComment: null };
    if (
      typeof node.createdAt !== "string" ||
      !Number.isFinite(Date.parse(node.createdAt))
    )
      return {};
    const author = node.author;
    if (author != null && typeof author.login !== "string") return {};
    return {
      lastComment: {
        at: node.createdAt,
        login: author?.login ?? null,
        bot: author?.__typename === "Bot",
      },
    };
  }
  function normalize(i, item = null) {
    if (i.assignees?.pageInfo?.hasNextPage)
      throw new ApiError(502, "assignees_truncated");
    return {
      id: i.id,
      nodeId: i.id,
      number: i.number,
      url: i.url,
      title: i.title,
      body: i.body,
      author: i.author
        ? {
            login: i.author.login,
            name: i.author.name ?? null,
            avatarUrl: i.author.avatarUrl,
            url: i.author.url,
            type: i.author.__typename,
          }
        : null,
      type: i.issueType?.name ?? null,
      assignees: i.assignees?.nodes,
      status: item?.fieldValueByName?.name ?? null,
      // 今の Status になった時刻（滞留の印、2026-12-07）。Project の Status 値の更新時刻で、読めた日時だけ写す。
      ...(typeof item?.fieldValueByName?.updatedAt === "string" &&
      Number.isFinite(Date.parse(item.fieldValueByName.updatedAt))
        ? { statusSince: item.fieldValueByName.updatedAt }
        : {}),
      revision: i.updatedAt,
      projectItemId: item?.id ?? null,
      statusEditable: !!item?.id,
      parentId: i.parent?.id ?? null,
      ...(Number.isSafeInteger(i.subIssuesSummary?.total)
        ? { subIssueCount: i.subIssuesSummary.total }
        : {}),
      // 付箋の吹き出しの件数（#72）。読めた非負の整数だけ写し、読めないときは 0 と断定しない。
      ...(Number.isSafeInteger(i.comments?.totalCount) &&
      i.comments.totalCount >= 0
        ? { commentCount: i.comments.totalCount }
        : {}),
      // 付箋の PR の印（#333）。固定 repo の公開・オープンな PR だけを数え、読めない形は写さない（0 と断定しない）。
      ...linkedPrCounts(i.linkedPrs),
      ...labelsField(i.labels),
      // レビュー用まとめの「Sprint 開始後に起票」（#82）。読めた日時だけ写し、読めないときは推測しない。
      ...(typeof i.createdAt === "string" &&
      Number.isFinite(Date.parse(i.createdAt))
        ? { createdAt: i.createdAt }
        : {}),
      // 観測で最終コメントを読んだときだけ（#81）。コメント無しは null、読めない形は写さない。
      ...(Array.isArray(i.lastComment?.nodes) &&
      i.lastComment.nodes.length <= 1 &&
      (i.lastComment.nodes.length === 0 ||
        (typeof i.lastComment.nodes[0]?.createdAt === "string" &&
          Number.isFinite(Date.parse(i.lastComment.nodes[0].createdAt))))
        ? { lastCommentAt: i.lastComment.nodes[0]?.createdAt ?? null }
        : {}),
      ...lastReplyField(i.lastReply),
      milestone: i.milestone ?? null,
      state: i.state,
      stateReason: i.stateReason ?? null,
    };
  }
  async function board(
    env,
    milestone = null,
    applyView = true,
    { observation = false, recentClosed = false, comments = false } = {},
  ) {
    const core = observation
      ? comments
        ? CORE + LAST_COMMENT
        : CORE
      : CORE + LAST_REPLY + LABELS;
    const timings = [];
    const read = async (name, operation) => {
      const start = performance.now();
      try {
        return await operation();
      } finally {
        timings.push(`${name};dur=${(performance.now() - start).toFixed(1)}`);
      }
    };
    const bootstrap = await read("bootstrap", () =>
      optionalPointsQuery(
        env,
        BOOTSTRAP,
        BOOTSTRAP.replace(
          META_FIELDS,
          `${META_FIELDS} ${POINT_META} ${hoursContract(env) ? HOURS_META : ""}`,
        ),
      ),
    );
    const meta = bootstrap?.organization?.projectV2;
    if (
      env.AUTH_MODE === "public-temporary" &&
      (bootstrap?.repository?.isPrivate !== false || meta?.public !== true)
    )
      throw new ApiError(403, "scope_not_public");
    if (!meta) throw new ApiError(502, "project_unavailable");
    if (
      applyView &&
      meta.view &&
      !/@/.test(meta.view.filter ?? "") &&
      /(?:^|\s)type:(?:PBI|"PBI")(?:\s|$)/i.test(meta.view.filter ?? "")
    )
      return focusedBoard(
        env,
        milestone,
        meta,
        read,
        timings,
        observation,
        recentClosed,
        core,
      );
    const loadMetadata = async () => {
      const viewFilter = meta.view?.filter ?? null;
      const filterApplied =
        applyView && !!meta.view && !/@/.test(viewFilter ?? "");
      const warnings = [];
      if (viewFilter && !filterApplied)
        warnings.push(
          "GitHub view 16 のフィルターは未適用です。リポジトリ内の非アーカイブ Project 項目を表示しています。",
        );
      if (!meta.view)
        warnings.push("GitHub view 16 の定義を取得できませんでした。");
      // The saved view selects PBI ROWS, not the child workflow cards.
      let rowIDs = null;
      if (filterApplied) {
        rowIDs = new Set();
        const validatePage = projectPages();
        let cursor = null,
          complete = false;
        const query = `query BoardRows($after:String,$filter:String) { organization(login:"${OWNER}") { projectV2(number:${PROJECT}) { items(first:100,after:$after,query:$filter,${PROJECT_ORDER}) { nodes { isArchived content { ... on Issue { id issueType { name } repository { nameWithOwner } } } } pageInfo { hasNextPage endCursor } } } } }`;
        for (let page = 0; page < 100; page++) {
          const c = (
            await read("rows", () =>
              gql(env, query, { after: cursor, filter: viewFilter ?? "" }),
            )
          )?.organization?.projectV2?.items;
          validatePage(c);
          for (const item of c.nodes) {
            const i = item?.content;
            if (
              !item?.isArchived &&
              i?.issueType?.name === "PBI" &&
              i.repository?.nameWithOwner === `${OWNER}/${REPO}`
            )
              rowIDs.add(i.id);
          }
          if (!c.pageInfo.hasNextPage) {
            complete = true;
            break;
          }
          if (!c.pageInfo.endCursor || c.pageInfo.endCursor === cursor)
            throw new ApiError(502, "pagination_error");
          cursor = c.pageInfo.endCursor;
        }
        if (!complete) throw new ApiError(502, "project_too_large");
        warnings.push(
          "view 16 のフィルターはPBI行に適用しています。カードは選択PBIの正式な子IssueをProject全体から展開しているため、カード自体にはこのフィルターを適用していません。",
        );
      }
      return { viewFilter, filterApplied, warnings, rowIDs };
    };
    const loadItems = async () => {
      const all = new Map(),
        parents = new Map(),
        index = new Map();
      const validatePage = projectPages();
      let after = null,
        done = false;
      for (let page = 0; page < 100; page++) {
        const connection =
          page === 0
            ? meta.items
            : (await read("index", () => gql(env, ITEMS, { after })))
                ?.organization?.projectV2?.items;
        validatePage(connection);
        for (const item of connection.nodes) {
          const i = item?.content;
          if (
            item.isArchived ||
            !i?.id ||
            i.repository?.nameWithOwner !== `${OWNER}/${REPO}`
          )
            continue;
          index.set(i.id, item);
        }
        if (!connection.pageInfo.hasNextPage) {
          done = true;
          break;
        }
        if (
          !connection.pageInfo.endCursor ||
          connection.pageInfo.endCursor === after
        )
          throw new ApiError(502, "pagination_error");
        after = connection.pageInfo.endCursor;
      }
      if (!done) throw new ApiError(502, "project_too_large");
      // Decouple opaque Project pagination from expensive Issue resolvers. Keep
      // source order when merging parallel relation batches (never completion order).
      const ids = [...index.keys()],
        relations = new Map();
      for (let offset = 0; offset < ids.length; offset += 400) {
        const groups = [];
        for (
          let at = offset;
          at < Math.min(ids.length, offset + 400);
          at += 100
        )
          groups.push(ids.slice(at, at + 100));
        const results = await Promise.all(
          groups.map((group) =>
            read("relations", () =>
              gql(
                env,
                `query BoardRelations($ids:[ID!]!) { nodes(ids:$ids) { ... on Issue { ${ISSUE} } } }`,
                { ids: group },
              ),
            ),
          ),
        );
        for (const result of results)
          for (const node of result?.nodes ?? [])
            if (node?.id) relations.set(node.id, node);
      }
      for (const [id, item] of index) {
        const i = relations.get(id);
        if (!i || i.repository?.nameWithOwner !== `${OWNER}/${REPO}`)
          throw new ApiError(502, "issue_relations_unavailable");
        all.set(id, normalize(i, item));
        if (i.parent?.repository?.nameWithOwner === `${OWNER}/${REPO}`)
          parents.set(i.parent.id, i.parent);
      }
      // Parent fields repeat across siblings. Hydrate only unique parents absent from the Project scan.
      const absent = [...parents.keys()].filter((id) => !all.has(id));
      for (let offset = 0; offset < absent.length; offset += 50) {
        const ids = absent.slice(offset, offset + 50);
        const data = await read("parents", () =>
          gql(
            env,
            `query ParentDetails($ids:[ID!]!) { nodes(ids:$ids) { ... on Issue { ${CORE} } } }`,
            { ids },
          ),
        );
        for (const id of ids) {
          const node = data?.nodes?.find((n) => n?.id === id);
          if (!node || node.repository?.nameWithOwner !== `${OWNER}/${REPO}`)
            throw new ApiError(502, "parent_details_unavailable");
          parents.set(id, normalize(node));
        }
      }
      for (const id of parents.keys())
        if (all.has(id)) parents.set(id, all.get(id));
      return { all, parents };
    };
    const [
      { viewFilter, filterApplied, warnings, rowIDs },
      { all, parents },
      options,
      catalog,
    ] = await Promise.all([
      loadMetadata(),
      loadItems(),
      observation ? [] : read("assignees", () => assignees(env)),
      observation ? read("milestones", () => observationMilestones(env)) : null,
    ]);
    // A parent excluded by the view may still be in Project 3: fetch its real membership/status.
    const missing = [...parents.values()].filter(
      (p) => p.type === "PBI" && !all.has(p.id),
    );
    for (let offset = 0; offset < missing.length; offset += 50) {
      const group = missing.slice(offset, offset + 50);
      const data = await gql(
        env,
        `query ParentMembership($ids:[ID!]!) { nodes(ids:$ids) { ... on Issue { id projectItems(first:100) { nodes { id project { id } fieldValueByName(name:"Status") { ... on ProjectV2ItemFieldSingleSelectValue { name } } } pageInfo { hasNextPage } } } } }`,
        { ids: group.map((p) => p.id) },
      );
      for (const p of group) {
        const node = data?.nodes?.find((n) => n?.id === p.id);
        if (!node?.projectItems || node.projectItems.pageInfo.hasNextPage)
          throw new ApiError(502, "parent_membership_unavailable");
        const item = node.projectItems.nodes.find(
          (i) => i.project.id === meta.id,
        );
        if (item) {
          p.projectItemId = item.id;
          p.statusEditable = true;
          p.status = item.fieldValueByName?.name ?? null;
        }
      }
    }

    const projectMilestones = [
      ...new Map(
        [...all.values()]
          .filter((i) => i.milestone)
          .map((i) => [i.milestone.number, i.milestone]),
      ).values(),
    ];
    const milestones = catalog ?? projectMilestones;
    if (
      observation &&
      projectMilestones.some(
        (m) => !milestones.some((v) => v.number === m.number),
      )
    )
      throw new ApiError(503, "observation_incomplete");
    const candidates = new Map(
      [...all.values(), ...parents.values()]
        .filter((i) => i.type === "PBI" && (!rowIDs || rowIDs.has(i.id)))
        .map((i) => [i.id, all.get(i.id) || i]),
    );
    function pbiAncestor(task) {
      let id = task.parentId;
      const visited = new Set([task.id]);
      while (id && !visited.has(id)) {
        visited.add(id);
        const p = all.get(id) || parents.get(id);
        if (!p) return null;
        if (p.type === "PBI") return candidates.get(p.id) || null;
        id = p.parentId;
      }
      return null;
    }
    const tasks = [];
    for (const task of all.values()) {
      if (task.type === "PBI") continue;
      const p = pbiAncestor(task);
      if (rowIDs && !p) continue;
      if (
        milestone !== null &&
        task.milestone?.number !== milestone &&
        p?.milestone?.number !== milestone
      )
        continue;
      task.lane = p?.id ?? null;
      if (!p) task.unresolvedParentId = task.parentId;
      tasks.push(task);
    }
    const used = new Set(tasks.map((t) => t.lane));
    const lanes = [...candidates.values()].filter(
      (p) =>
        milestone === null ||
        p.milestone?.number === milestone ||
        used.has(p.id),
    );
    if (tasks.some((t) => t.lane === null))
      warnings.push(
        "正式な PBI 親が未設定・取得不可の Issue は親未設定として表示しています。",
      );
    // Only formal same-repository PBI parents referenced by in-project tasks enter write scope.
    for (const task of all.values()) {
      const p = parents.get(task.parentId);
      if (p?.type === "PBI" && !all.has(p.id)) all.set(p.id, p);
    }
    // The scan establishes hierarchy/status/scope. Fetch full content only for returned
    // Issues; mutation preflight still hydrates the complete unfiltered write scope.
    const detailed = [
      ...new Set(
        applyView
          ? [...lanes, ...tasks]
          : [...all.values(), ...lanes, ...tasks],
      ),
    ];
    for (let offset = 0; offset < detailed.length; offset += 50) {
      const group = detailed.slice(offset, offset + 50);
      const data = await read("details", () =>
        gql(
          env,
          `query IssueDetails($ids:[ID!]!,$items:[ID!]!) { nodes(ids:$ids) { ... on Issue { ${core} } } statuses:nodes(ids:$items) { ... on ProjectV2Item { id fieldValueByName(name:"Status") { ... on ProjectV2ItemFieldSingleSelectValue { name updatedAt } } } } }`,
          {
            ids: group.map((i) => i.id),
            items: group.map((i) => i.projectItemId).filter(Boolean),
          },
        ),
      );
      for (const item of group) {
        const node = data?.nodes?.find((n) => n?.id === item.id);
        if (
          !node ||
          node.repository?.nameWithOwner !== `${OWNER}/${REPO}` ||
          typeof node.title !== "string" ||
          typeof node.body !== "string" ||
          !node.assignees?.nodes
        )
          throw new ApiError(502, "issue_details_unavailable");
        if (item.projectItemId) {
          const statusNode = data.statuses?.find(
            (n) => n?.id === item.projectItemId,
          );
          if (!statusNode) throw new ApiError(502, "issue_status_unavailable");
          item.status = statusNode.fieldValueByName?.name ?? null;
        }
        const full = normalize(node);
        // Keep membership and formal parent from the Project scan.
        for (const key of [
          "number",
          "title",
          "body",
          "author",
          "assignees",
          "revision",
          "state",
          "url",
        ])
          item[key] = full[key];
        // 観測で最終コメントを読んだときだけ（#81）。
        if (full.lastCommentAt !== undefined)
          item.lastCommentAt = full.lastCommentAt;
        // ボードの読み取りで最後のコメントを読んだときだけ（#327）。
        if (full.lastComment !== undefined) item.lastComment = full.lastComment;
      }
    }
    await Promise.all(
      detailed.map(async (item) => {
        item.fingerprint = await fingerprint(item);
      }),
    );
    const output = {
      lanes,
      tasks,
      assigneeOptions: options,
      scope: {
        ...(env.STORY_POINTS_READ_ENABLED === "true"
          ? { storyPointsField: publicProjectPoints(meta.pointsField) }
          : {}),
        owner: OWNER,
        repo: REPO,
        projectNumber: PROJECT,
        projectUrl: meta.url,
        viewNumber: 16,
        viewFilter,
        filterApplied,
        filterTarget: "PBI rows",
        childTasksExpanded: true,
        milestone,
        selectedMilestone: milestone,
        milestones,
        statusOptions: meta.field?.options?.map((o) => o.name) ?? [],
        statusColors:
          meta.field?.options?.map((o) => ({
            name: o.name,
            color: o.color ?? null,
          })) ?? [],
        concurrency:
          "per-issue durable coordinator; optimistic GitHub preflight",
      },
      fetchedAt: new Date(now()).toISOString(),
      warnings,
    };
    await read("visibilityEnd", () => assertPublic(env));
    return { output, meta, all, timings };
  }
  async function focusedBoard(
    env,
    milestone,
    meta,
    read,
    timings,
    observation,
    recentClosed = false,
    core = CORE,
  ) {
    const own = (i) =>
      i?.id && i.repository?.nameWithOwner === `${OWNER}/${REPO}`;
    const pointValues = {},
      hourValues = {};
    const fullFields = `nodes { id isArchived content { ... on Issue { ${core} parent { id repository { nameWithOwner } } subIssuesSummary { total } } } fieldValueByName(name:"Status") { ... on ProjectV2ItemFieldSingleSelectValue { name updatedAt } } } pageInfo { hasNextPage endCursor }`;
    async function pages(name, filter) {
      const items = [];
      const validatePage = projectPages();
      let after = null;
      for (let page = 0; page < 100; page++) {
        const base = `query ${name}($after:String,$filter:String) { organization(login:"${OWNER}") { projectV2(number:${PROJECT}) { items(first:50,after:$after,query:$filter,${PROJECT_ORDER}) { ${fullFields} } } } }`;
        const data = await read(name, () =>
          (name.startsWith("BoardRows") &&
            publicProjectPoints(meta.pointsField)) ||
          (name === "BoardChildren" && publicHours(meta.hoursField, env))
            ? optionalPointsQuery(
                env,
                base,
                base.replace(
                  "nodes { id isArchived",
                  `nodes { ${name.startsWith("BoardRows") ? POINT_VALUE : HOURS_VALUE} id isArchived`,
                ),
                { after, filter },
              )
            : gql(env, base, { after, filter }),
        );
        const c = data?.organization?.projectV2?.items;
        if (
          !c ||
          !Array.isArray(c.nodes) ||
          typeof c.pageInfo?.hasNextPage !== "boolean" ||
          (c.pageInfo.hasNextPage &&
            (typeof c.pageInfo.endCursor !== "string" ||
              !c.pageInfo.endCursor ||
              c.pageInfo.endCursor === after))
        )
          throw new ApiError(502, "project_items_unavailable");
        validatePage(c);
        for (const item of c.nodes) {
          if (item?.isArchived || !own(item?.content)) continue;
          const i = item.content;
          if (
            typeof i.title !== "string" ||
            typeof i.body !== "string" ||
            !i.assignees?.nodes ||
            !Number.isSafeInteger(i.subIssuesSummary?.total) ||
            !Number.isSafeInteger(i.number) ||
            i.number < 1
          )
            throw new ApiError(502, "issue_details_unavailable");
          if (name.startsWith("BoardRows") && i.issueType?.name === "PBI") {
            const point = projectPoint(item.pointsValue);
            if (point !== undefined) pointValues[i.number] = point;
          }
          if (name === "BoardChildren" && i.issueType?.name !== "PBI") {
            const hours = projectHours(item.hoursValue, env);
            if (hours !== undefined) hourValues[i.number] = hours;
          }
          items.push({
            issue: normalize(i, item),
            children: i.subIssuesSummary.total,
          });
        }
        if (!c.pageInfo.hasNextPage) return items;
        if (!c.pageInfo.endCursor || c.pageInfo.endCursor === after)
          throw new ApiError(502, "pagination_error");
        after = c.pageInfo.endCursor;
      }
      throw new ApiError(502, "project_too_large");
    }
    const itemIds = new Map();
    async function index() {
      const result = new Map();
      itemIds.clear();
      const validatePage = projectPages();
      let after = null;
      for (let page = 0; page < 100; page++) {
        const c =
          page === 0
            ? meta.items
            : (await read("index", () => gql(env, ITEMS, { after })))
                ?.organization?.projectV2?.items;
        if (
          !c ||
          !Array.isArray(c.nodes) ||
          typeof c.pageInfo?.hasNextPage !== "boolean" ||
          (c.pageInfo.hasNextPage &&
            (typeof c.pageInfo.endCursor !== "string" ||
              !c.pageInfo.endCursor ||
              c.pageInfo.endCursor === after))
        )
          throw new ApiError(502, "project_items_unavailable");
        validatePage(c);
        for (const item of c.nodes)
          if (!item.isArchived && own(item.content)) {
            result.set(item.content.id, item.content);
            itemIds.set(item.content.id, item.id);
          }
        if (!c.pageInfo.hasNextPage) return result;
        if (!c.pageInfo.endCursor || c.pageInfo.endCursor === after)
          throw new ApiError(502, "pagination_error");
        after = c.pageInfo.endCursor;
      }
      throw new ApiError(502, "project_too_large");
    }
    const closedFilter =
      recentClosed && !observation
        ? recentClosedFilter(meta.view.filter, now())
        : null;
    const catalogRead = observation
      ? read("milestones", () => observationMilestones(env))
      : null;
    async function closedRowsFilter() {
      return observation
        ? activeSprintClosedFilter(meta.view.filter, await catalogRead, now())
        : closedFilter;
    }
    async function hierarchy() {
      const [openRows, closedRows] = await Promise.all([
        pages("BoardRowsFull", meta.view.filter),
        closedRowsFilter().then((filter) =>
          filter ? pages("BoardRowsClosed", filter) : [],
        ),
      ]);
      const openIds = new Set(openRows.map((v) => v.issue.id));
      const rows = [
        ...openRows,
        ...closedRows.filter((v) => !openIds.has(v.issue.id)),
      ].filter((v) => v.issue.type === "PBI");
      const roots = new Map(rows.map((v) => [v.issue.id, v.issue]));
      const tasks = new Map();
      let frontier = rows
        .filter((v) => v.children > 0)
        .map((v) => ({ ...v.issue, lane: v.issue.id }));
      const visited = new Set();
      for (let depth = 0; frontier.length && depth < 8; depth++) {
        const next = [];
        for (let offset = 0; offset < frontier.length; offset += 50) {
          const group = frontier
            .slice(offset, offset + 50)
            .filter((i) => !visited.has(i.id));
          if (!group.length) continue;
          group.forEach((i) => visited.add(i.id));
          const parents = new Map(group.map((i) => [i.id, i]));
          // parent-issue is immediate-parent filtering; traverse each level explicitly.
          const filter =
            `repo:${OWNER}/${REPO} is:issue parent-issue:` +
            group.map((i) => `${OWNER}/${REPO}#${i.number}`).join(",");
          for (const { issue: i, children } of await pages(
            "BoardChildren",
            filter,
          )) {
            const parent = parents.get(i.parentId);
            if (
              !parent ||
              i.type === "PBI" ||
              roots.has(i.id) ||
              tasks.has(i.id)
            )
              continue;
            i.lane = parent.lane;
            tasks.set(i.id, i);
            if (children > 0) next.push(i);
          }
        }
        frontier = next;
      }
      if (frontier.length) throw new ApiError(502, "hierarchy_limit");
      return { roots, tasks };
    }
    const [order, { roots, tasks: found }, options, catalog] =
      await Promise.all([
        index(),
        hierarchy(),
        observation ? [] : read("assignees", () => assignees(env)),
        catalogRead,
      ]);
    // Reconcile membership and preserve original Project order across traversal depths.
    const ordered = [...order.keys()];
    const tasks = ordered
      .map((id) => found.get(id))
      .filter(
        (i) =>
          i &&
          (milestone === null ||
            i.milestone?.number === milestone ||
            roots.get(i.lane)?.milestone?.number === milestone),
      );
    const used = new Set(tasks.map((i) => i.lane));
    const lanes = ordered
      .map((id) => roots.get(id))
      .filter(
        (i) =>
          i &&
          (milestone === null ||
            i.milestone?.number === milestone ||
            used.has(i.id)),
      );
    const allowedLanes = new Set(lanes.map((i) => i.id));
    const visibleTasks = tasks.filter((i) => allowedLanes.has(i.lane));
    const all = new Map([...lanes, ...visibleTasks].map((i) => [i.id, i]));
    await Promise.all(
      [...all.values()].map(async (i) => {
        i.fingerprint = await fingerprint(i);
      }),
    );
    const projectMilestones = [
      ...new Map(
        [...order.values()]
          .filter((i) => i.milestone)
          .map((i) => [i.milestone.number, i.milestone]),
      ).values(),
    ];
    // Fetch only for chart observations, before the existing final public/field
    // guard. Closed or rolled-over sprints must not vanish with Project items.
    const milestones = catalog ?? projectMilestones;
    if (
      observation &&
      projectMilestones.some(
        (m) => !milestones.some((v) => v.number === m.number),
      )
    )
      throw new ApiError(503, "observation_incomplete");
    // Sprint に入っているのに PBI の祖先が無い作業（#238）。view の PBI 行から子をたどる読み方では
    // 何も言わずに落ちるので、別枠で返して画面から親を付けられるようにする。観測（バーンダウン）は
    // 数え方を変えないよう読まない。読めない・上限を越えたときは 0 件と断定せず complete: false。
    async function unparentedTasks() {
      const ids = ordered.filter((id) => {
        const i = order.get(id),
          m = i?.milestone;
        // 開いた作業だけを候補にする（過去の Sprint の Close 済みで上限を埋めない）。
        return (
          i.state === "OPEN" &&
          i.issueType?.name !== "PBI" &&
          !roots.has(id) &&
          !found.has(id) &&
          m &&
          (milestone === null || m.number === milestone)
        );
      });
      if (ids.length > UNPARENTED_LIMIT) return { complete: false, tasks: [] };
      const tasks = [];
      for (let offset = 0; offset < ids.length; offset += 50) {
        const group = ids.slice(offset, offset + 50);
        const data = await gql(
          env,
          `query Unparented($ids:[ID!]!,$items:[ID!]!) { nodes(ids:$ids) { ... on Issue { ${core} ${ANCESTRY} } } statuses:nodes(ids:$items) { ... on ProjectV2Item { id fieldValueByName(name:"Status") { ... on ProjectV2ItemFieldSingleSelectValue { name updatedAt } } } } }`,
          { ids: group, items: group.map((id) => itemIds.get(id)) },
        );
        for (const id of group) {
          const node = data?.nodes?.find((n) => n?.id === id);
          if (
            !own(node) ||
            typeof node.title !== "string" ||
            typeof node.body !== "string" ||
            !Number.isSafeInteger(node.number) ||
            !node.assignees?.nodes
          )
            throw new ApiError(502, "issue_details_unavailable");
          if (node.issueType?.name === "PBI" || node.state !== "OPEN") continue;
          let hasPbi = false,
            p = node.parent;
          const seen = new Set([node.id]);
          while (p) {
            // 鎖が切れた（8 段を越えた）・循環は判断できないので読みきれなかった扱い。
            if (!p.repository || seen.has(p.id))
              throw new ApiError(502, "hierarchy_limit");
            seen.add(p.id);
            if (
              p.repository.nameWithOwner === `${OWNER}/${REPO}` &&
              p.issueType?.name === "PBI"
            ) {
              hasPbi = true;
              break;
            }
            p = p.parent;
          }
          if (hasPbi) continue;
          const statusNode = data.statuses?.find(
            (n) => n?.id === itemIds.get(id),
          );
          if (!statusNode) throw new ApiError(502, "issue_status_unavailable");
          const task = normalize(node, statusNode);
          // 行には置かない。parentId は直接の親（別リポジトリなど PBI でない親も含む）のまま。
          task.lane = null;
          task.fingerprint = await fingerprint(node);
          tasks.push(task);
        }
      }
      return { complete: true, tasks };
    }
    const unparented = observation
      ? null
      : await read("unparented", unparentedTasks).catch((e) => {
          if (e.code === "scope_not_public") throw e;
          return { complete: false, tasks: [] };
        });
    const endMeta = await read("visibilityEnd", () => assertPublic(env, true));
    const hourChecks = [
      hoursVisibility(meta.hoursField, env),
      hoursVisibility(endMeta?.hoursField, env),
    ];
    const hoursPublic = hourChecks.every((v) => v === "public");
    const hoursState = hoursPublic
      ? "public"
      : hourChecks.includes("not_public")
        ? "not_public"
        : "unavailable";
    for (const task of visibleTasks)
      if (
        task.type !== "PBI" &&
        hoursPublic &&
        Object.hasOwn(hourValues, task.number)
      )
        task.estimateHours = hourValues[task.number];
    const pointsPublic =
      publicProjectPoints(meta.pointsField) &&
      publicProjectPoints(endMeta?.pointsField);
    return {
      meta,
      all,
      timings,
      output: {
        ...(env.STORY_POINTS_READ_ENABLED === "true"
          ? {
              storyPoints: {
                values: pointsPublic
                  ? Object.fromEntries(
                      lanes
                        .filter(
                          (i) =>
                            i.type === "PBI" &&
                            Object.hasOwn(pointValues, i.number),
                        )
                        .map((i) => [i.number, pointValues[i.number]]),
                    )
                  : {},
              },
            }
          : {}),
        lanes,
        tasks: visibleTasks,
        ...(unparented ? { unparented } : {}),
        assigneeOptions: options,
        scope: {
          ...(env.STORY_POINTS_READ_ENABLED === "true"
            ? { storyPointsField: pointsPublic }
            : {}),
          ...(hoursContract(env)
            ? {
                estimateHoursField: hoursPublic,
                estimateHoursVisibility: hoursState,
              }
            : {}),
          owner: OWNER,
          repo: REPO,
          projectNumber: PROJECT,
          projectUrl: meta.url,
          viewNumber: 16,
          viewFilter: meta.view.filter,
          filterApplied: true,
          filterTarget: "PBI rows",
          childTasksExpanded: true,
          recentClosed: closedFilter
            ? { days: RECENT_CLOSED_DAYS, filter: closedFilter }
            : null,
          milestone,
          selectedMilestone: milestone,
          milestones,
          statusOptions: meta.field?.options?.map((o) => o.name) ?? [],
          statusColors:
            meta.field?.options?.map((o) => ({
              name: o.name,
              color: o.color ?? null,
            })) ?? [],
          concurrency:
            "per-issue durable coordinator; optimistic GitHub preflight",
        },
        fetchedAt: new Date(now()).toISOString(),
        warnings: [
          "view 16 のフィルターはPBI行に適用しています。カードは正式な子IssueをProjectから再帰的に取得しています。",
        ],
      },
    };
  }
  const equalUsers = (a, b) =>
    JSON.stringify(
      a
        .map((x) =>
          typeof x === "string" ? x.toLowerCase() : x.login.toLowerCase(),
        )
        .sort(),
    ) ===
    JSON.stringify(
      b
        .map((x) =>
          typeof x === "string" ? x.toLowerCase() : x.login.toLowerCase(),
        )
        .sort(),
    );
  async function pointValue(env, number) {
    if (env.STORY_POINTS_READ_ENABLED !== "true")
      throw new ApiError(503, "story_points_unavailable");
    const result = await readPublicPbiStoryPoints({
      approved: true,
      fieldId: 49067031,
      pbis: [{ number, type: "PBI" }],
      assertScope: async () => {
        await assertPublic(env);
        return true;
      },
      getDefinitions: () => api(env, `/orgs/${OWNER}/issue-fields`),
      getValues: async (n, { page, per_page }) => {
        const path = `/repos/${OWNER}/${REPO}/issues/${n}/issue-field-values?per_page=${per_page}&page=${page}`;
        const result = await api(env, path, { withHeaders: true });
        return {
          data: result.data,
          hasNextPage: storyPointsNextPage(result.link, BASE + path, page),
        };
      },
    });
    if (!Object.hasOwn(result.values, number))
      throw new ApiError(503, "story_points_unavailable");
    return result.values[number];
  }
  /** 見積 h の欄が設定どおり・全員に公開されているか。読む前と後、作る前に確かめる。 */
  async function assertHoursField(env) {
    const contract = hoursContract(env);
    if (!contract) throw new ApiError(503, "estimate_hours_unavailable");
    await assertPublic(env);
    const fields = await api(env, `/orgs/${OWNER}/issue-fields`);
    if (
      !Array.isArray(fields) ||
      fields.filter(
        (f) =>
          f.id === contract.id &&
          f.name === "Estimate Hours" &&
          f.data_type === "number" &&
          f.visibility === "all",
      ).length !== 1
    )
      throw new ApiError(403, "estimate_hours_not_public");
    return contract;
  }
  /**
   * PBI を作るときに SP も書く（#240）。作成より前に、SP を読める構成で Story points の欄が
   * 公開の数値欄のままかを確かめる（読み直しの pointValue と同じ定義の検証）。書けないと分かれば
   * 作る前に断り、「SP だけ書けない」部分保存を確かめられた理由で起こさない。
   */
  async function assertPointsField(env) {
    if (env.STORY_POINTS_READ_ENABLED !== "true")
      throw new ApiError(503, "story_points_unavailable");
    await assertPublic(env);
    const fields = await api(env, `/orgs/${OWNER}/issue-fields`);
    if (
      !Array.isArray(fields) ||
      fields.filter(
        (f) =>
          f?.id === 49067031 &&
          f.name === "Story points" &&
          f.data_type === "number" &&
          f.visibility === "all",
      ).length !== 1
    )
      throw new ApiError(403, "story_points_not_public");
  }
  async function hourValue(env, number) {
    const contract = await assertHoursField(env);
    const verify = () => assertHoursField(env);
    let value = null,
      found = false,
      complete = false;
    for (let page = 1; page <= 10; page++) {
      const path = `/repos/${OWNER}/${REPO}/issues/${number}/issue-field-values?per_page=100&page=${page}`;
      const result = await api(env, path, { withHeaders: true });
      if (!Array.isArray(result.data))
        throw new ApiError(502, "estimate_hours_unavailable");
      for (const entry of result.data)
        if (entry?.issue_field_id === contract.id) {
          if (found || entry.data_type !== "number" || !validHours(entry.value))
            throw new ApiError(502, "estimate_hours_unavailable");
          found = true;
          value = entry.value;
        }
      if (!storyPointsNextPage(result.link, BASE + path, page)) {
        complete = true;
        break;
      }
    }
    if (!complete) throw new ApiError(502, "estimate_hours_unavailable");
    await verify();
    return value;
  }
  async function mutationContext(env, number) {
    let after = null,
      candidate = null,
      meta = null,
      issue = null;
    for (let page = 0; page < 100; page++) {
      const data = await gql(
        env,
        `query MutationContext($number:Int!,$after:String) {
        repository(owner:"${OWNER}",name:"${REPO}") { isPrivate issue(number:$number) {
          ${CORE} parent { id repository { nameWithOwner } }
          projectItems(first:100,after:$after,includeArchived:false) { nodes {
            id isArchived project { id }
            fieldValueByName(name:"Status") { ... on ProjectV2ItemFieldSingleSelectValue { name updatedAt } }
          } pageInfo { hasNextPage endCursor } }
        } }
        organization(login:"${OWNER}") { projectV2(number:${PROJECT}) { ${META_FIELDS} } }
      }`,
        { number, after },
      );
      meta = data?.organization?.projectV2;
      issue = data?.repository?.issue;
      if (
        env.AUTH_MODE === "public-temporary" &&
        (data?.repository?.isPrivate !== false || meta?.public !== true)
      )
        throw new ApiError(403, "scope_not_public");
      if (
        !meta?.id ||
        !issue?.id ||
        issue.number !== number ||
        issue.repository?.nameWithOwner !== `${OWNER}/${REPO}` ||
        typeof issue.title !== "string" ||
        typeof issue.body !== "string" ||
        !Array.isArray(issue.assignees?.nodes)
      )
        throw new ApiError(404, "issue_not_in_project");
      const c = issue.projectItems;
      if (
        !Array.isArray(c?.nodes) ||
        typeof c.pageInfo?.hasNextPage !== "boolean"
      )
        throw new ApiError(502, "issue_membership_unavailable");
      candidate = c.nodes.find(
        (item) => item?.isArchived === false && item.project?.id === meta.id,
      );
      if (candidate || !c.pageInfo.hasNextPage) break;
      if (
        !c.pageInfo.endCursor ||
        c.pageInfo.endCursor === after ||
        page === 99
      )
        throw new ApiError(502, "pagination_error");
      after = c.pageInfo.endCursor;
    }
    if (candidate && typeof candidate.id !== "string")
      throw new ApiError(502, "issue_membership_unavailable");
    if (!candidate) await commentScope(env, number);
    const current = normalize(issue, candidate);
    current.fingerprint = await fingerprint(issue);
    return { current, meta };
  }
  async function assertWorkScope(env, number, expectedId) {
    let fields = "id issueType { name } repository { nameWithOwner }";
    for (let n = 0; n < 8; n++)
      fields +=
        " parent {" + "id issueType { name } repository { nameWithOwner }";
    fields += "}".repeat(8);
    const data = await gql(
      env,
      `query WorkScope($number:Int!) { repository(owner:"${OWNER}",name:"${REPO}") { issue(number:$number) { ${fields} } } }`,
      { number },
    );
    let issue = data?.repository?.issue;
    if (issue?.id !== expectedId || issue.issueType?.name === "PBI")
      throw new ApiError(403, "issue_out_of_scope");
    const seen = new Set();
    while (issue) {
      if (
        issue.repository?.nameWithOwner !== `${OWNER}/${REPO}` ||
        seen.has(issue.id)
      )
        throw new ApiError(403, "issue_out_of_scope");
      seen.add(issue.id);
      if (issue.issueType?.name === "PBI") return;
      issue = issue.parent;
    }
    throw new ApiError(403, "issue_out_of_scope");
  }
  /**
   * 作業 Issue の直接の親（#65）。親が無ければ null、同じリポジトリなら番号。別リポジトリの親は
   * 番号で比べられないので "foreign" を返す（前提の番号とは必ず違い、競合として止まる）。
   */
  async function directParent(env, number, expectedId) {
    const data = await gql(
      env,
      `query TaskParent($number:Int!) { repository(owner:"${OWNER}",name:"${REPO}") { issue(number:$number) { id parent { id number repository { nameWithOwner } } } } }`,
      { number },
    );
    const issue = data?.repository?.issue;
    if (issue?.id !== expectedId) throw new ApiError(502, "parent_unavailable");
    const p = issue.parent;
    if (!p) return { number: null, id: null };
    if (
      p.repository?.nameWithOwner !== `${OWNER}/${REPO}` ||
      !Number.isSafeInteger(p.number)
    )
      return { number: "foreign", id: p.id ?? null };
    return { number: p.number, id: p.id };
  }
  /** 付け替え先は Project 3 にある、開いた PBI だけ（任意の Issue の下へ付けない）。 */
  async function parentTarget(env, number) {
    let target;
    try {
      target = (await mutationContext(env, number)).current;
    } catch (e) {
      // 公開範囲の失効は言い換えない（画面が表示を止められるように）。
      if (e.code !== "scope_not_public" && [403, 404].includes(e.status))
        throw new ApiError(400, "parent_not_pbi");
      throw e;
    }
    if (
      target?.number !== number ||
      target.type !== "PBI" ||
      !target.projectItemId
    )
      throw new ApiError(400, "parent_not_pbi");
    if (target.state !== "OPEN") throw new ApiError(400, "parent_closed");
    return target;
  }
  async function save(env, number, v) {
    const before = await mutationContext(env, number),
      current = before.current;
    if (!current) throw new ApiError(404, "issue_not_in_project");
    if (
      current.revision !== v.expectedRevision ||
      current.status !== v.expectedStatus ||
      current.fingerprint !== v.expectedFingerprint
    )
      throw new ApiError(409, "conflict", { issue: current });
    if (
      (v.status === "完了" || v.close === true || v.reopen === true) &&
      (v.expectedState !== current.state ||
        v.expectedStateReason !== current.stateReason)
    )
      throw new ApiError(409, "conflict", { issue: current });
    const changePoints = Object.hasOwn(v, "storyPoints");
    let oldPoints;
    if (changePoints) {
      if (current.type !== "PBI")
        throw new ApiError(400, "story_points_pbi_only");
      oldPoints = await pointValue(env, number);
      if (oldPoints !== v.expectedStoryPoints)
        throw new ApiError(409, "conflict", { issue: current });
    }
    const changeHours = Object.hasOwn(v, "estimateHours");
    let oldHours;
    if (changeHours) {
      if (current.type === "PBI")
        throw new ApiError(400, "estimate_hours_work_only");
      await assertWorkScope(env, number, current.id);
      oldHours = await hourValue(env, number);
      if (oldHours !== v.expectedEstimateHours)
        throw new ApiError(409, "conflict", { issue: current });
    }
    const changeParent = Object.hasOwn(v, "parent");
    let newParent = null,
      subIssueId = null;
    if (changeParent) {
      if (current.type === "PBI") throw new ApiError(400, "parent_work_only");
      // Project 外の作業は、PBI の子孫であるときだけ書ける（他の書き込みと同じ範囲）。
      if (!current.projectItemId)
        await assertWorkScope(env, number, current.id);
      if (
        (await directParent(env, number, current.id)).number !==
        v.expectedParent
      )
        throw new ApiError(409, "conflict", { issue: current });
      newParent = await parentTarget(env, v.parent);
      // sub-issue API は Issue の database id で指定する。node id と照合して取り違えない。
      const rest = await api(env, `/repos/${OWNER}/${REPO}/issues/${number}`);
      if (rest?.node_id !== current.id || !Number.isSafeInteger(rest.id))
        throw new ApiError(502, "parent_unavailable");
      subIssueId = rest.id;
    }
    // Sprint（milestone）の付け替え（#186）。前提は開いたときの milestone 番号（なしは null）。
    const changeMilestone = Object.hasOwn(v, "milestone");
    const milestoneNumber = (issue) => issue?.milestone?.number ?? null;
    if (changeMilestone) {
      // Project 外の作業は、PBI の子孫であるときだけ書ける（他の書き込みと同じ範囲）。
      if (!current.projectItemId && current.type !== "PBI")
        await assertWorkScope(env, number, current.id);
      if (milestoneNumber(current) !== v.expectedMilestone)
        throw new ApiError(409, "conflict", { issue: current });
    }
    const patch = {};
    if (changeMilestone) patch.milestone = v.milestone;
    for (const k of ["title", "body"])
      if (k in v && v[k] !== current[k]) patch[k] = v[k];
    if ("assignees" in v && !equalUsers(v.assignees, current.assignees)) {
      const allowed = new Set(
        (await assignees(env)).map((a) => a.login.toLowerCase()),
      );
      if (v.assignees.some((a) => !allowed.has(a.toLowerCase())))
        throw new ApiError(400, "assignee_not_assignable");
      patch.assignees = v.assignees;
    }
    const changeStatus = "status" in v && v.status !== current.status;
    const closeRequested = v.status === "完了" || v.close === true,
      closeOpenIssue = closeRequested && current.state === "OPEN",
      closeReason = v.closeReason ?? "completed",
      reopenRequested = v.reopen === true;
    let option;
    if (changeStatus) {
      if (!current.projectItemId)
        throw new ApiError(409, "issue_not_in_project_status");
      if (!before.meta.field?.id)
        throw new ApiError(409, "status_field_missing");
      if (v.status !== null) {
        option = before.meta.field.options.find((o) => o.name === v.status);
        if (!option) throw new ApiError(409, "status_option_missing");
      }
    }
    // Read independently versioned points before the final body/status preflight.
    if (changePoints && (await pointValue(env, number)) !== oldPoints)
      throw new ApiError(409, "conflict", { issue: current });
    if (changeHours && (await hourValue(env, number)) !== oldHours)
      throw new ApiError(409, "conflict", { issue: current });
    if (
      changeParent &&
      (await directParent(env, number, current.id)).number !== v.expectedParent
    )
      throw new ApiError(409, "conflict", { issue: current });
    // 付け替え先は、このリポジトリの開いた milestone だけ（closed・存在しない番号は選べない）。
    if (changeMilestone && v.milestone !== null) {
      const target = (
        await gql(
          env,
          `query MilestoneTarget($number:Int!) { repository(owner:"${OWNER}",name:"${REPO}") { milestone(number:$number) { number state } } }`,
          { number: v.milestone },
        )
      )?.repository?.milestone;
      if (target?.number !== v.milestone)
        throw new ApiError(400, "milestone_not_found");
      if (target.state !== "OPEN") throw new ApiError(400, "milestone_closed");
    }
    // Narrow final preflight after all potentially slow reads. Still not atomic CAS.
    const freshQuery = `query SavePreflight($number:Int!,$item:ID!) { repository(owner:"${OWNER}",name:"${REPO}") { issue(number:$number) { id updatedAt state stateReason milestone { number } title body assignees(first:10) { nodes { login } pageInfo { hasNextPage } } } } node(id:$item) { ... on ProjectV2Item { id fieldValueByName(name:"Status") { ... on ProjectV2ItemFieldSingleSelectValue { name } } } } }`;
    const fresh = await gql(env, freshQuery, {
      number,
      item: current.projectItemId ?? current.id,
    });
    if (
      fresh?.repository?.issue?.id !== current.id ||
      fresh.repository.issue.updatedAt !== v.expectedRevision ||
      fresh.repository.issue.state !== current.state ||
      (fresh.repository.issue.stateReason ?? null) !== current.stateReason ||
      fresh.repository.issue.assignees?.pageInfo?.hasNextPage ||
      (await fingerprint(fresh.repository.issue)) !== v.expectedFingerprint ||
      (changeMilestone &&
        milestoneNumber(fresh.repository.issue) !== v.expectedMilestone) ||
      (current.projectItemId &&
        (!fresh.node?.id ||
          (fresh.node.fieldValueByName?.name ?? null) !== v.expectedStatus))
    )
      throw new ApiError(409, "conflict", { issue: current });
    const completed = [];
    let failure = null;
    try {
      if (Object.keys(patch).length) {
        await api(env, `/repos/${OWNER}/${REPO}/issues/${number}`, {
          method: "PATCH",
          body: patch,
        });
        completed.push("issue");
      }
      if (changeStatus) {
        const clear = v.status === null;
        const query = clear
          ? "mutation ClearStatus($input:ClearProjectV2ItemFieldValueInput!) { clearProjectV2ItemFieldValue(input:$input) { projectV2Item { id } } }"
          : "mutation SetStatus($input:UpdateProjectV2ItemFieldValueInput!) { updateProjectV2ItemFieldValue(input:$input) { projectV2Item { id } } }";
        await gql(env, query, {
          input: {
            projectId: before.meta.id,
            itemId: current.projectItemId,
            fieldId: before.meta.field.id,
            ...(clear ? {} : { value: { singleSelectOptionId: option.id } }),
          },
        });
        completed.push("status");
      }
      if (closeOpenIssue) {
        await api(env, `/repos/${OWNER}/${REPO}/issues/${number}`, {
          method: "PATCH",
          body: { state: "closed", state_reason: closeReason },
        });
        completed.push("close");
      }
      if (reopenRequested) {
        await api(env, `/repos/${OWNER}/${REPO}/issues/${number}`, {
          method: "PATCH",
          body: { state: "open" },
        });
        completed.push("reopen");
      }
      if (changePoints && v.storyPoints !== oldPoints) {
        const path = `/repos/${OWNER}/${REPO}/issues/${number}/issue-field-values`;
        if (v.storyPoints === null)
          await api(env, path + "/49067031", { method: "DELETE" });
        else
          await api(env, path, {
            method: "POST",
            body: {
              issue_field_values: [
                { field_id: 49067031, value: v.storyPoints },
              ],
            },
          });
        completed.push("storyPoints");
      }
      if (changeHours && v.estimateHours !== oldHours) {
        const field = hoursContract(env).id,
          path = `/repos/${OWNER}/${REPO}/issues/${number}/issue-field-values`;
        if (v.estimateHours === null)
          await api(env, path + "/" + field, { method: "DELETE" });
        else
          await api(env, path, {
            method: "POST",
            body: {
              issue_field_values: [{ field_id: field, value: v.estimateHours }],
            },
          });
        completed.push("estimateHours");
      }
      if (changeParent) {
        // replace_parent で「古い親から外す・新しい親へ付ける」を GitHub の 1 要求にする。
        await api(
          env,
          `/repos/${OWNER}/${REPO}/issues/${newParent.number}/sub_issues`,
          {
            method: "POST",
            body: {
              sub_issue_id: subIssueId,
              ...(v.expectedParent === null ? {} : { replace_parent: true }),
            },
          },
        );
        completed.push("parent");
      }
    } catch (e) {
      failure = e;
    }
    let latest;
    try {
      latest = await mutationContext(env, number);
      if (changeHours)
        latest.current.estimateHours = await hourValue(env, number);
      if (changePoints)
        latest.current.storyPoints = await pointValue(env, number);
      if (changeParent) {
        const after = await directParent(env, number, latest.current.id);
        latest.current.parentId = after.id;
        latest.current.parentNumber = after.number;
      }
    } catch (error) {
      const revoked = [
        "scope_not_public",
        "estimate_hours_not_public",
      ].includes(error.code);
      return {
        status: revoked ? 403 : 502,
        data: {
          ok: false,
          error: revoked ? error.code : "readback_failed",
          partial: completed.length > 0,
          ambiguous: true,
          completed,
          issue: null,
          board: null,
        },
      };
    }
    const actual = latest.current;
    const confirmed =
      actual &&
      Object.entries(patch).every(([k, val]) =>
        k === "assignees"
          ? equalUsers(val, actual.assignees)
          : k === "milestone"
            ? milestoneNumber(actual) === val
            : val === actual[k],
      ) &&
      (!changeStatus || actual.status === v.status) &&
      (!closeRequested || actual.state === "CLOSED") &&
      (!reopenRequested || actual.state === "OPEN") &&
      (!closeOpenIssue ||
        (actual.state === "CLOSED" &&
          actual.stateReason === closeReason.toUpperCase())) &&
      (!changePoints || actual.storyPoints === v.storyPoints) &&
      (!changeHours || actual.estimateHours === v.estimateHours) &&
      (!changeParent || actual.parentNumber === v.parent);
    // 古い親から外れたのに新しい親に付いていない。親なしのまま残っていることを示し、再送させない。
    if (
      changeParent &&
      v.expectedParent !== null &&
      actual?.parentNumber === null &&
      // GitHub が断った（未反映が確定）のに親なしなら、外したのは別の操作。部分保存とは言わない。
      (completed.includes("parent") || !!failure?.extra?.uncertain)
    )
      return {
        status: 502,
        data: {
          ok: false,
          error: "parent_detached",
          partial: true,
          ambiguous: !!failure?.extra?.uncertain,
          completed,
          issue: actual,
          board: null,
        },
      };
    if (failure || !confirmed)
      return {
        status: 502,
        data: {
          ok: false,
          error: failure?.code ?? "readback_mismatch",
          partial: completed.length > 0,
          ambiguous: failure ? !!failure.extra?.uncertain : !confirmed,
          completed,
          issue: actual,
          board: null,
        },
      };
    return { status: 200, data: { ok: true, issue: actual, board: null } };
  }
  /**
   * PBI の優先順（Project の共有手動順）を 1 つ動かす（ADR 023）。必ず Project 全体で 1 つの
   * MutationCoordinator を経由して呼ばれる。表示中の順が Project と違えば動かさず競合を返し、
   * 送った後は読み直して確かめる。読み直しで確かめられなければ結果不明として扱う。
   */
  async function readLaneOrder(env) {
    const items = [],
      validatePage = projectPages();
    let after = null,
      projectId = null;
    for (let page = 0; page < 100; page++) {
      const data = await gql(
        env,
        `query LaneOrder($after:String) { repository(owner:"${OWNER}",name:"${REPO}") { isPrivate } organization(login:"${OWNER}") { projectV2(number:${PROJECT}) { id public items(first:100,after:$after,${PROJECT_ORDER}) { nodes { id isArchived content { ... on Issue { id number issueType { name } repository { nameWithOwner } } } } pageInfo { hasNextPage endCursor } } } } }`,
        { after },
      );
      const project = data?.organization?.projectV2;
      if (
        env.AUTH_MODE === "public-temporary" &&
        (data?.repository?.isPrivate !== false || project?.public !== true)
      )
        throw new ApiError(403, "scope_not_public");
      if (!project?.id || (projectId && projectId !== project.id))
        throw new ApiError(502, "project_unavailable");
      projectId = project.id;
      const c = project.items;
      validatePage(c);
      for (const item of c.nodes) {
        if (typeof item?.id !== "string")
          throw new ApiError(502, "project_order_unavailable");
        const own =
          item.content?.repository?.nameWithOwner === `${OWNER}/${REPO}`;
        items.push({
          itemId: item.id,
          contentId: own ? (item.content.id ?? null) : null,
          number: own ? (item.content.number ?? null) : null,
          archived: !!item.isArchived,
          pbi: own && item.content.issueType?.name === "PBI",
        });
      }
      if (!c.pageInfo.hasNextPage) return { projectId, items };
      if (c.pageInfo.endCursor === after)
        throw new ApiError(502, "pagination_error");
      after = c.pageInfo.endCursor;
    }
    throw new ApiError(502, "project_too_large");
  }
  async function moveLane(env, number, v) {
    const before = await readLaneOrder(env);
    const moving = before.items.find((i) => i.number === number && !i.archived);
    if (!moving?.contentId) throw new ApiError(404, "issue_not_in_project");
    if (!moving.pbi) throw new ApiError(400, "lane_move_pbi_only");
    let plan;
    try {
      plan = planLaneMove(
        before.items,
        v.expectedOrder,
        moving.contentId,
        v.direction,
      );
    } catch (e) {
      if (e instanceof LaneOrderError) throw new ApiError(e.status, e.code);
      throw e;
    }
    let failure = null;
    try {
      await gql(
        env,
        "mutation MoveLane($input:UpdateProjectV2ItemPositionInput!) { updateProjectV2ItemPosition(input:$input) { clientMutationId } }",
        {
          input: {
            projectId: before.projectId,
            itemId: plan.itemId,
            ...(plan.afterId ? { afterId: plan.afterId } : {}),
          },
        },
      );
    } catch (e) {
      // 送る前に止まったもの（書き込み停止・token 取得失敗）は確実に未反映。
      if (!e.extra?.uncertain && e.code !== "github_request_failed") throw e;
      failure = e;
    }
    let after;
    try {
      after = await readLaneOrder(env);
    } catch (e) {
      return {
        status: e.code === "scope_not_public" ? 403 : 502,
        data: {
          ok: false,
          error: e.code === "scope_not_public" ? e.code : "readback_failed",
          ambiguous: !failure || !!failure.extra?.uncertain,
        },
      };
    }
    // 画面へ返す順。アーカイブ済みで比較から外した PBI は、元の位置のまま残す。
    const active = after.items
      .filter((i) => !i.archived && v.expectedOrder.includes(i.contentId))
      .map((i) => i.contentId);
    const activeIds = new Set(active);
    const lanes = v.expectedOrder.map((id) =>
      activeIds.has(id) ? active.shift() : id,
    );
    if (
      laneMoveApplied(
        after.items,
        v.expectedOrder,
        moving.contentId,
        v.direction,
      )
    )
      return { status: 200, data: { ok: true, lanes } };
    // GitHub が受け付けたのに順が違う: 同じ間に誰かが別の PBI を動かした。結果は確定している。
    if (!failure)
      return {
        status: 409,
        data: {
          ok: false,
          error: "lane_order_changed",
          ambiguous: false,
          lanes,
        },
      };
    return {
      status: 502,
      data: {
        ok: false,
        error: failure.code ?? "github_unavailable",
        ambiguous: !!failure.extra?.uncertain,
      },
    };
  }
  /**
   * 付箋から Issue を作る（ADR 019）。必ず付箋ごとの MutationCoordinator を経由して呼ばれる。
   * PBI からの子タスク作成（ADR 025）も同じ処理で、PBI ごとの MutationCoordinator を経由する。
   * 作成（種類・親 PBI を同時に指定）→ Project へ追加 → Status の順。作成より後の失敗は
   * 「Issue はできた・一部未完了」として番号を返し、自動でやり直さない（部分保存）。
   */
  async function createFromNote(env, input) {
    const context = await gql(
      env,
      `query NoteIssueContext {
        repository(owner:"${OWNER}",name:"${REPO}") { isPrivate }
        organization(login:"${OWNER}") { projectV2(number:${PROJECT}) { ${META_FIELDS} } }
      }`,
    );
    const meta = context?.organization?.projectV2;
    if (
      env.AUTH_MODE === "public-temporary" &&
      (context?.repository?.isPrivate !== false || meta?.public !== true)
    )
      throw new ApiError(403, "scope_not_public");
    if (!meta?.id || !meta.field?.id)
      throw new ApiError(502, "project_unavailable");
    const option = meta.field.options?.find((o) => o.name === input.status);
    if (!option) throw new ApiError(409, "status_option_missing");
    let parentDatabaseId = null;
    if (input.parent !== null) {
      // 親は REST で読む（無い番号は GraphQL だと汎用のエラーになり、利用者に理由を示せないため）。
      let parent;
      try {
        parent = await api(
          env,
          `/repos/${OWNER}/${REPO}/issues/${input.parent}`,
        );
      } catch (e) {
        if ([404, 410].includes(e.extra?.upstreamStatus))
          throw new ApiError(400, "parent_not_pbi");
        throw e;
      }
      if (
        parent?.number !== input.parent ||
        // 移管された Issue のリダイレクト先（別リポジトリ）を親にしない。
        parent.html_url !==
          `https://github.com/${OWNER}/${REPO}/issues/${input.parent}` ||
        parent.pull_request ||
        parent.type?.name !== "PBI" ||
        !Number.isSafeInteger(parent.id)
      )
        throw new ApiError(400, "parent_not_pbi");
      if (parent.state !== "open") throw new ApiError(400, "parent_closed");
      parentDatabaseId = parent.id;
    }
    // PBI からの作成で見積 h・担当者も決める（#194）。書けないと分かるものは作る前に断る
    // （作ってから「見積だけ書けない」部分保存を、確かめられた理由で起こさない）。
    const setHours = Object.hasOwn(input, "estimateHours");
    const setAssignees = Object.hasOwn(input, "assignees");
    const hoursField = setHours ? (await assertHoursField(env)).id : null;
    // PBI の SP（#240）。検証で PBI だけに絞ってある。書けない構成なら作る前に断る。
    const setPoints = Object.hasOwn(input, "storyPoints");
    if (setPoints) {
      if (input.type !== "PBI")
        throw new ApiError(400, "story_points_pbi_only");
      await assertPointsField(env);
    }
    if (setAssignees) {
      const allowed = new Set(
        (await assignees(env)).map((a) => a.login.toLowerCase()),
      );
      if (input.assignees.some((a) => !allowed.has(a.toLowerCase())))
        throw new ApiError(400, "assignee_not_assignable");
    }
    // ツールバーからの PBI（#225）は Sprint（milestone）も作成と同じ要求で付ける。付け替え（ADR 026）と
    // 同じく、このリポジトリの開いた milestone だけ。無い・閉じていれば作る前に断る。
    const setMilestone = Object.hasOwn(input, "milestone");
    if (setMilestone) {
      const target = (
        await gql(
          env,
          `query MilestoneTarget($number:Int!) { repository(owner:"${OWNER}",name:"${REPO}") { milestone(number:$number) { number state } } }`,
          { number: input.milestone },
        )
      )?.repository?.milestone;
      if (target?.number !== input.milestone)
        throw new ApiError(400, "milestone_not_found");
      if (target.state !== "OPEN") throw new ApiError(400, "milestone_closed");
    }
    let created;
    try {
      created = await api(env, `/repos/${OWNER}/${REPO}/issues`, {
        method: "POST",
        body: {
          title: input.title,
          body: buildNoteIssueBody(input),
          type: input.type,
          ...(parentDatabaseId === null
            ? {}
            : { parent_issue_id: parentDatabaseId }),
          // 担当者は作成と同じ要求で付ける（下の読み直しで確かめる）。
          ...(setAssignees ? { assignees: input.assignees } : {}),
          ...(setMilestone ? { milestone: input.milestone } : {}),
        },
      });
    } catch (e) {
      return {
        status: e.status ?? 502,
        data: {
          ok: false,
          error: e.code ?? "github_unavailable",
          ambiguous: !!e.extra?.uncertain,
        },
      };
    }
    if (
      !Number.isSafeInteger(created?.number) ||
      created.number < 1 ||
      typeof created.node_id !== "string"
    )
      // 201 を受けたが形が読めない。作れたかどうかを番号で示せないので結果不明。
      return {
        status: 502,
        data: { ok: false, error: "github_invalid_response", ambiguous: true },
      };
    const issue = {
      number: created.number,
      url: `https://github.com/${OWNER}/${REPO}/issues/${created.number}`,
      title: input.title,
      type: input.type,
    };
    const failed = [];
    let itemId = null;
    try {
      const added = await gql(
        env,
        "mutation AddNoteIssue($input:AddProjectV2ItemByIdInput!) { addProjectV2ItemById(input:$input) { item { id } } }",
        { input: { projectId: meta.id, contentId: created.node_id } },
      );
      itemId = added?.addProjectV2ItemById?.item?.id ?? null;
    } catch {
      /* 下の読み直しで確かめる */
    }
    if (itemId)
      try {
        await gql(
          env,
          "mutation SetNoteIssueStatus($input:UpdateProjectV2ItemFieldValueInput!) { updateProjectV2ItemFieldValue(input:$input) { projectV2Item { id } } }",
          {
            input: {
              projectId: meta.id,
              itemId,
              fieldId: meta.field.id,
              value: { singleSelectOptionId: option.id },
            },
          },
        );
      } catch {
        /* 下の読み直しで確かめる */
      }
    if (setHours)
      try {
        // 作成から時間がたつので、書く直前にも欄が公開のままか確かめる（非公開になっていれば書かない）。
        await assertHoursField(env);
        await api(
          env,
          `/repos/${OWNER}/${REPO}/issues/${created.number}/issue-field-values`,
          {
            method: "POST",
            body: {
              issue_field_values: [
                { field_id: hoursField, value: input.estimateHours },
              ],
            },
          },
        );
      } catch {
        /* 下の読み直しで確かめる */
      }
    if (setPoints)
      try {
        // 見積 h と同じく、書く直前にも欄が公開のままか確かめる（非公開になっていれば書かない）。
        await assertPointsField(env);
        await api(
          env,
          `/repos/${OWNER}/${REPO}/issues/${created.number}/issue-field-values`,
          {
            method: "POST",
            body: {
              issue_field_values: [
                { field_id: 49067031, value: input.storyPoints },
              ],
            },
          },
        );
      } catch {
        /* 下の読み直しで確かめる */
      }
    // 書き込みの応答ではなく GitHub の現在の状態で、種類・親・Project・Status（・担当者・見積 h・SP）を確かめる。
    try {
      const back = await gql(
        env,
        `query NoteIssueReadback($number:Int!) { repository(owner:"${OWNER}",name:"${REPO}") { issue(number:$number) {
          id issueType { name } parent { number } ${setAssignees ? "assignees(first:10) { nodes { login } }" : ""} ${setMilestone ? "milestone { number }" : ""}
          projectItems(first:20,includeArchived:false) { nodes { isArchived project { id } fieldValueByName(name:"Status") { ... on ProjectV2ItemFieldSingleSelectValue { name } } } }
        } } }`,
        { number: created.number },
      );
      const actual = back?.repository?.issue;
      if (actual?.id !== created.node_id) throw new Error("readback");
      if (actual.issueType?.name !== input.type) failed.push("type");
      if (input.parent !== null && actual.parent?.number !== input.parent)
        failed.push("parent");
      const item = actual.projectItems?.nodes?.find(
        (n) => n?.isArchived === false && n.project?.id === meta.id,
      );
      if (!item) failed.push("project", "status");
      else if (item.fieldValueByName?.name !== input.status)
        failed.push("status");
      if (
        setAssignees &&
        (!Array.isArray(actual.assignees?.nodes) ||
          !equalUsers(input.assignees, actual.assignees.nodes))
      )
        failed.push("assignees");
      if (setMilestone && actual.milestone?.number !== input.milestone)
        failed.push("milestone");
    } catch {
      return {
        status: 502,
        data: {
          ok: false,
          error: "readback_failed",
          partial: true,
          ambiguous: false,
          issue,
          failed: [],
        },
      };
    }
    // 見積 h は Issue の欄の値を読んで確かめる。読めなければ書けたと言わない。
    if (setHours)
      try {
        if ((await hourValue(env, created.number)) !== input.estimateHours)
          failed.push("estimateHours");
      } catch {
        failed.push("estimateHours");
      }
    // SP も Issue の欄の値を読んで確かめる（#240）。読めなければ書けたと言わない。
    if (setPoints)
      try {
        if ((await pointValue(env, created.number)) !== input.storyPoints)
          failed.push("storyPoints");
      } catch {
        failed.push("storyPoints");
      }
    if (failed.length)
      return {
        status: 502,
        data: {
          ok: false,
          error: "partial_issue",
          partial: true,
          ambiguous: false,
          issue,
          failed,
        },
      };
    return { status: 200, data: { ok: true, issue } };
  }
  async function commentScope(env, number) {
    let after = null,
      issueId = null,
      isPbi = false;
    for (let page = 0; page < 100; page++) {
      const data = await gql(
        env,
        `query CommentScope($number:Int!,$after:String) {
        repository(owner:"${OWNER}",name:"${REPO}") { isPrivate issue(number:$number) {
          id number issueType { name } repository { nameWithOwner }
          projectItems(first:100,after:$after,includeArchived:false) { nodes { isArchived project { id } } pageInfo { hasNextPage endCursor } }
        } }
        organization(login:"${OWNER}") { projectV2(number:${PROJECT}) { id public } }
      }`,
        { number, after },
      );
      const repo = data?.repository,
        project = data?.organization?.projectV2,
        issue = repo?.issue;
      if (
        env.AUTH_MODE === "public-temporary" &&
        (repo?.isPrivate !== false || project?.public !== true)
      )
        throw new ApiError(403, "scope_not_public");
      if (!project?.id) throw new ApiError(502, "project_unavailable");
      if (
        !issue?.id ||
        issue.number !== number ||
        issue.repository?.nameWithOwner !== `${OWNER}/${REPO}`
      )
        throw new ApiError(403, "issue_out_of_scope");
      issueId = issue.id;
      isPbi = issue.issueType?.name === "PBI";
      const c = issue.projectItems;
      if (
        !Array.isArray(c?.nodes) ||
        typeof c.pageInfo?.hasNextPage !== "boolean"
      )
        throw new ApiError(502, "issue_membership_unavailable");
      if (
        c.nodes.some(
          (i) => i?.isArchived === false && i.project?.id === project.id,
        )
      )
        return { type: isPbi ? "PBI" : "Task" };
      if (!c.pageInfo.hasNextPage) break;
      if (
        !c.pageInfo.endCursor ||
        c.pageInfo.endCursor === after ||
        page === 99
      )
        throw new ApiError(502, "pagination_error");
      after = c.pageInfo.endCursor;
    }
    // Preserve unfiltered write scope: a same-repository PBI directly referenced
    // by a nonarchived Project Issue is valid even when the PBI is outside Project.
    if (!isPbi) throw new ApiError(403, "issue_out_of_scope");
    after = null;
    for (let page = 0; page < 100; page++) {
      const data = await gql(
        env,
        `query CommentParentScope($after:String,$filter:String!) {
        organization(login:"${OWNER}") { projectV2(number:${PROJECT}) { items(first:100,after:$after,query:$filter,${PROJECT_ORDER}) {
          nodes { isArchived content { ... on Issue { repository { nameWithOwner } parent { id } } } }
          pageInfo { hasNextPage endCursor }
        } } }
      }`,
        {
          after,
          filter: `repo:${OWNER}/${REPO} is:issue parent-issue:${OWNER}/${REPO}#${number}`,
        },
      );
      const c = data?.organization?.projectV2?.items;
      if (
        !Array.isArray(c?.nodes) ||
        typeof c.pageInfo?.hasNextPage !== "boolean"
      )
        throw new ApiError(502, "issue_membership_unavailable");
      if (
        c.nodes.some(
          (i) =>
            i?.isArchived === false &&
            i.content?.repository?.nameWithOwner === `${OWNER}/${REPO}` &&
            i.content.parent?.id === issueId,
        )
      )
        return { type: isPbi ? "PBI" : "Task" };
      if (!c.pageInfo.hasNextPage) break;
      if (
        !c.pageInfo.endCursor ||
        c.pageInfo.endCursor === after ||
        page === 99
      )
        throw new ApiError(502, "pagination_error");
      after = c.pageInfo.endCursor;
    }
    throw new ApiError(403, "issue_out_of_scope");
  }
  function commentHandler(env) {
    return createComments({
      scope: (number) => commentScope(env, number),
      visibility: () => assertPublic(env),
      read: (number, page) =>
        api(
          env,
          `/repos/${OWNER}/${REPO}/issues/${number}/comments?per_page=50&page=${page}`,
        ),
      write: (number, body) =>
        api(env, `/repos/${OWNER}/${REPO}/issues/${number}/comments`, {
          method: "POST",
          body: { body },
        }),
    });
  }
  function commentEditHandler(env) {
    return createCommentEdit({
      scope: (number) => commentScope(env, number),
      visibility: () => assertPublic(env),
      readOne: (id) =>
        api(env, `/repos/${OWNER}/${REPO}/issues/comments/${id}`),
      update: (id, body) =>
        api(env, `/repos/${OWNER}/${REPO}/issues/comments/${id}`, {
          method: "PATCH",
          body: { body },
        }),
    });
  }
  function commentReactionHandler(env) {
    return createCommentReaction({
      scope: (number) => commentScope(env, number),
      visibility: () => assertPublic(env),
      readOne: (id) =>
        api(env, `/repos/${OWNER}/${REPO}/issues/comments/${id}`),
      add: (id, content) =>
        api(env, `/repos/${OWNER}/${REPO}/issues/comments/${id}/reactions`, {
          method: "POST",
          body: { content },
        }),
      remove: (id, reactionId) =>
        api(
          env,
          `/repos/${OWNER}/${REPO}/issues/comments/${id}/reactions/${reactionId}`,
          { method: "DELETE" },
        ),
    });
  }
  // GitHub への送り口。経路を通らずに save()・コメントの write を呼ぶ将来の呼び出しも、
  // この api()/gql() を通る。試験はここで送り先の書き込み停止を確かめる。
  const github = Object.freeze({ api, gql });
  return Object.assign(handleApi, { github });
  async function handleApi(request, env = {}) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) return null;
    try {
      // Routing principal is set only by the Worker (verified member or explicit public mode).
      if (!request.headers.get("x-verified-user-id"))
        throw new ApiError(401, "sign_in_required");
      if (
        request.method === "POST" &&
        request.headers.get("origin") !== url.origin
      )
        throw new ApiError(403, "origin_mismatch");
      const configured = !!(
        env.GITHUB_APP_ID &&
        /^\d+$/.test(String(env.GITHUB_INSTALLATION_ID)) &&
        env.GITHUB_APP_PRIVATE_KEY
      );
      if (url.pathname === "/api/health" && request.method === "GET")
        return reply({
          configured,
          mode: configured ? "github" : "unconfigured",
          ...(env.STORY_POINTS_READ_ENABLED === "true"
            ? { storyPoints: true }
            : {}),
          accessMode:
            env.AUTH_MODE === "public-temporary" ? "public-temporary" : "team",
        });
      // 読み元の切り替え（ADR 032）。"board" のときは、板・バーンダウン・今の Sprint・ベロシティを学校のスクラムの記録から
      // 読み、Issue へ書く経路を閉じる（記録が正本なので、GitHub の Issue を板から直させない）。既定は GitHub。
      if (scrumSource(env) === "board") {
        const scrum = async () => {
          try {
            return await readScrum(env);
          } catch {
            throw new ApiError(503, "scrum_unavailable");
          }
        };
        if (url.pathname === "/api/board" && request.method === "GET") {
          if (
            [...url.searchParams.keys()].some(
              (k) => k !== "milestone" && k !== "closed",
            ) ||
            url.searchParams.getAll("milestone").length > 1 ||
            url.searchParams.getAll("closed").length > 1 ||
            (url.searchParams.has("closed") &&
              url.searchParams.get("closed") !== "recent")
          )
            throw new ApiError(400, "invalid_query");
          const value = url.searchParams.get("milestone");
          if (value !== null && !/^[1-9]\d{0,8}$/.test(value))
            throw new ApiError(400, "invalid_milestone");
          return reply(
            await scrumBoard(await scrum(), env, {
              milestone: value === null ? null : Number(value),
              recentClosed: url.searchParams.get("closed") === "recent",
              now: now(),
            }),
          );
        }
        if (url.pathname === "/api/burndown" && request.method === "GET")
          return reply(
            scrumBurndown(await scrum(), env, {
              now: now(),
              comments: url.searchParams.get("comments") === "1",
            }),
          );
        if (url.pathname === "/api/current-sprint") {
          if (request.method !== "GET")
            throw new ApiError(405, "method_not_allowed");
          if (url.search) throw new ApiError(400, "invalid_query");
          return reply(scrumCurrentSprint(await scrum(), now()));
        }
        if (url.pathname === "/api/velocity") {
          if (request.method !== "GET")
            throw new ApiError(405, "method_not_allowed");
          if (url.search) throw new ApiError(400, "invalid_query");
          try {
            return reply(scrumVelocity(await scrum(), now()));
          } catch (error) {
            if (error instanceof ApiError) throw error;
            throw new ApiError(503, "sprint_catalog_unavailable");
          }
        }
        if (url.pathname === "/api/scope" && request.method === "GET")
          return reply(scrumScope(await scrum(), env));
        if (url.pathname === "/api/milestones") {
          if (request.method !== "GET")
            throw new ApiError(405, "method_not_allowed");
          return reply(scrumMilestones(await scrum()));
        }
        if (url.pathname === "/api/assignees" && request.method === "GET")
          return reply(scrumAssignees(await scrum()));
        if (url.pathname === "/api/story-points" && request.method === "GET") {
          const raw = url.searchParams.get("issues") ?? "";
          if (!/^[1-9]\d{0,8}(,[1-9]\d{0,8}){0,5}$/.test(raw))
            throw new ApiError(400, "invalid_query");
          return reply(
            scrumStoryPoints(await scrum(), raw.split(",").map(Number)),
          );
        }
        // 最終形（オーナー決定、2026-12-09）: board の間は GitHub の Issue・Project に頼らない。Issue 番号の経路
        // （詳細・コメント・リアクション・紐づく PR・作成・並べ替え）と、付箋 / 下書きからの Issue 作成は読みも書きもしない。
        // PR・コミットの跡（/api/open-work、デイリーの活動）は読む。
        // 第 2 段: 板の上の編集（Issue の書き換え・タスク作成・PBI 作成・PBI の並べ替え）は記録へ書く。
        // 要求と応答の形は GitHub へ書くときと同じ（画面の操作は変わらない）。
        const writeMatch = url.pathname.match(
          /^\/api\/(?:issues\/([1-9]\d{0,8})(\/tasks|\/position)?|pbi-drafts\/(d_[a-z0-9]{16,32})\/issue)$/,
        );
        if (request.method === "POST" && writeMatch) {
          if (url.search) throw new ApiError(404, "not_found");
          if (
            !/^application\/json(?:;|$)/i.test(
              request.headers.get("content-type") ?? "",
            )
          )
            throw new ApiError(415, "json_required");
          const raw = await request.text();
          if (raw.length > 70000) throw new ApiError(413, "body_too_large");
          let body;
          try {
            body = JSON.parse(raw);
          } catch {
            throw new ApiError(400, "invalid_json");
          }
          const user = request.headers.get("x-verified-user-id");
          let result;
          if (writeMatch[3] || writeMatch[2] === "/tasks") {
            let input;
            try {
              input = writeMatch[3]
                ? validatePbiCreate(body, writeMatch[3])
                : validatePbiTask(body, Number(writeMatch[1]));
            } catch (e) {
              throw new ApiError(400, e.code ?? "invalid_json");
            }
            result = await scrumCreate(env, user, input);
          } else if (writeMatch[2] === "/position") {
            let input;
            try {
              input = validateLaneMove(body);
            } catch (e) {
              throw new ApiError(e.status ?? 400, e.code ?? "invalid_json");
            }
            result = await scrumMoveLane(
              env,
              user,
              Number(writeMatch[1]),
              input,
            );
          } else {
            validateMutation(body);
            result = await scrumMutation(
              env,
              user,
              Number(writeMatch[1]),
              body,
            );
          }
          return reply(result.data, result.status);
        }
        // 最終形（オーナー決定、2026-12-09）: board の間は GitHub の Issue・Project に頼らない。Issue 番号の残りの経路
        // （詳細・コメント・リアクション・紐づく PR）と、付箋からの Issue 作成は読みも書きもしない。
        // PR・コミットの跡（/api/open-work、デイリーの活動）は読む。
        if (url.pathname.startsWith("/api/issues/"))
          throw new ApiError(
            request.method === "GET" ? 404 : 409,
            request.method === "GET"
              ? "scrum_board_no_issue"
              : "scrum_board_read_only",
          );
        if (
          request.method === "POST" &&
          /^\/api\/team-notes\/[^/]+\/issue$/.test(url.pathname)
        )
          throw new ApiError(409, "scrum_board_read_only");
      }
      if (!configured) throw new ApiError(503, "github_not_configured");
      if (url.pathname === "/api/recent-work") {
        if (request.method !== "GET")
          throw new ApiError(405, "method_not_allowed");
        if (url.search) throw new ApiError(400, "invalid_query");
        return reply(await recentWork(env));
      }
      if (url.pathname === "/api/open-work") {
        if (request.method !== "GET")
          throw new ApiError(405, "method_not_allowed");
        if (url.search) throw new ApiError(400, "invalid_query");
        return reply(await openWork(env));
      }
      if (url.pathname === "/api/current-sprint") {
        if (request.method !== "GET")
          throw new ApiError(405, "method_not_allowed");
        if (url.search) throw new ApiError(400, "invalid_query");
        await assertPublic(env);
        const milestones = await observationMilestones(env, {
          assignmentState: true,
        });
        await assertPublic(env);
        const checked = now();
        return reply({
          ok: true,
          ...currentSprintSelection(milestones, checked),
          checkedAt: new Date(checked).toISOString(),
        });
      }
      if (url.pathname === "/api/velocity") {
        if (request.method !== "GET")
          throw new ApiError(405, "method_not_allowed");
        if (url.search) throw new ApiError(400, "invalid_query");
        // SP は Project の公開 Issue field だけから読む（ボードと同じ検証）。読めなければ 0 にしない。
        if (env.STORY_POINTS_READ_ENABLED !== "true" && !hoursContract(env))
          throw new ApiError(503, "story_points_unavailable");
        const meta = await assertPublic(env, true);
        if (!publicProjectPoints(meta?.pointsField))
          throw new ApiError(503, "story_points_unavailable");
        const checked = now();
        const ended = endedSprints(
          await observationMilestones(env, { assignmentState: true }),
          checked,
        );
        if (!ended) throw new ApiError(503, "sprint_catalog_unavailable");
        const sprints = [];
        for (const sprint of ended) {
          // 終わった Sprint の値は変わりにくいので 5 分だけ使い回す（公開確認は毎回前後で行う）。
          // 匿名の 1 リクエストで GitHub を何十回も呼ばせないため。成功した値だけを持つ。
          const key = `${sprint.number}:${sprint.startAt}:${sprint.endAt}`;
          const hit = velocityCache.get(key);
          if (hit && hit.until > checked) {
            sprints.push({ ...sprint, ...hit.value });
            continue;
          }
          try {
            const value = sprintVelocity(
              await milestoneClosedIssues(env, sprint.number),
              { owner: OWNER, repo: REPO, project: PROJECT },
            );
            for (const [k, v] of velocityCache)
              if (v.until <= checked) velocityCache.delete(k);
            velocityCache.set(key, { until: checked + 5 * 60000, value });
            sprints.push({ ...sprint, ...value });
          } catch (error) {
            if (error.code === "scope_not_public") throw error;
            // 1 つの Sprint が読めなくても、他の Sprint の値は返す。この Sprint は null（0 ではない）。
            sprints.push({ ...sprint, velocity: null });
          }
        }
        await assertPublic(env, true);
        return reply({
          ok: true,
          sprints,
          checkedAt: new Date(checked).toISOString(),
        });
      }
      if (
        request.method === "GET" &&
        url.pathname === "/api/scope" &&
        !url.search
      ) {
        const base = `query ReadScope { repository(owner:"${OWNER}",name:"${REPO}") { isPrivate } organization(login:"${OWNER}") { projectV2(number:${PROJECT}) { ${META_FIELDS} } } }`;
        const data = await optionalPointsQuery(
          env,
          base,
          base.replace(
            META_FIELDS,
            `${META_FIELDS} ${POINT_META} ${hoursContract(env) ? HOURS_META : ""}`,
          ),
        );
        const meta = data?.organization?.projectV2;
        if (
          env.AUTH_MODE === "public-temporary" &&
          (data?.repository?.isPrivate !== false || meta?.public !== true)
        )
          throw new ApiError(403, "scope_not_public");
        if (!meta) throw new ApiError(502, "project_unavailable");
        return reply({
          ok: true,
          scopeKey: JSON.stringify([
            meta.view?.filter ?? null,
            meta.field?.options?.map((o) => o.name) ?? [],
            meta.field?.options?.map((o) => ({
              name: o.name,
              color: o.color ?? null,
            })) ?? [],
            ...(env.STORY_POINTS_READ_ENABLED === "true"
              ? [publicProjectPoints(meta.pointsField)]
              : []),
            ...(hoursContract(env) ? [publicHours(meta.hoursField, env)] : []),
          ]),
        });
      }
      if (request.method === "GET" && url.pathname === "/api/story-points") {
        if (env.STORY_POINTS_READ_ENABLED !== "true")
          return reply({ values: {} });
        const raw = url.searchParams.get("issues");
        if (
          [...url.searchParams.keys()].some((k) => k !== "issues") ||
          url.searchParams.getAll("issues").length !== 1 ||
          !/^[1-9]\d{0,8}(,[1-9]\d{0,8}){0,5}$/.test(raw || "")
        )
          throw new ApiError(400, "invalid_query");
        const numbers = raw.split(",").map(Number);
        if (new Set(numbers).size !== numbers.length)
          throw new ApiError(400, "invalid_query");
        let fieldReadStatus = null;
        const result = await readPublicPbiStoryPoints({
          approved: true,
          fieldId: 49067031,
          // This list is only an input bound. Each Issue is verified before any value read.
          pbis: numbers.map((number) => ({ number, type: "PBI" })),
          assertScope: async () => {
            await assertPublic(env);
            return true;
          },
          getDefinitions: async () => {
            try {
              return await api(env, `/orgs/${OWNER}/issue-fields`);
            } catch (error) {
              fieldReadStatus = error.extra?.upstreamStatus ?? null;
              throw error;
            }
          },
          getValues: async (number, { page, per_page }) => {
            if (page === 1) {
              const scope = await commentScope(env, number);
              if (scope.type !== "PBI")
                throw new ApiError(403, "issue_out_of_scope");
            }
            const path = `/repos/${OWNER}/${REPO}/issues/${number}/issue-field-values?per_page=${per_page}&page=${page}`;
            const result = await api(env, path, { withHeaders: true });
            return {
              data: result.data,
              hasNextPage: storyPointsNextPage(result.link, BASE + path, page),
            };
          },
        });
        return reply({
          ...result,
          ...(fieldReadStatus ? { fieldReadStatus } : {}),
        });
      }
      if (request.method === "GET" && url.pathname === "/api/burndown") {
        const comments = url.searchParams.get("comments") === "1";
        if (!hoursContract(env))
          throw new ApiError(503, "estimate_hours_unavailable");
        let result;
        try {
          // Historical observations never render the editor's assignee picker.
          // Do not let that unrelated REST read delay or fail a complete source.
          result = await board(env, null, true, {
            observation: true,
            comments,
          });
        } catch (error) {
          if (error.code === "scope_not_public") throw error;
          if (
            error instanceof ApiError &&
            (error.code === "github_network_error" ||
              (error.code === "github_request_failed" &&
                [429, 500, 502, 503, 504].includes(
                  error.extra?.upstreamStatus,
                )))
          )
            throw new ApiError(503, "observation_unavailable");
          throw new ApiError(503, "observation_incomplete");
        }
        const output = result.output;
        if (output.scope.estimateHoursVisibility === "not_public")
          throw new ApiError(403, "estimate_hours_not_public");
        if (output.scope.estimateHoursField !== true)
          throw new ApiError(503, "estimate_hours_unavailable");
        const parents = new Map(output.lanes.map((p) => [p.id, p]));
        const children = new Map();
        const seen = new Set(
          [...output.lanes, ...output.tasks].map((i) => i.id),
        );
        for (const t of output.tasks)
          children.set(t.parentId, (children.get(t.parentId) ?? 0) + 1);
        const excludedChildren = [];
        let relationRead = false,
          relationRequests = 0;
        for (const parent of [...output.lanes, ...output.tasks]) {
          if (!Number.isSafeInteger(parent.subIssueCount))
            throw new ApiError(503, "observation_incomplete");
          if (parent.subIssueCount === (children.get(parent.id) ?? 0)) continue;
          relationRead = true;
          // A complete Project query may intentionally omit a non-member child.
          // Verify that distinction; a missing in-Project child remains an incomplete observation.
          let after = null,
            count = 0,
            excluded = 0,
            complete = false;
          const childIds = new Set();
          for (let page = 0; page < 20; page++) {
            if (++relationRequests > 20)
              throw new ApiError(503, "observation_incomplete");
            const data = await gql(
              env,
              `query ObservationChildren($number:Int!,$after:String) { repository(owner:"${OWNER}",name:"${REPO}") { issue(number:$number) { id subIssues(first:100,after:$after) { nodes { id issueType { name } subIssuesSummary { total } repository { nameWithOwner } projectItems(first:100,includeArchived:false) { nodes { isArchived project { id } } pageInfo { hasNextPage } } } pageInfo { hasNextPage endCursor } } } } }`,
              { number: parent.number, after },
            );
            const issue = data?.repository?.issue,
              c = issue?.subIssues;
            if (
              issue?.id !== parent.id ||
              !Array.isArray(c?.nodes) ||
              typeof c.pageInfo?.hasNextPage !== "boolean"
            )
              throw new ApiError(503, "observation_incomplete");
            for (const child of c.nodes) {
              if (
                !child?.id ||
                childIds.has(child.id) ||
                !child.repository?.nameWithOwner
              )
                throw new ApiError(503, "observation_incomplete");
              childIds.add(child.id);
              count++;
              if (seen.has(child.id)) continue;
              if (child.issueType?.name === "PBI") continue;
              // An omitted intermediate node may hide an in-Project leaf.
              // Only a positively verified leaf can be excluded safely.
              if (child.subIssuesSummary?.total !== 0)
                throw new ApiError(503, "observation_incomplete");
              if (child.repository.nameWithOwner !== `${OWNER}/${REPO}`) {
                excluded++;
                continue;
              }
              const membership = child.projectItems;
              if (
                !Array.isArray(membership?.nodes) ||
                membership.pageInfo?.hasNextPage !== false ||
                membership.nodes.some(
                  (p) => !p?.project?.id || typeof p.isArchived !== "boolean",
                )
              )
                throw new ApiError(503, "observation_incomplete");
              if (
                membership.nodes.some(
                  (p) => !p.isArchived && p.project.id === result.meta.id,
                )
              )
                throw new ApiError(503, "observation_incomplete");
              excluded++;
            }
            if (!c.pageInfo.hasNextPage) {
              complete = true;
              break;
            }
            if (
              typeof c.pageInfo.endCursor !== "string" ||
              !c.pageInfo.endCursor ||
              c.pageInfo.endCursor === after
            )
              throw new ApiError(503, "observation_incomplete");
            after = c.pageInfo.endCursor;
          }
          if (!complete || count !== parent.subIssueCount)
            throw new ApiError(503, "observation_incomplete");
          if (excluded)
            excludedChildren.push({
              milestone: (
                parent.milestone ?? parents.get(parent.lane)?.milestone
              )?.number,
              count: excluded,
            });
        }
        if (relationRead) {
          const final = await assertPublic(env, true);
          const visibility = hoursVisibility(final?.hoursField, env);
          if (visibility !== "public")
            throw new ApiError(
              visibility === "not_public" ? 403 : 503,
              visibility === "not_public"
                ? "estimate_hours_not_public"
                : "estimate_hours_unavailable",
            );
        }
        const tasks = output.tasks
          .filter((t) => t.type !== "PBI" && t.subIssueCount === 0)
          .map((t) => ({
            id: t.id,
            parent: t.parentId,
            pbi: t.lane,
            estimate: t.estimateHours,
            status: t.status,
            state: t.state,
            stateReason: t.stateReason,
            complete:
              t.status !== "見送り" &&
              !(
                t.state === "CLOSED" &&
                ["NOT_PLANNED", "DUPLICATE"].includes(t.stateReason)
              ) &&
              (t.status === "完了" ||
                (t.state === "CLOSED" && t.stateReason === "COMPLETED")),
            milestone: (t.milestone ?? parents.get(t.lane)?.milestone)?.number,
          }));
        if (tasks.some((t) => t.estimate === undefined))
          throw new ApiError(503, "observation_incomplete");
        const observed = new Set(
          tasks.filter((t) => t.milestone).map((t) => t.id),
        );
        return reply({
          ok: true,
          scope: output.scope.viewFilter,
          observedAt: output.fetchedAt,
          milestones: output.scope.milestones.map((m) => ({
            number: m.number,
            title: m.title,
            dueOn: m.dueOn ?? null,
            ...(m.assignmentWindow
              ? { assignmentWindow: m.assignmentWindow }
              : {}),
          })),
          tasks: tasks.filter((t) => t.milestone),
          excludedChildren: excludedChildren.filter((v) => v.milestone),
          // 観測の記録・署名には入れない（コメントのたびに観測が増えないように）。
          // 1 件でも読めなければ全体を null にし、「新しいコメント 0 件」と断定させない。
          ...(comments
            ? {
                // 観測の tasks（milestone 付きの末端作業）と同じ集合だけ返す。
                commentActivity: (() => {
                  const ids = new Set(
                    tasks.filter((t) => t.milestone).map((t) => t.id),
                  );
                  const leaves = output.tasks.filter((t) => ids.has(t.id));
                  return leaves.every((t) => t.lastCommentAt !== undefined)
                    ? Object.fromEntries(
                        leaves.map((t) => [t.id, t.lastCommentAt]),
                      )
                    : null;
                })(),
              }
            : {}),
          // 表示用の Issue 番号（途中で Sprint から抜けた作業の #番号）。観測には保存しない。
          refs: Object.fromEntries(
            output.tasks
              .filter(
                (t) => observed.has(t.id) && Number.isSafeInteger(t.number),
              )
              .map((t) => [t.id, t.number]),
          ),
        });
      }
      if (request.method === "GET" && url.pathname === "/api/board") {
        if (
          [...url.searchParams.keys()].some(
            (k) => k !== "milestone" && k !== "closed",
          ) ||
          url.searchParams.getAll("milestone").length > 1 ||
          url.searchParams.getAll("closed").length > 1 ||
          (url.searchParams.has("closed") &&
            url.searchParams.get("closed") !== "recent")
        )
          throw new ApiError(400, "invalid_query");
        const value = url.searchParams.get("milestone");
        if (value !== null && !/^[1-9]\d{0,8}$/.test(value))
          throw new ApiError(400, "invalid_milestone");
        const result = await board(
          env,
          value === null ? null : Number(value),
          true,
          { recentClosed: url.searchParams.get("closed") === "recent" },
        );
        const response = reply(result.output);
        response.headers.set("Server-Timing", result.timings.join(", "));
        return response;
      }
      if (
        request.method === "GET" &&
        url.pathname === "/api/assignees" &&
        !url.search
      ) {
        await assertPublic(env);
        const options = await assignees(env);
        await assertPublic(env);
        return reply({ assigneeOptions: options });
      }
      // 詳細の Sprint 選択（#186）の候補。このリポジトリの開いた milestone だけ（読み取りだけ）。
      if (url.pathname === "/api/milestones") {
        if (request.method !== "GET")
          throw new ApiError(405, "method_not_allowed");
        if (url.search) throw new ApiError(400, "invalid_query");
        await assertPublic(env);
        const all = await observationMilestones(env, { assignmentState: true });
        await assertPublic(env);
        return reply({
          milestones: all
            .filter((m) => m.state === "OPEN")
            .map((m) => ({
              number: m.number,
              title: m.title,
              dueOn: m.dueOn ?? null,
            })),
        });
      }
      const linkedMatch = url.pathname.match(
        /^\/api\/issues\/([1-9]\d{0,8})\/pull-requests$/,
      );
      if (linkedMatch && request.method === "GET") {
        const after = url.searchParams.get("after");
        if (
          [...url.searchParams.keys()].some((k) => k !== "after") ||
          url.searchParams.getAll("after").length > 1 ||
          (after !== null && !/^[A-Za-z0-9_+/=-]{1,500}$/.test(after))
        )
          throw new ApiError(400, "invalid_query");
        const number = Number(linkedMatch[1]);
        await commentScope(env, number);
        const data = await gql(
          env,
          `query LinkedPullRequests($number:Int!,$after:String) {
          repository(owner:"${OWNER}",name:"${REPO}") { isPrivate issue(number:$number) { number
            closedByPullRequestsReferences(first:50,after:$after,includeClosedPrs:true,excludeUserLinked:false) {
              nodes { number title url state isDraft repository { nameWithOwner isPrivate } }
              pageInfo { hasNextPage endCursor }
            }
          } }
        }`,
          { number, after },
        );
        if (data?.repository?.isPrivate !== false)
          throw new ApiError(403, "scope_not_public");
        if (data?.repository?.issue?.number !== number)
          throw new ApiError(404, "issue_out_of_scope");
        const result = normalizeLinkedPrs(
          data.repository.issue.closedByPullRequestsReferences,
        );
        await assertPublic(env);
        return reply({ ...result, fetchedAt: new Date().toISOString() });
      }
      const noteIssue = url.pathname.match(
        /^\/api\/team-notes\/(n_[a-z0-9]{8,32})\/issue$/,
      );
      if (noteIssue) {
        if (request.method !== "POST" || url.search)
          throw new ApiError(404, "not_found");
        // 付箋の Issue 化も GitHub への書き込み。停止中（dev）は GitHub を読む前に止める。
        assertGithubWritable(env);
        if (
          !/^application\/json(?:;|$)/i.test(
            request.headers.get("content-type") ?? "",
          )
        )
          throw new ApiError(415, "json_required");
        const raw = await request.text();
        if (raw.length > 70000) throw new ApiError(413, "body_too_large");
        let input;
        try {
          input = validateNoteIssue(JSON.parse(raw));
        } catch (e) {
          throw new ApiError(400, e.code ?? "invalid_json");
        }
        if (input.noteId !== noteIssue[1])
          throw new ApiError(400, "invalid_note");
        const result = await createFromNote(env, input);
        return reply(result.data, result.status);
      }
      const pbiTask = url.pathname.match(
        /^\/api\/issues\/([1-9]\d{0,8})\/tasks$/,
      );
      if (pbiTask) {
        if (request.method !== "POST" || url.search)
          throw new ApiError(404, "not_found");
        // PBI からの子タスク作成（ADR 025）も GitHub への書き込み。停止中（dev）は GitHub を読む前に止める。
        assertGithubWritable(env);
        if (
          !/^application\/json(?:;|$)/i.test(
            request.headers.get("content-type") ?? "",
          )
        )
          throw new ApiError(415, "json_required");
        const raw = await request.text();
        if (raw.length > 70000) throw new ApiError(413, "body_too_large");
        let input;
        try {
          input = validatePbiTask(JSON.parse(raw), Number(pbiTask[1]));
        } catch (e) {
          throw new ApiError(400, e.code ?? "invalid_json");
        }
        // 作成・Project・Status・親の確かめは付箋からの作成と同じ処理を使う。
        const result = await createFromNote(env, input);
        return reply(result.data, result.status);
      }
      const pbiCreate = url.pathname.match(
        /^\/api\/pbi-drafts\/(d_[a-z0-9]{16,32})\/issue$/,
      );
      if (pbiCreate) {
        if (request.method !== "POST" || url.search)
          throw new ApiError(404, "not_found");
        // ツールバーからの PBI 作成（#225、ADR 027）も GitHub への書き込み。停止中（dev）は GitHub を読む前に止める。
        assertGithubWritable(env);
        if (
          !/^application\/json(?:;|$)/i.test(
            request.headers.get("content-type") ?? "",
          )
        )
          throw new ApiError(415, "json_required");
        const raw = await request.text();
        if (raw.length > 70000) throw new ApiError(413, "body_too_large");
        let input;
        try {
          input = validatePbiCreate(JSON.parse(raw), pbiCreate[1]);
        } catch (e) {
          throw new ApiError(400, e.code ?? "invalid_json");
        }
        // 作成・Project・Status・読み直しは付箋からの PBI と同じ処理を使う。
        const result = await createFromNote(env, input);
        return reply(result.data, result.status);
      }
      const laneMove = url.pathname.match(
        /^\/api\/issues\/([1-9]\d{0,8})\/position$/,
      );
      if (laneMove) {
        if (request.method !== "POST" || url.search)
          throw new ApiError(404, "not_found");
        // 優先順の並べ替えも GitHub への書き込み。停止中（dev）は GitHub を読む前に止める。
        assertGithubWritable(env);
        if (
          !/^application\/json(?:;|$)/i.test(
            request.headers.get("content-type") ?? "",
          )
        )
          throw new ApiError(415, "json_required");
        const raw = await request.text();
        if (raw.length > 70000) throw new ApiError(413, "body_too_large");
        let input;
        try {
          input = validateLaneMove(JSON.parse(raw));
        } catch (e) {
          throw new ApiError(400, e.code ?? "invalid_json");
        }
        const result = await moveLane(env, Number(laneMove[1]), input);
        return reply(result.data, result.status);
      }
      const commentMatch = url.pathname.match(
        /^\/api\/issues\/([1-9]\d{0,8})\/comments$/,
      );
      if (commentMatch && request.method === "GET")
        return await commentHandler(env)(request, Number(commentMatch[1]));
      // 自分のコメントの編集（#184）。POST だけ。投稿者の照合は Issue の DO が先に行う。
      const commentEdit = url.pathname.match(
        /^\/api\/issues\/([1-9]\d{0,8})\/comments\/([1-9]\d{0,14})$/,
      );
      // コメントのリアクションの付け外し（#232）。POST だけ。利用者ごとの記録は Issue の DO が先に行う。
      const commentReaction = url.pathname.match(
        /^\/api\/issues\/([1-9]\d{0,8})\/comments\/([1-9]\d{0,14})\/reactions$/,
      );
      const match =
        commentMatch ||
        commentEdit ||
        commentReaction ||
        url.pathname.match(/^\/api\/issues\/([1-9]\d{0,8})$/);
      if (request.method !== "POST" || !match || url.search)
        throw new ApiError(404, "not_found");
      // GitHub への書き込みは全てこの POST /api/issues/:n(/comments(/:id(/reactions))) から入る。停止中は GitHub を読む前に止める。
      assertGithubWritable(env);
      if (
        !/^application\/json(?:;|$)/i.test(
          request.headers.get("content-type") ?? "",
        )
      )
        throw new ApiError(415, "json_required");
      if (Number(request.headers.get("content-length")) > 70000)
        throw new ApiError(413, "body_too_large");
      const reader = request.body?.getReader();
      if (!reader) throw new ApiError(400, "invalid_json");
      let chunks = [],
        size = 0;
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 70000) {
          await reader.cancel();
          throw new ApiError(413, "body_too_large");
        }
        chunks.push(value);
      }
      let v;
      try {
        const buf = new Uint8Array(size);
        let at = 0;
        for (const c of chunks) {
          buf.set(c, at);
          at += c.length;
        }
        v = JSON.parse(new TextDecoder().decode(buf));
      } catch {
        throw new ApiError(400, "invalid_json");
      }
      if (commentReaction) {
        try {
          validateCommentReaction(v, { internal: true });
        } catch {
          throw new ApiError(400, "invalid_reaction");
        }
        const id = Number(commentReaction[2]);
        if (!Number.isSafeInteger(id))
          throw new ApiError(400, "invalid_reaction");
        return await commentReactionHandler(env)(
          Number(commentReaction[1]),
          id,
          v,
        );
      }
      if (commentEdit) {
        try {
          validateCommentEdit(v);
        } catch {
          throw new ApiError(400, "invalid_comment");
        }
        const id = Number(commentEdit[2]);
        if (!Number.isSafeInteger(id))
          throw new ApiError(400, "invalid_comment");
        return await commentEditHandler(env)(Number(commentEdit[1]), id, v);
      }
      if (commentMatch) {
        try {
          validateComment(v);
        } catch {
          throw new ApiError(400, "invalid_comment");
        }
        return await commentHandler(env)(request, Number(commentMatch[1]), v);
      }
      validateMutation(v);
      const number = Number(match[1]),
        user = request.headers.get("x-verified-user-id"),
        key = `${user}:${v.requestId}`,
        fingerprint = JSON.stringify([
          number,
          ...Object.keys(v)
            .sort()
            .map((k) => [k, v[k]]),
        ]);
      for (const [k, r] of requests) if (r.until < now()) requests.delete(k);
      const prior = requests.get(key);
      if (prior) {
        if (prior.fingerprint !== fingerprint)
          throw new ApiError(409, "request_id_reused");
        if (prior.pending) throw new ApiError(409, "request_in_flight");
        return reply(prior.result.data, prior.result.status);
      }
      if (locks.has(number)) throw new ApiError(409, "issue_in_flight");
      if (requests.size >= 1000) throw new ApiError(503, "request_capacity");
      const record = {
        fingerprint,
        pending: true,
        until: now() + 15 * 60 * 1000,
      };
      requests.set(key, record);
      locks.add(number);
      try {
        record.result = await save(env, number, v);
      } catch (e) {
        record.result = {
          status: e.status ?? 502,
          data: {
            ok: false,
            error: e.code ?? "github_unavailable",
            ...e.extra,
          },
        };
      } finally {
        record.pending = false;
        locks.delete(number);
      }
      return reply(record.result.data, record.result.status);
    } catch (e) {
      if (
        url.pathname === "/api/current-sprint" &&
        request.method === "GET" &&
        (e.status ?? 502) >= 500
      )
        return reply(
          {
            ok: false,
            error: e.code ?? "github_unavailable",
            currentSprint: null,
            status: "unavailable",
            checkedAt: new Date(now()).toISOString(),
          },
          503,
        );
      return reply(
        { ok: false, error: e.code ?? "github_unavailable", ...e.extra },
        e.status ?? 502,
      );
    }
  }
}
export const handleApi = createHandler();
