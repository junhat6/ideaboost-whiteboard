/**
 * 板の上の編集を学校のスクラムの記録へ書く（ADR 032 の第 2 段）。`SCRUM_SOURCE=board` のときだけ使う。
 *
 * 画面は今までどおり GitHub の書き込みと同じ要求（POST /api/issues/:n・/api/issues/:n/tasks・/api/pbi-drafts/:id/issue・
 * /api/issues/:n/position）を送り、ここで記録の操作（ScrumStore の ops）に直して 1 回で書く。応答も今と同じ形で返すので、
 * 画面の操作は増えない。Issue ごと・作成ごと・並べ替えの DO の列（worker/coordinator.ts）を通ってから届くのも同じ。
 *
 * - 前提（題・本文・担当の印、版、Status、開閉、SP・見積もり・親・Sprint）が今の記録と違えば書かずに 409 conflict。
 *   記録の版（revision）も ops に付け、読んでから書くまでの間の変更も競合にする。
 * - 書いたかどうか分からない（DO への呼び出しが途中で失敗した）ときは ambiguous で返し、自動で送り直さない。
 * - requestId は利用者ごとに記録の requestId へ写す（同じ要求の送り直しは記録でも二重にならない）。
 */
import { buildNoteIssueBody } from "./note-issue.mjs";
import { LaneOrderError, movedOrder } from "./lane-order.mjs";
import {
  SCRUM_STORE_NAME,
  displayNumber,
  itemFingerprint,
  laneId,
  scrumIssue,
} from "./scrum-source.mjs";

const store = (env) => env.SCRUM.getByName(SCRUM_STORE_NAME);
const fail = (status, error, extra = {}) => ({
  status,
  data: { ok: false, error, ...extra },
});

/** 画面の requestId（利用者ごと）を記録の requestId（英数字・_・- の 80 文字まで）に写す。 */
async function requestKey(kind, user, requestId) {
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`${kind}:${user}:${requestId}`),
  );
  return (
    "ui-" +
    [...new Uint8Array(hash)]
      .slice(0, 24)
      .map((n) => n.toString(16).padStart(2, "0"))
      .join("")
  );
}
const actorOf = (user) =>
  /^[A-Za-z0-9:_.-]{1,80}$/.test(user ?? "") ? user : "member";

const all = (snap) => [...snap.pbis, ...snap.tasks];
const byNumber = (snap, number) =>
  all(snap).find((i) => displayNumber(i) === number) ?? null;

/** 記録の誤りを画面の誤りの名前に直す（画面が今の文言で示せるように）。 */
function storeError(result) {
  const map = {
    conflict: [409, "conflict"],
    sprint_not_found: [400, "invalid_milestone"],
    pbi_not_found: [400, "parent_not_pbi"],
    kind_mismatch: [400, "parent_not_pbi"],
    items_full: [507, "scrum_full"],
  };
  const [status, error] = map[result.error] ?? [400, result.error];
  return { status, error };
}

async function apply(env, actor, requestId, ops) {
  try {
    return await store(env).apply(actor, requestId, ops);
  } catch {
    return null;
  }
}

/**
 * POST /api/issues/:n（validateMutation を通った値）。題・本文・担当・Status・Close / 再開・SP・見積もり・親・Sprint。
 */
