#!/usr/bin/env node
/**
 * 作業ボードの学校のスクラムの記録（ADR 032、GET /bot/scrum）を、Laminar（TAJD/projektor の fork）へ写すための
 * JSON に直して出す（docs/SCRUM-BOT.md の「Laminar（Projektor の fork）への書き出し」）。読むだけで、作業ボードにも Laminar にも何も書かない。
 *
 *   SCRUM_BOT_SECRET="$(op read 'op://Automation/ideaboost SCRUM_BOT_SECRET/credential')" \
 *     node scripts/scrum-export-projektor.mjs --out "$(mktemp -d)/scrum-projektor.json"
 *
 * --out を省くと JSON を標準出力へ、照らし合わせの表を標準エラーへ出す。宛先は SCRUM_BOT_URL（既定は Access の外の
 * 旧ホストの /bot/scrum）。鍵の値は表示・ログに出さない。
 *
 * 照らし合わせ: Sprint ごとに PBI の件数・SP の合計・Task の件数・見積もり時間の合計・完了の件数（PBI・Task）を、
 * 元の記録と、書き出した Projektor の形の両方から別々に数える。1 つでも違う・親のつながらない Task がある・照合キーが
 * 重なるときは終了コード 1。表は数字だけ（題・人の名前は出さない）。
 *
 * 形は TAJD/projektor の apps/api/src/schemas（sprints.ts の CreateSprintSchema・MoveIssuesToSprintSchema、
 * issues.ts の CreateIssuesSchema、task-statuses.ts・custom-fields.ts）と MCP の create_issues・move_issues_to_sprint
 * （2026-12-12、057bccf）に合わせた。Projektor の id（UUID・PROJ-42）は取り込むまで決まらないので、sprintId・parentId は
 * この JSON の中の照合キー（externalRef）で書き、Laminar の取り込みが UUID に直す。
 */
import { writeFile } from "node:fs/promises";

export const DEFAULT_URL =
  "https://ideaboost-whiteboard.ideaboost-whiteboard.workers.dev/bot/scrum";
const SECRET_REF = "op://Automation/ideaboost SCRUM_BOT_SECRET/credential";
export const PROJEKTOR_REF =
  "TAJD/projektor@057bccf21b12392356b12548d4ebf37f873ca1eb";

/**
 * 作業ボードの Status → Projektor の task status（key は [a-z][a-z0-9_]*、category は todo・in_progress・done・cancelled）。
 * status は Projektor の既定の StatusEnum への落とし先（Laminar に自前の status を足す前でも取り込めるように）。
 */
export const STATUSES = [
  {
    name: "未整理",
    key: "untriaged",
    category: "todo",
    status: "backlog",
    isBacklog: true,
  },
  { name: "壁打ち中", key: "discussing", category: "todo", status: "backlog" },
  { name: "着手可能", key: "ready", category: "todo", status: "todo" },
  {
    name: "作業中",
    key: "in_progress",
    category: "in_progress",
    status: "in_progress",
  },
  {
    name: "レビュー中",
    key: "in_review",
    category: "in_progress",
    status: "in_review",
    isReviewStep: true,
  },
  { name: "完了", key: "done", category: "done", status: "done" },
  {
    name: "見送り",
    key: "dropped",
    category: "cancelled",
    status: "cancelled",
  },
];
const BY_NAME = new Map(STATUSES.map((s) => [s.name, s]));
const BY_KEY = new Map(STATUSES.map((s) => [s.key, s]));

/** 照合キーの custom field。Projektor の issue に外部 ID の列が無いので、これで探して二重に作らない。 */
export const REF_FIELD = "ideaboost_ref";
export const CUSTOM_FIELDS = [
  {
    key: "story_points",
    label: "Story Points",
    type: "number",
    note: "Projektor が最初から持つ（seedDefaultCustomFields）",
  },
  { key: "estimate_hours", label: "Estimate Hours", type: "number" },
  { key: REF_FIELD, label: "IdeaBoost ref", type: "text" },
];
const LIMITS = { sprintGoal: 2000, body: 50000, title: 500 };

/** バーンダウンと同じ「済み」「見送り」（worker/scrum-store.ts の itemComplete・itemDropped）。 */
const dropped = (i) =>
  i.status === "見送り" || (i.state === "closed" && i.reason === "not_planned");
const complete = (i) =>
  !dropped(i) &&
  (i.status === "完了" || (i.state === "closed" && i.reason === "completed"));

const jstDay = (ms) => new Date(ms + 9 * 3600_000).toISOString().slice(0, 10);
const jstSeconds = (day, endOfDay) =>
  Math.floor(Date.parse(`${day}T00:00:00+09:00`) / 1000) +
  (endOfDay ? 86399 : 0);

