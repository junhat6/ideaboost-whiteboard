/**
 * 付箋を GitHub Issue にする要求の検証と本文の組み立て（ADR 019）。
 * GitHub を呼ばない純粋な関数だけを置き、Worker・DO・試験で同じ判定を使う。
 * 本文の形は engineer-first/idea-boost の docs/team/issue-writing.md に合わせる:
 * PBI は見出しなしの冒頭ストーリー → `## Why` → 任意の欄、Task は `## Why` → 任意の欄。
 */
export const NOTE_ISSUE_TYPES = ["Task", "PBI"];
/** 作るときに選べる Status。完了・見送りで作ることはない。 */
export const NOTE_ISSUE_STATUSES = [
  "未整理",
  "壁打ち中",
  "着手可能",
  "作業中",
  "レビュー中",
];
export const NOTE_ISSUE_TITLE_MAX = 256;
export const NOTE_ISSUE_FIELD_MAX = 10000;
const NOTE_ID = /^n_[a-z0-9]{8,32}$/;
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
/** Task を作るときに一緒に決める任意の欄（#194・#196）。PBI は見積を SP で持つので受けない。 */
const PLAN_KEYS = ["estimateHours", "assignees"];
/**
 * PBI を作るときに一緒に決める任意の Story points（#240）。値はボードの SP 入力と同じ尺度
 * （web/estimate-input.js の STORY_POINT_SCALE）。Task には受けない（見積は h で持つ）。
 */
export const NOTE_ISSUE_STORY_POINTS = [0.1, 1, 2, 3, 5, 8, 13];
const REQUEST_ID = /^[A-Za-z0-9_-]{16,100}$/;

/** 種類ごとの欄。required は GitHub の Issue Forms の必須欄と同じ。 */
export const NOTE_ISSUE_FIELDS = {
  PBI: [
    { key: "story", heading: null, required: true },
    { key: "why", heading: "Why", required: true },
    { key: "experience", heading: "ユーザーに提供する体験", required: false },
    { key: "notes", heading: "補足", required: false },
  ],
  Task: [
    { key: "why", heading: "Why", required: true },
    { key: "how", heading: "How", required: false },
    { key: "acceptance", heading: "作業完了条件", required: false },
    { key: "notes", heading: "関連Issue・補足", required: false },
  ],
};
const ALL_KEYS = new Set([
  "requestId",
  "noteId",
  "type",
  "title",
  "status",
  "parent",
  "storyPoints",
  ...PLAN_KEYS,
  ...Object.values(NOTE_ISSUE_FIELDS).flatMap((f) => f.map((x) => x.key)),
]);

function fail(code) {
  const e = new Error(code);
  e.code = code;
  throw e;
}

/** 欄の文。改行は残し、CRLF をそろえ、制御文字を除く。空なら ""。 */
function text(value) {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") fail("invalid_fields");
  return (
    value
      .replace(/\r\n?/g, "\n")
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/g, "")
      .trim()
  );
}

/**
 * 要求を検証し、正規化した値を返す。不正なら code 付きの Error を投げる。
 * 種類に無い欄（Task の story など）は受け付けない（黙って捨てない）。
 */
export function validateNoteIssue(v) {
  if (!v || typeof v !== "object" || Array.isArray(v)) fail("invalid_fields");
  if (Object.keys(v).some((k) => !ALL_KEYS.has(k))) fail("invalid_fields");
  if (typeof v.requestId !== "string" || !REQUEST_ID.test(v.requestId))
    fail("invalid_request_id");
  if (typeof v.noteId !== "string" || !NOTE_ID.test(v.noteId))
    fail("invalid_note");
  if (!NOTE_ISSUE_TYPES.includes(v.type)) fail("invalid_type");
  const fields = NOTE_ISSUE_FIELDS[v.type];
  const allowed = new Set(fields.map((f) => f.key));
  for (const k of Object.keys(v))
    if (
      !["requestId", "noteId", "type", "title", "status", "parent"].includes(
        k,
      ) &&
      !allowed.has(k) &&
      !(v.type === "Task" && PLAN_KEYS.includes(k)) &&
      !(v.type === "PBI" && k === "storyPoints")
    )
      fail("invalid_fields");
  const plan = validatePlan(v);
  // SP は選んだときだけ（null で「未設定」を言い直さない。作るときの未設定は欄ごと送らない）。
  if (Object.hasOwn(v, "storyPoints")) {
    if (!NOTE_ISSUE_STORY_POINTS.includes(v.storyPoints))
      fail("invalid_story_points");
    plan.storyPoints = v.storyPoints;
  }
  const title =
    typeof v.title === "string" ? v.title.replace(/\s+/g, " ").trim() : "";
  if (!title || title.length > NOTE_ISSUE_TITLE_MAX) fail("invalid_title");
  if (!NOTE_ISSUE_STATUSES.includes(v.status)) fail("invalid_status");
  let parent = null;
  if (v.parent !== undefined && v.parent !== null) {
    if (v.type !== "Task") fail("parent_task_only");
    if (!Number.isSafeInteger(v.parent) || v.parent < 1) fail("invalid_parent");
    parent = v.parent;
  }
  const values = {};
  for (const f of fields) {
    const value = text(v[f.key]);
    if (value.length > NOTE_ISSUE_FIELD_MAX) fail("field_too_long");
    if (f.required && !value) fail("required_" + f.key);
    values[f.key] = value;
  }
  return {
    requestId: v.requestId,
    noteId: v.noteId,
    type: v.type,
    title,
    status: v.status,
    parent,
    values,
    ...plan,
  };
}

