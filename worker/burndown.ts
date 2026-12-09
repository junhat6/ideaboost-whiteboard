import {
  applyReviewWrite,
  expiredReviewKeys,
  parseReviewWrite,
  REVIEW_RECEIPTS_MAX,
  reviewNotesKey,
  reviewWriteInput,
  storedReviewNotes,
  type ReviewReceipt,
} from "./review-notes";
import {
  BOARD_DISPLAY_KEY,
  BOARD_DISPLAY_RECEIPTS_KEY,
  BOARD_DISPLAY_RECEIPTS_MAX,
  type BoardDisplayReceipt,
  applyBoardDisplayWrite,
  boardDisplayInput,
  parseBoardDisplayWrite,
  publicBoardDisplay,
  storedBoardDisplay,
} from "./board-display";
// 保存観測は不変。表示時だけ最新の対象・見積で投影し、完了日時は推測しない。
export type BurnTask = {
  id: string;
  parent: string;
  pbi?: string;
  estimate: number | null;
  status: string | null;
  complete: boolean;
  state?: "OPEN" | "CLOSED";
  stateReason?: "COMPLETED" | "NOT_PLANNED" | "REOPENED" | "DUPLICATE" | null;
  milestone: number;
};
export type BurnSource = {
  ok: true;
  scope: string;
  observedAt: string;
  milestones: {
    number: number;
    title: string;
    dueOn: string | null;
    assignmentWindow?: { policy: string; startAt: string; endAt: string };
  }[];
  tasks: BurnTask[];
  excludedChildren?: { milestone: number; count: number }[];
  // 作業 ID → Issue 番号。応答の表示（途中で抜けた作業の #番号）にだけ使い、
  // 観測の signature・snapshot・保存 summary には入れない（保存形を変えない）。
  refs?: Record<string, number>;
};
export type SchoolSchedule = { schoolDays: string[]; revision: string };
const sprint9Days = [
  "2026-10-21",
  "2026-10-22",
  "2026-10-23",
  "2026-10-26",
  "2026-10-27",
  "2026-10-28",
];
export function validSchoolDays(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= 60 &&
    value.every(
      (day, i) =>
        typeof day === "string" &&
        /^20\d{2}-\d{2}-\d{2}$/.test(day) &&
        Number.isFinite(Date.parse(day + "T00:00:00Z")) &&
        new Date(day + "T00:00:00Z").toISOString().slice(0, 10) === day &&
        (i === 0 || value[i - 1] < day),
    ) &&
    (value.length < 2 ||
      Date.parse(value.at(-1)!) - Date.parse(value[0]) <= 180 * 86400000)
  );
}

export const cancelledBurnTask = (t: BurnTask) =>
  t.status === "見送り" ||
  (t.state === "CLOSED" &&
    ["NOT_PLANNED", "DUPLICATE"].includes(t.stateReason ?? ""));
// 見送り（2026-12-07、先生の指摘）。Status 見送りか not planned で閉じた作業は「終わった」のではない。
// 取消（cancelled）として残り・全体から外すのは従来どおり（保存済みの summary と照合するため意味を変えない）で、
// 別に deferredHours として数え、画面のバーンダウンでは残りに足して「うち見送り」と示す。duplicate は重複なので入れない。
export const deferredBurnTask = (t: BurnTask) =>
  t.status === "見送り" ||
  (t.state === "CLOSED" && t.stateReason === "NOT_PLANNED");
const deferredHoursOf = (tasks: BurnTask[]) =>
  tasks
    .filter(deferredBurnTask)
    .reduce(
      (sum, t) =>
        sum + (t.estimate !== null && t.estimate > 0 ? t.estimate : 0),
      0,
    );
export const completedBurnTask = (t: BurnTask) =>
  !cancelledBurnTask(t) &&
  (t.status === "完了" ||
    (t.state === "CLOSED" && t.stateReason === "COMPLETED"));
type Summary = ReturnType<typeof summarizeBurn>;
type EndingBoundary = { cutoff: string; policy: string };
type Observation = {
  day: string;
  observedAt: string;
  scope: string;
  snapshotKey: string;
  summaries: Record<string, Summary>;
  changes: Record<
    string,
    { added: number; removed: number; reestimated: number; reopened: number }
  >;
};
type Storage = Pick<
  DurableObjectStorage,
  "get" | "put" | "list" | "delete" | "getAlarm" | "setAlarm" | "transaction"
>;
type AlarmRetry = { day: string; attempts: number };
const alarmRetryDelays = [60000, 300000, 900000];
const transientSourceStatuses = [429, 500, 502, 503, 504];
class ObservationSourceError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    readonly code?: string,
    readonly upstreamStatus?: number,
  ) {
    super(message);
  }
  get retryable() {
    if (
      [
        "scope_not_public",
        "estimate_hours_not_public",
        "observation_incomplete",
        "invalid_private_key",
        "estimate_hours_unavailable",
      ].includes(this.code ?? this.message) ||
      (this.status !== null && !transientSourceStatuses.includes(this.status))
    )
      return false;
    // GitHub's API boundary wraps all upstream HTTP failures in 502. Do not
    // mistake an upstream 401 or a malformed GraphQL response for an outage.
    if (this.code === "github_request_failed")
      return transientSourceStatuses.includes(this.upstreamStatus ?? 0);
    if (this.code?.startsWith("github_"))
      return this.code === "github_network_error";
    return true;
  }
}
export const jstDay = (time: number) =>
  new Date(time + 9 * 3600000).toISOString().slice(0, 10);
