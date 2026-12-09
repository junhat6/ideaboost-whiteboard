#!/usr/bin/env node
/**
 * GitHub の 1 つの Sprint（マイルストーン、ラベル scrum-record）の PBI・Task を、作業ボードの学校のスクラムの記録へ
 * 取り込む（ADR 032）。GitHub は `gh` で読むだけで、何も書き換えない・閉じない。
 *
 *   node scripts/scrum-import.mjs --milestone 14 --dry-run   読んで数字を出すだけ（書かない）
 *   node scripts/scrum-import.mjs --milestone 14             /bot/scrum へ 1 回で書き、読み直して数字を照らす
 *
 * 宛先は SCRUM_BOT_URL（既定は Access の外の旧ホストの /bot/scrum）。鍵は環境変数 SCRUM_BOT_SECRET で渡す
 * （`SCRUM_BOT_SECRET="$(op read 'op://Automation/ideaboost SCRUM_BOT_SECRET/credential')"`）。鍵の値は表示・ログに出さない。
 * 照らす数字: PBI の件数・SP の合計・Task の件数・見積もり時間の合計（見送りを除く）・未設定の件数・閉じた Task の件数。
 * 1 つでも違えば失敗（終了コード 1）。
 *
 *   node scripts/scrum-import.mjs --milestone 13 --done-only [--dry-run]
 *     終わった Sprint のベロシティの分だけ（Sprint と、完了で閉じた PBI の題・SP）を写す。板のベロシティは直近 3 つの
 *     終わった Sprint を数えるので、board へ切り替える前に、その Sprint をこれで入れる（数え方は GET /api/velocity と同じ:
 *     ラベルを問わず milestone の CLOSED・COMPLETED の PBI）。本文・Task は写さない。
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
const OWNER = "engineer-first",
  REPO = "idea-boost",
  PROJECT = 3,
  LABEL = "scrum-record";
const DEFAULT_URL =
  "https://ideaboost-whiteboard.ideaboost-whiteboard.workers.dev/bot/scrum";
const SECRET_REF = "op://Automation/ideaboost SCRUM_BOT_SECRET/credential";
const STATUSES = [
  "未整理",
  "壁打ち中",
  "着手可能",
  "作業中",
  "レビュー中",
  "完了",
  "見送り",
];

function args(argv) {
  const out = { dryRun: false, doneOnly: false, milestone: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--dry-run") out.dryRun = true;
    else if (argv[i] === "--done-only") out.doneOnly = true;
    else if (argv[i] === "--milestone") out.milestone = Number(argv[++i]);
    else throw new Error(`知らない引数: ${argv[i]}`);
  }
  if (!Number.isSafeInteger(out.milestone) || out.milestone < 1)
    throw new Error("--milestone <番号> が要ります");
  return out;
}

async function gql(query, variables) {
  const a = ["api", "graphql", "-f", `query=${query}`];
  for (const [k, v] of Object.entries(variables))
    a.push(typeof v === "number" ? "-F" : "-f", `${k}=${v}`);
  const { stdout } = await run("gh", a, { maxBuffer: 32 * 1024 * 1024 });
  const data = JSON.parse(stdout);
  if (data.errors?.length) throw new Error("GitHub の読み取りに失敗しました");
  return data.data;
}

const FIELD = (name, alias) =>
  `${alias}:fieldValueByName(name:"${name}"){ __typename ... on ProjectV2ItemIssueFieldValue{issueFieldValue{... on IssueFieldNumberValue{value}}} ... on ProjectV2ItemFieldNumberValue{number} ... on ProjectV2ItemFieldSingleSelectValue{name} }`;

/** マイルストーンと、その scrum-record の Issue を全部読む（読み取りだけ）。 */
export async function readGithub(milestone, { doneOnly = false } = {}) {
  const issues = [];
  const filter = doneOnly
    ? "states:[CLOSED]"
    : `labels:["${LABEL}"],states:[OPEN,CLOSED]`;
  let after = null,
    meta = null;
  for (let page = 0; page < 20; page++) {
    const data = await gql(
      `query($number:Int!,$after:String){repository(owner:"${OWNER}",name:"${REPO}"){milestone(number:$number){number title description dueOn issues(first:50,after:$after,${filter}){totalCount pageInfo{hasNextPage endCursor} nodes{number title body state stateReason createdAt issueType{name} assignees(first:20){nodes{login}} parent{number} subIssuesSummary{total} projectItems(first:10${doneOnly ? ",includeArchived:true" : ""}){nodes{project{number} ${FIELD("Status", "status")} ${FIELD("Story points", "sp")} ${FIELD("Estimate Hours", "hours")}}}}}}}}`,
      { number: milestone, ...(after ? { after } : {}) },
    );
    const m = data.repository.milestone;
    if (!m) throw new Error(`マイルストーン ${milestone} がありません`);
    meta = m;
    issues.push(...m.issues.nodes);
    if (!m.issues.pageInfo.hasNextPage) {
      if (issues.length !== m.issues.totalCount)
        throw new Error("Issue を読みきれませんでした");
      break;
    }
    after = m.issues.pageInfo.endCursor;
  }
  if (doneOnly) return { meta, issues, order: [] };
  // PBI の並びは Project 3 の並び（POSITION）。
  const order = [];
  after = null;
  for (let page = 0; page < 40; page++) {
    const data = await gql(
      `query($after:String){organization(login:"${OWNER}"){projectV2(number:${PROJECT}){items(first:100,after:$after,orderBy:{field:POSITION,direction:ASC}){pageInfo{hasNextPage endCursor} nodes{content{... on Issue{number repository{nameWithOwner}}}}}}}}`,
      after ? { after } : {},
    );
    const c = data.organization.projectV2.items;
    for (const n of c.nodes)
      if (n.content?.repository?.nameWithOwner === `${OWNER}/${REPO}`)
        order.push(n.content.number);
    if (!c.pageInfo.hasNextPage) break;
    after = c.pageInfo.endCursor;
  }
  return { meta, issues, order };
}

