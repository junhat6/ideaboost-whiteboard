/**
 * 画面の読み元の切り替え（ADR 032）。`SCRUM_SOURCE` が "board" のときだけ、学校のスクラムの記録（ScrumCoordinator）を
 * 今の GitHub の読み取り（/api/board・/api/burndown・/api/current-sprint・/api/velocity）と同じ形に直して返す。
 * 既定（未設定・"github"）は今までどおり GitHub から読む。切り替えはこの 1 か所の値だけで行う。
 *
 * - 板の上の編集（題・本文・担当・Status・開閉・SP・見積もり・親・Sprint・タスク作成・PBI 作成・並べ替え）は
 *   server/scrum-writes.mjs が記録へ書く。GitHub の Issue へは読みも書きもしない（コメントなどの経路は閉じる）。
 * - 番号: 記録の項目ごとの短い番号（item.number）。GitHub から取り込んだもの（ref が github:<番号>）は元の Issue 番号、
 *   記録だけのものはその時点の最大の番号 + 1。古い記録（番号の列が無い頃）だけ SCRUM_NUMBER_BASE + id に戻る。
 *   url はどれも null（GitHub の Issue へつながない。元の Issue は移したときに not planned で閉じた）。
 * - Sprint は GitHub の milestone と同じ形（題・期日・割り当ての期間）にし、今の Sprint の決め方とベロシティの数え方は
 *   GitHub の読み取りと同じ関数を使う。
 */
import { currentSprintSelection } from "./sprint-boundary.mjs";
import { endedSprints } from "./velocity.mjs";

export const SCRUM_STORE_NAME = "engineer-first/idea-boost:scrum";
export const SCRUM_NUMBER_BASE = 100000;
const OWNER = "engineer-first",
  REPO = "idea-boost",
  PROJECT = 3;
const RECENT_CLOSED_DAYS = 10;
const STATUS_COLORS = [
  ["未整理", "GRAY"],
  ["壁打ち中", "PURPLE"],
  ["着手可能", "BLUE"],
  ["作業中", "YELLOW"],
  ["レビュー中", "ORANGE"],
  ["完了", "GREEN"],
  ["見送り", "RED"],
];

/** 読み元。"board" のときだけ記録から読む。それ以外の値はすべて GitHub（今までどおり）。 */
export function scrumSource(env) {
  return env?.SCRUM_SOURCE === "board" ? "board" : "github";
}

/** 記録の DO から全部を読む。binding が無ければ閉じる（GitHub へ黙って戻さない）。 */
export async function readScrum(env) {
  if (!env.SCRUM) {
    const e = new Error("scrum_not_configured");
    e.status = 503;
    throw e;
  }
  return env.SCRUM.getByName(SCRUM_STORE_NAME).read({});
}

const iso = (ms) =>
  ms === null || ms === undefined ? null : new Date(ms).toISOString();
const jstMidnight = (date) =>
  new Date(Date.parse(date + "T00:00:00+09:00")).toISOString();
const githubNumber = (ref) => {
  const m = /^github:(\d{1,9})$/.exec(ref ?? "");
  return m ? Number(m[1]) : null;
};
export const displayNumber = (item) =>
  Number.isSafeInteger(item.number) && item.number > 0
    ? item.number
    : (githubNumber(item.ref) ?? SCRUM_NUMBER_BASE + item.id);
export const laneId = (id) => `scrum-${id}`;
const complete = (t) =>
  t.status !== "見送り" &&
  !(t.state === "closed" && t.reason === "not_planned") &&
  (t.status === "完了" || (t.state === "closed" && t.reason === "completed"));

/** Sprint を GitHub の milestone の形に（期日は review の日、割り当ては start の 0 時から review の 0 時まで）。 */
export function sprintMilestone(s, { full = false } = {}) {
  const window =
    s.start && s.review && s.start < s.review
      ? {
          policy: "sprint-v2-exclusive-jst",
          startAt: jstMidnight(s.start),
          endAt: jstMidnight(s.review),
        }
      : undefined;
  return {
    number: s.number,
    title: s.title,
    dueOn: s.review ? `${s.review}T00:00:00Z` : null,
    ...(window ? { assignmentWindow: window } : {}),
    ...(full
      ? {
          state: "OPEN",
          hasAssignmentMetadata: !!s.start,
          goal: s.goal || null,
        }
      : {}),
  };
}

