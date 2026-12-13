#!/usr/bin/env node
/**
 * scripts/scrum-export-projektor.mjs が書き出した JSON を、Laminar（Projektor の fork）の学校のスクラムの
 * プロジェクトへ取り込む（docs/SCRUM-BOT.md の「Laminar への取り込み」）。作業ボードは読みも書きもしない
 * （JSON だけを読む）。
 *
 *   LAMINAR_ACCESS_ID="$(op read 'op://Automation/ideaboost-scrum-bot-access/client_id')" \
 *   LAMINAR_ACCESS_SECRET="$(op read 'op://Automation/ideaboost-scrum-bot-access/credential')" \
 *   LAMINAR_PK="$(op read 'op://Automation/ideaboost-scrum-bot-pk/credential')" \
 *     node scripts/scrum-import-laminar.mjs --in <書き出した JSON> --dry-run
 *
 * --dry-run は Laminar を読んで、作る・直す・そのままの件数を出すだけ。外すと書き、読み直して照らし合わせる。
 * 宛先は LAMINAR_URL（既定 https://laminar.junhat6.com）、workspace は LAMINAR_WORKSPACE（既定 projektor）。
 * 鍵は Access の service token（CF-Access-Client-Id / Secret）と pk_ トークン（Bearer）の両方を付ける。値は出さない。
 *
 * - 照合: custom field `ideaboost_ref`。あれば直し（変わった項目だけ送る）、無ければ作る。何度流しても二重にならない。
 *   Sprint は名前（Sprint 14 など）で照らす。
 * - Status は Laminar の /bot/scrum（docs/SCHOOL-SCRUM.md）と同じ対応: 未整理 → backlog、壁打ち中 → discussing、
 *   着手可能 → todo、作業中 → in_progress、レビュー中 → in_review、完了 → done、見送り → dropped。
 * - 担当: login をカスタム項目 `github_assignees`（カンマ区切り）に入れる（Laminar の /bot/scrum と同じ置き場所）。
 *   Laminar の利用者への結び付けは Laminar の school_people が受け持つ（このスクリプトはメール・実名を持たない）。
 * - extras（履歴・最初の重み・並び・予定など）は Laminar に器ができるまで入れない。
 * - custom field は REST が null・空を読み飛ばすので、元で消した SP・時間・担当は Laminar の /bot/scrum の op
 *   （points: null・estimate: null・assignees: []）で消す。
 * - 今のボードに無い（Laminar だけにある）項目は消さない・見送りにもしない。件数を出すだけ。
 * - 書けたか分からない失敗は自動で送り直さない。流し直せば ideaboost_ref で照らすので二重にならない。
 */
import { readFile } from "node:fs/promises";
import https from "node:https";
import dns from "node:dns";
import { countExport, formatTable } from "./scrum-export-projektor.mjs";

export const PROJECT = { key: "SCRUM", name: "学校のスクラム" };
export const REF_FIELD = "ideaboost_ref";
export const ASSIGNEE_FIELD = "github_assignees";
export const FIELDS = [
  { key: REF_FIELD, label: "IdeaBoost ref", type: "text" },
  { key: ASSIGNEE_FIELD, label: "担当（GitHub）", type: "text" },
];
/** 書き出しの statusKey → Laminar の task status の key。 */
export const STATUS_KEY = {
  untriaged: "backlog",
  discussing: "discussing",
  ready: "todo",
  in_progress: "in_progress",
  in_review: "in_review",
  done: "done",
  dropped: "dropped",
};

const asList = (v) =>
  Array.isArray(v) ? v : typeof v === "string" && v ? JSON.parse(v) : [];
const fieldMap = (cf) =>
  Object.fromEntries(
    (Array.isArray(cf) ? cf : []).map((f) => [f.key, f.value ?? null]),
  );
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const numOrNull = (v) =>
  v === null || v === undefined || v === "" ? null : Number(v);