export const nextJstDay = (time: number) => {
  const today = Date.parse(jstDay(time) + "T00:10:00+09:00");
  return today > time ? today : today + 86400000;
};
const assignmentPolicy = "sprint-v2-exclusive-jst";
function assignmentWindow(milestone: BurnSource["milestones"][number]) {
  const window = milestone.assignmentWindow;
  if (!window || window.policy !== assignmentPolicy) return null;
  const start = Date.parse(window.startAt),
    end = Date.parse(window.endAt);
  // Only the formal, exclusive JST-midnight contract supports the daily index.
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start >= end ||
    (start + 9 * 3600000) % 86400000 !== 0 ||
    (end + 9 * 3600000) % 86400000 !== 0
  )
    return null;
  return { start, end, policy: window.policy };
}
export function validateBurnSource(value: unknown): value is BurnSource {
  const v = value as BurnSource;
  return (
    !!v &&
    v.ok === true &&
    typeof v.scope === "string" &&
    v.scope.length < 2000 &&
    typeof v.observedAt === "string" &&
    Number.isFinite(Date.parse(v.observedAt)) &&
    Array.isArray(v.milestones) &&
    v.milestones.length <= 100 &&
    v.milestones.every(
      (m) =>
        Number.isSafeInteger(m.number) &&
        m.number > 0 &&
        typeof m.title === "string" &&
        (m.dueOn === null ||
          (typeof m.dueOn === "string" &&
            Number.isFinite(Date.parse(m.dueOn)))) &&
        (m.assignmentWindow === undefined ||
          (!!m.assignmentWindow &&
            typeof m.assignmentWindow.policy === "string" &&
            m.assignmentWindow.policy.length <= 100 &&
            typeof m.assignmentWindow.startAt === "string" &&
            Number.isFinite(Date.parse(m.assignmentWindow.startAt)) &&
            typeof m.assignmentWindow.endAt === "string" &&
            Number.isFinite(Date.parse(m.assignmentWindow.endAt)) &&
            Date.parse(m.assignmentWindow.startAt) <
              Date.parse(m.assignmentWindow.endAt))),
    ) &&
    (v.excludedChildren === undefined ||
      (Array.isArray(v.excludedChildren) &&
        v.excludedChildren.length <= 500 &&
        v.excludedChildren.every(
          (e) =>
            Number.isSafeInteger(e.count) &&
            e.count >= 0 &&
            v.milestones.some((m) => m.number === e.milestone),
        ))) &&
    Array.isArray(v.tasks) &&
    v.tasks.length <= 500 &&
    new TextEncoder().encode(JSON.stringify({ ...v, refs: undefined })).length <
      100000 &&
    new Set(v.tasks.map((t) => t.id)).size === v.tasks.length &&
    v.tasks.every(
      (t) =>
        typeof t.id === "string" &&
        t.id.length < 100 &&
        typeof t.parent === "string" &&
        t.parent.length < 100 &&
        (t.pbi === undefined ||
          (typeof t.pbi === "string" && t.pbi.length < 100)) &&
        (t.estimate === null ||
          (typeof t.estimate === "number" &&
            Number.isFinite(t.estimate) &&
            t.estimate >= 0 &&
            t.estimate <= 1000)) &&
        (t.status === null || typeof t.status === "string") &&
        (t.state === undefined || ["OPEN", "CLOSED"].includes(t.state)) &&
        (t.stateReason === undefined ||
          t.stateReason === null ||
          ["COMPLETED", "NOT_PLANNED", "REOPENED", "DUPLICATE"].includes(
            t.stateReason,
          )) &&
        t.complete === completedBurnTask(t) &&
        Number.isSafeInteger(t.milestone) &&
        v.milestones.some((m) => m.number === t.milestone),
    )
  );
}
export function summarizeBurn(tasks: BurnTask[], excludedChildren = 0) {
  const active = tasks.filter((t) => !cancelledBurnTask(t));
  return {
    excludedChildren,
    remainingHours: active.reduce(
      (sum, t) => sum + (!t.complete && t.estimate !== null ? t.estimate : 0),
      0,
    ),
    estimatedHours: active.reduce((sum, t) => sum + (t.estimate ?? 0), 0),
    unestimated: active.filter((t) => t.estimate === null).length,
    estimated: active.filter((t) => t.estimate !== null).length,
    total: active.length,
    cancelled: tasks.length - active.length,
    deferred: tasks.filter(deferredBurnTask).length,
    deferredHours: deferredHoursOf(tasks),
    // 見積の無い、終わっていない作業の件数（2026-12-09）。未見積（unestimated）は完了した作業も数えるため、
    // 「残り 0h・未見積 1件」が終わったのか残っているのか読めなかった。見送りも終わっていないので含める。
    // 0h で済んだように見せず、画面は「残り Xh ＋ 見積なし n件」と件数で示す。保存済み summary との照合には使わない。
    openUnestimated: tasks.filter(
      (t) =>
        t.estimate === null &&
        (deferredBurnTask(t) || (!cancelledBurnTask(t) && !t.complete)),
    ).length,
  };
}
// 古い snapshot も同じ正本判定を検証する。不完全な記録を空の集合にしない。
function snapshotTasks(value: unknown): BurnTask[] | null {
  if (
    !Array.isArray(value) ||
    value.some((task) => !task || typeof task !== "object")
  )
    return null;
  const milestones = [...new Set(value.map((task) => task.milestone))].map(
    (number) => ({ number, title: "snapshot", dueOn: null }),
  );
  const candidate = {
    ok: true,
    scope: "snapshot",
    observedAt: "2000-01-01T00:00:00Z",
    milestones,
    tasks: value,
  };
  return validateBurnSource(candidate) ? candidate.tasks : null;
}

// 配列の形だけでは切り詰められたsnapshotを検出できない。保存summaryとも照合する。
function observationTasks(
  value: unknown,
  record: Observation,
): BurnTask[] | null {
  const tasks = snapshotTasks(value);
  if (
    tasks === null ||
    tasks.some(
      (task) => !Object.hasOwn(record.summaries, String(task.milestone)),
    )
  )
    return null;
  const fields = [
    "remainingHours",
    "estimatedHours",
    "unestimated",
    "estimated",
    "total",
    "cancelled",
  ] as const;
  for (const [milestone, expected] of Object.entries(record.summaries)) {
    const actual = summarizeBurn(
      tasks.filter((task) => task.milestone === Number(milestone)),
    );
    if (!expected || fields.some((field) => actual[field] !== expected[field]))
      return null;
  }
  return tasks;
}

export function rebaseBurn(basis: BurnTask[] | null, snapshot: unknown) {
  const unknown = (reason: string, unknownTasks: number | null = null) => ({
    remainingHours: null,
    unknownTasks,
    assumedIncompleteTasks: null,
    reason,
    byPbi: null,
  });
  if (basis === null) return unknown("basis_unavailable");
  const past = snapshotTasks(snapshot);
  if (past === null) return unknown("snapshot_unavailable");
  const byId = new Map(past.map((task) => [task.id, task]));
  const active = basis.filter((task) => !cancelledBurnTask(task));
  // 0h と未見積は数値寄与しない。未見積件数は基準 summary に残す。
  const weighted = active.filter(
    (task) => task.estimate !== null && task.estimate > 0,
  );
  // 利用者承認の遡及projection: 有効な記録にない現在対象は未完了として置く。
  // snapshot全体の欠測/不完全とは別で、作成日や実際の追加日を推測しない。
  const missing = active.filter((task) => !byId.has(task.id)).length;
  const remaining = (task: BurnTask) =>
    byId.get(task.id)?.complete ? 0 : task.estimate!;
  return {
    remainingHours: weighted.reduce((sum, task) => sum + remaining(task), 0),
    // 基準の見送りの見積。観測の時点によらず「終わっていない」量として画面が残りに足す。
    deferredHours: deferredHoursOf(basis),
    unknownTasks: 0,
    assumedIncompleteTasks: missing,
    reason: null,
    // ボードで表示中のPBIだけを合計できるよう、同じ投影をPBI別にも返す。
    byPbi: (() => {
      const byPbi = burnByPbi(active, (tasks) => ({
        remainingHours: tasks
          .filter((task) => task.estimate !== null && task.estimate > 0)
          .reduce((sum, task) => sum + remaining(task), 0),
        assumedIncompleteTasks: tasks.filter((task) => !byId.has(task.id))
          .length,
        deferredHours: 0,
      }));
      const deferred = burnByPbi(basis.filter(deferredBurnTask), (tasks) =>
        deferredHoursOf(tasks),
      );
      if (byPbi === null || deferred === null) return byPbi;
      for (const [pbi, hours] of Object.entries(deferred))
        byPbi[pbi] = {
          ...(byPbi[pbi] ?? { remainingHours: 0, assumedIncompleteTasks: 0 }),
          deferredHours: hours,
        };
      return byPbi;
    })(),
  };
}

// PBIを持たない古い記録はPBI別に分けられないため null（推測で割り当てない）。
export function burnByPbi<T>(
  tasks: BurnTask[],
  summarize: (tasks: BurnTask[]) => T,
): Record<string, T> | null {
  if (tasks.some((task) => typeof task.pbi !== "string")) return null;
  const groups = new Map<string, BurnTask[]>();
  for (const task of tasks)
    groups.set(task.pbi!, [...(groups.get(task.pbi!) ?? []), task]);
  return Object.fromEntries(
    [...groups].map(([pbi, group]) => [pbi, summarize(group)]),
  );
}

// デイリースクラム用: 前の学校日の最終観測と現在の対象を比べ、Status が変わった・
// 完了した・追加された末端作業だけを返す。観測が無い日は changes を null にし、
// 「変化なし」と断定しない。GitHub は読まず、保存済みの観測と現在の source だけを使う。
export type DailyChange = {
  kind: "added" | "completed" | "moved";
  from: string | null;
};
export function dailyChanges(
  current: BurnTask[],
  previous: BurnTask[] | null,
): Record<string, DailyChange> | null {
  if (previous === null) return null;
  const byId = new Map(previous.map((task) => [task.id, task]));
  const changes: Record<string, DailyChange> = {};
  for (const task of current) {
    if (cancelledBurnTask(task)) continue;
    const before = byId.get(task.id);
    if (!before) changes[task.id] = { kind: "added", from: null };
    else if (task.complete && !before.complete)
      changes[task.id] = { kind: "completed", from: before.status };
    else if (task.status !== before.status)
      changes[task.id] = { kind: "moved", from: before.status };
  }
  return changes;
}
// デイリースクラム用（#97）: 未完了の末端作業が、前の学校日から遡って何学校日続けて
// 今と同じ Status だったか。history は新しい順（[0] が前の学校日）で、観測が無い・照合できない
// 日は null。null の日で数えるのをやめ、それより前を推測しない。STALE_DAYS 以上だけ返す。
// 前の学校日の観測が無いときは null（「停滞 0 件」と断定しない）。
export const STALE_DAYS = 2,
  STALE_LOOKBACK = 6;