/** 項目の Sprint。Task は自分の Sprint が無ければ親 PBI の Sprint（記録の決まり、worker/scrum-store.ts の effectiveSprint）。 */
export function itemSprint(item, pbiSprint) {
  return item.kind === "task"
    ? (item.sprint ?? pbiSprint.get(item.pbi) ?? null)
    : item.sprint;
}

function issueOf(item, { sprints, tasksOf, hours, pbiSprint }) {
  const number = displayNumber(item);
  const sprint = itemSprint(item, pbiSprint);
  const milestone =
    sprint !== null && sprints.has(sprint)
      ? (({ number, title, dueOn }) => ({
          number,
          title,
          state: "OPEN",
          dueOn,
        }))(sprintMilestone(sprints.get(sprint)))
      : null;
  return {
    id: laneId(item.id),
    nodeId: laneId(item.id),
    number,
    // 正本は記録なので、取り込んだ項目にも GitHub の Issue へのリンクを付けない。元の Issue は移したときに
    // not planned で閉じてあり（2026-12-09）、リンク先で「見送り」に見えてしまう。番号は元の Issue 番号のまま。
    url: null,
    title: item.title,
    body: item.body,
    author: null,
    type: item.kind === "pbi" ? "PBI" : "Task",
    // ジャンル（ハッカソン・アプリ・発信・その他）。画面の絞り込みと予定の段に使う。PBI だけ。
    ...(item.kind === "pbi" ? { genre: item.genre ?? null } : {}),
    assignees: item.assignees.map((login) => ({
      login,
      name: null,
      avatarUrl: `https://avatars.githubusercontent.com/${login}`,
      url: `https://github.com/${login}`,
    })),
    status: item.status,
    revision: iso(item.updatedAt),
    // 画面はこの値が文字列のときだけ Status・親・並べ替えを編集させる。記録の項目は板の上で編集できる（ADR 032 第 2 段）。
    projectItemId: `scrum-item-${item.id}`,
    statusEditable: true,
    readOnly: false,
    source: "scrum",
    parentId: item.kind === "task" ? laneId(item.pbi) : null,
    subIssueCount: item.kind === "pbi" ? (tasksOf.get(item.id) ?? 0) : 0,
    createdAt: iso(item.createdAt),
    milestone,
    state: item.state === "closed" ? "CLOSED" : "OPEN",
    stateReason:
      item.state === "closed"
        ? item.reason === "not_planned"
          ? "NOT_PLANNED"
          : "COMPLETED"
        : null,
    // 板の書き込みの前提（expectedFingerprint）。GitHub の読み取りと同じ作り方（題・本文・担当の SHA-256）。
    // 値は scrumBoard / scrumIssue が埋める（ここは同期の関数なので仮の値）。
    fingerprint: "",
    ...(item.kind === "task" && hours ? { estimateHours: item.estimate } : {}),
  };
}

export function prepare(snap, env) {
  const sprints = new Map(snap.sprints.map((s) => [s.number, s]));
  const tasksOf = new Map();
  for (const t of snap.tasks) tasksOf.set(t.pbi, (tasksOf.get(t.pbi) ?? 0) + 1);
  const ctx = {
    sprints,
    tasksOf,
    // Task の Sprint は親から引き継ぐので、画面には引き継いだ Sprint を出す（「Sprint 違い」にしない）。
    pbiSprint: new Map(snap.pbis.map((p) => [p.id, p.sprint])),
    hours: env.ESTIMATE_HOURS_READ_ENABLED === "true",
  };
  const lanes = snap.pbis.map((p) => issueOf(p, ctx));
  const byLane = new Map(lanes.map((l) => [l.id, l]));
  const tasks = snap.tasks.map((t) => ({
    ...issueOf(t, ctx),
    lane: laneId(t.pbi),
  }));
  return { sprints, lanes, tasks, byLane };
}

/** server/github.mjs の fingerprint と同じ作り方（題・本文・担当の login の小文字を並べた SHA-256）。 */
export async function itemFingerprint(item) {
  const users = item.assignees.map((a) => a.toLowerCase()).sort();
  const value = JSON.stringify([item.title, item.body, users]);
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return [...new Uint8Array(hash)]
    .map((n) => n.toString(16).padStart(2, "0"))
    .join("");
}

/** 1 件の PBI か Task を、板の書き込みの応答に入れる形（scrumBoard の lanes / tasks と同じ）で返す。 */
export async function scrumIssue(snap, env, item) {
  const ctx = prepare(snap, env);
  const view = [...ctx.lanes, ...ctx.tasks].find(
    (i) => i.id === laneId(item.id),
  );
  return { ...view, fingerprint: await itemFingerprint(item) };
}