export async function scrumMutation(env, user, number, v) {
  const snap = await store(env).read({});
  const item = byNumber(snap, number);
  if (!item) return fail(404, "issue_not_in_project");
  const current = await scrumIssue(snap, env, item);
  const conflict = () => fail(409, "conflict", { issue: current });
  if (
    current.revision !== v.expectedRevision ||
    current.status !== v.expectedStatus ||
    current.fingerprint !== v.expectedFingerprint
  )
    return conflict();
  const closeRequested = v.status === "完了" || v.close === true;
  if (
    (closeRequested || v.reopen === true) &&
    (v.expectedState !== current.state ||
      v.expectedStateReason !== current.stateReason)
  )
    return conflict();
  const fields = {};
  if ("storyPoints" in v) {
    if (item.kind !== "pbi") return fail(400, "story_points_pbi_only");
    if (item.points !== v.expectedStoryPoints) return conflict();
    fields.points = v.storyPoints;
  }
  if ("estimateHours" in v) {
    if (item.kind !== "task") return fail(400, "estimate_hours_work_only");
    if (item.estimate !== v.expectedEstimateHours) return conflict();
    fields.estimate = v.estimateHours;
  }
  if ("parent" in v) {
    if (item.kind !== "task") return fail(400, "parent_work_only");
    const old = snap.pbis.find((p) => p.id === item.pbi);
    if ((old ? displayNumber(old) : null) !== v.expectedParent)
      return conflict();
    const next = byNumber(snap, v.parent);
    if (!next || next.kind !== "pbi") return fail(400, "parent_not_pbi");
    fields.pbi = next.id;
  }
  if ("milestone" in v) {
    if ((current.milestone?.number ?? null) !== v.expectedMilestone)
      return conflict();
    if (
      v.milestone !== null &&
      !snap.sprints.some((s) => s.number === v.milestone)
    )
      return fail(400, "invalid_milestone");
    fields.sprint = v.milestone;
  }
  for (const k of ["title", "body"]) if (k in v) fields[k] = v[k];
  if ("assignees" in v)
    fields.assignees = v.assignees.map((a) => a.toLowerCase());
  // 完了は Close と同じ（GitHub の書き込みと同じく、完了にすると completed で閉じる）。
  if ("status" in v && v.status !== "完了") fields.status = v.status;
  const kind = item.kind;
  const ops = [];
  let revision = item.revision;
  const stamp = () => {
    const r = revision;
    revision = undefined;
    return r === undefined ? {} : { revision: r };
  };
  const statusField = fields.status;
  if (closeRequested || v.reopen === true) delete fields.status;
  if (Object.keys(fields).length)
    ops.push({ op: kind, id: item.id, ...fields, ...stamp() });
  if (closeRequested && current.state === "OPEN")
    ops.push({
      op: "close",
      id: item.id,
      reason:
        (v.closeReason ?? "completed") === "completed"
          ? "completed"
          : "not_planned",
      ...stamp(),
    });
  if (v.reopen === true) {
    ops.push({ op: "reopen", id: item.id, ...stamp() });
    // 開き直しても Status は推測で変えない（GitHub の書き込みと同じ）。
    ops.push({ op: kind, id: item.id, status: item.status });
  }
  if (closeRequested && statusField !== undefined)
    ops.push({ op: kind, id: item.id, status: statusField });
  if (!ops.length)
    return { status: 200, data: { ok: true, issue: current, board: null } };
  const result = await apply(
    env,
    actorOf(user),
    await requestKey("issue", user, v.requestId),
    ops,
  );
  if (!result)
    return fail(502, "scrum_unavailable", {
      partial: false,
      ambiguous: true,
      issue: null,
      board: null,
    });
  if (!result.ok) {
    const e = storeError(result);
    if (e.error === "conflict") {
      const fresh = await store(env).read({});
      const now = byNumber(fresh, number);
      return fail(409, "conflict", {
        issue: now ? await scrumIssue(fresh, env, now) : null,
      });
    }
    return fail(e.status, e.error);
  }
  const after = await store(env).read({});
  const saved = after.pbis.concat(after.tasks).find((i) => i.id === item.id);
  const issue = await scrumIssue(after, env, saved);
  if ("storyPoints" in v) issue.storyPoints = saved.points;
  if ("estimateHours" in v) issue.estimateHours = saved.estimate;
  if ("parent" in v) {
    const p = after.pbis.find((x) => x.id === saved.pbi);
    issue.parentId = laneId(saved.pbi);
    issue.parentNumber = p ? displayNumber(p) : null;
  }
  return { status: 200, data: { ok: true, issue, board: null } };
}