export type DailyStale = { days: number; since: string };
export function dailyStale(
  current: BurnTask[],
  history: { day: string; tasks: BurnTask[] | null }[],
): Record<string, DailyStale> | null {
  if (!history.length || history[0].tasks === null) return null;
  const days = history.map((entry) => ({
    day: entry.day,
    byId:
      entry.tasks === null
        ? null
        : new Map(entry.tasks.map((task) => [task.id, task])),
  }));
  const stale: Record<string, DailyStale> = {};
  for (const task of current) {
    if (task.complete || task.status === null || cancelledBurnTask(task))
      continue;
    let count = 0,
      since = "";
    for (const { day, byId } of days) {
      const before = byId?.get(task.id);
      if (!before || before.complete || before.status !== task.status) break;
      count++;
      since = day;
    }
    if (count >= STALE_DAYS) stale[task.id] = { days: count, since };
  }
  return stale;
}
// スプリントレビュー用（#151）: Sprint 中に Doing・Wait の同じ Status のまま STALE_DAYS 学校日以上
// 変わらなかった末端作業を、いちばん長かった区間で返す。days は古い順の日別の観測（最後は今の観測）で、
// 観測が無い・照合できない日（tasks: null）はそこで数えるのをやめ、前後をつなげて推測しない。
// 日数はデイリーの停滞（dailyStale）と同じく「最初の日の観測から変化しなかった学校日の数」。
export const STALL_STATUSES = ["壁打ち中", "着手可能", "作業中", "レビュー中"];
export type SprintStall = {
  id: string;
  status: string;
  days: number;
  since: string;
  until: string;
  ongoing: boolean;
};
export function sprintStalls(
  days: { day: string; tasks: BurnTask[] | null }[],
): SprintStall[] {
  const best = new Map<string, SprintStall>();
  const runs = new Map<
    string,
    { status: string; since: string; count: number }
  >();
  const last = days.length - 1;
  days.forEach(({ day, tasks }, index) => {
    const seen = new Set<string>();
    for (const task of tasks ?? []) {
      if (
        task.complete ||
        task.status === null ||
        cancelledBurnTask(task) ||
        !STALL_STATUSES.includes(task.status)
      )
        continue;
      seen.add(task.id);
      const run = runs.get(task.id);
      const next =
        run && run.status === task.status
          ? { ...run, count: run.count + 1 }
          : { status: task.status, since: day, count: 1 };
      runs.set(task.id, next);
      const stalled = next.count - 1;
      const previous = best.get(task.id);
      // 同じ長さなら新しい区間を残す（今も続いているものを優先して見せる）。
      if (stalled >= STALE_DAYS && (!previous || stalled >= previous.days))
        best.set(task.id, {
          id: task.id,
          status: next.status,
          days: stalled,
          since: next.since,
          until: day,
          ongoing: index === last,
        });
    }
    for (const id of [...runs.keys()]) if (!seen.has(id)) runs.delete(id);
  });
  return [...best.values()].sort(
    (a, b) => b.days - a.days || a.since.localeCompare(b.since),
  );
}
// スプリントレビュー用: Sprint 開始以降の最初の記録（基準）に無く、今はその Sprint にある
// 末端作業。開始前に起票して途中で Sprint へ入れた作業も拾う。見送り・取消は数えない。
// 基準の記録が無い・照合できないときは呼び出し側で null にし、推測しない。
export function sprintEntries(current: BurnTask[], baseline: BurnTask[]) {
  const before = new Set(baseline.map((task) => task.id));
  return current
    .filter((task) => !cancelledBurnTask(task) && !before.has(task.id))
    .map((task) => task.id);
}
// スプリントレビュー用（#176）: 途中で Sprint へ入れたかもしれない PBI の候補。基準の記録（全 Sprint）で
// その Sprint にその PBI の作業が 1 件も無く（見送り・取消も含めて。1 件でもあれば PBI は Sprint にあった）、
// 今はその Sprint に見送り・取消でない作業があり、その作業がどれも基準で Sprint に無かった PBI と、その作業 ID。
// 作業の無い PBI は記録に現れないので候補にならない。作業が基準より後に起票されたなら計画済みの PBI を
// 後から分解しただけかもしれないため、起票日時との照合は呼び出し側（まとめ）で行う。
// PBI の紐付け（pbi）が無い観測が混ざるときは null にし、推測しない。
export function sprintEnteredPbis(
  milestone: number,
  current: BurnTask[],
  baseline: BurnTask[],
) {
  const inSprint = (task: BurnTask) => task.milestone === milestone;
  const now = current.filter(inSprint);
  if ([...now, ...baseline].some((task) => typeof task.pbi !== "string"))
    return null;
  const planned = baseline.filter(inSprint);
  const plannedIds = new Set(planned.map((task) => task.id));
  const plannedPbis = new Set(planned.map((task) => task.pbi));
  const groups = new Map<string, BurnTask[]>();
  for (const task of now)
    groups.set(task.pbi!, [...(groups.get(task.pbi!) ?? []), task]);
  return [...groups].flatMap(([id, tasks]) => {
    const open = tasks.filter((task) => !cancelledBurnTask(task));
    return plannedPbis.has(id) ||
      !open.length ||
      tasks.some((task) => plannedIds.has(task.id))
      ? []
      : [{ id, tasks: open.map((task) => task.id) }];
  });
}
// デイリースクラム用（#81）: 前の学校日が終わった後（JST）に最終コメントが付いた末端作業。
// 最終コメントの作成時刻（GitHub の値）だけで判定し、本文は扱わない。観測が無い・
// コメントを読めなかったときは null にし、「新しいコメント 0 件」と断定しない。
export type CommentActivity = Record<string, string | null>;
export function validCommentActivity(value: unknown): value is CommentActivity {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length <= 500 &&
    Object.entries(value).every(
      ([id, at]) =>
        id.length < 100 &&
        (at === null ||
          (typeof at === "string" && Number.isFinite(Date.parse(at)))),
    )
  );
}
// 付箋の強調と詳細の「新着」の基準（#81・#171）。前の学校日の JST の終わり。
// day: の記録は Status が変わったときだけ書き直されるので、observedAt を基準にすると
// その日のコメントが揺れる。観測が無ければ null（新着と断定しない）。
export function dailyCommentSince(day: string | null, observed: boolean) {
  return observed && day
    ? new Date(Date.parse(`${day}T00:00:00+09:00`) + 86400000).toISOString()
    : null;
}
export function dailyComments(
  current: BurnTask[],
  activity: CommentActivity | null,
  since: string | null,
): string[] | null {
  if (activity === null || since === null) return null;
  const tasks = current.filter((task) => !cancelledBurnTask(task));
  if (tasks.some((task) => !Object.hasOwn(activity, task.id))) return null;
  return tasks
    .filter((task) => {
      const at = activity[task.id];
      return at !== null && Date.parse(at) > Date.parse(since);
    })
    .map((task) => task.id);
}
// スプリントレビュー用: 基準の記録で Sprint にあり（見送り・取消を除く）、今は別の Sprint（moved）・
// 見送り/取消（cancelled）・観測に無い（out: Milestone を外した・Project から外した・閉じて範囲外など）
// になった末端作業。基準の後に入れて抜いた作業（#174）は、基準より後の日別の記録（その Sprint に
// 絞ったもの、between）のどこかで Sprint にあり、基準には無く、今は抜けたものを transient で足す。
// 日別の記録はその日の最後の観測なので、同じ日のうちに入れて抜いた作業は分からない。
export function sprintLeaves(
  milestone: number,
  all: BurnTask[],
  baseline: BurnTask[],
  refs: Map<string, number>,
  between: (BurnTask[] | null)[] = [],
) {
  const now = new Map(all.map((task) => [task.id, task]));
  const planned = new Set(baseline.map((task) => task.id));
  const later = new Map<string, BurnTask>();
  for (const tasks of between)
    for (const task of tasks ?? [])
      if (
        task.milestone === milestone &&
        !cancelledBurnTask(task) &&
        !planned.has(task.id) &&
        !later.has(task.id)
      )
        later.set(task.id, task);
  return [
    ...baseline.filter((task) => !cancelledBurnTask(task)),
    ...later.values(),
  ].flatMap((task) => {
    const current = now.get(task.id);
    const kind = !current
      ? "out"
      : current.milestone !== milestone
        ? "moved"
        : cancelledBurnTask(current)
          ? "cancelled"
          : null;
    if (!kind) return [];
    return [
      {
        id: task.id,
        kind,
        number: refs.get(task.id) ?? null,
        ...(kind === "moved" ? { milestone: current!.milestone } : {}),
        ...(planned.has(task.id) ? {} : { transient: true }),
      },
    ];
  });
}
// 壊れた refs は表示に使わないだけで、観測そのものは失敗にしない。
function burnRefs(source: BurnSource) {
  const refs = new Map<string, number>();
  if (!source.refs || typeof source.refs !== "object") return refs;
  for (const [id, number] of Object.entries(source.refs))
    if (Number.isSafeInteger(number) && number > 0) refs.set(id, number);
  return refs;
}
// 前の学校日（設定が無ければ今日より前で最後に観測した日）を選ぶ。
export function previousSchoolDay(
  today: string,
  schoolDays: string[],
  observedDays: string[],
): { day: string | null; basis: "school-days" | "observed" } {
  const pick = (days: string[]) =>
    days
      .filter((day) => day < today)
      .sort()
      .at(-1) ?? null;
  return schoolDays.length
    ? { day: pick(schoolDays), basis: "school-days" }
    : { day: pick(observedDays), basis: "observed" };
}