export const sprintKey = (n) => `sprint:${n}`;
/** 項目の照合キー。bot の ref（例 github:1943）があればそれ、無ければ記録の番号（重ならない・変わらない）。 */
export const itemKey = (i) => i.ref ?? `ideaboost:${i.number}`;

/** 開始日・レビュー日と今日（JST）から Projektor の Sprint の状態を決める。 */
function sprintStatus(s, today) {
  if (s.review && s.review < today) return "completed";
  if (s.start && s.start <= today) return "active";
  return "planned";
}

/** 書き出した項目の Projektor の status。開閉を持たない Projektor では、済み・見送りを status で表す。 */
function exportStatus(i) {
  if (dropped(i)) return BY_KEY.get("dropped");
  if (complete(i)) return BY_KEY.get("done");
  return BY_NAME.get(i.status) ?? null;
}

/**
 * 記録の読み取り（GET /bot/scrum の本文あり）・履歴・Sprint 最初の重みを、Projektor の形に直す。
 * 実名・メール・呼び名・Discord の ID（members）は書き出さない。担当は GitHub の login のまま。
 */
export function toProjektor(
  { snapshot, events = [], baselines = [] },
  { now = Date.now() } = {},
) {
  const today = jstDay(now);
  const pbiById = new Map(snapshot.pbis.map((p) => [p.id, p]));
  const keyById = new Map(
    [...snapshot.pbis, ...snapshot.tasks].map((i) => [i.id, itemKey(i)]),
  );
  const taskSprint = (t) =>
    t.sprint ?? pbiById.get(t.pbi ?? -1)?.sprint ?? null;
  const overflow = [];

  const sprints = snapshot.sprints.map((s) => {
    if (s.goal.length > LIMITS.sprintGoal)
      overflow.push({
        sprint: sprintKey(s.number),
        field: "goal",
        value: s.goal,
      });
    return {
      externalRef: sprintKey(s.number),
      name: s.title,
      goal: s.goal ? s.goal.slice(0, LIMITS.sprintGoal) : undefined,
      status: sprintStatus(s, today),
      startDate: s.start ? jstSeconds(s.start, false) : undefined,
      endDate: s.review ? jstSeconds(s.review, true) : undefined,
    };
  });

  const issue = (i, type) => {
    const st = exportStatus(i);
    const sprint = type === "story" ? i.sprint : taskSprint(i);
    if (i.body.length > LIMITS.body)
      overflow.push({ ref: itemKey(i), field: "body", value: i.body });
    const customFields = { [REF_FIELD]: itemKey(i) };
    if (type === "story" && i.points !== null)
      customFields.story_points = i.points;
    if (type === "task" && i.estimate !== null)
      customFields.estimate_hours = i.estimate;
    return {
      externalRef: itemKey(i),
      type,
      title: i.title.slice(0, LIMITS.title),
      ...(i.body ? { body: i.body.slice(0, LIMITS.body) } : {}),
      status: st?.status ?? "backlog",
      statusKey: st?.key ?? null,
      labels: i.genre ? [i.genre] : [],
      assignees: i.assignees,
      sprintId: sprint === null ? null : sprintKey(sprint),
      parentId: type === "task" ? (keyById.get(i.pbi) ?? null) : null,
      customFields,
    };
  };
  const issues = [
    ...snapshot.pbis.map((p) => issue(p, "story")),
    ...snapshot.tasks.map((t) => issue(t, "task")),
  ];

  // Projektor に器が無いもの。落とさずに残し、後で Laminar に表を足して入れる。
  const extras = {
    /** 記録の id（events・baselines の item・pbi が指す）→ 照合キー。 */
    itemIds: Object.fromEntries(keyById),
    /** 記録の開閉と元の Status・番号・時刻（Projektor は開閉を status で表すので、元の組を残す）。 */
    items: [...snapshot.pbis, ...snapshot.tasks].map((i) => ({
      ref: itemKey(i),
      number: i.number,
      status: i.status,
      state: i.state,
      reason: i.reason,
      createdAt: i.createdAt,
      updatedAt: i.updatedAt,
      closedAt: i.closedAt,
    })),
    /** PBI の並び（全体で 1 本、小さいほど上）。Projektor の issue に並び順の列が無い。 */
    order: snapshot.pbis.map((p) => ({ ref: itemKey(p), rank: p.rank })),
    /** Sprint の元の日付（JST の YYYY-MM-DD）。 */
    sprintDates: snapshot.sprints.map((s) => ({
      sprint: sprintKey(s.number),
      start: s.start,
      review: s.review,
    })),
    /** スプリント最初の重み（PBI の SP・Task の見積もりの写し）。 */
    baselines,
    /** 変更の履歴（バーンダウンの再生の元）。本文は元から前後を持たない。書き手にメールらしいものがあれば伏せる。 */
    events: events.map((e) => ({
      ...e,
      actor: /@/.test(e.actor) ? "redacted" : e.actor,
    })),
    /** 予定（マスタースケジュールの節目と帯）。 */
    plan: snapshot.plan ?? [],
    /** Projektor の上限を超えて切った値の全文。 */
    overflow,
  };

  return {
    format: "ideaboost-scrum-export/projektor",
    version: 1,
    projektor: PROJEKTOR_REF,
    source: {
      revision: snapshot.revision,
      exportedAt: new Date(now).toISOString(),
    },
    idSpace:
      "sprintId・parentId はこの JSON の externalRef。取り込みで Projektor の UUID に直し、customFields.ideaboost_ref で既存を探して二重に作らない",
    taskTypes: [
      { key: "story", name: "Story", from: "PBI" },
      { key: "task", name: "Task", from: "Task" },
    ],
    taskStatuses: STATUSES.map(({ status: _s, ...rest }, position) => ({
      ...rest,
      position,
    })),
    customFieldDefinitions: CUSTOM_FIELDS,
    labels: [...new Set(issues.flatMap((i) => i.labels))],
    sprints,
    issues,
    extras,
  };
}