/** 書き出した 1 項目が Laminar で持つべき値（UUID は解決済みの表から引く）。 */
export function desired(issue, { sprintIds, statusIds, typeIds, refIds }) {
  const key = STATUS_KEY[issue.statusKey] ?? "backlog";
  if (!statusIds[key]) throw new Error(`Laminar に status ${key} がありません`);
  const sprintId = issue.sprintId ? sprintIds[issue.sprintId] : null;
  if (issue.sprintId && !sprintId)
    throw new Error(`Sprint ${issue.sprintId} が Laminar にありません`);
  const cf = issue.customFields;
  return {
    title: issue.title,
    body: issue.body ?? "",
    statusKey: key,
    statusId: statusIds[key],
    typeId: typeIds[issue.type],
    sprintId,
    parentRef: issue.parentId,
    // PBI（Story）の親は Laminar が持つ（ジャンルの Epic、junhat6/laminar の genre-epics）。今のボードに PBI の親は
    // 無いので、同期は PBI の親を作らず・直さず・照らさない（undefined）。Task の親（PBI）はこれまでどおり。
    parentId:
      issue.type === "story"
        ? undefined
        : issue.parentId
          ? (refIds[issue.parentId] ?? null)
          : null,
    labels: issue.labels,
    customFields: {
      [REF_FIELD]: issue.externalRef,
      story_points: cf.story_points ?? null,
      estimate_hours: cf.estimate_hours ?? null,
      [ASSIGNEE_FIELD]: issue.assignees.length
        ? issue.assignees.join(",")
        : null,
    },
  };
}

/** 今ある Laminar の issue（list の 1 行）と、持つべき値の違い。PATCH の本文になる。 */
export function patchOf(row, want) {
  const p = {};
  if (row.title !== want.title) p.title = want.title;
  if ((row.body ?? "") !== want.body) p.body = want.body;
  if (row.status_key !== want.statusKey) p.statusId = want.statusId;
  if ((row.type_id ?? null) !== want.typeId) p.typeId = want.typeId;
  if ((row.sprint_id ?? null) !== want.sprintId) p.sprintId = want.sprintId;
  if (want.parentId !== undefined && (row.parent_id ?? null) !== want.parentId)
    p.parentId = want.parentId;
  if (!same([...asList(row.labels)].sort(), [...want.labels].sort()))
    p.labels = want.labels;
  const have = fieldMap(row.customFields);
  const cf = {};
  for (const [k, v] of Object.entries(want.customFields)) {
    const h =
      k === "story_points" || k === "estimate_hours"
        ? numOrNull(have[k])
        : (have[k] ?? null);
    // REST は null・空の値を読み飛ばす（消せない）ので、消す向きは clearsOf で /bot/scrum から送る。
    if (h !== v && v !== null) cf[k] = v;
  }
  if (Object.keys(cf).length) p.customFields = cf;
  return p;
}

/** 元で消した custom field（Laminar には値が残っている）を、Laminar の /bot/scrum の op にする。 */
const CLEAR_OP = {
  story_points: ["points", null],
  estimate_hours: ["estimate", null],
  [ASSIGNEE_FIELD]: ["assignees", []],
};
export function clearsOf(row, want, type) {
  const have = fieldMap(row.customFields);
  const fields = Object.entries(CLEAR_OP).filter(
    ([k]) => want.customFields[k] === null && (have[k] ?? "") !== "",
  );
  if (!fields.length) return null;
  return {
    op: type === "story" ? "pbi" : "task",
    ref: want.customFields[REF_FIELD],
    ...Object.fromEntries(fields.map(([, [name, v]]) => [name, v])),
  };
}

/** 作る本文（POST /api/issues/bulk の 1 件）。null の custom field は送らない。 */
export function createOf(want) {
  return {
    title: want.title,
    ...(want.body ? { body: want.body } : {}),
    statusId: want.statusId,
    typeId: want.typeId,
    ...(want.sprintId ? { sprintId: want.sprintId } : {}),
    ...(want.parentId ? { parentId: want.parentId } : {}),
    ...(want.labels.length ? { labels: want.labels } : {}),
    customFields: Object.fromEntries(
      Object.entries(want.customFields).filter(([, v]) => v !== null),
    ),
  };
}