// 設定・記録の POST の本文は 4KB まで。超えたら読みかけで止めて null。
async function readSmallBody(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > 4096) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const buffer = new Uint8Array(bytes);
  let offset = 0;
  for (const chunk of chunks) {
    buffer.set(chunk, offset);
    offset += chunk.length;
  }
  return new TextDecoder().decode(buffer);
}
// デイリーの時間の記録（#156）。1 分未満は誤操作として画面が送らず、4 時間を超える値は消し忘れとして受け取らない。
export const DAILY_LIMIT_MS = 15 * 60000,
  DAILY_LOG_MIN_MS = 60000,
  DAILY_LOG_MAX_MS = 4 * 3600000,
  DAILY_LOG_MAX_DAYS = 60,
  // 受信の控え（#164）は直近のこの件数だけ残す。別の端末の記録を挟んだ送り直しも同じ結果を返す。
  DAILY_RECEIPTS_MAX = 32;
type DailyReceipt = {
  id: string;
  input: string;
  milestone: number;
  entry: DailyLogEntry;
};
export type DailyLogEntry = {
  day: string;
  durationMs: number;
  done: number;
  total: number;
};
const countOk = (n: unknown): n is number =>
  Number.isSafeInteger(n) && (n as number) >= 0 && (n as number) <= 100;