/** GET /api/board と同じ形。milestone が null なら開いた PBI（recentClosed なら最近閉じたものも）と、その Task。 */
export async function scrumBoard(
  snap,
  env,
  { milestone = null, recentClosed = false, now = Date.now() } = {},
) {
  const { sprints, lanes: all, tasks: allTasks, byLane } = prepare(snap, env);
  const closedSince = now - RECENT_CLOSED_DAYS * 86400_000;
  const closedAt = new Map(snap.pbis.map((p) => [laneId(p.id), p.closedAt]));
  let lanes, tasks;
  if (milestone === null) {
    lanes = all.filter(
      (l) =>
        l.state === "OPEN" ||
        (recentClosed && (closedAt.get(l.id) ?? 0) >= closedSince),
    );
    const shown = new Set(lanes.map((l) => l.id));
    tasks = allTasks.filter((t) => shown.has(t.lane));
  } else {
    tasks = allTasks.filter(
      (t) =>
        t.milestone?.number === milestone ||
        (t.milestone === null &&
          byLane.get(t.lane)?.milestone?.number === milestone),
    );
    const used = new Set(tasks.map((t) => t.lane));
    lanes = all.filter(
      (l) => l.milestone?.number === milestone || used.has(l.id),
    );
  }
  const raw = new Map(
    [...snap.pbis, ...snap.tasks].map((i) => [laneId(i.id), i]),
  );
  await Promise.all(
    [...lanes, ...tasks].map(async (i) => {
      i.fingerprint = await itemFingerprint(raw.get(i.id));
    }),
  );
  const points = env.STORY_POINTS_READ_ENABLED === "true";
  const hours = env.ESTIMATE_HOURS_READ_ENABLED === "true";
  return {
    ...(points
      ? {
          storyPoints: {
            values: Object.fromEntries(
              snap.pbis
                .filter((p) => lanes.some((l) => l.id === laneId(p.id)))
                .map((p) => [displayNumber(p), p.points]),
            ),
          },
        }
      : {}),
    lanes,
    tasks,
    unparented: { complete: true, tasks: [] },
    // 予定（マスタースケジュールの節目と帯）。bot が記録へ書いたもの。
    plan: Array.isArray(snap.plan) ? snap.plan : [],
    assigneeOptions: [],
    scope: {
      ...(points ? { storyPointsField: true } : {}),
      ...(hours
        ? { estimateHoursField: true, estimateHoursVisibility: "public" }
        : {}),
      owner: OWNER,
      repo: REPO,
      projectNumber: PROJECT,
      projectUrl: `https://github.com/orgs/${OWNER}/projects/${PROJECT}`,
      viewNumber: 16,
      // 記録の版を入れる。板の写し（worker/reader.ts）は /api/scope の鍵と比べ、記録が変われば読み直す。
      viewFilter: `scrum-store:r${snap.revision}`,
      filterApplied: true,
      filterTarget: "PBI rows",
      childTasksExpanded: true,
      recentClosed:
        recentClosed && milestone === null
          ? { days: RECENT_CLOSED_DAYS, filter: "scrum-store" }
          : null,
      milestone,
      selectedMilestone: milestone,
      milestones: [...sprints.values()].map((s) => {
        const m = sprintMilestone(s);
        return {
          number: m.number,
          title: m.title,
          state: "OPEN",
          dueOn: m.dueOn,
          ...(m.assignmentWindow
            ? { assignmentWindow: m.assignmentWindow }
            : {}),
        };
      }),
      statusOptions: STATUS_COLORS.map(([name]) => name),
      statusColors: STATUS_COLORS.map(([name, color]) => ({ name, color })),
      concurrency: "scrum store; read-only on the board",
      source: "scrum",
    },
    fetchedAt: new Date(now).toISOString(),
    warnings: [
      "学校のスクラムの記録（作業ボードの保存先）から読んでいます。板の上では編集できません。",
    ],
  };
}