/** Sprint の作る・直す。名前で照らす。 */
export function sprintPlan(doc, existing) {
  const byName = new Map(existing.map((s) => [s.name, s]));
  return doc.sprints.map((s) => {
    const row = byName.get(s.name);
    const want = {
      goal: s.goal ?? null,
      startDate: s.startDate ?? null,
      endDate: s.endDate ?? null,
      status: s.status,
    };
    if (!row) return { sprint: s, create: true, patch: want };
    const patch = {};
    if ((row.goal ?? null) !== want.goal) patch.goal = want.goal;
    if ((row.start_date ?? row.startDate ?? null) !== want.startDate)
      patch.startDate = want.startDate;
    if ((row.end_date ?? row.endDate ?? null) !== want.endDate)
      patch.endDate = want.endDate;
    if (row.status !== want.status) patch.status = want.status;
    return { sprint: s, id: row.id, create: false, patch };
  });
}

/** 項目の作る・直す・そのまま。Story を先に、Task はその後（親の UUID が要る）。 */
export function itemPlan(doc, rows, ids) {
  const byRef = new Map();
  for (const r of rows) {
    const ref = fieldMap(r.customFields)[REF_FIELD];
    if (!ref) continue;
    if (byRef.has(ref))
      throw new Error(
        `Laminar に ${REF_FIELD} の重なる issue があります（${byRef.get(ref).id} / ${r.id}）`,
      );
    byRef.set(ref, r);
  }
  const refIds = { ...ids.refIds };
  for (const [ref, r] of byRef) refIds[ref] ??= r.id;
  const out = {
    create: [],
    update: [],
    same: 0,
    notOnBoard: { pbis: 0, tasks: 0 },
  };
  for (const type of ["story", "task"])
    for (const issue of doc.issues.filter((i) => i.type === type)) {
      const row = byRef.get(issue.externalRef);
      const want = desired(issue, { ...ids, refIds });
      if (!row) out.create.push({ issue, want });
      else {
        const patch = patchOf(row, want);
        const clear = clearsOf(row, want, type);
        if (Object.keys(patch).length || clear)
          out.update.push({ issue, id: row.id, patch, clear });
        else out.same++;
      }
    }
  // 今のボードに無い（Laminar だけにある）項目。消さない・見送りにもしない。数えるだけ。
  const onBoard = new Set(doc.issues.map((i) => i.externalRef));
  for (const [ref, r] of byRef)
    if (!onBoard.has(ref))
      out.notOnBoard[r.type_key === "story" ? "pbis" : "tasks"]++;
  return out;
}

/** Laminar から読み直した issue を、書き出しと同じ数え方で Sprint ごとに数える。 */
export function countLaminar(rows, sprintNames, onBoard = null) {
  const nameById = new Map(sprintNames.map((s) => [s.id, s.externalRef]));
  const issues = rows
    .filter((r) => {
      const ref = fieldMap(r.customFields)[REF_FIELD];
      return ref && (!onBoard || onBoard.has(ref));
    })
    .map((r) => {
      const cf = fieldMap(r.customFields);
      return {
        type: r.type_key,
        sprintId: r.sprint_id ? (nameById.get(r.sprint_id) ?? "?") : null,
        statusKey: r.status_category === "done" ? "done" : "other",
        customFields: {
          story_points: numOrNull(cf.story_points) ?? undefined,
          estimate_hours: numOrNull(cf.estimate_hours) ?? undefined,
        },
      };
    });
  return countExport({
    sprints: sprintNames.map((s) => ({ externalRef: s.externalRef })),
    issues,
  });
}