export function validDailyLogEntry(value: unknown): value is DailyLogEntry {
  if (!value || typeof value !== "object") return false;
  const e = value as Record<string, unknown>;
  return (
    typeof e.day === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(e.day) &&
    Number.isSafeInteger(e.durationMs) &&
    (e.durationMs as number) >= DAILY_LOG_MIN_MS &&
    (e.durationMs as number) <= DAILY_LOG_MAX_MS &&
    countOk(e.done) &&
    countOk(e.total) &&
    (e.done as number) <= (e.total as number)
  );
}
export class BurnHistory {
  private tail: Promise<unknown> = Promise.resolve();
  // 最終コメントを読む観測（#81）は読み取りが重いので、デイリーの強調を
  // 有効にした GET だけが別の flight で頼む。通常の GET・alarm は今までどおり。
  private flights = new Map<
    boolean,
    Promise<{
      source: BurnSource;
      commentActivity: CommentActivity | null;
      records: Observation[];
      boundaries: Map<number, EndingBoundary>;
      recordingLimited: boolean;
    }>
  >();
  private collection(comments = false) {
    let flight = this.flights.get(comments);
    if (!flight) {
      const pending = this.enqueue(() => this.collect(comments));
      flight = pending;
      this.flights.set(comments, pending);
      void pending
        .finally(() => {
          if (this.flights.get(comments) === pending)
            this.flights.delete(comments);
        })
        .catch(() => {});
    }
    return flight;
  }
  constructor(
    private storage: Storage,
    private source: (options?: { comments: boolean }) => Promise<Response>,
    private now = Date.now,
  ) {}
  private enqueue<T>(run: () => Promise<T>): Promise<T> {
    const next = this.tail.then(run, run);
    this.tail = next.catch(() => {});
    return next;
  }
  private planAlarm(retry = false) {
    // Serialize GET bootstrap and alarm completion. Network collection stays outside
    // this transaction, and a later GET must never postpone an earlier retry.
    return this.enqueue(() =>
      this.storage.transaction(async (tx) => {
        const time = this.now(),
          day = jstDay(time),
          daily = nextJstDay(time);
        let next = daily,
          attempts = alarmRetryDelays.length;
        if (retry) {
          const previous = await tx.get<AlarmRetry>("alarm-retry");
          if (previous?.day !== day) attempts = 0;
          else if (
            Number.isSafeInteger(previous.attempts) &&
            previous.attempts >= 0 &&
            previous.attempts <= alarmRetryDelays.length
          )
            attempts = previous.attempts;
          if (attempts < alarmRetryDelays.length)
            next = Math.min(next, time + alarmRetryDelays[attempts]);
        }
        const current = await tx.getAlarm();
        if (current === null || next < current) {
          if (next < daily)
            await tx.put("alarm-retry", { day, attempts: attempts + 1 });
          await tx.setAlarm(next);
        }
      }),
    );
  }
  private async remove(keys: string[]) {
    for (let n = 0; n < keys.length; n += 128)
      await this.storage.delete(keys.slice(n, n + 128));
  }
  private async endingBoundaries(source: BurnSource, time: number) {
    const hash = Array.from(
      new Uint8Array(
        await crypto.subtle.digest(
          "SHA-256",
          new TextEncoder().encode(source.scope),
        ),
      ),
    )
      .map((value) => value.toString(16).padStart(2, "0"))
      .join("");
    const prefix = `sprint-boundary:${hash}:`,
      stored = await this.storage.list<EndingBoundary>({ prefix }),
      boundaries = new Map<number, EndingBoundary>();
    const ending = source.milestones.filter((milestone) => {
      const previous = stored.get(prefix + milestone.number);
      if (previous) {
        if (
          previous.policy !== assignmentPolicy ||
          !Number.isFinite(Date.parse(previous.cutoff))
        )
          throw new Error("observation_incomplete");
        boundaries.set(milestone.number, previous);
        return false;
      }
      const window = assignmentWindow(milestone);
      return window !== null && window.end <= time;
    });
    if (ending.length)
      await this.storage.transaction(async (tx) => {
        for (const milestone of ending) {
          const key = prefix + milestone.number,
            previous = await tx.get<EndingBoundary>(key);
          if (previous) {
            boundaries.set(milestone.number, previous);
            continue;
          }
          const window = assignmentWindow(milestone)!;
          const boundary = {
            cutoff: new Date(window.end).toISOString(),
            policy: window.policy,
          };
          // Pin only the ended boundary, never a summary, active window or source data.
          // Kept metadata cannot resurrect observations after their normal retention expiry.
          await tx.put(key, boundary);
          boundaries.set(milestone.number, boundary);
        }
      });
    return boundaries;
  }
  private async collect(comments = false) {
    let response: Response;
    try {
      response = await (comments
        ? this.source({ comments: true })
        : this.source());
    } catch (error) {
      // Only rejection of the source call is transport-retryable; parsing,
      // validation and storage failures below do not spend short-retry budget.
      throw new ObservationSourceError(
        error instanceof Error ? error.message : "observation_unavailable",
        null,
      );
    }
    if (!response.ok) {
      // Loss of visibility blocks disclosure; it does not authorize deleting history.
      const error = (await response.json().catch(() => ({}))) as {
        error?: unknown;
        upstreamStatus?: unknown;
      } | null;
      const code = typeof error?.error === "string" ? error.error : undefined;
      throw new ObservationSourceError(
        response.status === 403
          ? code === "estimate_hours_not_public"
            ? code
            : "scope_not_public"
          : "observation_unavailable",
        response.status,
        code,
        typeof error?.upstreamStatus === "number"
          ? error.upstreamStatus
          : undefined,
      );
    }
    // 最終コメントの時刻は観測の検証・署名・保存に入れない。読めなければ null。
    const { commentActivity: rawActivity, ...source } =
      ((await response.json()) ?? {}) as Record<string, unknown>;
    if (!validateBurnSource(source)) throw new Error("observation_incomplete");
    const commentActivity =
      comments && validCommentActivity(rawActivity) ? rawActivity : null;
    const time = this.now(),
      // Source time owns the observation's JST day and its daily write budget.
      // Persistence can cross midnight; indexing it by storage time would let
      // tomorrow's point overwrite the final pre-cutoff day index.
      day = jstDay(Date.parse(source.observedAt));
    const canonical = {
      ...source,
      tasks: [...source.tasks].sort((a, b) => a.id.localeCompare(b.id)),
    };
    const signature = Array.from(
      new Uint8Array(
        await crypto.subtle.digest(
          "SHA-256",
          new TextEncoder().encode(
            JSON.stringify([
              day,
              canonical.scope,
              canonical.tasks,
              canonical.milestones,
              canonical.excludedChildren ?? [],
            ]),
          ),
        ),
      ),
    )
      .map((v) => v.toString(16).padStart(2, "0"))
      .join("");
    let recordingLimited = false;
    if ((await this.storage.get("latest-signature")) !== signature) {
      const today = await this.storage.list({ prefix: `observation:${day}:` });
      if (today.size < 96) {
        const previous =
          (await this.storage.get<BurnTask[]>("latest-tasks")) || [];
        const summaries: Observation["summaries"] = {},
          changes: Observation["changes"] = {};
        for (const m of canonical.milestones) {
          const tasks = canonical.tasks.filter((t) => t.milestone === m.number),
            old = previous.filter((t) => t.milestone === m.number);
          summaries[m.number] = summarizeBurn(
            tasks,
            (canonical.excludedChildren || [])
              .filter((e) => e.milestone === m.number)
              .reduce((n, e) => n + e.count, 0),
          );
          const oldMap = new Map(
            old.filter((t) => !cancelledBurnTask(t)).map((t) => [t.id, t]),
          );
          const newMap = new Map(
            tasks.filter((t) => !cancelledBurnTask(t)).map((t) => [t.id, t]),
          );
          changes[m.number] = {
            added: [...newMap.keys()].filter((id) => !oldMap.has(id)).length,
            removed: [...oldMap.keys()].filter((id) => !newMap.has(id)).length,
            reestimated: tasks.filter(
              (t) =>
                oldMap.has(t.id) && oldMap.get(t.id)!.estimate !== t.estimate,
            ).length,
            reopened: tasks.filter(
              (t) => oldMap.get(t.id)?.complete && !t.complete,
            ).length,
          };
        }
        const key = `observation:${day}:${String(time).padStart(15, "0")}`,
          snapshotKey = `tasks:${key}`;
        // One atomic multi-key write. A retry cannot commit only a signature or lose the snapshot.
        const observation = {
          day,
          observedAt: canonical.observedAt,
          scope: canonical.scope,
          snapshotKey,
          summaries,
          changes,
        };
        await this.storage.put({
          [key]: observation,
          [`day:${day}`]: observation,
          [snapshotKey]: canonical.tasks,
          "latest-signature": signature,
          "latest-tasks": canonical.tasks,
        });
      } else recordingLimited = true;
    }
    const records = await this.storage.list<Observation>({
      prefix: "day:",
    });
    const oldest = jstDay(time - 180 * 86400000);
    for (const [dayKey, value] of records) {
      if (value.day >= oldest) continue;
      const expired = await this.storage.list<Observation>({
        prefix: `observation:${value.day}:`,
      });
      await this.remove([...expired].flatMap(([k, v]) => [k, v.snapshotKey]));
      await this.storage.delete(dayKey);
    }
    // デイリーの時間（#164）も観測と同じ 180 日で落とす。Sprint ごとのキーは空になったら消し、
    // 変わらなければ書かない。
    const logs = await this.storage.list<unknown>({ prefix: "daily-log:" });
    for (const [logKey, value] of logs) {
      const items = Array.isArray(value) ? value : [],
        kept = items.filter((e) => validDailyLogEntry(e) && e.day >= oldest);
      if (kept.length === 0) await this.storage.delete(logKey);
      else if (kept.length !== items.length)
        await this.storage.put(logKey, kept);
    }
    return {
      source,
      commentActivity,
      recordingLimited,
      records: [...records.values()].filter((v) => v.day >= oldest),
      boundaries: await this.endingBoundaries(source, time),
    };
  }
  // 停滞（#97）を数えるための、前の学校日から遡る直近 STALE_LOOKBACK 日の観測。前の学校日の
  // snapshot は読み済みのものを使い、残りは 1 回の batch get で読む（GitHub は読まない）。
  private async staleHistory(
    previous: { day: string | null; basis: "school-days" | "observed" },
    schoolDays: string[],
    records: Observation[],
    previousTasks: BurnTask[] | null,
  ) {
    if (previous.day === null || previousTasks === null) return [];
    const pool =
      previous.basis === "school-days"
        ? schoolDays
        : records.map((record) => record.day);
    const days = [...new Set(pool)]
      .filter((day) => day < previous.day!)
      .sort()
      .reverse()
      .slice(0, STALE_LOOKBACK - 1);
    const found = days.map((day) => records.find((r) => r.day === day));
    const keys = found.flatMap((record) =>
      record ? [record.snapshotKey] : [],
    );
    const snapshots = keys.length
      ? await this.storage.get<unknown>(keys)
      : new Map<string, unknown>();
    return [
      { day: previous.day, tasks: previousTasks },
      ...days.map((day, i) => ({
        day,
        tasks: found[i]
          ? observationTasks(snapshots.get(found[i]!.snapshotKey), found[i]!)
          : null,
      })),
    ];
  }
  private async schedule(milestone: number | null): Promise<SchoolSchedule> {
    if (milestone === null) return { schoolDays: [], revision: "0" };
    const key = `school-days:${milestone}`;
    const stored = await this.storage.get<SchoolSchedule>(key);
    if (stored) return stored;
    const initial = {
      schoolDays: milestone === 9 ? sprint9Days : [],
      revision: "0",
    };
    // Sprint 9's six days were explicitly supplied by the owner, not inferred.
    // The versioned default persists with the deployment; explicit overrides live in storage.
    return initial;
  }
  private async saveSchedule(request: Request, milestone: number) {
    if (request.headers.get("Origin") !== new URL(request.url).origin)
      return Response.json({ error: "origin_mismatch" }, { status: 403 });
    const body = await readSmallBody(request);
    if (body === null)
      return Response.json({ error: "invalid_schedule" }, { status: 400 });
    let v: {
      schoolDays: string[];
      expectedRevision: string;
      requestId: string;
    };
    try {
      v = JSON.parse(body);
    } catch {
      return Response.json({ error: "invalid_schedule" }, { status: 400 });
    }
    if (
      !v ||
      Object.keys(v).some(
        (k) => !["schoolDays", "expectedRevision", "requestId"].includes(k),
      ) ||
      !validSchoolDays(v.schoolDays) ||
      typeof v.expectedRevision !== "string" ||
      v.expectedRevision.length > 64 ||
      typeof v.requestId !== "string" ||
      !/^[a-f0-9-]{36}$/.test(v.requestId)
    )
      return Response.json({ error: "invalid_schedule" }, { status: 400 });
    return this.enqueue(async () => {
      // A settings write verifies current public scope without joining an older collection.
      const { source } = await this.collect();
      if (!source.milestones.some((m) => m.number === milestone))
        return Response.json({ error: "sprint_unavailable" }, { status: 404 });
      const key = `school-days:${milestone}`;
      const current = await this.schedule(milestone);
      const receipt = await this.storage.get<{
        id: string;
        input: string;
        schedule: SchoolSchedule;
      }>(`school-receipt:${milestone}`);
      const input = JSON.stringify([v.expectedRevision, v.schoolDays]);
      if (receipt?.id === v.requestId)
        return receipt.input === input
          ? Response.json({ ok: true, schedule: receipt.schedule })
          : Response.json({ error: "request_id_reused" }, { status: 409 });
      if (current.revision !== v.expectedRevision)
        return Response.json({ error: "schedule_conflict" }, { status: 409 });
      const schedule = {
        schoolDays: v.schoolDays,
        revision: crypto.randomUUID(),
      };
      await this.storage.put({
        [key]: schedule,
        [`school-receipt:${milestone}`]: { id: v.requestId, input, schedule },
      });
      return Response.json({ ok: true, schedule });
    });
  }
  // 今が割当期間の中にある Sprint（終わりの近い順）。終了の境界を記録した Sprint は除く。
  private activeMilestones(
    source: BurnSource,
    boundaries: Map<number, EndingBoundary>,
  ) {
    return source.milestones
      .filter((m) => {
        const window = assignmentWindow(m);
        return (
          !boundaries.has(m.number) &&
          window &&
          window.start <= this.now() &&
          this.now() < window.end
        );
      })
      .sort(
        (a, b) =>
          Date.parse(a.assignmentWindow!.endAt) -
          Date.parse(b.assignmentWindow!.endAt),
      );
  }
  private async dailyLog(milestone: number) {
    const stored = await this.storage.get<unknown>(`daily-log:${milestone}`);
    return Array.isArray(stored) ? stored.filter(validDailyLogEntry) : [];
  }
  // デイリーの時間（#156）。D で止めたときの長さと話した人数を、今の割当期間の Sprint に
  // その日（JST）の 1 件として残す。同じ日は長いほうを残し、誤って押し直した短い計測で上書きしない。
  // 名前・login は受け取らない。GitHub へは書かない。
  private async saveDaily(request: Request) {
    if (request.headers.get("Origin") !== new URL(request.url).origin)
      return Response.json({ error: "origin_mismatch" }, { status: 403 });
    const body = await readSmallBody(request);
    let v: Record<string, unknown> | null = null;
    try {
      v = body === null ? null : JSON.parse(body);
    } catch {
      v = null;
    }
    const keys = ["durationMs", "done", "total", "requestId"];
    if (
      !v ||
      typeof v !== "object" ||
      Array.isArray(v) ||
      Object.keys(v).some((k) => !keys.includes(k)) ||
      !validDailyLogEntry({ day: "2000-01-01", ...v, requestId: undefined }) ||
      typeof v.requestId !== "string" ||
      !/^[a-f0-9-]{36}$/.test(v.requestId)
    )
      return Response.json({ error: "invalid_daily" }, { status: 400 });
    const requestId = v.requestId,
      input = JSON.stringify([v.durationMs, v.done, v.total]);
    return this.enqueue(async () => {
      // 書き込みのたびに公開範囲を確かめ直す（失効していれば 403 で残さない）。
      const { source, boundaries } = await this.collect();
      const milestone = this.activeMilestones(source, boundaries)[0]?.number;
      if (milestone === undefined)
        return Response.json({ error: "sprint_unavailable" }, { status: 404 });
      const stored = await this.storage.get<unknown>("daily-receipts"),
        receipts: DailyReceipt[] = Array.isArray(stored) ? stored : [],
        // v1.0.51 までの 1 件だけの控えも読む（次の書き込みで新しいキーへ移る）。
        legacy = await this.storage.get<DailyReceipt>("daily-receipt"),
        receipt =
          receipts.find((r) => r?.id === requestId) ??
          (legacy?.id === requestId ? legacy : undefined);
      if (receipt)
        return receipt.input === input
          ? Response.json({
              ok: true,
              milestone: receipt.milestone,
              entry: receipt.entry,
            })
          : Response.json({ error: "request_id_reused" }, { status: 409 });
      const day = jstDay(this.now()),
        next: DailyLogEntry = {
          day,
          durationMs: v.durationMs as number,
          done: v.done as number,
          total: v.total as number,
        };
      const log = await this.dailyLog(milestone),
        same = log.find((e) => e.day === day),
        entry = same && same.durationMs >= next.durationMs ? same : next;
      const kept = [...log.filter((e) => e.day !== day), entry]
        .sort((a, b) => a.day.localeCompare(b.day))
        .slice(-DAILY_LOG_MAX_DAYS);
      await this.storage.put({
        [`daily-log:${milestone}`]: kept,
        "daily-receipts": [
          ...receipts,
          ...(legacy && !receipts.some((r) => r?.id === legacy.id)
            ? [legacy]
            : []),
          { id: requestId, input, milestone, entry },
        ].slice(-DAILY_RECEIPTS_MAX),
      });
      if (legacy) await this.storage.delete("daily-receipt");
      return Response.json({ ok: true, milestone, entry });
    });
  }
  // レビュー用まとめの理由・反省（#224）。読むたびに公開範囲を確かめ（観測の読み取りをまとめて使う）、
  // その Sprint が今の milestone に無ければ返さない。
  private async readReviewNotes(milestone: number) {
    const { source } = await this.collection();
    if (!source.milestones.some((m) => m.number === milestone))
      return Response.json({ error: "sprint_unavailable" }, { status: 404 });
    const notes = storedReviewNotes(
      await this.storage.get<unknown>(reviewNotesKey(milestone)),
    );
    return Response.json({
      ok: true,
      milestone,
      fields: notes?.fields ?? {},
    });
  }
  // 1 欄だけを書く。revision が違えば上書きせず今の値を返す（自動で再送させない）。
  private async saveReviewNote(request: Request) {
    if (request.headers.get("Origin") !== new URL(request.url).origin)
      return Response.json({ error: "origin_mismatch" }, { status: 403 });
    const write = parseReviewWrite(await readSmallBody(request));
    if (!write)
      return Response.json({ error: "invalid_review_note" }, { status: 400 });
    // 控えには本文を残さない（欄を消した後・保存期間の後に本文が残らないよう、入力の hash だけ）。
    const input = await reviewWriteInput(write);
    return this.enqueue(async () => {
      // 書き込みのたびに公開範囲を確かめ直す（失効していれば 403 で残さない）。
      const { source } = await this.collect();
      if (!source.milestones.some((m) => m.number === write.milestone))
        return Response.json({ error: "sprint_unavailable" }, { status: 404 });
      const stored = await this.storage.get<unknown>("review-receipts"),
        receipts: ReviewReceipt[] = Array.isArray(stored) ? stored : [],
        receipt = receipts.find((r) => r?.id === write.requestId);
      if (receipt)
        return receipt.input === input
          ? Response.json({
              ok: true,
              milestone: receipt.milestone,
              field: receipt.field,
              note: { text: write.text, revision: receipt.revision },
            })
          : Response.json({ error: "request_id_reused" }, { status: 409 });
      const key = reviewNotesKey(write.milestone),
        now = this.now();
      const result = applyReviewWrite(
        storedReviewNotes(await this.storage.get<unknown>(key)),
        write,
        crypto.randomUUID(),
        now,
      );
      if (!result.ok)
        return Response.json(
          {
            error: result.error,
            ...(result.note ? { field: write.field, note: result.note } : {}),
          },
          { status: result.status },
        );
      const nextReceipts = [
        ...receipts,
        {
          id: write.requestId,
          input,
          milestone: write.milestone,
          field: write.field,
          revision: result.note.revision,
        },
      ].slice(-REVIEW_RECEIPTS_MAX);
      // 欄の値と控えは 1 つの更新で書く（途中で落ちて控えだけ・値だけにならない）。
      await this.storage.transaction(async (tx) => {
        if (result.next)
          await tx.put({ [key]: result.next, "review-receipts": nextReceipts });
        else {
          await tx.delete(key);
          await tx.put("review-receipts", nextReceipts);
        }
      });
      // 件数と保存期間の上限。古い Sprint の保存を消す。
      const expired = expiredReviewKeys(
        await this.storage.list<unknown>({ prefix: "review-notes:" }),
        now,
      );
      if (expired.length) await this.storage.delete(expired);
      return Response.json({
        ok: true,
        milestone: write.milestone,
        field: write.field,
        note: result.note,
      });
    });
  }
  // ボードの表示の共有（ADR 033）。保存した値を読むだけで、GitHub の観測は走らせない。
  private async readBoardDisplay() {
    return Response.json({
      ok: true,
      display: publicBoardDisplay(
        storedBoardDisplay(await this.storage.get<unknown>(BOARD_DISPLAY_KEY)),
      ),
    });
  }
  // 表示を 1 件だけ書く。revision が違えば上書きせず今の値を返す（自動で再送させない）。
  private async saveBoardDisplay(request: Request) {
    if (request.headers.get("Origin") !== new URL(request.url).origin)
      return Response.json({ error: "origin_mismatch" }, { status: 403 });
    const write = parseBoardDisplayWrite(await readSmallBody(request));
    if (!write)
      return Response.json({ error: "invalid_board_display" }, { status: 400 });
    const input = await boardDisplayInput(write);
    return this.enqueue(async () => {
      const stored = await this.storage.get<unknown>(
          BOARD_DISPLAY_RECEIPTS_KEY,
        ),
        receipts: BoardDisplayReceipt[] = Array.isArray(stored) ? stored : [],
        receipt = receipts.find((r) => r?.id === write.requestId);
      const current = storedBoardDisplay(
        await this.storage.get<unknown>(BOARD_DISPLAY_KEY),
      );
      if (receipt)
        return receipt.input === input
          ? Response.json({
              ok: true,
              display:
                current?.revision === receipt.revision
                  ? publicBoardDisplay(current)
                  : {
                      mode: write.mode,
                      ids: write.ids,
                      topN: write.topN,
                      sprint: write.sprint,
                      revision: receipt.revision,
                    },
            })
          : Response.json({ error: "request_id_reused" }, { status: 409 });
      const result = applyBoardDisplayWrite(
        current,
        write,
        crypto.randomUUID(),
        this.now(),
      );
      if (!result.ok)
        return Response.json(
          { error: result.error, display: publicBoardDisplay(current) },
          { status: result.status },
        );
      const nextReceipts = [
        ...receipts,
        { id: write.requestId, input, revision: result.next.revision },
      ].slice(-BOARD_DISPLAY_RECEIPTS_MAX);
      // 値と控えは 1 つの更新で書く（途中で落ちて控えだけ・値だけにならない）。
      await this.storage.put({
        [BOARD_DISPLAY_KEY]: result.next,
        [BOARD_DISPLAY_RECEIPTS_KEY]: nextReceipts,
      });
      return Response.json({
        ok: true,
        display: publicBoardDisplay(result.next),
      });
    });
  }
  async fetch(request: Request) {
    if (new URL(request.url).pathname === "/api/board-display") {
      if (new URL(request.url).search)
        return Response.json({ error: "invalid_query" }, { status: 400 });
      try {
        if (request.method === "POST")
          return await this.saveBoardDisplay(request);
        if (request.method === "GET") return await this.readBoardDisplay();
        return new Response(null, { status: 405 });
      } catch {
        return Response.json({ error: "storage_error" }, { status: 503 });
      }
    }
    const raw = new URL(request.url).searchParams.get("milestone");
    if (raw !== null && !/^[1-9]\d{0,8}$/.test(raw))
      return Response.json({ error: "invalid_milestone" }, { status: 400 });
    try {
      if (new URL(request.url).pathname === "/api/review-notes") {
        if (request.method === "POST")
          return raw === null
            ? await this.saveReviewNote(request)
            : Response.json({ error: "invalid_review_note" }, { status: 400 });
        if (request.method !== "GET" || raw === null)
          return Response.json(
            { error: "invalid_review_note" },
            { status: 400 },
          );
        return await this.readReviewNotes(Number(raw));
      }
      // 学校日程だけの読み取り（#252）。リモート MCP の board_sprint が残りの学校日を数えるのに使う。
      // 保存済みの日程を読むだけで、GitHub の観測（collection）は走らせない。Worker はブラウザからの
      // GET を 405 で閉じたまま（MCP の内部の入口だけがここへ届く）。
      if (
        request.method === "GET" &&
        new URL(request.url).pathname === "/api/burndown/schedule"
      )
        return raw === null
          ? Response.json({ error: "invalid_schedule" }, { status: 400 })
          : Response.json({
              ok: true,
              schedule: await this.schedule(Number(raw)),
            });
      if (request.method === "POST") {
        if (new URL(request.url).pathname === "/api/burndown/daily")
          return raw === null
            ? await this.saveDaily(request)
            : Response.json({ error: "invalid_daily" }, { status: 400 });
        if (
          new URL(request.url).pathname !== "/api/burndown/schedule" ||
          raw === null
        )
          return Response.json({ error: "invalid_schedule" }, { status: 400 });
        return await this.saveSchedule(request, Number(raw));
      }
      if (request.method !== "GET") return new Response(null, { status: 405 });
      await this.planAlarm();
      const comments =
        new URL(request.url).searchParams.get("comments") === "1";
      const { source, commentActivity, records, recordingLimited, boundaries } =
        await this.collection(comments);
      const active = this.activeMilestones(source, boundaries);
      const future = source.milestones
        .filter(
          (m) =>
            !boundaries.has(m.number) &&
            m.dueOn &&
            Date.parse(m.dueOn) >= this.now(),
        )
        .sort((a, b) => Date.parse(a.dueOn!) - Date.parse(b.dueOn!));
      const milestone =
        raw === null
          ? ((active[0] ?? future[0] ?? source.milestones.at(-1))?.number ??
            null)
          : Number(raw);
      if (
        milestone !== null &&
        !source.milestones.some((m) => m.number === milestone)
      )
        return Response.json({ error: "sprint_unavailable" }, { status: 404 });
      const filter = (tasks: BurnTask[]) =>
        milestone === null
          ? tasks
          : tasks.filter((t) => t.milestone === milestone);
      const current = summarizeBurn(
          filter(source.tasks),
          (source.excludedChildren || [])
            .filter((e) => milestone === null || e.milestone === milestone)
            .reduce((n, e) => n + e.count, 0),
        ),
        boundary = milestone === null ? undefined : boundaries.get(milestone),
        visibleRecords = records.filter(
          (v) =>
            milestone !== null &&
            v.scope === source.scope &&
            Object.hasOwn(v.summaries, String(milestone)) &&
            (!boundary ||
              Date.parse(v.observedAt) < Date.parse(boundary.cutoff)),
        ),
        last = boundary
          ? visibleRecords.reduce<Observation | undefined>(
              (latest, record) =>
                !latest ||
                Date.parse(record.observedAt) > Date.parse(latest.observedAt)
                  ? record
                  : latest,
              undefined,
            )
          : undefined;
      // 一度に全 snapshot を展開せず、日次 index の参照先だけを順次読む。
      // 終了済み Sprint は最後の保存 scope を基準にして繰越後の0へ潰さない。
      const basis = boundary
        ? last
          ? observationTasks(await this.storage.get(last.snapshotKey), last)
          : null
        : source.tasks;
      const basisTasks = basis === null ? null : filter(basis);
      const projections = new Map<Observation, ReturnType<typeof rebaseBurn>>();
      const keys = [
        ...new Set(visibleRecords.map((record) => record.snapshotKey)),
      ];
      // Storage get の上限128より小さい32件単位で読み、raw task配列を保持しない。
      for (let offset = 0; offset < keys.length; offset += 32) {
        const batch = keys.slice(offset, offset + 32);
        const snapshots = await this.storage.get<unknown>(batch);
        for (const record of visibleRecords.filter((record) =>
          batch.includes(record.snapshotKey),
        ))
          projections.set(
            record,
            rebaseBurn(
              basisTasks,
              observationTasks(snapshots.get(record.snapshotKey), record),
            ),
          );
      }
      const schedule = await this.schedule(milestone),
        sameScope = records.filter((record) => record.scope === source.scope),
        previous = previousSchoolDay(
          jstDay(this.now()),
          schedule.schoolDays,
          sameScope.map((record) => record.day),
        ),
        previousRecord =
          previous.day === null
            ? undefined
            : sameScope.find((record) => record.day === previous.day);
      // 前日の観測は全 milestone の snapshot。保存 summary と照合できないものは使わない。
      const previousTasks = previousRecord
        ? observationTasks(
            await this.storage.get(previousRecord.snapshotKey),
            previousRecord,
          )
        : null;
      // 途中で Sprint に入った作業の基準: 進行中（終了境界なし）で正式な割当期間がある Sprint の
      // 初日（学校日程があれば開始以降の最初の学校日）以降で最初の日の記録。日別 index はその日の
      // 最後の観測なので、初日のプランニングで入れた作業は計画に含まれる。
      const sprintWindow =
        boundary || milestone === null
          ? null
          : assignmentWindow(
              source.milestones.find((m) => m.number === milestone)!,
            );
      const startDay = sprintWindow ? jstDay(sprintWindow.start) : null,
        planDay =
          startDay === null
            ? null
            : (schedule.schoolDays.filter((day) => day >= startDay).sort()[0] ??
              startDay),
        baselineRecord =
          planDay === null
            ? undefined
            : visibleRecords
                .filter((record) => record.day >= planDay)
                .sort((a, b) => a.day.localeCompare(b.day))[0],
        baselineTasks = baselineRecord
          ? observationTasks(
              await this.storage.get(baselineRecord.snapshotKey),
              baselineRecord,
            )
          : null;
      // Sprint 中の停滞（#151）: 初日から昨日までの日別の記録と今の観測。学校日程があればその日を並べ、
      // 記録の無い学校日は null（そこで数えるのをやめる）。日程が無ければ記録のある日だけを並べる。
      const refs = burnRefs(source);
      let stallDays: { day: string; tasks: BurnTask[] | null }[] | null = null;
      if (planDay && baselineRecord && baselineTasks && milestone !== null) {
        const today = jstDay(this.now());
        const pool = schedule.schoolDays.length
          ? schedule.schoolDays
          : visibleRecords.map((record) => record.day);
        const days = [...new Set(pool)]
          .filter((day) => day >= planDay && day < today)
          .sort();
        const found = days.map((day) =>
          visibleRecords.find((record) => record.day === day),
        );
        const keys = found.flatMap((record) =>
          record ? [record.snapshotKey] : [],
        );
        const snapshots = new Map<string, unknown>();
        for (let offset = 0; offset < keys.length; offset += 32)
          for (const [key, value] of await this.storage.get<unknown>(
            keys.slice(offset, offset + 32),
          ))
            snapshots.set(key, value);
        stallDays = [
          ...days.map((day, i) => {
            const tasks = found[i]
              ? observationTasks(
                  snapshots.get(found[i]!.snapshotKey),
                  found[i]!,
                )
              : null;
            return { day, tasks: tasks === null ? null : filter(tasks) };
          }),
          // 今日が学校日でない（日程が決まっていて休みの日）ときは、最後の学校日の記録までで数える。
          ...(schedule.schoolDays.length && !schedule.schoolDays.includes(today)
            ? []
            : [{ day: today, tasks: filter(source.tasks) }]),
        ];
      }
      const rebasedObservations = visibleRecords.map((record) => ({
        at: record.observedAt,
        day: record.day,
        ...projections.get(record)!,
      }));
      return Response.json({
        ok: true,
        observedAt: source.observedAt,
        milestones: source.milestones,
        milestone,
        current,
        // 基準（進行中は現在、終了済みは最終記録）のPBI別集計。取消も件数に含めて
        // summarizeBurn と同じ形にする。
        pbis:
          basisTasks === null
            ? null
            : burnByPbi(basisTasks, (tasks) => summarizeBurn(tasks)),
        display: boundary
          ? {
              mode: "historical",
              // 古い保存 summary には openUnestimated が無い。終了前の最終記録（basis）から数えて足す。
              summary: (() => {
                const saved = last?.summaries[String(milestone)] ?? null;
                return saved && basisTasks !== null
                  ? {
                      ...saved,
                      openUnestimated:
                        summarizeBurn(basisTasks).openUnestimated,
                    }
                  : saved;
              })(),
              observedAt: last?.observedAt ?? null,
              cutoff: boundary.cutoff,
              policy: boundary.policy,
            }
          : {
              mode: "live",
              summary: current,
              observedAt: source.observedAt,
              cutoff: null,
              policy: null,
            },
        observations: visibleRecords.map((v) => ({
          at: v.observedAt,
          day: v.day,
          ...v.summaries[String(milestone)],
          changes: v.changes[String(milestone)],
        })),
        rebase: {
          policy: "latest-scope-observed-completion-v1",
          basis: boundary ? "final-observation" : "current",
          observations: rebasedObservations,
        },
        scope: source.scope,
        schedule,
        // デイリーの時間（#156）。Sprint を選んでいないときは null で「記録なし」と断定しない。
        dailyLog:
          milestone === null
            ? null
            : {
                limitMs: DAILY_LIMIT_MS,
                items: await this.dailyLog(milestone),
              },
        daily: {
          day: previous.day,
          basis: previous.basis,
          observedAt: previousTasks ? previousRecord!.observedAt : null,
          changes: dailyChanges(source.tasks, previousTasks),
          ...(comments
            ? {
                stale: dailyStale(
                  source.tasks,
                  await this.staleHistory(
                    previous,
                    schedule.schoolDays,
                    sameScope,
                    previousTasks,
                  ),
                ),
                comments: dailyComments(
                  source.tasks,
                  commentActivity,
                  dailyCommentSince(previous.day, !!previousTasks),
                ),
                // 詳細のコメント一覧の「新着」（#171）も同じ基準で印を付ける。
                commentsSince: dailyCommentSince(previous.day, !!previousTasks),
              }
            : {}),
        },
        entered:
          planDay && baselineRecord && baselineTasks
            ? {
                planDay,
                baselineDay: baselineRecord.day,
                baselineAt: baselineRecord.observedAt,
                ids: sprintEntries(filter(source.tasks), filter(baselineTasks)),
                pbis:
                  milestone === null
                    ? null
                    : sprintEnteredPbis(milestone, source.tasks, baselineTasks),
              }
            : null,
        left:
          planDay && baselineRecord && baselineTasks && milestone !== null
            ? {
                planDay,
                baselineDay: baselineRecord.day,
                baselineAt: baselineRecord.observedAt,
                items: sprintLeaves(
                  milestone,
                  source.tasks,
                  filter(baselineTasks),
                  refs,
                  // 基準の日より後で今日より前の日別の記録（stallDays の最後の今日は source.tasks と同じ）。
                  (stallDays ?? [])
                    .filter(
                      (d) =>
                        d.day > baselineRecord.day &&
                        d.day < jstDay(this.now()),
                    )
                    .map((d) => d.tasks),
                ),
              }
            : null,
        stalls: stallDays
          ? {
              planDay,
              items: sprintStalls(stallDays).map((stall) => ({
                ...stall,
                number: refs.get(stall.id) ?? null,
              })),
            }
          : null,
        timezone: "Asia/Tokyo",
        retentionDays: 180,
        recordingLimited,
      });
    } catch (error) {
      return Response.json(
        { error: (error as Error).message },
        {
          status: ["scope_not_public", "estimate_hours_not_public"].includes(
            (error as Error).message,
          )
            ? 403
            : 503,
        },
      );
    }
  }
  async alarm() {
    let retry = false;
    try {
      await this.collection();
    } catch (error) {
      retry = error instanceof ObservationSourceError && error.retryable;
      throw error;
    } finally {
      // Success/GET do not replenish today's durable budget. A new or already
      // queued alarm supersedes runtime retries, while the original error remains visible.
      await this.planAlarm(retry);
    }
  }
}