const round = (n) => Math.round(n * 100) / 100;
const COLUMNS = ["pbis", "points", "tasks", "hours", "donePbis", "doneTasks"];

/** 元の記録を Sprint ごとに数える（作業ボードの決め方: Task の Sprint は自分か親）。 */
export function countSource(snapshot) {
  const pbiById = new Map(snapshot.pbis.map((p) => [p.id, p]));
  const rows = new Map();
  const row = (s) => {
    const k = s === null ? "-" : String(s);
    if (!rows.has(k))
      rows.set(k, Object.fromEntries(COLUMNS.map((c) => [c, 0])));
    return rows.get(k);
  };
  for (const s of snapshot.sprints) row(s.number);
  for (const p of snapshot.pbis) {
    const r = row(p.sprint);
    r.pbis++;
    r.points = round(r.points + (p.points ?? 0));
    if (complete(p)) r.donePbis++;
  }
  for (const t of snapshot.tasks) {
    const r = row(t.sprint ?? pbiById.get(t.pbi ?? -1)?.sprint ?? null);
    r.tasks++;
    r.hours = round(r.hours + (t.estimate ?? 0));
    if (complete(t)) r.doneTasks++;
  }
  return rows;
}

/** 書き出した Projektor の形を Sprint ごとに数える（status の category と custom field だけを見る）。 */
export function countExport(doc) {
  const rows = new Map();
  const row = (sprintId) => {
    const k = sprintId === null ? "-" : sprintId.replace(/^sprint:/, "");
    if (!rows.has(k))
      rows.set(k, Object.fromEntries(COLUMNS.map((c) => [c, 0])));
    return rows.get(k);
  };
  for (const s of doc.sprints) row(s.externalRef);
  const done = (i) =>
    (i.statusKey ? BY_KEY.get(i.statusKey)?.category : null) === "done";
  for (const i of doc.issues) {
    const r = row(i.sprintId);
    if (i.type === "story") {
      r.pbis++;
      r.points = round(r.points + (i.customFields.story_points ?? 0));
      if (done(i)) r.donePbis++;
    } else {
      r.tasks++;
      r.hours = round(r.hours + (i.customFields.estimate_hours ?? 0));
      if (done(i)) r.doneTasks++;
    }
  }
  return rows;
}

/** 元と書き出し後の数字を並べ、違い・つながらない親・重なる照合キーを探す。 */
export function reconcile(snapshot, doc) {
  const src = countSource(snapshot),
    out = countExport(doc);
  const keys = [...new Set([...src.keys(), ...out.keys()])].sort(
    (a, b) => (a === "-" ? 1e9 : Number(a)) - (b === "-" ? 1e9 : Number(b)),
  );
  const zero = Object.fromEntries(COLUMNS.map((c) => [c, 0]));
  const rows = keys.map((sprint) => {
    const a = src.get(sprint) ?? zero,
      b = out.get(sprint) ?? zero;
    return {
      sprint,
      source: a,
      export: b,
      ok: COLUMNS.every((c) => a[c] === b[c]),
    };
  });
  const problems = [];
  for (const r of rows)
    if (!r.ok) problems.push(`Sprint ${r.sprint} の数字が合いません`);
  const refs = doc.issues.map((i) => i.externalRef);
  if (new Set(refs).size !== refs.length)
    problems.push("照合キーが重なっています");
  const stories = new Set(
    doc.issues.filter((i) => i.type === "story").map((i) => i.externalRef),
  );
  const orphans = doc.issues.filter(
    (i) => i.type === "task" && !stories.has(i.parentId),
  ).length;
  if (orphans)
    problems.push(`親の PBI につながらない Task が ${orphans} 件あります`);
  const sprintRefs = new Set(doc.sprints.map((s) => s.externalRef));
  const lost = doc.issues.filter(
    (i) => i.sprintId !== null && !sprintRefs.has(i.sprintId),
  ).length;
  if (lost) problems.push(`無い Sprint を指す項目が ${lost} 件あります`);
  const total = snapshot.pbis.length + snapshot.tasks.length;
  if (doc.issues.length !== total) problems.push("項目の総数が合いません");
  return { rows, problems, ok: problems.length === 0 };
}