/** 元（書き出し）と Laminar の数字を並べ、項目ごとの値の違いも数える。 */
export function reconcileLaminar(doc, rows, sprints, ids) {
  const src = countExport(doc),
    got = countLaminar(
      rows,
      sprints,
      new Set(doc.issues.map((i) => i.externalRef)),
    );
  const COLUMNS = ["pbis", "points", "tasks", "hours", "donePbis", "doneTasks"];
  const zero = Object.fromEntries(COLUMNS.map((c) => [c, 0]));
  const keys = [...new Set([...src.keys(), ...got.keys()])].sort(
    (a, b) => (a === "-" ? 1e9 : Number(a)) - (b === "-" ? 1e9 : Number(b)),
  );
  const table = keys.map((sprint) => {
    const a = src.get(sprint) ?? zero,
      b = got.get(sprint) ?? zero;
    return {
      sprint,
      source: a,
      export: b,
      ok: COLUMNS.every((c) => a[c] === b[c]),
    };
  });
  // 項目ごと: 作り直す・直すものが残っていなければ、題・本文・Status・親・Sprint・ラベル・SP・時間・担当が一致。
  const left = itemPlan(doc, rows, ids);
  const problems = table
    .filter((r) => !r.ok)
    .map((r) => `Sprint ${r.sprint} の数字が合いません`);
  if (left.create.length)
    problems.push(`Laminar に無い項目が ${left.create.length} 件あります`);
  if (left.update.length)
    problems.push(`値の違う項目が ${left.update.length} 件あります`);
  return {
    rows: table,
    problems,
    ok: problems.length === 0,
    notOnBoard: left.notOnBoard,
  };
}

// --- HTTP（読み取りと書き込み） ---

/**
 * 手元の DNS（Tailscale など）が新しいホストを引けないときだけ、公開の DNS に順に聞く。Resolver は「無い」の答えでは
 * 次のサーバーへ進まないので、1 つずつ聞く（2026-12-13、この Mac では 1.1.1.1 が 3 割ほど「無い」と答えた）。
 */
const PUBLIC_DNS = ["8.8.8.8", "9.9.9.9", "1.1.1.1"];
function lookup(host, opts, cb) {
  dns.lookup(host, opts, (err, address, family) => {
    if (!err || err.code !== "ENOTFOUND") return cb(err, address, family);
    const next = (i) => {
      if (i >= PUBLIC_DNS.length) return cb(err);
      const r = new dns.Resolver({ timeout: 3000, tries: 2 });
      r.setServers([PUBLIC_DNS[i]]);
      r.resolve4(host, (e2, addrs) => {
        if (e2 || !addrs?.length) return next(i + 1);
        if (opts?.all) return cb(null, [{ address: addrs[0], family: 4 }]);
        cb(null, addrs[0], 4);
      });
    };
    next(0);
  });
}

export function client({ base, workspace, accessId, accessSecret, pk }) {
  const call = (method, path, body) =>
    new Promise((resolve, reject) => {
      const url = new URL(path, base);
      const data = body === undefined ? null : JSON.stringify(body);
      const req = https.request(
        url,
        {
          method,
          lookup,
          headers: {
            "CF-Access-Client-Id": accessId,
            "CF-Access-Client-Secret": accessSecret,
            authorization: `Bearer ${pk}`,
            "X-Workspace-Slug": workspace,
            accept: "application/json",
            ...(data ? { "content-type": "application/json" } : {}),
          },
        },
        (res) => {
          let text = "";
          res.setEncoding("utf8");
          res.on("data", (c) => (text += c));
          res.on("end", () => {
            // 本文が JSON の null（baseline がまだ無いなど）も正しい応答として返す。
            let json = null;
            let parsed = false;
            try {
              json = JSON.parse(text);
              parsed = true;
            } catch {
              /* HTML（Access のログイン・画面）など */
            }
            if (res.statusCode >= 200 && res.statusCode < 300 && parsed)
              return resolve(json);
            const err = new Error(
              `${method} ${url.pathname} が ${res.statusCode} で失敗しました: ${json?.error ? JSON.stringify(json.error).slice(0, 300) : "JSON ではない応答"}`,
            );
            err.status = res.statusCode;
            reject(err);
          });
        },
      );
      req.on("error", (e) => {
        const err = new Error(
          method === "GET"
            ? `${method} ${url.pathname} を読めませんでした（${e.code ?? e.message}）`
            : `${method} ${url.pathname} の結果が分かりません（${e.code ?? e.message}）。自動では送り直しません。流し直すと ideaboost_ref で照らします`,
        );
        err.ambiguous = method !== "GET";
        reject(err);
      });
      if (data) req.write(data);
      req.end();
    });
  return {
    get: (p) => call("GET", p),
    post: (p, b) => call("POST", p, b),
    patch: (p, b) => call("PATCH", p, b),
    base,
  };
}