const value = (v) =>
  v === null || v === undefined
    ? null
    : (v.issueFieldValue?.value ?? v.number ?? v.name ?? null);

/** GitHub の読み取りを、記録の操作（ops）と、照らすための数字に直す。 */
export function toOps({ meta, issues, order }, { doneOnly = false } = {}) {
  if (doneOnly)
    issues = issues.filter(
      (i) =>
        i.issueType?.name === "PBI" &&
        i.state === "CLOSED" &&
        i.stateReason === "COMPLETED",
    );
  const item = (i) => {
    const own = i.projectItems.nodes.filter(
      (n) => n.project.number === PROJECT,
    );
    if (own.length > 1)
      throw new Error(`#${i.number} が Project ${PROJECT} に 2 つあります`);
    const f = own[0] ?? {};
    const status = value(f.status);
    return {
      number: i.number,
      type: i.issueType?.name,
      title: i.title.slice(0, 256),
      body: i.body.slice(0, 20000),
      status: STATUSES.includes(status) ? status : null,
      sp: value(f.sp),
      hours: value(f.hours),
      assignees: [
        ...new Set(i.assignees.nodes.map((a) => a.login.toLowerCase())),
      ].slice(0, 10),
      closed: i.state === "CLOSED",
      reason:
        i.stateReason === "NOT_PLANNED" || i.stateReason === "DUPLICATE"
          ? "not_planned"
          : "completed",
      parent: i.parent?.number ?? null,
      leaf: i.subIssuesSummary.total === 0,
    };
  };
  const all = issues.map(item);
  const pbis = all.filter((i) => i.type === "PBI");
  const pbiNumbers = new Set(pbis.map((p) => p.number));
  const tasks = all.filter((i) => i.type !== "PBI");
  for (const t of tasks) {
    if (!pbiNumbers.has(t.parent))
      throw new Error(
        `#${t.number} の親が、この Sprint の PBI ではありません（取り込みは PBI → Task の 1 段だけ）`,
      );
    if (!t.leaf)
      throw new Error(
        `#${t.number} に子があります（取り込みは PBI → Task の 1 段だけ）`,
      );
  }
  const rank = (n) => {
    const i = order.indexOf(n);
    return i < 0 ? 1e6 + n : i + 1;
  };
  const start =
    /"assignment_start_date"\s*:\s*"(\d{4}-\d{2}-\d{2})"/.exec(
      meta.description ?? "",
    )?.[1] ??
    /開始:\s*(\d{4}-\d{2}-\d{2})/.exec(meta.description ?? "")?.[1] ??
    null;
  const review = meta.dueOn
    ? new Date(Date.parse(meta.dueOn) + 9 * 3600_000).toISOString().slice(0, 10)
    : null;
  const goal = (meta.description ?? "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .trim()
    .slice(0, 4000);
  const ref = (n) => `github:${n}`;
  const ops = [
    {
      op: "sprint",
      number: meta.number,
      title: meta.title,
      start,
      review,
      goal,
    },
    ...pbis
      .sort((a, b) => rank(a.number) - rank(b.number))
      .map((p, n) => ({
        op: "pbi",
        ref: ref(p.number),
        sprint: meta.number,
        title: p.title,
        ...(doneOnly ? {} : { body: p.body }),
        status: p.status,
        points: p.sp,
        assignees: p.assignees,
        rank: n + 1,
      })),
    ...tasks.map((t) => ({
      op: "task",
      ref: ref(t.number),
      pbi: ref(t.parent),
      title: t.title,
      body: t.body,
      status: t.status,
      estimate: t.hours,
      assignees: t.assignees,
    })),
    // 開閉を GitHub に合わせる（取り込み直しで開き直したものも戻る）。close / reopen は Status を動かすので、
    // 最後に元の Status を書き直す（変わらなければ何も起きない）。
    ...all.map((i) =>
      i.closed
        ? { op: "close", ref: ref(i.number), reason: i.reason }
        : { op: "reopen", ref: ref(i.number) },
    ),
    ...all.map((i) => ({
      op: i.type === "PBI" ? "pbi" : "task",
      ref: ref(i.number),
      status: i.status,
    })),
  ];
  const dropped = (i) =>
    i.status === "見送り" || (i.closed && i.reason === "not_planned");
  const live = tasks.filter((t) => !dropped(t));
  const round = (n) => Math.round(n * 100) / 100;
  const expected = {
    sprint: meta.number,
    pbis: pbis.length,
    points: round(pbis.reduce((s, p) => s + (p.sp ?? 0), 0)),
    pointsUnset: pbis.filter((p) => p.sp === null).length,
    tasks: tasks.length,
    hours: round(live.reduce((s, t) => s + (t.hours ?? 0), 0)),
    hoursUnset: live.filter((t) => t.hours === null).length,
    closedTasks: tasks.filter((t) => t.closed).length,
  };
  return { ops, expected };
}

async function secret() {
  // 子のプロセスから op を呼ぶと 1Password の認可が時間切れになることがある（2026-12-09）。鍵は呼ぶ側の
  // シェルで op read して環境変数で渡す。値は表示・ログに出さない。
  const key = process.env.SCRUM_BOT_SECRET;
  if (!key)
    throw new Error(
      `鍵がありません。SCRUM_BOT_SECRET="$(op read '${SECRET_REF}')" を付けて実行してください`,
    );
  return key;
}

async function main() {
  const a = args(process.argv.slice(2));
  const opt = { doneOnly: a.doneOnly };
  const { ops, expected } = toOps(await readGithub(a.milestone, opt), opt);
  console.log("GitHub から読んだ数字:", JSON.stringify(expected));
  if (a.dryRun)
    return console.log(`書いていません（--dry-run）。操作 ${ops.length} 件。`);
  const url = process.env.SCRUM_BOT_URL || DEFAULT_URL;
  const key = await secret();
  const requestId = `import-m${a.milestone}${a.doneOnly ? "-done" : ""}-${Date.now()}`;
  const r = await fetch(url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${key}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ requestId, ops, read: { sprint: a.milestone } }),
  });
  const body = await r.json().catch(() => null);
  if (!r.ok || body?.ok !== true) {
    console.error(
      "書けませんでした:",
      r.status,
      body?.error ?? "",
      body?.index ?? "",
      body?.detail ?? "",
    );
    if (body?.ambiguous)
      console.error(
        "結果が分かりません。GET で確かめてから送り直すか決めてください（自動では送り直しません）。",
      );
    process.exit(1);
  }
  const got = body.snapshot.summary.find((s) => s.sprint === a.milestone);
  const { doneHours: _d, ...stored } = got ?? {};
  console.log("保存先から読み直した数字:", JSON.stringify(stored));
  const diff = Object.keys(expected).filter((k) => expected[k] !== stored[k]);
  if (diff.length) {
    console.error("数字が合いません:", diff.join(", "));
    process.exit(1);
  }
  console.log(
    `一致しました（requestId ${requestId}、変わった操作 ${body.results.filter((x) => x.changed.length).length} 件）。`,
  );
}

if (import.meta.url === `file://${process.argv[1]}`)
  main().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