/**
 * POST /api/issues/:pbi/tasks（validatePbiTask）と POST /api/pbi-drafts/:id/issue（validatePbiCreate）。
 * 本文は GitHub の Issue と同じ組み立て（buildNoteIssueBody）。応答は { ok, issue: { number, url, title, type } }。
 */
export async function scrumCreate(env, user, input) {
  const snap = await store(env).read({});
  const op = {
    op: input.type === "PBI" ? "pbi" : "task",
    title: input.title,
    body: buildNoteIssueBody(input),
    status: input.status,
  };
  if (input.type === "Task") {
    const parent = byNumber(snap, input.parent);
    if (!parent || parent.kind !== "pbi") return fail(400, "parent_not_pbi");
    op.pbi = parent.id;
    if ("estimateHours" in input) op.estimate = input.estimateHours;
  } else {
    if ("milestone" in input) {
      if (!snap.sprints.some((s) => s.number === input.milestone))
        return fail(400, "invalid_milestone");
      op.sprint = input.milestone;
    }
    if ("storyPoints" in input) op.points = input.storyPoints;
  }
  if ("assignees" in input)
    op.assignees = input.assignees.map((a) => a.toLowerCase());
  const result = await apply(
    env,
    actorOf(user),
    await requestKey("create", user, input.requestId),
    [op],
  );
  if (!result) return fail(502, "scrum_unavailable", { ambiguous: true });
  if (!result.ok) {
    const e = storeError(result);
    return fail(e.status, e.error);
  }
  const created = result.results[0];
  return {
    status: 200,
    data: {
      ok: true,
      issue: {
        number: created.number,
        url: null,
        source: "scrum",
        title: input.title,
        type: input.type,
      },
    },
  };
}

/** POST /api/issues/:n/position（validateLaneMove）。見えている PBI の順を前提に、記録の並び順を入れ替える。 */
export async function scrumMoveLane(env, user, number, v) {
  const snap = await store(env).read({});
  const moving = byNumber(snap, number);
  if (!moving) return fail(404, "issue_not_in_project");
  if (moving.kind !== "pbi") return fail(400, "lane_move_pbi_only");
  const wanted = new Set(v.expectedOrder);
  const current = snap.pbis
    .map((p) => laneId(p.id))
    .filter((id) => wanted.has(id));
  if (
    current.length !== v.expectedOrder.length ||
    current.some((id, i) => id !== v.expectedOrder[i])
  )
    return fail(409, "lane_order_changed", {
      ambiguous: false,
      lanes:
        current.length === v.expectedOrder.length ? current : v.expectedOrder,
    });
  let next;
  try {
    next = movedOrder(v.expectedOrder, laneId(moving.id), v.direction);
  } catch (e) {
    if (e instanceof LaneOrderError) return fail(e.status, e.code);
    throw e;
  }
  const byLane = new Map(snap.pbis.map((p) => [laneId(p.id), p]));
  let top = Math.max(0, ...snap.pbis.map((p) => p.rank ?? 0));
  const ranks = v.expectedOrder
    .map((id) => byLane.get(id).rank ?? ++top)
    .sort((a, b) => a - b);
  const ops = next
    .map((id, i) => ({ p: byLane.get(id), rank: ranks[i] }))
    .filter(({ p, rank }) => p.rank !== rank)
    .map(({ p, rank }) => ({
      op: "pbi",
      id: p.id,
      rank,
      revision: p.revision,
    }));
  if (ops.length) {
    const result = await apply(
      env,
      actorOf(user),
      await requestKey("lane", user, v.requestId),
      ops,
    );
    if (!result) return fail(502, "scrum_unavailable", { ambiguous: true });
    if (!result.ok) {
      if (result.error === "conflict")
        return fail(409, "lane_order_changed", {
          ambiguous: false,
          lanes: v.expectedOrder,
        });
      return fail(storeError(result).status, storeError(result).error);
    }
  }
  return { status: 200, data: { ok: true, lanes: next } };
}

export { itemFingerprint };