export async function listIssues(api, projectId) {
  const rows = [];
  let cursor = null;
  for (let page = 0; page < 200; page++) {
    const q = new URLSearchParams({
      projectId,
      limit: "100",
      includeBody: "true",
      ...(cursor ? { cursor: String(cursor) } : {}),
    });
    const r = await api.get(`/api/issues?${q}`);
    rows.push(...r.items);
    if (!r.nextCursor) return rows;
    cursor = r.nextCursor;
  }
  throw new Error("issue を読みきれませんでした");
}

/** 取り込み先の今の様子（プロジェクト・項目の定義・Status・種類・Sprint・issue）を読む。 */
async function readState(api) {
  const projects = await api.get("/api/projects");
  const project = projects.find((p) => p.key === PROJECT.key) ?? null;
  const [fields, statuses, types] = await Promise.all([
    api.get("/api/custom-fields"),
    api.get("/api/task-statuses"),
    api.get("/api/task-types"),
  ]);
  const sprints = project
    ? (await api.get(`/api/sprints?projectId=${project.id}`)).items
    : [];
  const rows = project ? await listIssues(api, project.id) : [];
  return { project, fields, statuses, types, sprints, rows };
}

function ids(state, sprintIdsByRef) {
  const byKey = (list) => Object.fromEntries(list.map((x) => [x.key, x.id]));
  return {
    statusIds: byKey(state.statuses),
    typeIds: byKey(state.types),
    sprintIds: sprintIdsByRef,
    refIds: {},
  };
}

function args(argv) {
  const out = { in: null, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--in") out.in = argv[++i];
    else if (argv[i] === "--dry-run") out.dryRun = true;
    else throw new Error(`知らない引数: ${argv[i]}`);
  }
  if (!out.in) throw new Error("--in <書き出した JSON> が要ります");
  return out;
}

const FIELD_FOR_SPRINT = (s) =>
  Object.fromEntries(
    Object.entries({
      name: s.name,
      goal: s.goal,
      startDate: s.startDate,
      endDate: s.endDate,
    }).filter(([, v]) => v !== undefined),
  );

/** 書き出しの形か確かめる。 */
export function checkDoc(doc) {
  if (doc?.format !== "ideaboost-scrum-export/projektor" || doc.version !== 1)
    throw new Error(
      "scrum-export-projektor.mjs の書き出し（version 1）ではありません",
    );
}

/** Laminar の bot の鍵（環境変数）から client を作る。値は出さない。 */
export function laminarFromEnv(env = process.env) {
  for (const k of ["LAMINAR_ACCESS_ID", "LAMINAR_ACCESS_SECRET", "LAMINAR_PK"])
    if (!env[k])
      throw new Error(
        `${k} がありません（1Password の Automation の ideaboost-scrum-bot-access・ideaboost-scrum-bot-pk から op read で渡す）`,
      );
  return client({
    base: env.LAMINAR_URL || "https://laminar.junhat6.com",
    workspace: env.LAMINAR_WORKSPACE || "projektor",
    accessId: env.LAMINAR_ACCESS_ID,
    accessSecret: env.LAMINAR_ACCESS_SECRET,
    pk: env.LAMINAR_PK,
  });
}

/**
 * 書き出しを Laminar へ取り込み、読み直して照らし合わせる。dryRun なら読んで件数を返すだけ。
 * 返り値の result は reconcileLaminar の形（dryRun では null）。
 */