/** 照らし合わせの表（Markdown、数字だけ）。 */
export function formatTable({ rows }) {
  const head = [
    "Sprint",
    "PBI",
    "SP",
    "Task",
    "見積もり h",
    "完了 PBI",
    "完了 Task",
    "一致",
  ];
  const cell = (a, b) => (a === b ? String(a) : `${a} → ${b}`);
  const lines = [
    `| ${head.join(" | ")} |`,
    `|${head.map(() => "---").join("|")}|`,
    ...rows.map(
      (r) =>
        `| ${r.sprint === "-" ? "(なし)" : r.sprint} | ${COLUMNS.map((c) => cell(r.source[c], r.export[c])).join(" | ")} | ${r.ok ? "○" : "×"} |`,
    ),
  ];
  return lines.join("\n");
}

async function getJson(url, key) {
  const r = await fetch(url, { headers: { authorization: `Bearer ${key}` } });
  const body = await r.json().catch(() => null);
  if (!r.ok || body?.ok !== true)
    throw new Error(
      `読めませんでした: ${new URL(url).pathname} ${r.status} ${body?.error ?? ""}`,
    );
  return body;
}

/** /bot/scrum から全部（本文あり）・履歴の全件・Sprint 最初の重みを読む。GET だけ。 */
export async function readAll(base, key) {
  const snapshot = await getJson(base, key);
  const events = [];
  for (let since = 0, page = 0; page < 1000; page++) {
    const { events: got } = await getJson(
      `${base}/history?since=${since}&limit=2000`,
      key,
    );
    events.push(...got);
    if (got.length < 2000) break;
    since = got[got.length - 1].seq;
  }
  const baselines = [];
  for (const b of snapshot.baselines ?? [])
    baselines.push(
      (await getJson(`${base}/baseline?sprint=${b.sprint}`, key)).baseline,
    );
  // 読んでいる間に書かれたら、数字と履歴がずれる。版が変わっていれば読み直してもらう。
  const after = await getJson(`${base}?body=0`, key);
  if (after.revision !== snapshot.revision)
    throw new Error("読んでいる間に記録が変わりました。もう一度流してください");
  return { snapshot, events, baselines };
}

function args(argv) {
  const out = { out: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--out") out.out = argv[++i];
    else throw new Error(`知らない引数: ${argv[i]}`);
  }
  if (out.out === undefined)
    throw new Error("--out <ファイル> の後にパスが要ります");
  return out;
}

async function main() {
  const a = args(process.argv.slice(2));
  const key = process.env.SCRUM_BOT_SECRET;
  if (!key)
    throw new Error(
      `鍵がありません。SCRUM_BOT_SECRET="$(op read '${SECRET_REF}')" を付けて実行してください`,
    );
  const base = (process.env.SCRUM_BOT_URL || DEFAULT_URL).replace(/\/$/, "");
  const data = await readAll(base, key);
  const doc = toProjektor(data);
  const result = reconcile(data.snapshot, doc);
  const json = JSON.stringify(doc, null, 2) + "\n";
  if (a.out) await writeFile(a.out, json, { mode: 0o600 });
  else process.stdout.write(json);
  const log = a.out ? console.log : console.error;
  log(formatTable(result));
  log(
    `項目 ${doc.issues.length} 件・Sprint ${doc.sprints.length} 件・履歴 ${doc.extras.events.length} 件・最初の重み ${doc.extras.baselines.length} 件・予定 ${doc.extras.plan.length} 件${a.out ? `を ${a.out} に書きました` : ""}。`,
  );
  if (!result.ok) {
    console.error("照らし合わせが合いません:", result.problems.join(" / "));
    process.exit(1);
  }
}

if (import.meta.url === `file://${process.argv[1]}`)
  main().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