/**
 * 見積 h と担当者（任意）。未指定は欄ごと返さない（null・空配列で「未設定」を言い直さない）。
 * 付箋からの Task と PBI からの Task で同じ判定を使う。
 */
function validatePlan(v) {
  const plan = {};
  if (Object.hasOwn(v, "estimateHours")) {
    const h = v.estimateHours;
    if (!(typeof h === "number" && Number.isFinite(h) && h >= 0 && h <= 1000))
      fail("invalid_estimate_hours");
    plan.estimateHours = h;
  }
  if (Object.hasOwn(v, "assignees")) {
    const a = v.assignees;
    if (
      !Array.isArray(a) ||
      a.length < 1 ||
      a.length > 10 ||
      a.some((x) => typeof x !== "string" || !LOGIN.test(x)) ||
      new Set(a.map((x) => x.toLowerCase())).size !== a.length
    )
      fail("invalid_assignees");
    plan.assignees = [...a];
  }
  return plan;
}

/** 検証済みの値から Issue 本文（Markdown）を作る。空の任意欄は見出しごと出さない。 */
export function buildNoteIssueBody({ type, values }) {
  return NOTE_ISSUE_FIELDS[type]
    .filter((f) => values[f.key])
    .map((f) =>
      f.heading ? `## ${f.heading}\n\n${values[f.key]}` : values[f.key],
    )
    .join("\n\n");
}

const PBI_TASK_KEYS = new Set([
  "requestId",
  "title",
  "status",
  ...PLAN_KEYS,
  ...NOTE_ISSUE_FIELDS.Task.map((f) => f.key),
]);

/**
 * PBI からその場で子タスクを作る要求（ADR 025）。経路の PBI 番号が親になり、種類は Task に固定する。
 * 欄・見積 h・担当者と本文の形は付箋からの Task と同じ（validateNoteIssue に任せる）。親・種類・付箋 ID は
 * 本文で受け付けない（経路と食い違う親を黙って選ばない）。
 */
export function validatePbiTask(v, pbi) {
  if (!Number.isSafeInteger(pbi) || pbi < 1) fail("invalid_parent");
  if (!v || typeof v !== "object" || Array.isArray(v)) fail("invalid_fields");
  if (Object.keys(v).some((k) => !PBI_TASK_KEYS.has(k))) fail("invalid_fields");
  // noteId は付箋の検証を通すための仮の値。受領や本文には使わない。
  const input = validateNoteIssue({
    ...v,
    noteId: "n_pbitask0",
    type: "Task",
    parent: pbi,
  });
  return { ...input, noteId: null };
}

/** ツールバーから作る PBI の下書き ID（#225）。画面が下書きごとに作り、DO の鍵にする。 */
const PBI_DRAFT_ID = /^d_[a-z0-9]{16,32}$/;
const PBI_CREATE_KEYS = new Set([
  "requestId",
  "draftId",
  "title",
  "status",
  "milestone",
  "storyPoints",
  ...NOTE_ISSUE_FIELDS.PBI.map((f) => f.key),
]);

/**
 * ツールバーから付箋を経ずに PBI を作る要求（#225、ADR 027）。欄と本文の形は付箋からの PBI と同じ
 * （validateNoteIssue に任せる）。種類は PBI に固定し、親・付箋 ID・Task の欄・見積 h・担当者は受けない。
 * 任意の `milestone`（Sprint、開いた milestone の番号）と `storyPoints`（#240、付箋からの PBI と同じ判定）を
 * 受ける。未指定は欄ごと返さない。
 */
export function validatePbiCreate(v, draftId) {
  if (typeof draftId !== "string" || !PBI_DRAFT_ID.test(draftId))
    fail("invalid_draft");
  if (!v || typeof v !== "object" || Array.isArray(v)) fail("invalid_fields");
  if (Object.keys(v).some((k) => !PBI_CREATE_KEYS.has(k)))
    fail("invalid_fields");
  if (v.draftId !== draftId) fail("invalid_draft");
  const milestone = {};
  if (Object.hasOwn(v, "milestone")) {
    if (!Number.isSafeInteger(v.milestone) || v.milestone < 1)
      fail("invalid_milestone");
    milestone.milestone = v.milestone;
  }
  const rest = { ...v };
  delete rest.draftId;
  delete rest.milestone;
  // noteId は付箋の検証を通すための仮の値。受領や本文には使わない。
  const input = validateNoteIssue({
    ...rest,
    noteId: "n_pbicreate0",
    type: "PBI",
  });
  return { ...input, noteId: null, draftId, ...milestone };
}