/**
 * 取り込みの最後に送る /bot/scrum の書き込み（ops の並び）。消す値を 200 件ずつ、最後の 1 つに extra を足す。
 * extra（baseline）を値を揃える書き込みと同じ 1 回に置くと、Laminar の自動の写し（開始日の次の日から、
 * 書き込みの前に写る）より先に、揃った値で写る（消す値が 200 件を超える日は、前の回で自動の写しが先に起こりうる）。
 */
export function botRequests(clears, extra = []) {
  const out = [];
  for (let i = 0; i < clears.length; i += 200)
    out.push(clears.slice(i, i + 200));
  if (!extra.length) return out;
  if (out.length && out[out.length - 1].length + extra.length <= 200)
    out[out.length - 1] = [...out[out.length - 1], ...extra];
  else out.push(extra);
  return out;
}

export async function importDoc(
  doc,
  api,
  { dryRun = false, log = console.log, ops = [] } = {},
) {
  checkDoc(doc);
  let state = await readState(api);
  const missingFields = FIELDS.filter(
    (f) =>
      !state.fields.some(
        (d) =>
          d.key === f.key &&
          (d.projectId === null || d.projectId === state.project?.id),
      ),
  );
  for (const k of ["story_points", "estimate_hours"])
    if (!state.fields.some((d) => d.key === k))
      throw new Error(`Laminar に custom field ${k} がありません`);
  for (const k of new Set(Object.values(STATUS_KEY)))
    if (!state.statuses.some((s) => s.key === k))
      throw new Error(`Laminar に status ${k} がありません`);

  const sp = sprintPlan(doc, state.sprints);
  const sprintIds = Object.fromEntries(
    sp.filter((s) => s.id).map((s) => [s.sprint.externalRef, s.id]),
  );
  // 下見では、まだ無い Sprint は仮の id で数える。
  for (const s of sp)
    if (!s.id) sprintIds[s.sprint.externalRef] = `new:${s.sprint.externalRef}`;
  const plan = itemPlan(doc, state.rows, ids(state, sprintIds));
  const n = (x) => x.length;
  const summary = {
    project: state.project ? "あり" : "作る",
    fields: n(missingFields),
    sprintsCreate: n(sp.filter((s) => s.create)),
    sprintsUpdate: n(
      sp.filter((s) => !s.create && Object.keys(s.patch).length),
    ),
    pbisCreate: n(plan.create.filter((c) => c.issue.type === "story")),
    pbisUpdate: n(plan.update.filter((c) => c.issue.type === "story")),
    tasksCreate: n(plan.create.filter((c) => c.issue.type === "task")),
    tasksUpdate: n(plan.update.filter((c) => c.issue.type === "task")),
    same: plan.same,
    notOnBoard: plan.notOnBoard,
  };
  log(
    [
      `プロジェクト ${PROJECT.key}: ${summary.project}`,
      `custom field: 作る ${summary.fields}`,
      `Sprint: 作る ${summary.sprintsCreate}・直す ${summary.sprintsUpdate}`,
      `PBI: 作る ${summary.pbisCreate}・直す ${summary.pbisUpdate}`,
      `Task: 作る ${summary.tasksCreate}・直す ${summary.tasksUpdate}`,
      `そのまま ${plan.same}`,
      `今のボードに無い（消さない）: PBI ${plan.notOnBoard.pbis}・Task ${plan.notOnBoard.tasks}`,
    ].join("\n"),
  );
  if (plan.update.length)
    log(
      "直す項目:",
      [
        ...new Set(
          plan.update.flatMap((u) => [
            ...Object.keys(u.patch),
            ...(u.clear ? ["消す値"] : []),
          ]),
        ),
      ].join("・"),
    );
  if (dryRun) return { summary, result: null };

  // 1. プロジェクトと custom field
  if (!state.project) {
    await api.post("/api/projects", { ...PROJECT });
    state = await readState(api);
  }
  for (const f of missingFields)
    await api.post("/api/custom-fields", {
      key: f.key,
      label: f.label,
      type: f.type,
      projectId: state.project.id,
    });

  // 2. Sprint（作るときは状態を付けられないので、作ってから直す）
  for (const s of sp) {
    let id = s.id;
    if (s.create) {
      const made = await api.post("/api/sprints", {
        projectId: state.project.id,
        ...FIELD_FOR_SPRINT(s.sprint),
      });
      id = made.id;
      sprintIds[s.sprint.externalRef] = id;
      if (s.sprint.status !== "planned")
        await api.patch(`/api/sprints/${id}`, { status: s.sprint.status });
    } else if (Object.keys(s.patch).length)
      await api.patch(`/api/sprints/${id}`, s.patch);
  }

  // 3. 項目。Story を先に作り、Task はその UUID を親にする。
  state = await readState(api);
  const refIds = {};
  const clears = [];
  const write = async (type) => {
    const p = itemPlan(doc, state.rows, {
      ...ids(state, sprintIds),
      refIds,
    });
    const creates = p.create.filter((c) => c.issue.type === type);
    for (let i = 0; i < creates.length; i += 50) {
      const chunk = creates.slice(i, i + 50);
      const r = await api.post("/api/issues/bulk", {
        projectId: state.project.id,
        items: chunk.map((c) => createOf(c.want)),
      });
      const failed = r.results.filter((x) => x.error);
      r.results.forEach((x, k) => {
        if (x.id) refIds[chunk[k].issue.externalRef] = x.id;
      });
      if (failed.length)
        throw new Error(
          `作れなかった項目が ${failed.length} 件: ${failed.map((x) => x.error.code).join(",")}`,
        );
    }
    for (const u of p.update.filter((c) => c.issue.type === type)) {
      if (Object.keys(u.patch).length)
        await api.patch(`/api/issues/${u.id}`, u.patch);
      if (u.clear) clears.push(u.clear);
    }
  };
  await write("story");
  state = await readState(api);
  await write("task");
  // 消す値は Laminar の /bot/scrum で（全部通るか何もしないか、200 件ずつ）。結果が分からなければ送り直さない。
  // ops（baseline など）は、値を今のボードに合わせ終えた最後の書き込みに足す。
  for (const [i, batch] of botRequests(clears, ops).entries())
    await api.post("/bot/scrum", {
      requestId: `sync-clear-${Date.now()}-${i}`,
      ops: batch,
    });

  // 4. 読み直して照らし合わせ
  state = await readState(api);
  const sprints = state.sprints.map((s) => ({
    id: s.id,
    externalRef:
      doc.sprints.find((d) => d.name === s.name)?.externalRef ?? s.name,
  }));
  const result = reconcileLaminar(
    doc,
    state.rows,
    sprints,
    ids(state, Object.fromEntries(sprints.map((s) => [s.externalRef, s.id]))),
  );
  return { summary, result };
}

/** 照らし合わせの表（数字だけ）と、今のボードに無い件数。 */
export function formatLaminar(result) {
  return [
    formatTable(result).replace("一致", "一致（元 → Laminar）"),
    "",
    "| 今のボードに無い（Laminar だけ・消さない） | PBI | Task |",
    "|---|---|---|",
    `| 件数 | ${result.notOnBoard.pbis} | ${result.notOnBoard.tasks} |`,
  ].join("\n");
}

async function main() {
  const a = args(process.argv.slice(2));
  const doc = JSON.parse(await readFile(a.in, "utf8"));
  const { result } = await importDoc(doc, laminarFromEnv(), {
    dryRun: a.dryRun,
  });
  if (a.dryRun) return console.log("書いていません（--dry-run）。");
  console.log(formatLaminar(result));
  if (!result.ok) {
    console.error("照らし合わせが合いません:", result.problems.join(" / "));
    process.exit(1);
  }
  console.log("一致しました。");
}

if (import.meta.url === `file://${process.argv[1]}`)
  main().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