/** GET /api/burndown（観測）と同じ形。Sprint に入っている Task（末端）を全部返す。 */
export function scrumBurndown(
  snap,
  env,
  { now = Date.now(), comments = false } = {},
) {
  const { sprints, tasks, byLane } = prepare(snap, env);
  const raw = new Map(snap.tasks.map((x) => [laneId(x.id), x]));
  const out = tasks
    .map((t) => ({
      id: t.id,
      parent: t.parentId,
      pbi: t.lane,
      estimate: raw.get(t.id).estimate,
      status: t.status,
      state: t.state,
      stateReason: t.stateReason,
      complete: complete(raw.get(t.id)),
      milestone: (t.milestone ?? byLane.get(t.lane)?.milestone)?.number,
    }))
    .filter((t) => t.milestone)
    // GitHub の観測と同じ範囲: 開いた PBI の Task と、今が割り当ての期間の中にある Sprint の Task。
    .filter((t) => {
      if (byLane.get(t.pbi)?.state === "OPEN") return true;
      const w = sprintMilestone(sprints.get(t.milestone)).assignmentWindow;
      return !!w && Date.parse(w.startAt) <= now && now < Date.parse(w.endAt);
    });
  return {
    ok: true,
    scope: "scrum-store",
    observedAt: new Date(now).toISOString(),
    milestones: [...sprints.values()].map((s) => {
      const m = sprintMilestone(s);
      return {
        number: m.number,
        title: m.title,
        dueOn: m.dueOn,
        ...(m.assignmentWindow ? { assignmentWindow: m.assignmentWindow } : {}),
      };
    }),
    tasks: out,
    excludedChildren: [],
    // コメントは記録に無い。0 件と断定しないよう null（読めない）にする。
    ...(comments ? { commentActivity: null } : {}),
    refs: Object.fromEntries(
      out.map((o) => [o.id, displayNumber(raw.get(o.id))]),
    ),
  };
}

/** GET /api/current-sprint と同じ形。 */
export function scrumCurrentSprint(snap, now = Date.now()) {
  return {
    ok: true,
    ...currentSprintSelection(
      snap.sprints.map((s) => sprintMilestone(s, { full: true })),
      now,
    ),
    checkedAt: new Date(now).toISOString(),
  };
}

/** GET /api/velocity と同じ形。完了の定義は GitHub と同じ（completed で閉じた PBI の SP）。 */
export function scrumVelocity(snap, now = Date.now()) {
  const ended = endedSprints(
    snap.sprints.map((s) => sprintMilestone(s, { full: true })),
    now,
  );
  if (!ended) {
    const e = new Error("sprint_catalog_unavailable");
    e.status = 503;
    throw e;
  }
  return {
    ok: true,
    sprints: ended.map((sprint) => {
      const done = snap.pbis.filter(
        (p) =>
          p.sprint === sprint.number &&
          p.state === "closed" &&
          p.reason === "completed",
      );
      const pointed = done.filter((p) => p.points !== null);
      return {
        ...sprint,
        velocity:
          Math.round(pointed.reduce((a, p) => a + p.points, 0) * 1000) / 1000,
        pbis: done.length,
        unpointed: done.length - pointed.length,
        examples: pointed.map((p) => ({
          number: displayNumber(p),
          title: p.title.slice(0, 200),
          points: p.points,
        })),
      };
    }),
    checkedAt: new Date(now).toISOString(),
  };
}

/** GET /api/scope と同じ形。板の写しの鍵（worker/reader.ts が scrumBoard の scope と比べる並び）。 */
export function scrumScope(snap, env) {
  return {
    ok: true,
    scopeKey: JSON.stringify([
      `scrum-store:r${snap.revision}`,
      STATUS_COLORS.map(([name]) => name),
      STATUS_COLORS.map(([name, color]) => ({ name, color })),
      ...(env.STORY_POINTS_READ_ENABLED === "true" ? [true] : []),
      ...(env.ESTIMATE_HOURS_READ_ENABLED === "true" ? [true] : []),
    ]),
  };
}

/** GET /api/milestones と同じ形（開いた Sprint の候補）。 */
export function scrumMilestones(snap) {
  return {
    milestones: snap.sprints.map((s) => {
      const m = sprintMilestone(s);
      return { number: m.number, title: m.title, dueOn: m.dueOn };
    }),
  };
}

/** GET /api/story-points と同じ形（番号 → SP、未設定は null）。 */
export function scrumStoryPoints(snap, numbers) {
  const by = new Map(snap.pbis.map((p) => [displayNumber(p), p.points]));
  return {
    values: Object.fromEntries(
      numbers.filter((n) => by.has(n)).map((n) => [n, by.get(n)]),
    ),
  };
}

/** GET /api/assignees と同じ形（記録に出てくる login）。 */
export function scrumAssignees(snap) {
  const logins = [
    ...new Set([...snap.pbis, ...snap.tasks].flatMap((i) => i.assignees)),
  ].sort();
  return {
    assigneeOptions: logins.map((login) => ({
      login,
      name: null,
      avatarUrl: `https://avatars.githubusercontent.com/${login}`,
    })),
  };
}
