// スプリントレビューのスライド用まとめ（読み取りだけ）。
// ボードで表示中の PBI と、その下の作業 Issue から、PBI 一覧（#番号と SP）・
// ベロシティ・デモゴール・残ったタスクをまとめ、スライドと Markdown へ貼れる形でコピーする。
// GitHub へは何も書かない。理由と反省（良かったこと / 次に変えること）は人が書き、この端末のブラウザ（表示範囲 × Sprint ごと・直近数件）にだけ残る。
// 前回のベロシティはサーバーが終わった Sprint から読んで埋める。読めなければ人が書く。
// PBI の担当者は PBI 自身の担当者を写すだけ（子 Task から推測しない）。
// 残りの見積時間（PBI ごと・担当者別）と担当者別の完了件数は、ボードの PBI 行・担当者候補と同じ値を受け取って写すだけ。
// 途中で増えた作業（#82）は Issue の作成日時が現在 Sprint の開始以降のものを数える。Sprint へ入れた時刻は GitHub から読めないため推測しない。
// 途中で抜けた作業（#91）は記録でだけ数える（初日の終わりに Sprint にあり、今は別の Sprint・見送り/取消・Sprint 外のタスク）。
// タスクはバーンダウンの記録（#85）が使えるとき、Sprint 初日の終わりの記録に無かったもので数え、開始前に起票して途中で入れた作業も拾う。
// Sprint 中の停滞（#151）はバーンダウンの記録でだけ数え、反省の先頭に並べる（表示中の PBI の下のタスクだけ）。
// デイリーの時間（#156）は D で止めたときに残した記録を、日ごとの長さと 15 分超過の回数で反省に並べる（名前は無い）。
// Sprint の目標（#122）は現在 Sprint の milestone の説明（#119 と同じ原文）を写すだけで、要約・推測はしない。
// デモゴール（#185）は PBI 本文に体験と受け入れ条件の両方の見出しがあれば両方を小見出し付きで並べ、
// 受け入れ条件のチェック（- [x] / - [ ]）は ✓ / □ で Markdown・画面・画像にそろえる。
// 平均に収まる線（#221）はボードの線（#219）と同じ velocityCut と目安で、PBI 一覧の画面・コピー・画像に出す。

import {
  averageVelocity,
  velocityCut,
  velocityTarget,
} from "./estimate-input.js";

// 体験に当たる見出しと受け入れ条件に当たる見出し（ボードの goal() と同じ名前。優先順もそろえる）。
const EXPERIENCE_HEADINGS = [
  "ユーザーに提供する体験",
  "デモゴール",
  "提供したい体験",
  "Demo goal",
  "デモのゴール",
];
const CRITERIA_HEADINGS = ["受け入れ条件・デモ確認内容", "受け入れ条件"];
/**
 * まとめに出すデモゴールの節。両方あれば [体験, 受け入れ条件]（heading は本文の見出しの原文）。
 * 片方だけ・節を読めないときは今までどおり goal の 1 つだけ（heading は空）で、小見出しを足さない。
 * @param {string} single goal(body) の結果
 * @param {{name: string, text: string}[]|undefined} sections goalSections(body) の結果
 * @returns {{heading: string, text: string}[]}
 */
export function demoGoals(single, sections) {
  const first = (names) =>
    names
      .map((name) => (sections || []).find((s) => s.name === name))
      .find((s) => s && s.text);
  const experience = first(EXPERIENCE_HEADINGS),
    criteria = first(CRITERIA_HEADINGS);
  if (experience && criteria)
    return [
      { heading: experience.name, text: experience.text },
      { heading: criteria.name, text: criteria.text },
    ];
  return single ? [{ heading: "", text: single }] : [];
}
// チェックリストの行（- [x] / - [ ]）。記号の前の字下げと箇条の記号は保つ。
const CHECK_LINE = /^(\s*)([-*+])\s+\[([ xX])\](?=\s)\s*/;
const CHECK_DONE = "✓",
  CHECK_OPEN = "□";
const checkMark = (x) => (x.trim() ? CHECK_DONE : CHECK_OPEN);
// Markdown 用: 「- [x] 文」を「- ✓ 文」に（リストのまま貼れるように箇条の記号は残す）。
const markdownChecks = (text) =>
  String(text ?? "")
    .split("\n")
    .map((l) =>
      l.replace(CHECK_LINE, (_, sp, b, x) => `${sp}${b} ${checkMark(x)} `),
    )
    .join("\n");
// 画面・スライド用 HTML: 「- [x] 文」を「✓ 文」に（箇条の記号は ✓ / □ が代わりになる）。
const plainChecks = (text) =>
  String(text ?? "")
    .split("\n")
    .map((l) => l.replace(CHECK_LINE, (_, sp, b, x) => `${sp}${checkMark(x)} `))
    .join("\n");

const canceled = (t) =>
  t.status === "見送り" ||
  (t.state === "CLOSED" &&
    ["NOT_PLANNED", "DUPLICATE"].includes(t.stateReason));
// バーンダウンと同じ完了の定義（Status「完了」か CLOSED/COMPLETED）。
const complete = (t) =>
  !canceled(t) &&
  (t.status === "完了" ||
    (t.state === "CLOSED" && t.stateReason === "COMPLETED"));
const finite = (n) => typeof n === "number" && Number.isFinite(n);
// 0.1 + 2 のような小数の和を 2.1 と読めるように丸める（値そのものは変えない）。
const sum = (values) =>
  Math.round(values.reduce((a, b) => a + b, 0) * 1000) / 1000;
const people = (t) =>
  (t.assignees || []).map((a) => a.name || a.login).filter(Boolean);

/**
 * hours を渡さないとき（見積フィールドが無い・サンプル表示）は残り h の列も担当者別も出さない。
 * points は number（値）・null（公開確認済みの未設定）・undefined（読めていない）を返す。
 * 読めていない PBI を未設定に数えない。1 件でもあれば計画とベロシティは数字で断定しない（spKnown: false）。
 * since は現在 Sprint の開始（ISO）。分からない（過去の Sprint・現在 Sprint なし）ときは渡さず、途中で増えた作業を出さない。
 * entered はバーンダウンの記録で初日（planDay）の終わり（baselineDay の記録）に無く、今は Sprint にある末端作業の ID。
 * 渡すとタスクはこれで数える（起票日時は使わない）。渡さなければ従来どおり起票日時だけで数える。
 * entered.pbis（#176）は初日の記録でその Sprint に作業が 1 件も無く、今は作業がある PBI の候補とその作業 ID。
 * 作業のどれかが基準の記録の時刻（baselineAt）より前に起票されていた PBI だけを、開始前に起票して途中で入れた
 * PBI として数える。作業の無い PBI・作業がすべて後から起票された PBI（計画済みの PBI を後で分解しただけかも
 * しれない）・起票日時を読めない作業だけの PBI は記録では数えない。
 * left は同じ記録の基準で Sprint にあり、今は抜けたタスク（kind: moved/cancelled/out、to は移った先の Sprint 名）。
 * transient: true は基準に無く、初日より後の日別の記録で Sprint に入り、今は抜けたタスク（#174）。
 * 渡さなければ途中で抜けた作業は出さない（記録が無いときに 0件と断定しない）。
 * sprintGoal は現在 Sprint の目標（milestone の説明の原文）。null は「現在 Sprint だが説明が空」、
 * 渡さない（過去の Sprint・現在 Sprint なし・サンプル表示）ときは節ごと出さない（未記入と断定しない）。
 * @param {{lanes: any[], tasks: any[], points: (lane: any) => number|null|undefined,
 *   goal: (body: string) => string, goalSections?: (body: string) => {name: string, text: string}[],
 *   sprint?: string, period?: string, at?: string, since?: string,
 *   entered?: {ids: string[], planDay: string, baselineDay: string, baselineAt?: string, pbis?: {id: string, tasks: string[]}[]|null},
 *   sprintGoal?: string|null,
 *   left?: {items: {kind: "moved"|"cancelled"|"out", number: number|null, to?: string, transient?: boolean}[], planDay: string, baselineDay: string},
 *   stalls?: {planDay: string, items: {id: string, status: string, days: number, since: string, until: string, ongoing: boolean}[]},
 *   dailies?: {limitMs: number, items: {day: string, durationMs: number, done: number, total: number}[]},
 *   hours?: {lane: (lane: any) => {total: number, remaining: number, unestimated: number}|null,
 *     people: {login: string, name: string, value: {remaining: number, unestimated: number, done?: number, tasks?: number}|null}[]}}} input
 */
export function reviewModel({
  lanes,
  tasks,
  points,
  goal,
  goalSections,
  sprint,
  period,
  at,
  since,
  entered,
  left,
  stalls,
  dailies,
  hours,
  sprintGoal,
}) {
  const pbis = lanes.map((lane) => {
    const sp = points(lane);
    const children = tasks.filter((t) => t.lane === lane.id && !canceled(t));
    return {
      id: lane.id,
      number: lane.number ?? null,
      // 平均に収まる線（#221）はボードと同じく PBI 行だけを足す。
      type: lane.type ?? null,
      title: lane.title,
      url: lane.url || "",
      // PBI 自身の担当者（ボードの PBI 行と同じ）。読めていない（配列が無い）なら null で、未割り当てと断定しない。
      people: Array.isArray(lane.assignees) ? people(lane) : null,
      status: lane.status ?? null,
      done: complete(lane),
      canceled: canceled(lane),
      closed: lane.state === "CLOSED",
      sp: finite(sp) ? sp : null,
      spUnknown: !finite(sp) && sp !== null,
      goal: goal(lane.body || ""),
      goals: demoGoals(
        goal(lane.body || ""),
        goalSections ? goalSections(lane.body || "") : undefined,
      ),
      hours: hours ? hours.lane(lane) || null : null,
      // その PBI と子タスクを閉じる PR（#326）を読む Issue。見送りの子も含める（PR は付いていれば閉じた事実）。
      prIssues: [
        ...new Set(
          [lane, ...tasks.filter((t) => t.lane === lane.id)]
            .map((t) => t.number)
            .filter((n) => Number.isSafeInteger(n) && n > 0),
        ),
      ],
      // undefined: まだ読んでいない / {error: true}: 読めなかった / {merged, open, draft}: 読めた。
      prs: undefined,
      taskTotal: children.length,
      taskDone: children.filter(complete).length,
      remaining: children
        .filter((t) => !complete(t))
        .map((t) => ({
          id: t.id,
          number: t.number ?? null,
          title: t.title,
          url: t.url || "",
          status: t.status ?? null,
          people: people(t),
          hours: finite(t.estimateHours) ? t.estimateHours : null,
        })),
    };
  });
  // 見送り・取消の PBI は計画にもベロシティにも数えない（表には状態付きで残す）。
  const planned = pbis.filter((p) => !p.canceled);
  const pointed = planned.filter((p) => p.sp !== null);
  const unknownSp = planned.filter((p) => p.spUnknown).length;
  return {
    added: addedDuring(since, lanes, tasks, entered),
    left: leftDuring(since, left, [...lanes, ...tasks]),
    stalls: stallsDuring(since, stalls, lanes, tasks),
    dailies: dailiesDuring(since, dailies),
    sprint: sprint || "",
    period: period || "",
    // undefined: 節を出さない / "": 現在 Sprint だが目標が未記入 / 文字列: 目標の原文。
    sprintGoal:
      sprintGoal === undefined
        ? undefined
        : typeof sprintGoal === "string"
          ? sprintGoal.trim()
          : "",
    at: at || "",
    pbis,
    plannedSp: sum(pointed.map((p) => p.sp)),
    completedSp: sum(pointed.filter((p) => p.done).map((p) => p.sp)),
    unpointed: planned.length - pointed.length - unknownSp,
    unknownSp,
    spKnown: !unknownSp,
    donePbis: pbis.filter((p) => p.done).length,
    remainingTasks: pbis.reduce((n, p) => n + p.remaining.length, 0),
    hoursAvailable: !!hours,
    // 残りの多い順。確認できない人は値で並べられないので最後に名前順で置く。
    people: hours
      ? [...hours.people].sort(
          (a, b) =>
            (b.value ? b.value.remaining : -1) -
              (a.value ? a.value.remaining : -1) ||
            a.name.localeCompare(b.name, "ja"),
        )
      : [],
  };
}

const LEFT_KINDS = ["moved", "cancelled", "out"];
// 途中で抜けたタスク。記録が使える現在 Sprint のときだけ返し、別の Sprint へ・見送り/取消・Sprint 外の順に並べる。
// リンクは板の項目が持つ URL だけ（番号から GitHub の Issue の URL を作らない。記録が正本の間は URL が無く、
// 番号から作ると移したときに not planned で閉じた元の Issue や、番号の重なる別の Issue へつながる）。
function leftDuring(since, left, known = []) {
  if (
    typeof since !== "string" ||
    !left ||
    !Array.isArray(left.items) ||
    typeof left.planDay !== "string" ||
    typeof left.baselineDay !== "string"
  )
    return null;
  const items = left.items
    .filter((i) => i && LEFT_KINDS.includes(i.kind))
    .map((i) => {
      const number =
        Number.isSafeInteger(i.number) && i.number > 0 ? i.number : null;
      return {
        kind: i.kind,
        number,
        url:
          (number &&
            known.find((x) => x?.number === number && x.url)?.url) ||
          "",
        to: i.kind === "moved" && typeof i.to === "string" ? i.to : "",
        transient: i.transient === true,
      };
    })
    .sort((a, b) => LEFT_KINDS.indexOf(a.kind) - LEFT_KINDS.indexOf(b.kind));
  const count = (kind) => items.filter((i) => i.kind === kind).length;
  return {
    items,
    moved: count("moved"),
    cancelled: count("cancelled"),
    out: count("out"),
    transient: items.filter((i) => i.transient).length,
    basis: { planDay: left.planDay, baselineDay: left.baselineDay },
  };
}

// Sprint 中の停滞（#151）。記録が使える現在 Sprint のときだけ返す（無ければ null で「なし」と断定しない）。
// 表示中の PBI の下のタスクだけを、長い順（サーバーの順）に並べる。今は Sprint に無いタスクは出さない。
const DAY = /^\d{4}-\d{2}-\d{2}$/;
function stallsDuring(since, stalls, lanes, tasks) {
  if (
    typeof since !== "string" ||
    !stalls ||
    !Array.isArray(stalls.items) ||
    typeof stalls.planDay !== "string"
  )
    return null;
  const shown = new Set(lanes.map((l) => l.id));
  const byId = new Map(
    tasks.filter((t) => shown.has(t.lane)).map((t) => [t.id, t]),
  );
  const items = stalls.items.flatMap((i) => {
    const t = i && byId.get(i.id);
    if (
      !t ||
      typeof i.status !== "string" ||
      !Number.isSafeInteger(i.days) ||
      i.days < 1 ||
      !DAY.test(i.since) ||
      !DAY.test(i.until)
    )
      return [];
    return [
      {
        id: t.id,
        number: t.number ?? null,
        title: t.title,
        url: t.url || "",
        status: i.status,
        days: i.days,
        since: i.since,
        until: i.until,
        ongoing: i.ongoing === true,
      },
    ];
  });
  return { items, planDay: stalls.planDay };
}

// デイリーの時間（#156）。現在 Sprint の記録が読めたときだけ返す（読めなければ null で「記録なし」と断定しない）。
// 形の合わない 1 件は捨てる。日付の古い順。
function dailiesDuring(since, dailies) {
  if (
    typeof since !== "string" ||
    !dailies ||
    !Array.isArray(dailies.items) ||
    !Number.isSafeInteger(dailies.limitMs) ||
    dailies.limitMs <= 0
  )
    return null;
  const items = dailies.items
    .filter(
      (i) =>
        i &&
        DAY.test(i.day) &&
        Number.isSafeInteger(i.durationMs) &&
        i.durationMs > 0 &&
        Number.isSafeInteger(i.done) &&
        Number.isSafeInteger(i.total) &&
        i.done >= 0 &&
        i.done <= i.total,
    )
    .map((i) => ({
      day: i.day,
      durationMs: i.durationMs,
      done: i.done,
      total: i.total,
      over: i.durationMs >= dailies.limitMs,
    }))
    .sort((a, b) => a.day.localeCompare(b.day));
  return { limitMs: dailies.limitMs, items };
}

// 見送り・取消を除いた表示中の PBI とその下の作業のうち、Sprint 開始以降に起票したもの（開始ちょうどを含む）。
// 記録（entered）があればタスクは記録で判定し、起票日時を読めなくても「確認できない」に数えない。
function addedDuring(since, lanes, tasks, entered) {
  const start = typeof since === "string" ? Date.parse(since) : NaN;
  if (!Number.isFinite(start)) return null;
  const ids = new Set(lanes.map((l) => l.id));
  const record =
    entered && Array.isArray(entered.ids) ? new Set(entered.ids) : null;
  const items = [
    ...lanes.filter((l) => !canceled(l)).map((l) => ({ kind: "PBI", i: l })),
    ...tasks
      .filter((t) => ids.has(t.lane) && !canceled(t))
      .map((t) => ({ kind: "タスク", i: t })),
  ];
  const at = (i) =>
    typeof i.createdAt === "string" ? Date.parse(i.createdAt) : NaN;
  const byRecord = (kind) => record !== null && kind === "タスク";
  const late = lateLanes(record, entered, tasks);
  const added = items
    .filter(({ kind, i }) =>
      byRecord(kind)
        ? record.has(i.id)
        : at(i) >= start || (kind === "PBI" && late.has(i.id)),
    )
    .map(({ kind, i }) => ({
      id: i.id,
      kind,
      number: i.number ?? null,
      title: i.title,
      url: i.url || "",
      ...(kind === "PBI" && !(at(i) >= start) ? { carried: true } : {}),
    }));
  return {
    items: added,
    pbis: added.filter((a) => a.kind === "PBI").length,
    tasks: added.filter((a) => a.kind === "タスク").length,
    carried: added.filter((a) => a.carried).length,
    unknown: items.filter(
      ({ kind, i }) =>
        !byRecord(kind) && !Number.isFinite(at(i)) && !late.has(i.id),
    ).length,
    total: items.length,
    basis: record
      ? {
          planDay: entered.planDay,
          baselineDay: entered.baselineDay,
          pbis: Array.isArray(entered.pbis),
        }
      : null,
  };
}
// 開始前に起票して途中で Sprint へ入れた PBI（#176）。候補の作業のうち、起票日時が基準の記録の時刻より前の
// ものが 1 件でもある PBI だけ。そのとき既にあった作業が基準で Sprint に無かったので、PBI も Sprint に無かった。
function lateLanes(record, entered, tasks) {
  const base =
    record && typeof entered.baselineAt === "string"
      ? Date.parse(entered.baselineAt)
      : NaN;
  if (!Number.isFinite(base) || !Array.isArray(entered.pbis)) return new Set();
  const created = new Map(
    tasks.map((t) => [
      t.id,
      typeof t.createdAt === "string" ? Date.parse(t.createdAt) : NaN,
    ]),
  );
  return new Set(
    entered.pbis
      .filter(
        (p) =>
          typeof p?.id === "string" &&
          Array.isArray(p.tasks) &&
          p.tasks.some((id) => created.get(id) < base),
      )
      .map((p) => p.id),
  );
}

const ref = (n) => (n === null ? "" : `#${n}`);
const statusText = (p) =>
  p.done
    ? "完了"
    : p.canceled
      ? "見送り"
      : p.status || (p.closed ? "Close済み" : "未設定");
const spText = (p) =>
  p.spUnknown ? "—" : p.sp === null ? "未設定" : String(p.sp);
const spHeading = (p) =>
  p.spUnknown ? "SP 確認できません" : `${spText(p)} SP`;
// 確認できない SP を 0 として足した値を貼らせない（ボード見出しの合計と同じ規則）。
const UNKNOWN_SP = "確認できません";
const spTotal = (m, value) => (m.spKnown ? `${value} SP` : UNKNOWN_SP);
const spNotes = (m) =>
  [
    m.unknownSp ? `SP を確認できない PBI ${m.unknownSp}件` : "",
    m.unpointed ? `SP 未設定 ${m.unpointed}件` : "",
  ]
    .filter(Boolean)
    .join("・");
const plannedText = (m) =>
  `${spTotal(m, m.plannedSp)}${spNotes(m) ? `（${spNotes(m)}）` : ""}`;
const taskMeta = (t) =>
  [
    t.status || "未設定",
    t.people.length ? `担当 ${t.people.join("・")}` : "未割り当て",
    t.hours === null ? "" : `${t.hours}h`,
  ]
    .filter(Boolean)
    .join("・");
const peopleText = (p) =>
  p.people === null ? "—" : p.people.join("・") || "未割り当て";
const hoursNumber = (n) =>
  new Intl.NumberFormat("ja-JP", { maximumFractionDigits: 2 }).format(n);
// PBI 行の残り h と同じ「残り / 全体」。対象が無い・断定できない PBI は「—」。
const laneHoursText = (h) =>
  h
    ? `${hoursNumber(h.remaining)} / ${hoursNumber(h.total)}h${h.unestimated ? `（未見積 ${h.unestimated}件）` : ""}`
    : "—";
// 完了件数（#76）は渡されたときだけ並べる。件数を受け取れない呼び出し元で 0/0 と断定しない。
const personHoursText = (v) =>
  v
    ? `残り ${hoursNumber(v.remaining)}h${v.unestimated ? `（未見積 ${v.unestimated}件）` : ""}${finite(v.done) && finite(v.tasks) ? `・完了 ${v.done}/${v.tasks}件` : ""}`
    : "確認できません";
const PEOPLE_NOTE = "複数担当の作業は各人に全量を数える";
const ADDED_LABEL = "途中で増えた作業";
const shortDay = (day) =>
  /^\d{4}-\d{2}-\d{2}$/.test(day || "")
    ? `${Number(day.slice(5, 7))}/${Number(day.slice(8, 10))}`
    : "";
// まとめの見出しに添える数え方。画面・Markdown・HTML で同じ文言にする。
const addedHow = (a) =>
  a.basis
    ? `PBI は Sprint 開始以降に起票${a.basis.pbis ? "か途中で入れたもの" : ""}・タスクは${a.basis.baselineDay === a.basis.planDay ? `初日 ${shortDay(a.basis.planDay)}` : ` ${shortDay(a.basis.baselineDay)}`} の記録に無かったもの`
    : "Sprint 開始以降に起票";
const addedNote = (a) =>
  a.basis
    ? `PBI は Sprint 開始以降に起票したもの${a.basis.pbis ? `と、初日の記録で Sprint に作業が無く、そのとき既にあった作業が今は Sprint にあるもの（開始前に起票して途中で入れた PBI。作業の無い PBI と、作業をすべて後から起票した PBI は含まない）` : ""}。タスクはバーンダウンの記録で Sprint 初日（${shortDay(a.basis.planDay)}）の終わりに無く、今は Sprint にあるもので、開始前に起票して途中で入れた作業も含む${a.basis.baselineDay === a.basis.planDay ? "" : `。初日の記録が無いため ${shortDay(a.basis.baselineDay)} の記録と比べた`}`
    : "Sprint 開始以降に起票した PBI・タスク。開始前に起票して途中で入れた作業は含まない";
// 「3件（PBI 1件・タスク 2件）」。起票日時を読めない作業が 1 件でもあれば「以上」を付けて断定しない。
// 1 件も読めなければ件数を出さない（「0件以上」と貼らせない）。
const addedCount = (a) =>
  a.unknown && a.unknown === a.total
    ? "確認できません"
    : `${a.items.length}件${a.unknown ? "以上" : ""}`;
const addedBreakdown = (a) =>
  [
    a.items.length ? `PBI ${a.pbis}件・タスク ${a.tasks}件` : "",
    a.carried ? `うち開始前に起票した PBI ${a.carried}件` : "",
    a.unknown ? `起票日時を確認できない ${a.unknown}件` : "",
  ]
    .filter(Boolean)
    .join("・");
const LEFT_LABEL = "途中で抜けた作業";
const leftDay = (l) =>
  l.basis.baselineDay === l.basis.planDay
    ? `初日 ${shortDay(l.basis.planDay)}`
    : shortDay(l.basis.baselineDay);
const leftHow = (l) =>
  `${leftDay(l)} の記録で Sprint にあった${l.transient ? "か、その後に入れた" : ""}タスク`;
const leftNote = (l) =>
  `タスクだけ。バーンダウンの記録で Sprint 初日（${shortDay(l.basis.planDay)}）の終わりに Sprint にあり、今は別の Sprint・見送り/取消・Sprint 外（Milestone や Project から外したなど）のもの。初日より後に入れて抜いた作業（印「後」）は、その後の日ごとの記録で Sprint にあったものを含む（同じ日のうちに入れて抜いたものと PBI は含まない）${l.basis.baselineDay === l.basis.planDay ? "" : `。初日の記録が無いため ${shortDay(l.basis.baselineDay)} の記録と比べた`}`;
const leftBreakdown = (l) =>
  [
    l.moved ? `別の Sprint へ ${l.moved}件` : "",
    l.cancelled ? `見送り・取消 ${l.cancelled}件` : "",
    l.out ? `Sprint 外 ${l.out}件` : "",
    l.transient ? `うち初日より後に入れた ${l.transient}件` : "",
  ]
    .filter(Boolean)
    .join("・");
const STALLS_LABEL = "Sprint 中の停滞";
const STALLS_NOTE =
  "バーンダウンの記録で、Doing・Wait の同じ Status のまま 2 学校日以上変わらなかったタスク（いちばん長い区間）。記録の無い日はまたがない";
const stallWhen = (i) =>
  `${i.status} のまま ${i.days} 学校日（${shortDay(i.since)}〜${shortDay(i.until)}${i.ongoing ? "・今も" : ""}）`;
const stallsCount = (st) => `${st.items.length}件`;
const DAILIES_LABEL = "デイリーの時間（記録）";
const DAILIES_NOTE =
  "D で計って止めた日の長さ（1 分以上）。同じ日に何度か止めたときは長いほう";
const minutesText = (ms) => {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
};
const limitText = (d) => `${Math.round(d.limitMs / 60000)}分`;
const dailiesCount = (d) =>
  `${d.items.length}回・${limitText(d)}超過 ${d.items.filter((i) => i.over).length}回`;
const dailyWhen = (d, i) =>
  `${shortDay(i.day)} ${minutesText(i.durationMs)}` +
  (i.over
    ? `（${limitText(d)}を ${minutesText(i.durationMs - d.limitMs)} 超過）`
    : "") +
  (i.total ? `・話した ${i.done}/${i.total}人` : "");
const leftRef = (i) =>
  `${ref(i.number)}${i.transient ? "（後）" : ""}${i.to ? `→${i.to}` : ""}`;
const leftText = (l) =>
  `${l.items.length}件${leftBreakdown(l) ? `（${leftBreakdown(l)}）` : ""}${
    l.items.some((i) => i.number)
      ? `: ${l.items
          .filter((i) => i.number)
          .map(leftRef)
          .join(" ")}`
      : ""
  }`;
const addedText = (a) =>
  `${addedCount(a)}${addedBreakdown(a) ? `（${addedBreakdown(a)}）` : ""}${a.items.length ? `: ${a.items.map((i) => ref(i.number) || i.title).join(" ")}` : ""}`;
const tableHeads = (m) => [
  "#",
  "PBI",
  "担当",
  "SP",
  "状態",
  "タスク完了",
  ...(m.hoursAvailable ? ["残り h"] : []),
];
const cell = (s) =>
  String(s ?? "")
    .replace(/\s*\n\s*/g, " ")
    .replace(/\|/g, "\\|");
// その PBI と子タスクを閉じる PR（#326）。デモの準備で「この Sprint で何をマージしたか」を見返すため、
// マージ済みは「#番号 題」で並べ、オープン / ドラフトは件数だけ添える。未マージで閉じた PR は数えない。
const PR_URL =
  /^https:\/\/github\.com\/engineer-first\/idea-boost\/pull\/([1-9]\d{0,8})$/;
export const PRS_LABEL = "マージした PR";
export const PRS_ERROR = "PR を読めませんでした";
/**
 * PBI と子タスクごとに読んだ PR を 1 つにまとめる（同じ PR は 1 回）。
 * @param {{number: number, title: string, url: string, state: string, isDraft?: boolean}[][]} lists
 * @returns {{merged: {number: number, title: string, url: string}[], open: number, draft: number}}
 */
export function prSummary(lists) {
  const seen = new Map();
  for (const list of lists)
    for (const p of list || []) {
      const match = typeof p?.url === "string" && p.url.match(PR_URL);
      if (
        !match ||
        Number(match[1]) !== p.number ||
        typeof p.title !== "string" ||
        !["OPEN", "CLOSED", "MERGED"].includes(p.state)
      )
        continue;
      seen.set(p.number, p);
    }
  const all = [...seen.values()].sort((a, b) => a.number - b.number);
  return {
    merged: all
      .filter((p) => p.state === "MERGED")
      .map((p) => ({ number: p.number, title: p.title, url: p.url })),
    open: all.filter((p) => p.state === "OPEN" && !p.isDraft).length,
    draft: all.filter((p) => p.state === "OPEN" && p.isDraft).length,
  };
}
// オープン / ドラフトの件数（無ければ空）。
export const prCountText = (s) =>
  [s.open ? `オープン ${s.open}件` : "", s.draft ? `ドラフト ${s.draft}件` : ""]
    .filter(Boolean)
    .join("・");
const hasPrs = (s) => !!s && (s.error || s.merged.length || s.open || s.draft);
// まだ読んでいない PBI（読み込み中）。読まない構成（m.prsSkip）では数えない。
const prsPending = (m) =>
  m.prsSkip ? 0 : m.pbis.filter((p) => p.prs === undefined).length;
const PRS_PENDING = (n) => `PR を読み込み中の PBI ${n}件は含めていません`;
const mdTitle = (s) => cell(s).replace(/[[\]]/g, "\\$&");
// Markdown: PR のある PBI だけ「- #1 題: [#45 題](url)、…（オープン 1件）」。
function prMarkdown(m) {
  if (m.prsSkip) return [];
  const rows = m.pbis
    .filter((p) => hasPrs(p.prs))
    .map((p) => {
      const head = `- ${ref(p.number)} ${cell(p.title)}: `;
      if (p.prs.error) return head + PRS_ERROR;
      const counts = prCountText(p.prs);
      return (
        head +
        (p.prs.merged.length
          ? p.prs.merged
              .map((r) => `[#${r.number} ${mdTitle(r.title)}](${r.url})`)
              .join("、")
          : "マージ済みなし") +
        (counts ? `（${counts}）` : "")
      );
    });
  const pending = prsPending(m);
  if (!rows.length && !pending) return [];
  return [
    "",
    `#### ${PRS_LABEL}`,
    "",
    ...rows,
    ...(pending
      ? [`${rows.length ? "\n" : ""}（${PRS_PENDING(pending)}）`]
      : []),
  ];
}
const SPRINT_GOAL_LABEL = "Sprint の目標";
const SPRINT_GOAL_UNSET = "この Sprint の milestone に目標が書かれていません";
const hasSprintGoal = (m) => typeof m.sprintGoal === "string";
const heading = (m) =>
  `${m.sprint || "スプリント"} レビュー${m.period ? `（${m.period}）` : ""}`;

// スライドの最後の 1 枚「反省」。2 欄とも人が書く。見出しの順は画面・HTML・Markdown で同じ。
const REFLECTION = [
  ["good", "良かったこと"],
  ["change", "次に変えること"],
];

/** @param {ReturnType<typeof reviewModel>} m @param {{previous?: string, reasons?: Map<string,string>, history?: any[], reflection?: {good?: string, change?: string}, carried?: {sprint: string, text: string}|null}} notes */
export function reviewMarkdown(
  m,
  {
    previous = "",
    reasons = new Map(),
    history = [],
    reflection = {},
    carried = null,
    cut = null,
  } = {},
) {
  const out = [`## ${heading(m)}`, ""];
  const trend = trendText(history);
  out.push(
    `- PBI: ${m.pbis.length}件（完了 ${m.donePbis}件）`,
    `- 計画: ${plannedText(m)}`,
    ...(cut ? [`- ${CUT_LABEL}: ${cutText(cut)}（${CUT_NOTE}）`] : []),
    `- 今回のベロシティ（完了した PBI の SP）: ${spTotal(m, m.completedSp)}`,
    `- 前回のベロシティ: ${previous.trim() ? `${previous.trim()} SP` : "（記入）"}`,
    ...(trend ? [`- これまでのベロシティ: ${trend}`] : []),
    ...(m.added
      ? [
          `- ${ADDED_LABEL}（${addedHow(m.added)}）: ${cell(addedText(m.added))}`,
        ]
      : []),
    ...(m.left
      ? [`- ${LEFT_LABEL}（${leftHow(m.left)}）: ${cell(leftText(m.left))}`]
      : []),
    "",
    // 目標は人が milestone に書いた Markdown なので、そのまま段落として残す。
    ...(hasSprintGoal(m)
      ? [
          `### ${SPRINT_GOAL_LABEL}`,
          "",
          m.sprintGoal || `（${SPRINT_GOAL_UNSET}）`,
          "",
        ]
      : []),
    "### PBI 一覧",
    "",
    `| ${tableHeads(m).join(" | ")} |`,
    `| ${tableHeads(m)
      .map(() => "---")
      .join(" | ")} |`,
  );
  for (const p of m.pbis)
    out.push(
      `| ${ref(p.number)} | ${cell(p.title)} | ${cell(peopleText(p))} | ${spText(p)} | ${statusText(p)} | ${p.taskDone}/${p.taskTotal} |${m.hoursAvailable ? ` ${laneHoursText(p.hours)} |` : ""}`,
    );
  out.push(...prMarkdown(m));
  out.push("", "### デモゴールと受け入れ基準", "");
  for (const p of m.pbis) {
    out.push(`#### ${ref(p.number)} ${p.title}（${spHeading(p)}）`, "");
    if (!p.goals.length)
      out.push("（PBI 本文に「ユーザーに提供する体験」がありません）", "");
    for (const g of p.goals) {
      if (g.heading) out.push(`##### ${g.heading}`, "");
      out.push(markdownChecks(g.text), "");
    }
  }
  out.push("### 残ったタスク", "");
  if (!m.remainingTasks) out.push("なし", "");
  for (const p of m.pbis) {
    if (!p.remaining.length) continue;
    out.push(`#### ${ref(p.number)} ${p.title}`, "");
    for (const t of p.remaining) {
      const reason = (reasons.get(t.id) || "").trim();
      out.push(
        `- ${ref(t.number)} ${cell(t.title)}（${taskMeta(t)}）— 理由: ${reason ? cell(reason) : "（記入）"}`,
      );
    }
    out.push("");
  }
  if (m.hoursAvailable) {
    out.push("### 担当者別の残り（見積）", "");
    if (!m.people.length) out.push("なし", "");
    else {
      for (const person of m.people)
        out.push(`- ${cell(person.name)}: ${personHoursText(person.value)}`);
      out.push("", `（${PEOPLE_NOTE}）`, "");
    }
  }
  out.push("### 反省", "");
  if (m.stalls) {
    out.push(`#### ${STALLS_LABEL}（${stallsCount(m.stalls)}）`, "");
    if (!m.stalls.items.length) out.push("なし", "");
    else {
      for (const i of m.stalls.items)
        out.push(`- ${ref(i.number)} ${cell(i.title)} — ${cell(stallWhen(i))}`);
      out.push("");
    }
    out.push(`（${STALLS_NOTE}）`, "");
  }
  if (m.dailies) {
    out.push(`#### ${DAILIES_LABEL}（${dailiesCount(m.dailies)}）`, "");
    if (!m.dailies.items.length) out.push("なし", "");
    else {
      for (const i of m.dailies.items) out.push(`- ${dailyWhen(m.dailies, i)}`);
      out.push("");
    }
    out.push(`（${DAILIES_NOTE}）`, "");
  }
  if (carried) out.push(`#### ${carriedLabel(carried)}`, "", carried.text, "");
  for (const [key, label] of REFLECTION) {
    const text = (reflection[key] || "").trim();
    // 複数行はそのまま段落として残す（行頭の記号は人が書いた Markdown として扱う）。
    out.push(`#### ${label}`, "", text || "（記入）", "");
  }
  return out.join("\n").trimEnd() + "\n";
}

/**
 * 終わった Sprint のベロシティを古い順に「Sprint 7 10 SP → Sprint 8 取得できません」と並べる。
 * @param {{title: string, velocity: number|null}[]} history 新しい順（サーバーの順）
 */
export function trendText(history) {
  if (!Array.isArray(history) || history.length < 2) return "";
  return [...history]
    .reverse()
    .map(
      (s) =>
        `${s.title} ${finite(s.velocity) ? `${s.velocity} SP` : "取得できません"}`,
    )
    .join(" → ");
}

const escHtml = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const lines = (s) => escHtml(s).replace(/\n/g, "<br>");

// スライド用 HTML の PR（#326）。Markdown と同じ PBI・同じ文言。
function prHtml(m) {
  if (m.prsSkip) return "";
  const items = m.pbis
    .filter((p) => hasPrs(p.prs))
    .map((p) => {
      const head = escHtml(`${ref(p.number)} ${p.title}`);
      if (p.prs.error) return `<li>${head}: ${escHtml(PRS_ERROR)}</li>`;
      const counts = prCountText(p.prs);
      return `<li>${head}: ${
        p.prs.merged.length
          ? p.prs.merged
              .map(
                (r) =>
                  `<a href="${escHtml(r.url)}">${escHtml(`#${r.number} ${r.title}`)}</a>`,
              )
              .join("、")
          : "マージ済みなし"
      }${counts ? escHtml(`（${counts}）`) : ""}</li>`;
    });
  const pending = prsPending(m);
  if (!items.length && !pending) return "";
  return `<h4>${PRS_LABEL}</h4>${items.length ? `<ul>${items.join("")}</ul>` : ""}${pending ? `<p>（${escHtml(PRS_PENDING(pending))}）</p>` : ""}`;
}

/** スライドに貼ると表になる HTML（クリップボード用。画面には挿入しない）。 */
export function reviewHtml(
  m,
  {
    previous = "",
    reasons = new Map(),
    history = [],
    reflection = {},
    carried = null,
    cut = null,
  } = {},
) {
  const trend = trendText(history);
  const rows = m.pbis
    .map(
      (p) =>
        `<tr><td>${escHtml(ref(p.number))}</td><td>${escHtml(p.title)}</td><td>${escHtml(peopleText(p))}</td><td>${escHtml(spText(p))}</td><td>${escHtml(statusText(p))}</td><td>${p.taskDone}/${p.taskTotal}</td>${m.hoursAvailable ? `<td>${escHtml(laneHoursText(p.hours))}</td>` : ""}</tr>`,
    )
    .join("");
  const goals = m.pbis
    .map(
      (p) =>
        `<h4>${escHtml(`${ref(p.number)} ${p.title}（${spHeading(p)}）`)}</h4>${p.goals.length ? p.goals.map((g) => `${g.heading ? `<h5>${escHtml(g.heading)}</h5>` : ""}<p>${lines(plainChecks(g.text))}</p>`).join("") : "<p>（PBI 本文に「ユーザーに提供する体験」がありません）</p>"}`,
    )
    .join("");
  const left = m.remainingTasks
    ? `<table border="1"><thead><tr><th>PBI</th><th>タスク</th><th>状態</th><th>理由</th></tr></thead><tbody>${m.pbis
        .flatMap((p) =>
          p.remaining.map(
            (t) =>
              `<tr><td>${escHtml(ref(p.number))}</td><td>${escHtml(`${ref(t.number)} ${t.title}`)}</td><td>${escHtml(taskMeta(t))}</td><td>${lines((reasons.get(t.id) || "").trim())}</td></tr>`,
          ),
        )
        .join("")}</tbody></table>`
    : "<p>なし</p>";
  const people = !m.hoursAvailable
    ? ""
    : `<h3>担当者別の残り（見積）</h3>${
        m.people.length
          ? `<table border="1"><thead><tr><th>担当者</th><th>残り</th></tr></thead><tbody>${m.people
              .map(
                (person) =>
                  `<tr><td>${escHtml(person.name)}</td><td>${escHtml(personHoursText(person.value))}</td></tr>`,
              )
              .join("")}</tbody></table><p>（${PEOPLE_NOTE}）</p>`
          : "<p>なし</p>"
      }`;
  const stalled = m.stalls
    ? `<h4>${escHtml(`${STALLS_LABEL}（${stallsCount(m.stalls)}）`)}</h4>${
        m.stalls.items.length
          ? `<ul>${m.stalls.items
              .map(
                (i) =>
                  `<li>${escHtml(`${ref(i.number)} ${i.title}`)} — ${escHtml(stallWhen(i))}</li>`,
              )
              .join("")}</ul>`
          : "<p>なし</p>"
      }<p>（${escHtml(STALLS_NOTE)}）</p>`
    : "";
  const dailied = m.dailies
    ? `<h4>${escHtml(`${DAILIES_LABEL}（${dailiesCount(m.dailies)}）`)}</h4>${
        m.dailies.items.length
          ? `<ul>${m.dailies.items
              .map((i) => `<li>${escHtml(dailyWhen(m.dailies, i))}</li>`)
              .join("")}</ul>`
          : "<p>なし</p>"
      }<p>（${escHtml(DAILIES_NOTE)}）</p>`
    : "";
  const reflected = `<h3>反省</h3>${stalled}${dailied}${carried ? `<h4>${escHtml(carriedLabel(carried))}</h4><p>${lines(carried.text)}</p>` : ""}${REFLECTION.map(
    ([key, label]) => {
      const text = (reflection[key] || "").trim();
      return `<h4>${escHtml(label)}</h4><p>${text ? lines(text) : "（記入）"}</p>`;
    },
  ).join("")}`;
  return `<h2>${escHtml(heading(m))}</h2><ul><li>PBI: ${m.pbis.length}件（完了 ${m.donePbis}件）</li><li>計画: ${escHtml(plannedText(m))}</li>${cut ? `<li>${CUT_LABEL}: ${escHtml(`${cutText(cut)}（${CUT_NOTE}）`)}</li>` : ""}<li>今回のベロシティ: ${escHtml(spTotal(m, m.completedSp))}</li><li>前回のベロシティ: ${previous.trim() ? `${escHtml(previous.trim())} SP` : "（記入）"}</li>${trend ? `<li>これまでのベロシティ: ${escHtml(trend)}</li>` : ""}${m.added ? `<li>${ADDED_LABEL}（${escHtml(addedHow(m.added))}）: ${escHtml(addedText(m.added))}</li>` : ""}${m.left ? `<li>${LEFT_LABEL}（${escHtml(leftHow(m.left))}）: ${escHtml(leftText(m.left))}</li>` : ""}</ul>${hasSprintGoal(m) ? `<h3>${SPRINT_GOAL_LABEL}</h3><p>${m.sprintGoal ? lines(m.sprintGoal) : `（${SPRINT_GOAL_UNSET}）`}</p>` : ""}<h3>PBI 一覧</h3><table border="1"><thead><tr>${tableHeads(
    m,
  )
    .map((h) => `<th>${escHtml(h)}</th>`)
    .join(
      "",
    )}</tr></thead><tbody>${rows}</tbody></table>${prHtml(m)}<h3>デモゴールと受け入れ基準</h3>${goals}<h3>残ったタスク</h3>${left}${people}${reflected}`;
}

const el = (tag, props = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props))
    if (k === "class") node.className = v;
    else if (k in node) node[k] = v;
    else node.setAttribute(k, v);
  node.append(...children.filter((c) => c !== null && c !== undefined));
  return node;
};
const link = (url, text) =>
  url
    ? el("a", { href: url, target: "_blank", rel: "noopener noreferrer" }, text)
    : document.createTextNode(text);

/**
 * まとめを dialog の中へ描く。文字はすべて textContent で入れ、本文の HTML は解釈しない。
 * @param {HTMLElement} root
 * @param {ReturnType<typeof reviewModel>} m
 * @param {{previous: {value: string}, reasons: Map<string,string>, reflection: {good: string, change: string}}} notes 人が書く欄（GitHub へは送らない）
 */
// 途中で増えた作業は数字の下に 1 行で #番号のリンクを並べる（スライドの「計画との差」に使う）。
function addedElement(m) {
  return m.added
    ? el(
        "p",
        { id: "review-added", class: "review-added" },
        el("span", { class: "review-stat-label" }, ADDED_LABEL),
        " ",
        el("strong", {}, addedCount(m.added)),
        addedBreakdown(m.added) ? `（${addedBreakdown(m.added)}）` : "",
        ...m.added.items.flatMap((i) => [
          " ",
          link(i.url, ref(i.number) || i.title),
        ]),
        el("span", { class: "review-added-note" }, `${addedNote(m.added)}。`),
      )
    : null;
}
// 途中で抜けた作業は記録が届いてから、途中で増えた作業の下に 1 行で出す（#番号の分かるものはリンク）。
function leftElement(m) {
  return m.left
    ? el(
        "p",
        { id: "review-left", class: "review-added" },
        el("span", { class: "review-stat-label" }, LEFT_LABEL),
        " ",
        el("strong", {}, `${m.left.items.length}件`),
        leftBreakdown(m.left) ? `（${leftBreakdown(m.left)}）` : "",
        ...m.left.items
          .filter((i) => i.number)
          .flatMap((i) => [
            " ",
            link(i.url, ref(i.number)),
            ...(i.transient ? ["（後）"] : []),
            ...(i.to ? [`→${i.to}`] : []),
          ]),
        el("span", { class: "review-added-note" }, `${leftNote(m.left)}。`),
      )
    : null;
}
// Sprint 中の停滞（#151）は反省の見出しの下、前回の「次に変えること」より前に出す。
function stallsElement(m) {
  if (!m.stalls) return null;
  return el(
    "section",
    { id: "review-stalls", class: "review-stalls" },
    el(
      "span",
      { class: "review-stat-label" },
      `${STALLS_LABEL}（${stallsCount(m.stalls)}）`,
    ),
    m.stalls.items.length
      ? el(
          "ul",
          { class: "review-stalls-list" },
          ...m.stalls.items.map((i) =>
            el(
              "li",
              { "data-review-stall": i.id },
              link(i.url, `${ref(i.number)} ${i.title}`),
              el("span", { class: "review-task-meta" }, stallWhen(i)),
            ),
          ),
        )
      : el("p", { class: "review-unset" }, "停滞したタスクはありません"),
    el("span", { class: "review-added-note" }, `${STALLS_NOTE}。`),
  );
}
// デイリーの時間（#156）は停滞の次、前回の「次に変えること」より前に出す。
function dailiesElement(m) {
  if (!m.dailies) return null;
  const d = m.dailies;
  return el(
    "section",
    { id: "review-dailies", class: "review-stalls review-dailies" },
    el(
      "span",
      { class: "review-stat-label" },
      `${DAILIES_LABEL}（${dailiesCount(d)}）`,
    ),
    d.items.length
      ? el(
          "ul",
          { class: "review-stalls-list" },
          ...d.items.map((i) =>
            el(
              "li",
              { "data-review-daily": i.day, class: i.over ? "over" : "" },
              dailyWhen(d, i),
            ),
          ),
        )
      : el("p", { class: "review-unset" }, "記録したデイリーはありません"),
    el("span", { class: "review-added-note" }, `${DAILIES_NOTE}。`),
  );
}
// 記録（#85・#91・#151・#156）が後から届いたとき、入力中の理由・反省を作り直さずにこの 4 か所だけ差し替える。
export function renderAdded(root, m) {
  const swap = (selector, next, after) => {
    const current = root.querySelector(selector);
    if (current && next) current.replaceWith(next);
    else if (current) current.remove();
    else if (next) root.querySelector(after())?.after(next);
  };
  swap("#review-added", addedElement(m), () => "#review-velocity-trend");
  swap("#review-left", leftElement(m), () =>
    root.querySelector("#review-added")
      ? "#review-added"
      : "#review-velocity-trend",
  );
  swap("#review-stalls", stallsElement(m), () => "#review-reflection-heading");
  swap("#review-dailies", dailiesElement(m), () =>
    root.querySelector("#review-stalls")
      ? "#review-stalls"
      : "#review-reflection-heading",
  );
}
/**
 * PBI 一覧の各行に PR（#326）を描く。読み込み中は「PR…」、読めなければ「PR を読めませんでした」（0 件と区別する）。
 * PR の無い PBI は何も出さない。読まない構成（公開モード・サンプル表示）は表の下に 1 行で理由を出す。
 */
export function renderPrs(root, m) {
  const note = root.querySelector("#review-prs-note");
  if (note) {
    note.hidden = !m.prsSkip;
    note.textContent = m.prsSkip || "";
  }
  for (const p of m.pbis) {
    const box = root.querySelector(`[data-review-prs="${CSS.escape(p.id)}"]`);
    if (!box) continue;
    const s = p.prs;
    box.className = "review-prs";
    if (m.prsSkip || (s && !hasPrs(s))) {
      box.replaceChildren();
      continue;
    }
    if (s === undefined) {
      box.classList.add("review-unset");
      box.replaceChildren("PR…");
      continue;
    }
    if (s.error) {
      box.classList.add("review-unset");
      box.replaceChildren(PRS_ERROR);
      continue;
    }
    const counts = prCountText(s);
    box.replaceChildren(
      ...s.merged.map((r) =>
        el(
          "a",
          {
            class: "review-pr",
            href: r.url,
            target: "_blank",
            rel: "noopener noreferrer",
            title: `マージ済み · #${r.number} ${r.title}`,
          },
          `#${r.number} ${r.title}`,
        ),
      ),
      ...(counts ? [el("span", { class: "review-pr-counts" }, counts)] : []),
    );
  }
}
export function renderReview(root, m, notes) {
  const stat = (label, value, hint = "") =>
    el(
      "div",
      { class: "review-stat" },
      el("span", { class: "review-stat-label" }, label),
      el("strong", {}, value),
      hint ? el("span", { class: "review-stat-hint" }, hint) : null,
    );
  const previous = el("input", {
    id: "review-previous",
    type: "text",
    inputMode: "decimal",
    autocomplete: "off",
    value: notes.previous.value,
    placeholder: "例: 12",
  });
  previous.addEventListener("input", () => {
    notes.previous.value = previous.value;
    // 人が書き換えたら、後から届いた自動の値で上書きしない。
    notes.previous.auto = false;
    notes.previous.edited = true;
  });
  const stats = el(
    "div",
    { class: "review-stats" },
    stat("PBI", `${m.pbis.length}件`, `完了 ${m.donePbis}件`),
    stat("計画", spTotal(m, m.plannedSp), spNotes(m)),
    stat("今回のベロシティ", spTotal(m, m.completedSp), "完了した PBI の SP"),
    el(
      "label",
      { class: "review-stat review-previous" },
      el("span", { class: "review-stat-label" }, "前回のベロシティ"),
      el("span", { class: "review-previous-input" }, previous, " SP"),
      el("span", {
        id: "review-previous-hint",
        class: "review-stat-hint",
        "aria-live": "polite",
      }),
    ),
  );
  const added = addedElement(m),
    leftLine = leftElement(m);
  const table = el(
    "table",
    { class: "review-table" },
    el(
      "thead",
      {},
      el("tr", {}, ...tableHeads(m).map((h) => el("th", { scope: "col" }, h))),
    ),
    el(
      "tbody",
      {},
      ...m.pbis.map((p) =>
        el(
          "tr",
          { "data-review-pbi": p.id },
          el("td", {}, link(p.url, ref(p.number))),
          el(
            "td",
            {},
            p.title,
            // PR（#326）は後から届くので renderPrs が埋める。PR の無い PBI は空のまま。
            el("div", { class: "review-prs", "data-review-prs": p.id }),
          ),
          el(
            "td",
            {
              class: `review-people-cell${p.people?.length ? "" : " review-unset"}`,
              "data-review-pbi-people": p.id,
            },
            peopleText(p),
          ),
          el(
            "td",
            p.spUnknown
              ? { class: "review-unset", title: "SP を確認できません" }
              : { class: p.sp === null ? "review-unset" : "" },
            spText(p),
          ),
          el("td", {}, statusText(p)),
          el("td", {}, `${p.taskDone}/${p.taskTotal}`),
          m.hoursAvailable
            ? el(
                "td",
                {
                  class: p.hours ? "" : "review-unset",
                  "data-review-hours": p.id,
                },
                laneHoursText(p.hours),
              )
            : null,
        ),
      ),
    ),
  );
  const goals = el(
    "div",
    { class: "review-goals" },
    ...m.pbis.map((p) =>
      el(
        "section",
        { class: "review-goal" },
        el("h4", {}, `${ref(p.number)} ${p.title}`),
        ...(p.goals.length
          ? p.goals.flatMap((g) => [
              g.heading
                ? el("h5", { class: "review-goal-heading" }, g.heading)
                : null,
              el("p", {}, plainChecks(g.text)),
            ])
          : [
              el(
                "p",
                { class: "review-unset" },
                "PBI 本文に「ユーザーに提供する体験」がありません",
              ),
            ]),
      ),
    ),
  );
  const remaining = m.remainingTasks
    ? el(
        "ul",
        { class: "review-remaining" },
        ...m.pbis.flatMap((p) =>
          p.remaining.map((t) => {
            const reason = el("input", {
              type: "text",
              autocomplete: "off",
              value: notes.reasons.get(t.id) || "",
              placeholder: "残った理由",
              "aria-label": `${ref(t.number)} が残った理由`,
              "data-review-reason": t.id,
            });
            reason.addEventListener("input", () => {
              if (reason.value) notes.reasons.set(t.id, reason.value);
              else notes.reasons.delete(t.id);
            });
            return el(
              "li",
              {},
              el(
                "div",
                { class: "review-task" },
                el("span", { class: "review-task-pbi" }, ref(p.number)),
                link(t.url, `${ref(t.number)} ${t.title}`),
                el("span", { class: "review-task-meta" }, taskMeta(t)),
              ),
              reason,
            );
          }),
        ),
      )
    : el("p", { class: "review-unset" }, "残ったタスクはありません");
  const reflection = el(
    "div",
    { class: "review-reflection" },
    ...REFLECTION.map(([key, label]) => {
      const area = el("textarea", {
        id: `review-reflection-${key}`,
        rows: 3,
        value: notes.reflection[key] || "",
        "data-review-reflection": key,
      });
      area.addEventListener("input", () => {
        notes.reflection[key] = area.value;
      });
      return el(
        "label",
        { class: "review-reflection-field" },
        el("span", { class: "review-stat-label" }, label),
        area,
      );
    }),
  );
  root.replaceChildren(
    stats,
    el("p", {
      id: "review-velocity-trend",
      class: "review-trend",
      hidden: true,
    }),
    ...(added ? [added] : []),
    ...(leftLine ? [leftLine] : []),
    ...(hasSprintGoal(m)
      ? [
          el("h3", {}, SPRINT_GOAL_LABEL),
          el(
            "p",
            {
              id: "review-sprint-goal",
              class: `review-sprint-goal${m.sprintGoal ? "" : " review-unset"}`,
            },
            m.sprintGoal || SPRINT_GOAL_UNSET,
          ),
        ]
      : []),
    el("h3", {}, "PBI 一覧"),
    table,
    el("p", { id: "review-prs-note", class: "review-cut-text", hidden: true }),
    // 平均に収まる線（#221）。ベロシティが届いてから renderCut が埋める。
    el("p", { id: "review-cut", class: "review-cut-text", hidden: true }),
    el("h3", {}, "デモゴールと受け入れ基準"),
    goals,
    el("h3", {}, `残ったタスク（${m.remainingTasks}件）`),
    remaining,
    ...(m.hoursAvailable
      ? [
          el("h3", {}, "担当者別の残り（見積）"),
          m.people.length
            ? el(
                "ul",
                { class: "review-people" },
                ...m.people.map((person) =>
                  el(
                    "li",
                    { "data-review-person": person.login },
                    el("span", {}, person.name),
                    el(
                      "span",
                      {
                        class: `review-people-hours${person.value ? "" : " review-unset"}`,
                      },
                      personHoursText(person.value),
                    ),
                  ),
                ),
              )
            : el(
                "p",
                { class: "review-unset" },
                "担当の付いた作業はありません",
              ),
          m.people.length
            ? el("p", { class: "review-people-note" }, `${PEOPLE_NOTE}。`)
            : null,
        ].filter(Boolean)
      : []),
    // 次の Sprint の候補（#312）。候補とベロシティが届いてから renderNext が埋める。
    el("h3", {}, NEXT_LABEL),
    el(
      "div",
      { id: "review-next", class: "review-next" },
      el("p", { class: "review-unset" }, "読み込み中…"),
    ),
    el("h3", { id: "review-reflection-heading" }, "反省"),
    ...[stallsElement(m), dailiesElement(m)].filter(Boolean),
    el("div", { id: "review-carried", class: "review-carried", hidden: true }),
    reflection,
  );
  renderPrs(root, m);
}

// レビュー中の Sprint 自身（期日当日や、終わった Sprint を選んで開いたとき）は「前回」にしない。
function lastSprint(notes) {
  const { state, sprints = [] } = notes.velocity;
  if (state !== "ok") return null;
  const reviewing = notes.reviewing || "";
  const index = sprints.findIndex((s) => reviewing && s.title === reviewing);
  return sprints[index + 1] || null;
}

// 平均に収まる線（#221）。スライドの「PBI 一覧と SP」で、いつもの量の内側がどこまでで、その内側を
// どれだけ終えたかを、人が数え直さずに言えるようにする。ボードの線（#219）と同じ velocityCut と目安
// （平均→前回）で、表の PBI（ボードで表示中の順）を上から足す。Close 済みも足し、見送り/取消・Task 行は
// 足さない。目安はレビュー中の Sprint より前に終わった Sprint から出す（前回のベロシティと同じ選び方。
// 終わった Sprint を開いたとき、その Sprint 自身の結果で線を引かない）。
// 途中に SP 未設定・確かめられない PBI がある・全部が収まる・最初の 1 件で超える・目安を断定できない
// ときは null（線も文も出さない）。計画時点の記録ではなく、今の並び順と SP で数えた位置。
export const CUT_LABEL = "平均に収まる線";
export const CUT_NOTE = "今の並び順と SP で数えた位置";
/**
 * @param {ReturnType<typeof reviewModel>} m
 * @param {{reviewing?: string, velocity: {state: string, sprints?: any[]}}} notes
 * @returns {{id: string, number: number|null, index: number, total: number,
 *   target: {value: number, label: string}, count: number, done: number}|null}
 */
export function reviewCut(m, notes) {
  const { state, sprints = [] } = notes?.velocity || {};
  if (state !== "ok" || !m?.pbis?.length) return null;
  const reviewing = notes.reviewing || "";
  const index = sprints.findIndex((s) => reviewing && s.title === reviewing);
  const target = velocityTarget(sprints.slice(index + 1));
  if (!target) return null;
  const points = new Map();
  // 確かめられない SP は入れない（velocityCut が "unknown" で止める）。未設定は null で入れる。
  for (const p of m.pbis) if (!p.spUnknown) points.set(p.id, p.sp);
  const counted = (p) => p.type === "PBI" && !p.canceled;
  const cut = velocityCut(
    m.pbis.map((p) => ({ id: p.id, skip: !counted(p) })),
    points,
    target.value,
  );
  if (!cut || cut.state !== "ok" || !cut.count) return null;
  const last = m.pbis[cut.count - 1],
    above = m.pbis.slice(0, cut.count).filter(counted);
  return {
    id: last.id,
    number: last.number,
    index: cut.count - 1,
    total: cut.total,
    target,
    count: above.length,
    done: above.filter((p) => p.done).length,
  };
}
/** @param {NonNullable<ReturnType<typeof reviewCut>>} c */
export function cutText(c) {
  return `${c.target.label} ${c.target.value} SP に収まるのは ${ref(c.number)} まで（計 ${c.total} SP）・そのうち完了 ${c.done}/${c.count}件`;
}
/**
 * 画面の PBI 一覧に線と文を付け替える（ベロシティが届いたら呼ぶ）。表は作り直さない。
 * @param {HTMLElement} root renderReview と同じ root
 * @param {ReturnType<typeof reviewCut>} cut
 */
export function renderCut(root, cut) {
  for (const row of root.querySelectorAll(".review-table tr.review-cut"))
    row.classList.remove("review-cut");
  const line = root.querySelector("#review-cut");
  if (!line) return;
  const row = cut
    ? root.querySelector(`[data-review-pbi="${CSS.escape(cut.id)}"]`)
    : null;
  line.hidden = !row;
  line.textContent = row ? `${CUT_LABEL}: ${cutText(cut)}（${CUT_NOTE}）` : "";
  row?.classList.add("review-cut");
}

/**
 * 前回の Sprint（前回のベロシティと同じ選び方）で、同じボードに書いた「次に変えること」（#115）。
 * レトロで前回の Try を見返すため。前回の Sprint が分からない・この端末に記入が無いときは null（推測しない）。
 * 表示範囲（savedNotesKey の scope）の最後の要素は Milestone の選択で、Sprint が替わると変わるため比べない。
 * それ以外（データ元・owner・repo・Project・view）が同じ保存だけを読む。
 * @param {unknown} saved localStorage の保存
 * @param {string} scope 今の表示範囲（JSON 配列の文字列）
 * @param {{reviewing?: string, velocity: {state: string, sprints?: any[]}}} notes
 * @returns {{sprint: string, text: string}|null}
 */
export function carriedChange(saved, scope, notes) {
  const last = lastSprint(notes);
  const board = boardOf(scope);
  if (!last?.title || !board) return null;
  // 保存は新しい順。同じボード・同じ Sprint が Milestone の選び方違いで複数あれば、最後に書いたものを使う。
  for (const entry of savedEntries(saved)) {
    let key;
    try {
      key = JSON.parse(entry.key);
    } catch {
      continue;
    }
    if (
      !Array.isArray(key) ||
      key[1] !== last.title ||
      boardOf(key[0]) !== board
    )
      continue;
    const change = text(entry.reflection?.change).trim();
    if (change) return { sprint: last.title, text: change };
  }
  return null;
}
function boardOf(scope) {
  try {
    const parts = JSON.parse(scope);
    return Array.isArray(parts) && parts.length > 1
      ? JSON.stringify(parts.slice(0, -1))
      : "";
  } catch {
    return "";
  }
}
const carriedLabel = (c) => `前回（${c.sprint}）に決めた「次に変えること」`;
const CARRIED_NOTE = "この端末で書いた分だけを表示します";
const CARRIED_SHARED_NOTE = "チームで共有している内容です";

/**
 * 前回の Sprint（前回のベロシティと同じ選び方）。チームの共有（#224）から「次に変えること」を読むため。
 * @returns {{number: number, title: string}|null}
 */
export function previousSprint(notes) {
  const last = lastSprint(notes);
  return last?.title && Number.isSafeInteger(last.number) && last.number > 0
    ? { number: last.number, title: last.title }
    : null;
}

function renderCarried(root, carried) {
  const box = root.querySelector("#review-carried");
  if (!box) return;
  box.hidden = !carried;
  box.replaceChildren(
    ...(carried
      ? [
          el("span", { class: "review-stat-label" }, carriedLabel(carried)),
          el("p", { class: "review-carried-text" }, carried.text),
          el(
            "span",
            { class: "review-carried-note" },
            `${carried.shared ? CARRIED_SHARED_NOTE : CARRIED_NOTE}。`,
          ),
        ]
      : []),
  );
}

/**
 * 前回のベロシティの自動入力と、その出どころ・推移を描く。人が書き換えた値は上書きしない。
 * @param {HTMLElement} root renderReview と同じ root
 * @param {{previous: {value: string, auto?: boolean, edited?: boolean}, reviewing?: string,
 *   velocity: {state: "loading"|"ok"|"unavailable", sprints?: any[]},
 *   carried?: {sprint: string, text: string}|null}} notes carried は前回決めた「次に変えること」（#115）
 */
export function renderVelocity(root, notes) {
  const input = root.querySelector("#review-previous"),
    hint = root.querySelector("#review-previous-hint"),
    trend = root.querySelector("#review-velocity-trend");
  if (!input || !hint || !trend) return;
  const { state, sprints = [] } = notes.velocity;
  const last = lastSprint(notes);
  renderCarried(root, notes.carried);
  let text;
  if (state === "loading") text = "読み込み中…";
  else if (state !== "ok") text = "取得できません（手入力）";
  else if (!last) text = "終わった Sprint がありません";
  else if (!finite(last.velocity))
    text = `${last.title} は取得できません（手入力）`;
  else if (last.unpointed)
    // SP 未設定の PBI を 0 として足した値を、そのまま前回の値として貼らせない。
    text = `${last.title} は ${last.velocity} SP・SP 未設定 ${last.unpointed}件（手入力）`;
  else text = `${last.title} の完了 PBI（自動）`;
  hint.textContent = text;
  hint.classList.toggle(
    "review-unset",
    state === "unavailable" ||
      (!!last && (!finite(last.velocity) || !!last.unpointed)),
  );
  if (
    finite(last?.velocity) &&
    !last.unpointed &&
    !notes.previous.edited &&
    (notes.previous.value === "" || notes.previous.auto)
  ) {
    notes.previous.value = String(last.velocity);
    notes.previous.auto = true;
    input.value = notes.previous.value;
  }
  const history = trendText(state === "ok" ? sprints : []);
  trend.textContent = history ? `これまでのベロシティ: ${history}` : "";
  trend.hidden = !history;
}

// 人が書く欄を、この端末のブラウザにも残す（GitHub へは送らない。理由と反省のチーム共有は #224 の app.js）。
// 保存の単位は「表示範囲 × Sprint」。範囲が違えば別の保存として扱い、混ぜない。
// app.js が localStorage の読み書きと失効時の消去を持ち、ここは値の組み立てだけを持つ。
export const SAVED_NOTES_LIMIT = 4;

/** 保存の単位。Sprint が分からない（空）ときは保存しない。 @param {string} scope @param {string} sprint */
export function savedNotesKey(scope, sprint) {
  return sprint ? JSON.stringify([scope, sprint]) : "";
}

const savedEntries = (saved) =>
  Array.isArray(saved?.entries)
    ? saved.entries.filter(
        (e) => e && typeof e.key === "string" && Number.isFinite(e.at),
      )
    : [];
const text = (value) => (typeof value === "string" ? value : "");

/**
 * 保存から、その範囲・Sprint の欄を取り出す。無ければ空の欄。
 * @param {unknown} saved localStorage から読んだ値（壊れていても空として扱う）
 * @param {string} key savedNotesKey の値
 */
export function restoreNotes(saved, key) {
  const entry = key ? savedEntries(saved).find((e) => e.key === key) : null;
  const previous = text(entry?.previous);
  return {
    previous: { value: previous, auto: false, edited: previous !== "" },
    reasons: new Map(
      (Array.isArray(entry?.reasons) ? entry.reasons : []).filter(
        (r) =>
          Array.isArray(r) && typeof r[0] === "string" && text(r[1]) !== "",
      ),
    ),
    reflection: {
      good: text(entry?.reflection?.good),
      change: text(entry?.reflection?.change),
    },
  };
}

/**
 * 欄を保存へ書き戻した次の値を返す。全部空ならその範囲・Sprint の保存を消し、
 * 新しい順に SAVED_NOTES_LIMIT 件だけ残す。前回のベロシティは人が書いた値だけを残す。
 * @param {unknown} saved
 * @param {string} key
 * @param {{previous: {value: string, edited?: boolean}, reasons: Map<string,string>, reflection: {good?: string, change?: string}}} notes
 * @param {number} now
 */
export function storeNotes(saved, key, notes, now) {
  const rest = savedEntries(saved).filter((e) => e.key !== key);
  if (!key) return { entries: rest };
  const previous = notes.previous.edited ? text(notes.previous.value) : "";
  const reasons = [...notes.reasons].filter(([, v]) => text(v) !== "");
  const good = text(notes.reflection.good),
    change = text(notes.reflection.change);
  const entries =
    previous || reasons.length || good || change
      ? [
          { key, at: now, previous, reasons, reflection: { good, change } },
          ...rest,
        ]
      : rest;
  entries.sort((a, b) => b.at - a.at);
  return { entries: entries.slice(0, SAVED_NOTES_LIMIT) };
}

// チームで共有する欄（#224）。サーバーの欄名は「good」「change」「reason:<タスクの id>」。
// タスクの id が欄名に使えない形なら、その理由は共有せずこの端末にだけ残す。
const SHARED_TASK = /^[A-Za-z0-9_=-]{1,100}$/;
export const SHARED_REASON_MAX = 200,
  SHARED_REFLECTION_MAX = 1000;
/** 入力欄から共有の欄名を引く。共有しない欄（前回のベロシティなど）は "" */
export function sharedField(input) {
  const reason = input?.dataset?.reviewReason,
    reflection = input?.dataset?.reviewReflection;
  if (typeof reason === "string")
    return SHARED_TASK.test(reason) ? `reason:${reason}` : "";
  return reflection === "good" || reflection === "change" ? reflection : "";
}
/** 共有の欄名の今の本文。 */
export function sharedText(notes, field) {
  if (field === "good" || field === "change")
    return notes.reflection[field] || "";
  return field.startsWith("reason:")
    ? notes.reasons.get(field.slice(7)) || ""
    : "";
}
/** 共有の欄の本文が上限を超えていないか（超えたら送らない）。 */
export function sharedTextFits(field, value) {
  return (
    [...value].length <=
      (field.startsWith("reason:")
        ? SHARED_REASON_MAX
        : SHARED_REFLECTION_MAX) &&
    // サーバーは 4KB までの本文しか受け取らない（絵文字などは 1 字が 4 バイト）。
    new TextEncoder().encode(JSON.stringify(value)).length <= 3600
  );
}
/** 今の欄のうち中身のある共有の欄名。 */
export function sharedFields(notes) {
  return [
    ...["good", "change"].filter((k) => notes.reflection[k]),
    ...[...notes.reasons]
      .filter(([id, v]) => v && SHARED_TASK.test(id))
      .map(([id]) => `reason:${id}`),
  ];
}
/**
 * サーバーの応答（fields）を検証して取り出す。形が違う欄は捨てる。
 * @returns {Map<string, {text: string, revision: string}>|null} 全体の形が違えば null
 */
export function readSharedFields(fields) {
  if (!fields || typeof fields !== "object" || Array.isArray(fields))
    return null;
  const out = new Map();
  for (const [key, note] of Object.entries(fields))
    if (
      /^(?:good|change|reason:[A-Za-z0-9_=-]{1,100})$/.test(key) &&
      typeof note?.text === "string" &&
      note.text &&
      typeof note.revision === "string"
    )
      out.set(key, { text: note.text, revision: note.revision });
  return out;
}
/** 共有の値を欄へ当てる。keep の欄（書きかけ）は変えない。 */
export function applySharedText(notes, field, value) {
  if (field === "good" || field === "change") notes.reflection[field] = value;
  else if (field.startsWith("reason:")) {
    if (value) notes.reasons.set(field.slice(7), value);
    else notes.reasons.delete(field.slice(7));
  }
}
/** 画面の入力欄の値を notes に合わせる（keep の欄＝書きかけは変えない）。 */
export function syncSharedInputs(root, notes, keep) {
  for (const input of root.querySelectorAll(
    "[data-review-reason],[data-review-reflection]",
  )) {
    const field = sharedField(input);
    if (!field || keep.has(field)) continue;
    const value = sharedText(notes, field);
    if (input.value !== value) input.value = value;
  }
}

// ボードの画像（#118）。スライドの「ボードのスクショ」を OS のスクリーンショットで切り抜かずに貼るため、
// まとめと同じ PBI の集合 × ボードの状態列を 1 枚の SVG に描く（PNG への変換は burndown.js の svgToPng）。
// ページ送り・担当者の絞り込み・全画面に関係なく、まとめに渡した全作業から描く。テーマに関係なく白地の明るい配色。
export const BOARD_IMAGE_WIDTH = 1440;
// 1 セルに並べる付箋の数（ボードの 4 枚/セル）。超えたら先頭の (上限 - 1) 件と「ほか N件」。
export const BOARD_IMAGE_CELL = 4;
const boardPalette = {
  background: "#ffffff",
  ink: "#182b49",
  muted: "#475569",
  line: "#c9d5e7",
  lane: "#f2f6fc",
  head: "#eef2f8",
};
// 付箋の色はボードと同じ Issue type の固定対応（Task 黄・競合調査 青・それ以外 灰）。
const cardColor = (type) =>
  type === "Task"
    ? { fill: "#fbdf7f", stroke: "#8a7130" }
    : type === "競合調査"
      ? { fill: "#9eccfa", stroke: "#456b91" }
      : { fill: "#e7e9ee", stroke: "#7b8290" };
const xml = (s) =>
  String(s ?? "").replace(
    /[<>&"]/g,
    (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" })[c],
  );
// SVG の文字は折り返されないので、幅を見積もって切る（全角は文字の大きさ、半角はその 0.6 倍）。
const glyph = (ch, size) => {
  const code = ch.codePointAt(0);
  return code <= 0xff || (code >= 0xff61 && code <= 0xff9f) ? size * 0.6 : size;
};
function fit(text, width, size) {
  const chars = [...String(text ?? "").replace(/\s+/g, " ")];
  let used = 0;
  for (let i = 0; i < chars.length; i++) {
    used += glyph(chars[i], size);
    if (used > width) {
      const rest = [];
      let w = glyph("…", size);
      for (const ch of chars.slice(0, i)) {
        w += glyph(ch, size);
        if (w > width) break;
        rest.push(ch);
      }
      return {
        line: rest.join("") + "…",
        rest: chars.slice(rest.length).join(""),
      };
    }
  }
  return { line: chars.join(""), rest: "" };
}
// 先頭行は切らずに折り返し、最後の行だけ「…」で切る。
function wrap(text, width, size, max) {
  const out = [];
  let rest = String(text ?? "");
  while (rest && out.length < max) {
    if (out.length === max - 1) {
      out.push(fit(rest, width, size).line);
      break;
    }
    const chars = [...rest];
    let used = 0,
      n = 0;
    while (n < chars.length && used + glyph(chars[n], size) <= width)
      used += glyph(chars[n++], size);
    out.push(chars.slice(0, n).join(""));
    rest = chars.slice(n).join("").trimStart();
  }
  return out;
}

/**
 * まとめの PBI（m.pbis の順）× 状態列の 1 枚の SVG。
 * @param {ReturnType<typeof reviewModel>} m
 * @param {any[]} tasks まとめに渡したのと同じ全作業（絞り込み前）
 * @param {{columns: string[], column: (status: any) => string|null}} board ボードの列と、Status から列を決める関数
 * @returns {{markup: string, width: number, height: number}}
 */
export function boardImageSvg(m, tasks, { columns, column }) {
  const W = BOARD_IMAGE_WIDTH,
    pad = 24,
    pbiWidth = 380,
    colWidth = (W - pad * 2 - pbiWidth) / columns.length,
    top = 92,
    headHeight = 40,
    itemHeight = 24,
    itemGap = 4,
    cellPad = 10,
    rowHeight =
      cellPad * 2 +
      BOARD_IMAGE_CELL * itemHeight +
      (BOARD_IMAGE_CELL - 1) * itemGap;
  const H = top + headHeight + m.pbis.length * rowHeight + pad;
  const text = (x, y, size, weight, fill, value, extra = "") =>
    `<text x="${x}" y="${y}" font-size="${size}" font-weight="${weight}" fill="${fill}" font-family="sans-serif"${extra}>${xml(value)}</text>`;
  const cells = m.pbis.map((p) =>
    columns.map((c) =>
      tasks.filter((t) => t.lane === p.id && column(t.status) === c),
    ),
  );
  const out = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`,
    `<rect width="${W}" height="${H}" fill="${boardPalette.background}"/>`,
    text(
      pad,
      42,
      24,
      700,
      boardPalette.ink,
      `${m.sprint || "スプリント"} ボード${m.period ? `（${m.period}）` : ""}`,
    ),
    text(
      pad,
      70,
      15,
      400,
      boardPalette.muted,
      [
        `PBI ${m.pbis.length}件`,
        `計画 ${spTotal(m, m.plannedSp)}`,
        `完了 ${spTotal(m, m.completedSp)}`,
      ].join("・"),
    ),
    `<rect x="${pad}" y="${top}" width="${W - pad * 2}" height="${headHeight}" fill="${boardPalette.head}"/>`,
    text(pad + 12, top + 26, 16, 700, boardPalette.ink, "PBI"),
    ...columns.map((c, i) =>
      text(
        pad + pbiWidth + colWidth * i + 12,
        top + 26,
        16,
        700,
        boardPalette.ink,
        `${c}  ${cells.reduce((n, row) => n + row[i].length, 0)}`,
      ),
    ),
  ];
  m.pbis.forEach((p, r) => {
    const y = top + headHeight + rowHeight * r;
    out.push(
      `<g data-board-pbi="${xml(p.id)}">`,
      `<rect x="${pad}" y="${y}" width="${pbiWidth}" height="${rowHeight}" fill="${boardPalette.lane}"/>`,
      ...wrap(`${ref(p.number)} ${p.title}`.trim(), pbiWidth - 24, 17, 3).map(
        (line, i) =>
          text(pad + 12, y + 30 + i * 24, 17, 700, boardPalette.ink, line),
      ),
      text(
        pad + 12,
        y + rowHeight - 14,
        14,
        400,
        boardPalette.muted,
        `${spHeading(p)}・${statusText(p)}・タスク完了 ${p.taskDone}/${p.taskTotal}`,
      ),
    );
    cells[r].forEach((list, i) => {
      const x = pad + pbiWidth + colWidth * i;
      const over = list.length > BOARD_IMAGE_CELL;
      const shown = over ? list.slice(0, BOARD_IMAGE_CELL - 1) : list;
      out.push(
        `<g data-board-cell="${xml(columns[i])}" data-count="${list.length}">`,
      );
      shown.forEach((t, k) => {
        const color = cardColor(t.type);
        const cy = y + cellPad + k * (itemHeight + itemGap);
        out.push(
          `<rect x="${x + 8}" y="${cy}" width="${colWidth - 16}" height="${itemHeight}" rx="4" fill="${color.fill}" stroke="${color.stroke}"/>`,
          text(
            x + 16,
            cy + 17,
            14,
            500,
            boardPalette.ink,
            fit(
              `${ref(t.number ?? null)} ${t.title || ""}`.trim(),
              colWidth - 32,
              14,
            ).line,
          ),
        );
      });
      if (over)
        out.push(
          text(
            x + 16,
            y + cellPad + (BOARD_IMAGE_CELL - 1) * (itemHeight + itemGap) + 17,
            14,
            700,
            boardPalette.muted,
            `ほか ${list.length - shown.length}件（計 ${list.length}件）`,
            ` data-board-more="${list.length - shown.length}"`,
          ),
        );
      out.push("</g>");
    });
    out.push("</g>");
  });
  // 罫線は最後に重ねる（付箋の枠と区別できる細い線）。
  const grid = [];
  for (let r = 0; r <= m.pbis.length; r++) {
    const y = top + headHeight + rowHeight * r;
    grid.push(`<line x1="${pad}" x2="${W - pad}" y1="${y}" y2="${y}"/>`);
  }
  for (let i = 0; i <= columns.length; i++) {
    const x = pad + pbiWidth + colWidth * i;
    grid.push(`<line x1="${x}" x2="${x}" y1="${top}" y2="${H - pad}"/>`);
  }
  grid.push(`<line x1="${pad}" x2="${pad}" y1="${top}" y2="${H - pad}"/>`);
  out.push(
    `<g stroke="${boardPalette.line}" stroke-width="1">${grid.join("")}</g>`,
    "</svg>",
  );
  return { markup: out.join(""), width: W, height: H };
}

// ベロシティの推移の画像（#125）。スライドの「前回と今回のベロシティ」を表計算で描き直さずに貼るため、
// 前回のベロシティと同じ選び方の終わった Sprint（レビュー中の Sprint より前）を古い順に、最後に今回を並べた棒グラフ。
// 値は既に読んだものだけを使い、取得できない・SP 未設定を 0 や推測で埋めない。白地の明るい配色（ボード画像と同じ）。
export const VELOCITY_IMAGE_WIDTH = 960;
export const VELOCITY_IMAGE_HEIGHT = 540;
const velocityPalette = { past: "#8aa4d6", current: "#3159c9" };
// 線の色はボードの線と同じ accent（ベロシティ画像の今回の棒と同じ青）。
const cutColor = "#3159c9";

/**
 * 棒の並び（古い順、最後が今回）。前回のベロシティ（lastSprint）と同じく、レビュー中の Sprint より前だけを使う。
 * @param {ReturnType<typeof reviewModel>} m
 * @param {{reviewing?: string, velocity: {state: string, sprints?: any[]}}} notes
 * @returns {{title: string, value: number|null, unpointed: number, current: boolean}[]}
 */
export function velocityBars(m, notes) {
  const { state, sprints = [] } = notes.velocity;
  const reviewing = notes.reviewing || "";
  const index =
    state === "ok"
      ? sprints.findIndex((s) => reviewing && s.title === reviewing)
      : -1;
  const past = (state === "ok" ? sprints.slice(index + 1) : [])
    .map((s) => ({
      title: String(s.title ?? ""),
      value: finite(s.velocity) ? s.velocity : null,
      unpointed: finite(s.unpointed) ? s.unpointed : 0,
      current: false,
    }))
    .reverse();
  const unpointed = m.spKnown
    ? m.pbis.filter((p) => p.done && p.sp === null).length
    : 0;
  return [
    ...past,
    {
      title: m.sprint || "今回",
      value: m.spKnown ? m.completedSp : null,
      unpointed,
      current: true,
    },
  ];
}

/**
 * ベロシティ画像の平均の線（#227）。プランニングで目安にした「直近 N Sprint の平均」（#209）を、
 * レビュー中の Sprint より前に終わった Sprint（velocityBars・reviewCut と同じ選び方）から出す。
 * 終わった Sprint が 1 つ以下・取得できない Sprint がある・SP 未設定の完了 PBI を含むときは
 * 平均を断定しないので null（前回だけの値は隣の棒そのものなので、線にしない）。
 * diff は今回の SP が確認でき、SP 未設定の完了 PBI が無いときだけ（部分和と比べない）。
 * @param {ReturnType<typeof reviewModel>} m
 * @param {{reviewing?: string, velocity: {state: string, sprints?: any[]}}} notes
 * @returns {{value: number, count: number, diff: number | null} | null}
 */
export function velocityAverageLine(m, notes) {
  const { state, sprints = [] } = notes?.velocity || {};
  if (state !== "ok") return null;
  const reviewing = notes.reviewing || "";
  const index = sprints.findIndex((s) => reviewing && s.title === reviewing);
  const average = averageVelocity(sprints.slice(index + 1));
  if (average?.state !== "ok" || average.unpointed) return null;
  const current = velocityBars(m, notes).at(-1);
  const diff =
    current && current.value !== null && !current.unpointed
      ? Math.round((current.value - average.average) * 10) / 10
      : null;
  return { value: average.average, count: average.count, diff };
}

/**
 * @param {ReturnType<typeof reviewModel>} m
 * @param {{reviewing?: string, velocity: {state: string, sprints?: any[]}}} notes
 * @returns {{markup: string, width: number, height: number}}
 */
export function velocityImageSvg(m, notes) {
  const W = VELOCITY_IMAGE_WIDTH,
    H = VELOCITY_IMAGE_HEIGHT,
    left = 72,
    right = 40,
    top = 120,
    bottom = 100,
    base = H - bottom,
    plot = base - top;
  const bars = velocityBars(m, notes);
  const known = bars.map((b) => b.value).filter(finite);
  // 目盛りは 5 刻みの切りのよい上限にする（全部 0 や取得できないときも軸は描く）。
  const max = Math.max(5, Math.ceil(Math.max(0, ...known) / 5) * 5);
  const step = max <= 20 ? 5 : max <= 50 ? 10 : Math.ceil(max / 5 / 5) * 5;
  const text = (x, y, size, weight, fill, value, extra = "") =>
    `<text x="${x}" y="${y}" font-size="${size}" font-weight="${weight}" fill="${fill}" font-family="sans-serif"${extra}>${xml(value)}</text>`;
  const middle = ' text-anchor="middle"';
  const slot = (W - left - right) / bars.length,
    barWidth = Math.min(140, slot * 0.56);
  const out = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`,
    `<rect width="${W}" height="${H}" fill="${boardPalette.background}"/>`,
    text(
      left - 48,
      44,
      26,
      700,
      boardPalette.ink,
      `ベロシティ${m.sprint ? `（${m.sprint}まで）` : ""}`,
    ),
    text(
      left - 48,
      78,
      16,
      400,
      boardPalette.muted,
      "完了した PBI の Story points の合計",
    ),
  ];
  for (let v = 0; v <= max; v += step) {
    const y = base - (plot * v) / max;
    out.push(
      `<line x1="${left}" x2="${W - right}" y1="${y}" y2="${y}" stroke="${boardPalette.line}" stroke-width="1"/>`,
      text(
        left - 10,
        y + 5,
        14,
        400,
        boardPalette.muted,
        String(v),
        ' text-anchor="end"',
      ),
    );
  }
  // 平均の線（#227）は棒より先に描き、棒と数字を上に重ねる（今回の棒が届いたかは棒の頭と線で見る）。
  // 文字は棒の数字と重ならないよう、線の端ではなく右上の凡例に置く。
  const line = velocityAverageLine(m, notes);
  if (line) {
    const y = base - (plot * line.value) / max,
      legend = `直近 ${line.count} Sprint の平均 ${line.value} SP`,
      start =
        W - right - [...legend].reduce((w, ch) => w + glyph(ch, 16), 0) - 12;
    out.push(
      `<g data-velocity-average="${line.value}">`,
      `<line x1="${left}" x2="${W - right}" y1="${y}" y2="${y}" stroke="${cutColor}" stroke-width="2" stroke-dasharray="8 6"/>`,
      `<line x1="${start - 36}" x2="${start}" y1="73" y2="73" stroke="${cutColor}" stroke-width="2" stroke-dasharray="8 6"/>`,
      text(W - right, 78, 16, 700, cutColor, legend, ' text-anchor="end"'),
      "</g>",
    );
  }
  bars.forEach((b, i) => {
    const cx = left + slot * i + slot / 2;
    const fill = b.current ? velocityPalette.current : velocityPalette.past;
    out.push(
      `<g data-velocity-bar="${i}"${b.current ? ' data-current="true"' : ""}>`,
    );
    if (b.value === null)
      out.push(
        text(
          cx,
          base - 14,
          16,
          700,
          boardPalette.muted,
          b.current ? "確認できません" : "取得できません",
          middle,
        ),
      );
    else {
      const h = (plot * b.value) / max;
      out.push(
        `<rect x="${cx - barWidth / 2}" y="${base - h}" width="${barWidth}" height="${h}" rx="3" fill="${fill}"/>`,
        text(
          cx,
          base - h - 12,
          22,
          700,
          boardPalette.ink,
          `${b.value} SP`,
          middle,
        ),
      );
    }
    out.push(
      text(
        cx,
        base + 30,
        17,
        700,
        boardPalette.ink,
        fit(b.title, slot - 16, 17).line,
        middle,
      ),
      text(
        cx,
        base + 56,
        14,
        b.current ? 700 : 400,
        b.current ? velocityPalette.current : boardPalette.muted,
        [
          b.current && b.title !== "今回" ? "今回" : "",
          b.unpointed ? `SP 未設定 ${b.unpointed}件` : "",
          b.current && line && line.diff !== null
            ? `平均より ${line.diff > 0 ? "+" : line.diff < 0 ? "−" : "±"}${Math.abs(line.diff)} SP`
            : "",
        ]
          .filter(Boolean)
          .join("・"),
        middle,
      ),
      "</g>",
    );
  });
  out.push(
    `<line x1="${left}" x2="${W - right}" y1="${base}" y2="${base}" stroke="${boardPalette.muted}" stroke-width="1.5"/>`,
    "</svg>",
  );
  return { markup: out.join(""), width: W, height: H };
}

// PBI 一覧と SP の表画像（#137）。スライドの「PBI 一覧と SP」を Markdown から体裁を整え直さずに貼るため、
// まとめの PBI 一覧（Markdown の表）と同じ PBI・同じ SP を 1 枚の表に描き、完了した SP の合計を添える。
// SP 未設定は「未設定」、確認できない SP は「—」で、どちらも合計に数えない（#68 と同じ数え方）。
// 題が長い行は「…」で切り、表を画像の外へはみ出させない。白地の明るい配色（ボード画像と同じ）。
export const PBI_TABLE_IMAGE_WIDTH = 1200;
const pbiTablePalette = { done: "#1f7a4d", canceled: "#7b8290" };
// 画像の「状態」は発表で読み上げる 3 択（完了・未完・見送り）。見送りは計画にも合計にも数えない。
const doneText = (p) => (p.done ? "完了" : p.canceled ? "見送り" : "未完");
// 画像の PR はマージ済みの件数だけ。読めなかった PBI は「PR 不明」で 0 件と区別し、PR の無い PBI は何も出さない。
const prImageText = (s) =>
  !s
    ? ""
    : s.error
      ? "PR 不明"
      : s.merged.length
        ? `PR ${s.merged.length}件`
        : "";

/**
 * @param {ReturnType<typeof reviewModel>} m
 * @returns {{markup: string, width: number, height: number}}
 */
export function pbiTableImageSvg(m, cut = null) {
  const W = PBI_TABLE_IMAGE_WIDTH,
    pad = 32,
    top = 112,
    headHeight = 44,
    rowHeight = 48,
    numberWidth = 100,
    spWidth = 130,
    stateWidth = 130,
    titleWidth = W - pad * 2 - numberWidth - spWidth - stateWidth,
    tableBottom = top + headHeight + rowHeight * m.pbis.length,
    H = tableBottom + 108 + (cut ? 34 : 0);
  const x = {
    number: pad,
    title: pad + numberWidth,
    sp: pad + numberWidth + titleWidth,
    state: pad + numberWidth + titleWidth + spWidth,
  };
  const text = (tx, ty, size, weight, fill, value, extra = "") =>
    `<text x="${tx}" y="${ty}" font-size="${size}" font-weight="${weight}" fill="${fill}" font-family="sans-serif"${extra}>${xml(value)}</text>`;
  const middle = ' text-anchor="middle"';
  const out = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`,
    `<rect width="${W}" height="${H}" fill="${boardPalette.background}"/>`,
    text(
      pad,
      50,
      26,
      700,
      boardPalette.ink,
      `${m.sprint || "スプリント"} PBI 一覧${m.period ? `（${m.period}）` : ""}`,
    ),
    text(
      pad,
      84,
      16,
      400,
      boardPalette.muted,
      `PBI ${m.pbis.length}件（完了 ${m.donePbis}件）`,
    ),
    `<rect x="${pad}" y="${top}" width="${W - pad * 2}" height="${headHeight}" fill="${boardPalette.head}"/>`,
    text(x.number + 14, top + 29, 17, 700, boardPalette.ink, "#"),
    text(x.title + 14, top + 29, 17, 700, boardPalette.ink, "PBI"),
    text(x.sp + spWidth / 2, top + 29, 17, 700, boardPalette.ink, "SP", middle),
    text(
      x.state + stateWidth / 2,
      top + 29,
      17,
      700,
      boardPalette.ink,
      "状態",
      middle,
    ),
  ];
  m.pbis.forEach((p, r) => {
    const y = top + headHeight + rowHeight * r,
      base = y + 31;
    const state = doneText(p);
    // PR（#326）は件数だけを題の欄の右端に置き、表の幅を増やさない。読めなかった PBI は 0 件と区別する。
    const prs = prImageText(p.prs),
      prWidth = prs ? [...prs].reduce((w, ch) => w + glyph(ch, 14), 0) + 12 : 0;
    out.push(
      `<g data-pbi-row="${r}" data-number="${p.number ?? ""}" data-sp="${xml(spText(p))}" data-state="${state}">`,
      `<rect x="${pad}" y="${y}" width="${W - pad * 2}" height="${rowHeight}" fill="${r % 2 ? boardPalette.lane : boardPalette.background}"/>`,
      text(x.number + 14, base, 18, 700, boardPalette.ink, ref(p.number)),
      text(
        x.title + 14,
        base,
        18,
        500,
        p.canceled ? pbiTablePalette.canceled : boardPalette.ink,
        fit(p.title, titleWidth - 28 - prWidth, 18).line,
        ' data-pbi-title=""',
      ),
      prs
        ? text(
            x.title + titleWidth - 14,
            base,
            14,
            600,
            boardPalette.muted,
            prs,
            ` text-anchor="end" data-pbi-prs="${xml(prs)}"`,
          )
        : "",
      text(
        x.sp + spWidth / 2,
        base,
        18,
        700,
        p.sp === null ? boardPalette.muted : boardPalette.ink,
        spText(p),
        middle,
      ),
      text(
        x.state + stateWidth / 2,
        base,
        18,
        700,
        p.done
          ? pbiTablePalette.done
          : p.canceled
            ? pbiTablePalette.canceled
            : boardPalette.muted,
        state,
        middle,
      ),
      "</g>",
    );
  });
  const grid = [];
  for (let r = 0; r <= m.pbis.length; r++) {
    const y = top + headHeight + rowHeight * r;
    grid.push(`<line x1="${pad}" x2="${W - pad}" y1="${y}" y2="${y}"/>`);
  }
  grid.push(`<line x1="${pad}" x2="${W - pad}" y1="${top}" y2="${top}"/>`);
  for (const gx of [x.number, x.title, x.sp, x.state, W - pad])
    grid.push(`<line x1="${gx}" x2="${gx}" y1="${top}" y2="${tableBottom}"/>`);
  out.push(
    `<g stroke="${boardPalette.line}" stroke-width="1">${grid.join("")}</g>`,
    text(
      pad,
      tableBottom + 46,
      22,
      700,
      boardPalette.ink,
      `完了した SP の合計: ${m.spKnown ? `${m.completedSp} SP（計画 ${m.plannedSp} SP）` : UNKNOWN_SP}`,
      ' data-pbi-total=""',
    ),
  );
  // 平均に収まる線（#221）: 収まる最後の PBI 行の下辺に、ボードと同じ accent の点線を引き、文は合計の下に置く
  // （表の中に札を置くと次の行の題を隠すため）。
  if (cut && cut.index >= 0 && cut.index < m.pbis.length) {
    const y = top + headHeight + rowHeight * (cut.index + 1);
    out.push(
      `<line x1="${pad}" x2="${W - pad}" y1="${y}" y2="${y}" stroke="${cutColor}" stroke-width="3" stroke-dasharray="10 6" data-pbi-cut="${cut.index}"/>`,
      text(
        pad,
        tableBottom + 80,
        16,
        700,
        cutColor,
        fit(`${CUT_LABEL}: ${cutText(cut)}（${CUT_NOTE}）`, W - pad * 2, 16)
          .line,
        ' data-pbi-cut-text=""',
      ),
    );
  }
  const note = spNotes(m);
  if (note)
    out.push(
      text(
        pad,
        tableBottom + 80 + (cut ? 34 : 0),
        15,
        400,
        boardPalette.muted,
        `${note}は合計に数えない`,
      ),
    );
  out.push("</svg>");
  return { markup: out.join(""), width: W, height: H };
}

// デモゴールと受け入れ基準の画像（#154）。スライドの「デモゴールと受け入れ基準」を毎回手で打ち直さずに貼るため、
// まとめの Markdown と同じ PBI・同じ順に「#番号 題（SP）」と「ユーザーに提供する体験」を 16:9 の 1 枚に描く。
// 2 列のカードに並べ、6 PBI（3 段）で 1600×900 に収める。長い体験は折り返し、入りきらない分は最後の行を「…」で
// 切って、画像の下に「本文に続きがある PBI」を番号で添える（切ったことを画像だけで分かるようにする）。
export const GOAL_IMAGE_WIDTH = 1600;
export const GOAL_IMAGE_HEIGHT = 900;
const NO_GOAL = "（PBI 本文に「ユーザーに提供する体験」がありません）";
// 箇条書きの記号（- * +）はスライドで読む「・」に、チェック（#185）は完了 ✓ / 未完 □ にそろえる。中身は変えない。
const goalText = (s) =>
  plainChecks(s)
    .split("\n")
    .map((l) => l.trim().replace(/^[-*+]\s+/, "・"))
    .filter(Boolean);
// 行の末尾を「…」で終え、幅に収める。
function ellipsis(line, width, size) {
  const last = [...line];
  let used = glyph("…", size) + last.reduce((w, ch) => w + glyph(ch, size), 0);
  while (last.length && used > width) used -= glyph(last.pop(), size);
  return last.join("") + "…";
}
// 段落ごとに折り返し、max 行を超えたら最後の行を「…」で終える。cut は切ったかどうか。
function goalLines(text, width, size, max) {
  const all = goalText(text).flatMap((l) => wrap(l, width, size, Infinity));
  if (all.length <= max) return { lines: all, cut: false };
  const lines = all.slice(0, max);
  lines[max - 1] = ellipsis(lines[max - 1], width, size);
  return { lines, cut: true };
}
// デモゴールのカードの行（#185）。小見出しのある節は「【見出し】」の行（太字）を前に置く。
// 切るときに最後の行が小見出しだけになるなら、その行を「…」にして見出しだけを残さない。
function goalCardLines(goals, width, size, max) {
  const all = goals.flatMap((g) => [
    ...(g.heading
      ? [{ text: fit(`【${g.heading}】`, width, size).line, head: true }]
      : []),
    ...goalText(g.text)
      .flatMap((l) => wrap(l, width, size, Infinity))
      .map((text) => ({ text, head: false })),
  ]);
  if (all.length <= max) return { lines: all, cut: false };
  const lines = all.slice(0, max),
    last = lines[max - 1];
  lines[max - 1] = last.head
    ? { text: "…", head: false }
    : { text: ellipsis(last.text, width, size), head: false };
  return { lines, cut: true };
}

/**
 * @param {ReturnType<typeof reviewModel>} m
 * @returns {{markup: string, width: number, height: number}}
 */
export function goalImageSvg(m) {
  const W = GOAL_IMAGE_WIDTH,
    pad = 32,
    gap = 16,
    top = 108,
    footer = 40,
    cardPad = 18,
    headSize = 20,
    bodySize = 18,
    lineHeight = 28,
    minCard = 132;
  const n = m.pbis.length,
    cols = n > 1 ? 2 : 1,
    rows = Math.max(1, Math.ceil(n / cols)),
    cardWidth = (W - pad * 2 - gap * (cols - 1)) / cols,
    fitted = (GOAL_IMAGE_HEIGHT - top - footer - gap * (rows - 1)) / rows,
    cardHeight = Math.max(minCard, fitted),
    H = Math.max(
      GOAL_IMAGE_HEIGHT,
      top + rows * cardHeight + gap * (rows - 1) + footer,
    ),
    textWidth = cardWidth - cardPad * 2,
    maxLines = Math.max(
      1,
      Math.floor((cardHeight - cardPad * 2 - headSize - 14) / lineHeight),
    );
  const text = (tx, ty, size, weight, fill, value, extra = "") =>
    `<text x="${tx}" y="${ty}" font-size="${size}" font-weight="${weight}" fill="${fill}" font-family="sans-serif"${extra}>${xml(value)}</text>`;
  const out = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`,
    `<rect width="${W}" height="${H}" fill="${boardPalette.background}"/>`,
    text(
      pad,
      54,
      28,
      700,
      boardPalette.ink,
      `${m.sprint || "スプリント"} デモゴールと受け入れ基準${m.period ? `（${m.period}）` : ""}`,
    ),
    text(pad, 86, 16, 400, boardPalette.muted, `PBI ${n}件`),
  ];
  const cut = [];
  m.pbis.forEach((p, i) => {
    const cx = pad + (i % cols) * (cardWidth + gap),
      cy = top + Math.floor(i / cols) * (cardHeight + gap);
    const body = p.goals.length
      ? goalCardLines(p.goals, textWidth, bodySize, maxLines)
      : { lines: [{ text: NO_GOAL, head: false }], cut: false };
    if (body.cut) cut.push(ref(p.number));
    out.push(
      `<g data-goal-card="${i}" data-number="${p.number ?? ""}" data-goal="${p.goals.length ? "set" : "none"}" data-cut="${body.cut}">`,
      `<rect x="${cx}" y="${cy}" width="${cardWidth}" height="${cardHeight}" rx="8" fill="${boardPalette.lane}" stroke="${boardPalette.line}"/>`,
      text(
        cx + cardPad,
        cy + cardPad + headSize,
        headSize,
        700,
        boardPalette.ink,
        fit(
          `${ref(p.number)} ${p.title}（${spHeading(p)}）`,
          textWidth,
          headSize,
        ).line,
        ' data-goal-heading=""',
      ),
      ...body.lines.map((l, k) =>
        text(
          cx + cardPad,
          cy + cardPad + headSize + 14 + lineHeight * (k + 1) - 8,
          bodySize,
          l.head ? 700 : 400,
          p.goals.length ? boardPalette.ink : boardPalette.muted,
          l.text,
          l.head ? ' data-goal-subheading=""' : ' data-goal-line=""',
        ),
      ),
      "</g>",
    );
  });
  if (cut.length)
    out.push(
      text(
        pad,
        H - 14,
        15,
        400,
        boardPalette.muted,
        `「…」で切った PBI（${cut.join("・")}）は、本文に続きがあります`,
        ' data-goal-cut=""',
      ),
    );
  out.push("</svg>");
  return { markup: out.join(""), width: W, height: H };
}

// 残ったタスクと理由の表画像（#155）。スライドの「残ったタスクと理由」を表に作り直さずに貼るため、
// まとめの Markdown と同じ PBI ごとの残ったタスク・同じ順に、番号・題・状態/見積・理由を 16:9 の 1 枚に描く。
// 理由は画面で記入した内容（未記入は Markdown と同じ「（記入）」）。PBI ごとに見出し行を置き、
// 1 枚に収まる行数を超えたら先頭から入るだけ描いて、画像の中に「ほか N件」を出す（切ったことを画像だけで分かるようにする）。
export const REMAINING_IMAGE_WIDTH = 1600;
export const REMAINING_IMAGE_HEIGHT = 900;
// 見出し行とタスク行を合わせた 1 枚の行数（1600×900 で本文 18px）。
export const REMAINING_IMAGE_ROWS = 15;
const UNSET_REASON = "（記入）";
// 画像の「状態/見積」は状態と見積だけにする（担当は列幅を奪うため Markdown にだけ残す）。見積の無い作業は「未見積」。
const remainingMeta = (t) =>
  `${t.status || "未設定"}・${t.hours === null ? "未見積" : `${hoursNumber(t.hours)}h`}`;

/**
 * 1 枚に入る行の並び（PBI の見出し行と、その下のタスク行）と、入らなかったタスクの件数。
 * 見出しだけが最後の行に残る並びは作らない（見出しの下に 1 件も無い PBI を描かない）。
 * @param {ReturnType<typeof reviewModel>} m
 * @param {number} max
 */
export function remainingRows(m, max = REMAINING_IMAGE_ROWS) {
  const rows = [];
  let shown = 0;
  for (const p of m.pbis) {
    if (!p.remaining.length) continue;
    if (rows.length + 2 > max) break;
    rows.push({ kind: "pbi", pbi: p });
    for (const t of p.remaining) {
      if (rows.length >= max) break;
      rows.push({ kind: "task", pbi: p, task: t });
      shown++;
    }
  }
  return { rows, hidden: m.remainingTasks - shown };
}

/**
 * @param {ReturnType<typeof reviewModel>} m
 * @param {Map<string,string>} [reasons] 画面で記入した理由（タスク ID → 文）
 * @returns {{markup: string, width: number, height: number}}
 */
export function remainingImageSvg(m, reasons = new Map()) {
  const W = REMAINING_IMAGE_WIDTH,
    H = REMAINING_IMAGE_HEIGHT,
    pad = 32,
    top = 108,
    headHeight = 44,
    rowHeight = 44,
    numberWidth = 110,
    titleWidth = 560,
    metaWidth = 300,
    reasonWidth = W - pad * 2 - numberWidth - titleWidth - metaWidth;
  const x = {
    number: pad,
    title: pad + numberWidth,
    meta: pad + numberWidth + titleWidth,
    reason: pad + numberWidth + titleWidth + metaWidth,
  };
  const text = (tx, ty, size, weight, fill, value, extra = "") =>
    `<text x="${tx}" y="${ty}" font-size="${size}" font-weight="${weight}" fill="${fill}" font-family="sans-serif"${extra}>${xml(value)}</text>`;
  const out = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`,
    `<rect width="${W}" height="${H}" fill="${boardPalette.background}"/>`,
    text(
      pad,
      54,
      28,
      700,
      boardPalette.ink,
      `${m.sprint || "スプリント"} 残ったタスクと理由${m.period ? `（${m.period}）` : ""}`,
    ),
    text(
      pad,
      86,
      16,
      400,
      boardPalette.muted,
      `残ったタスク ${m.remainingTasks}件`,
    ),
  ];
  if (!m.remainingTasks) {
    out.push(
      text(
        W / 2,
        H / 2 + 20,
        48,
        700,
        boardPalette.muted,
        "なし",
        ' text-anchor="middle" data-remaining-none=""',
      ),
      "</svg>",
    );
    return { markup: out.join(""), width: W, height: H };
  }
  const { rows, hidden } = remainingRows(m);
  const tableBottom = top + headHeight + rowHeight * rows.length;
  out.push(
    `<rect x="${pad}" y="${top}" width="${W - pad * 2}" height="${headHeight}" fill="${boardPalette.head}"/>`,
    text(x.number + 14, top + 29, 17, 700, boardPalette.ink, "#"),
    text(x.title + 14, top + 29, 17, 700, boardPalette.ink, "タスク"),
    text(x.meta + 14, top + 29, 17, 700, boardPalette.ink, "状態/見積"),
    text(x.reason + 14, top + 29, 17, 700, boardPalette.ink, "理由"),
  );
  const grid = [];
  rows.forEach((row, r) => {
    const y = top + headHeight + rowHeight * r,
      base = y + 29;
    if (row.kind === "pbi") {
      const p = row.pbi;
      out.push(
        `<g data-remaining-pbi="${p.number ?? ""}">`,
        `<rect x="${pad}" y="${y}" width="${W - pad * 2}" height="${rowHeight}" fill="${boardPalette.lane}"/>`,
        text(
          x.number + 14,
          base,
          18,
          700,
          boardPalette.ink,
          fit(
            `${ref(p.number)} ${p.title}（残り ${p.remaining.length}件）`,
            W - pad * 2 - 28,
            18,
          ).line,
        ),
        "</g>",
      );
      return;
    }
    const t = row.task;
    const reason = (reasons.get(t.id) || "").trim();
    out.push(
      `<g data-remaining-task="${t.number ?? ""}" data-reason="${reason ? "set" : "unset"}">`,
      text(x.number + 14, base, 18, 700, boardPalette.ink, ref(t.number)),
      text(
        x.title + 14,
        base,
        18,
        500,
        boardPalette.ink,
        fit(t.title, titleWidth - 28, 18).line,
      ),
      text(
        x.meta + 14,
        base,
        17,
        400,
        boardPalette.muted,
        fit(remainingMeta(t), metaWidth - 28, 17).line,
      ),
      text(
        x.reason + 14,
        base,
        18,
        400,
        reason ? boardPalette.ink : boardPalette.muted,
        fit(reason || UNSET_REASON, reasonWidth - 28, 18).line,
        ' data-remaining-reason=""',
      ),
      "</g>",
    );
    for (const gx of [x.title, x.meta, x.reason])
      grid.push(
        `<line x1="${gx}" x2="${gx}" y1="${y}" y2="${y + rowHeight}"/>`,
      );
  });
  for (let r = 0; r <= rows.length; r++) {
    const y = top + headHeight + rowHeight * r;
    grid.push(`<line x1="${pad}" x2="${W - pad}" y1="${y}" y2="${y}"/>`);
  }
  grid.push(
    `<line x1="${pad}" x2="${W - pad}" y1="${top}" y2="${top}"/>`,
    `<line x1="${pad}" x2="${pad}" y1="${top}" y2="${tableBottom}"/>`,
    `<line x1="${W - pad}" x2="${W - pad}" y1="${top}" y2="${tableBottom}"/>`,
  );
  for (const gx of [x.title, x.meta, x.reason])
    grid.push(
      `<line x1="${gx}" x2="${gx}" y1="${top}" y2="${top + headHeight}"/>`,
    );
  out.push(
    `<g stroke="${boardPalette.line}" stroke-width="1">${grid.join("")}</g>`,
  );
  if (hidden > 0)
    out.push(
      text(
        pad,
        tableBottom + 38,
        20,
        700,
        boardPalette.ink,
        `ほか ${hidden}件（まとめの Markdown に全件あります）`,
        ' data-remaining-hidden=""',
      ),
    );
  out.push("</svg>");
  return { markup: out.join(""), width: W, height: H };
}

// 反省の画像（#160）。スライドの最後の 1 枚「反省」を打ち直さずに貼るため、まとめの反省と同じ内容を 16:9 の 1 枚に描く。
// 主役は人が書いた「良かったこと」「次に変えること」で、左右 2 枚のカードにする（未記入は Markdown と同じ「（記入）」）。
// 記録から並べた節（停滞 #151・デイリーの時間 #156・前回の「次に変えること」#115）は、あるものだけ下の帯に並べる。
// 入りきらない本文は最後の行を「…」で切り、どの欄を切ったかを画像の下に書く（切ったのか原文なのかを画像だけで分かるようにする）。
export const REFLECTION_IMAGE_WIDTH = 1600;
export const REFLECTION_IMAGE_HEIGHT = 900;
// 記録の節で入らなかった項目は、最後の行を「ほか N件」にする。
function listLines(items, max) {
  if (items.length <= max) return items;
  return [...items.slice(0, max - 1), `ほか ${items.length - max + 1}件`];
}

/**
 * @param {ReturnType<typeof reviewModel>} m
 * @param {{reflection?: {good?: string, change?: string}, carried?: {sprint: string, text: string}|null}} [notes]
 * @returns {{markup: string, width: number, height: number}}
 */
export function reflectionImageSvg(
  m,
  { reflection = {}, carried = null } = {},
) {
  const W = REFLECTION_IMAGE_WIDTH,
    H = REFLECTION_IMAGE_HEIGHT,
    pad = 32,
    gap = 16,
    top = 108,
    footer = 40,
    cardPad = 22,
    headSize = 22,
    bodySize = 20,
    lineHeight = 30,
    smallSize = 16,
    smallLine = 24;
  const sections = [];
  if (m.stalls)
    sections.push({
      key: "stalls",
      head: `${STALLS_LABEL}（${stallsCount(m.stalls)}）`,
      items: m.stalls.items.map(
        (i) => `${ref(i.number)} ${i.title} — ${stallWhen(i)}`,
      ),
    });
  if (m.dailies)
    sections.push({
      key: "dailies",
      head: `${DAILIES_LABEL}（${dailiesCount(m.dailies)}）`,
      items: m.dailies.items.map((i) => dailyWhen(m.dailies, i)),
    });
  if (carried?.text?.trim())
    sections.push({
      key: "carried",
      head: carriedLabel(carried),
      text: carried.text,
    });
  const band = sections.length ? 270 : 0,
    cardHeight = H - top - footer - (band ? band + gap : 0),
    cardWidth = (W - pad * 2 - gap) / 2,
    textWidth = cardWidth - cardPad * 2,
    maxLines = Math.max(
      1,
      Math.floor((cardHeight - cardPad * 2 - headSize - 16) / lineHeight),
    );
  const text = (tx, ty, size, weight, fill, value, extra = "") =>
    `<text x="${tx}" y="${ty}" font-size="${size}" font-weight="${weight}" fill="${fill}" font-family="sans-serif"${extra}>${xml(value)}</text>`;
  const out = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`,
    `<rect width="${W}" height="${H}" fill="${boardPalette.background}"/>`,
    text(
      pad,
      54,
      28,
      700,
      boardPalette.ink,
      `${m.sprint || "スプリント"} 反省${m.period ? `（${m.period}）` : ""}`,
    ),
  ];
  const cut = [];
  REFLECTION.forEach(([key, label], i) => {
    const value = String(reflection[key] ?? "").trim();
    const body = value
      ? goalLines(value, textWidth, bodySize, maxLines)
      : { lines: ["（記入）"], cut: false };
    if (body.cut) cut.push(label);
    const cx = pad + i * (cardWidth + gap);
    out.push(
      `<g data-reflection-card="${key}" data-reflection="${value ? "set" : "unset"}" data-cut="${body.cut}">`,
      `<rect x="${cx}" y="${top}" width="${cardWidth}" height="${cardHeight}" rx="8" fill="${boardPalette.lane}" stroke="${boardPalette.line}"/>`,
      text(
        cx + cardPad,
        top + cardPad + headSize,
        headSize,
        700,
        boardPalette.ink,
        label,
      ),
      ...body.lines.map((l, k) =>
        text(
          cx + cardPad,
          top + cardPad + headSize + 16 + lineHeight * (k + 1) - 8,
          bodySize,
          400,
          value ? boardPalette.ink : boardPalette.muted,
          l,
          ' data-reflection-line=""',
        ),
      ),
      "</g>",
    );
  });
  if (sections.length) {
    const by = top + cardHeight + gap,
      colWidth = (W - pad * 2 - gap * (sections.length - 1)) / sections.length,
      colText = colWidth - cardPad * 2,
      maxItems = Math.max(
        1,
        Math.floor((band - cardPad * 2 - 18 - 12) / smallLine),
      );
    sections.forEach((s, i) => {
      const cx = pad + i * (colWidth + gap);
      let lines;
      let muted = false;
      if (s.text !== undefined) {
        const body = goalLines(s.text, colText, smallSize, maxItems);
        if (body.cut) cut.push("前回の「次に変えること」");
        lines = body.lines;
      } else if (!s.items.length) {
        lines = ["なし"];
        muted = true;
      } else
        lines = listLines(s.items, maxItems).map(
          (l) => fit(l, colText, smallSize).line,
        );
      out.push(
        `<g data-reflection-record="${s.key}">`,
        `<rect x="${cx}" y="${by}" width="${colWidth}" height="${band}" rx="8" fill="${boardPalette.background}" stroke="${boardPalette.line}"/>`,
        text(
          cx + cardPad,
          by + cardPad + 18,
          18,
          700,
          boardPalette.ink,
          fit(s.head, colText, 18).line,
          ' data-reflection-record-head=""',
        ),
        ...lines.map((l, k) =>
          text(
            cx + cardPad,
            by + cardPad + 18 + 12 + smallLine * (k + 1) - 6,
            smallSize,
            400,
            muted ? boardPalette.muted : boardPalette.ink,
            l,
            ' data-reflection-record-line=""',
          ),
        ),
        "</g>",
      );
    });
  }
  if (cut.length)
    out.push(
      text(
        pad,
        H - 14,
        15,
        400,
        boardPalette.muted,
        `「…」で切った欄（${cut.join("・")}）は、まとめに全文があります`,
        ' data-reflection-cut=""',
      ),
    );
  out.push("</svg>");
  return { markup: out.join(""), width: W, height: H };
}

// 表紙の画像（#235）。スライドの 1 枚目「どの Sprint か・何を目指したか・どこまで届いたか」を手打ちせずに貼るため、
// Sprint 名と期間、Sprint の目標（#122 と同じ milestone の説明の原文）、SP・PBI の到達と残ったタスクの件数を 16:9 の 1 枚に描く。
// 目標は原文あり・未記入（m.sprintGoal === ""）・読めない（undefined、過去の Sprint など）を見分け、読めないときは欄ごと出さない
// （未記入と断定しない）。SP を確かめられない PBI がある間は合計を数字で出さず、未設定・確認できない件数を数字の下に添える。
export const COVER_IMAGE_WIDTH = 1600;
export const COVER_IMAGE_HEIGHT = 900;

/**
 * @param {ReturnType<typeof reviewModel>} m
 * @returns {{markup: string, width: number, height: number}}
 */
export function coverImageSvg(m) {
  const W = COVER_IMAGE_WIDTH,
    H = COVER_IMAGE_HEIGHT,
    pad = 64,
    gap = 24,
    cardPad = 28,
    goalTop = 230,
    tileHeight = 190,
    tileTop = H - pad - tileHeight,
    bodySize = 26,
    lineHeight = 40;
  const text = (tx, ty, size, weight, fill, value, extra = "") =>
    `<text x="${tx}" y="${ty}" font-size="${size}" font-weight="${weight}" fill="${fill}" font-family="sans-serif"${extra}>${xml(value)}</text>`;
  const out = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`,
    `<rect width="${W}" height="${H}" fill="${boardPalette.background}"/>`,
    text(
      pad,
      128,
      52,
      700,
      boardPalette.ink,
      fit(`${m.sprint || "スプリント"} スプリントレビュー`, W - pad * 2, 52)
        .line,
      ' data-cover-title=""',
    ),
  ];
  if (m.period)
    out.push(
      text(
        pad,
        178,
        26,
        400,
        boardPalette.muted,
        m.period,
        ' data-cover-period=""',
      ),
    );
  let cut = false;
  if (hasSprintGoal(m)) {
    const cardWidth = W - pad * 2,
      cardHeight = tileTop - gap - goalTop,
      textWidth = cardWidth - cardPad * 2,
      maxLines = Math.max(
        1,
        Math.floor((cardHeight - cardPad * 2 - 24 - 12) / lineHeight),
      );
    const body = m.sprintGoal
      ? goalLines(m.sprintGoal, textWidth, bodySize, maxLines)
      : { lines: [SPRINT_GOAL_UNSET], cut: false };
    cut = body.cut;
    out.push(
      `<g data-cover-goal="${m.sprintGoal ? "set" : "unset"}" data-cut="${body.cut}">`,
      `<rect x="${pad}" y="${goalTop}" width="${cardWidth}" height="${cardHeight}" rx="10" fill="${boardPalette.lane}" stroke="${boardPalette.line}"/>`,
      text(
        pad + cardPad,
        goalTop + cardPad + 24,
        24,
        700,
        boardPalette.ink,
        SPRINT_GOAL_LABEL,
      ),
      ...body.lines.map((l, k) =>
        text(
          pad + cardPad,
          goalTop + cardPad + 24 + 12 + lineHeight * (k + 1) - 8,
          bodySize,
          400,
          m.sprintGoal ? boardPalette.ink : boardPalette.muted,
          l,
          ' data-cover-goal-line=""',
        ),
      ),
      "</g>",
    );
  }
  const notes = spNotes(m);
  const tiles = [
    {
      key: "sp",
      label: "完了した PBI の SP / 計画",
      value: m.spKnown ? `${m.completedSp} / ${m.plannedSp} SP` : UNKNOWN_SP,
      note: notes,
    },
    {
      key: "pbis",
      label: "完了した PBI",
      value: `${m.donePbis} / ${m.pbis.length}件`,
      note: "",
    },
    {
      key: "remaining",
      label: "残ったタスク",
      value: `${m.remainingTasks}件`,
      note: "",
    },
  ];
  const tileWidth = (W - pad * 2 - gap * (tiles.length - 1)) / tiles.length;
  tiles.forEach((t, i) => {
    const tx = pad + i * (tileWidth + gap),
      inner = tileWidth - cardPad * 2;
    out.push(
      `<g data-cover-tile="${t.key}">`,
      `<rect x="${tx}" y="${tileTop}" width="${tileWidth}" height="${tileHeight}" rx="10" fill="${boardPalette.head}" stroke="${boardPalette.line}"/>`,
      text(
        tx + cardPad,
        tileTop + cardPad + 20,
        20,
        700,
        boardPalette.muted,
        fit(t.label, inner, 20).line,
      ),
      text(
        tx + cardPad,
        tileTop + cardPad + 20 + 72,
        m.spKnown || t.key !== "sp" ? 56 : 40,
        700,
        boardPalette.ink,
        fit(t.value, inner, 56).line,
        ' data-cover-value=""',
      ),
      ...(t.note
        ? [
            text(
              tx + cardPad,
              tileTop + tileHeight - cardPad + 4,
              18,
              400,
              boardPalette.muted,
              fit(t.note, inner, 18).line,
              ' data-cover-note=""',
            ),
          ]
        : []),
      "</g>",
    );
  });
  if (cut)
    out.push(
      text(
        pad,
        H - 20,
        15,
        400,
        boardPalette.muted,
        "「…」で切った Sprint の目標は、まとめに全文があります",
        ' data-cover-cut=""',
      ),
    );
  out.push("</svg>");
  return { markup: out.join(""), width: W, height: H };
}

// 次の Sprint の候補（#312）。スプリントレビューの最後に「次に何をやるか」（プロダクトバックログの上位）を
// ステークホルダーと確かめるため、今の Sprint に入っていない Open の PBI を共有手動順（ADR 023）の上から並べ、
// プランニングと同じ平均ベロシティ（#209）に収まる位置へ線を引く。線の数え方はボードとピッカーの線（#216・#219）と
// 同じ velocityCut。目安は平均だけにし、前回のベロシティへは落とさない（「平均の線」と読まれるため）。
// SP 未設定は「未設定」、確かめられない SP は「—」のまま出し、0 や推測で埋めない（そこから先の線は断定しない）。
export const NEXT_LABEL = "次の Sprint の候補";
export const NEXT_IMAGE_WIDTH = 1600;
export const NEXT_IMAGE_HEIGHT = 900;
// 1600×900 に本文 20px で収まる行数。超えたら先頭から入るだけ描き、画像の中に「ほか N件」を出す。
export const NEXT_IMAGE_ROWS = 12;

/**
 * 候補の並びと平均の線。Issue・Project は読むだけで、ここは渡された値を並べ替えずに数える。
 * - 候補: lanes（共有手動順）のうち PBI・Open・見送り/取消でない・まとめの PBI でない・レビュー中の Sprint の
 *   milestone でないもの。milestone が分からない（null）ときは、まとめの PBI だけを外す。
 * - 線: 平均が出せないとき（読み込み中・読めない・終わった Sprint が 1 つ以下・取得できない Sprint がある・
 *   SP 未設定の完了 PBI を含む）は target を null にし、reason にその旨を返す。
 * @param {ReturnType<typeof reviewModel>} m
 * @param {{lanes: any[], points: (lane: any) => number|null|undefined, milestone: number|null}} source
 * @param {{velocity?: {state: string, sprints?: any[]}}} notes
 */
export function nextCandidates(m, source, notes) {
  const inReview = new Set((m?.pbis || []).map((p) => p.id));
  const milestone = Number.isSafeInteger(source?.milestone)
    ? source.milestone
    : null;
  const items = (Array.isArray(source?.lanes) ? source.lanes : [])
    .filter(
      (l) =>
        l &&
        l.type === "PBI" &&
        l.state !== "CLOSED" &&
        !canceled(l) &&
        !inReview.has(l.id) &&
        !(milestone !== null && l.milestone?.number === milestone),
    )
    .map((l) => {
      const sp = source.points(l);
      return {
        id: l.id,
        number: l.number ?? null,
        title: String(l.title ?? ""),
        url: l.url || "",
        sp: finite(sp) ? sp : null,
        spUnknown: !finite(sp) && sp !== null,
      };
    });
  const { state, sprints = [] } = notes?.velocity || {};
  let target = null,
    reason = "";
  if (state === "loading")
    reason = "ベロシティを読み込み中です（線はまだ引きません）";
  else if (state !== "ok")
    reason = "ベロシティを読めないため、平均の線を引きません";
  else {
    const average = averageVelocity(sprints);
    if (!average)
      reason = "終わった Sprint が 2 つ未満のため、平均の線を引きません";
    else if (average.state !== "ok")
      reason = `直近 ${average.count} Sprint に取得できない Sprint があるため、平均の線を引きません`;
    else if (average.unpointed)
      reason = `直近 ${average.count} Sprint の平均 ${average.average} SP は SP 未設定の完了 PBI ${average.unpointed}件を含むため、線を引きません`;
    else target = { value: average.average, count: average.count };
  }
  let cut = null;
  if (target && items.length) {
    const points = new Map();
    for (const p of items) if (!p.spUnknown) points.set(p.id, p.sp);
    cut = velocityCut(
      items.map((p) => ({ id: p.id })),
      points,
      target.value,
    );
  }
  return { items, target, reason, cut };
}

/**
 * 線の位置（何件目の下か、-1 は先頭の上）。線を引かないときは null。
 * @param {ReturnType<typeof nextCandidates>} next
 */
export function nextCutIndex(next) {
  const cut = next?.cut;
  return cut && cut.state === "ok" ? cut.count - 1 : null;
}

/** 線の 1 行（画面と画像で同じ文）。 @param {ReturnType<typeof nextCandidates>} next */
export function nextCutText(next) {
  if (!next.items.length)
    return "今の Sprint に入っていない Open の PBI はありません";
  if (!next.target) return next.reason;
  const goal = `直近 ${next.target.count} Sprint の平均 ${next.target.value} SP`;
  const cut = next.cut;
  const at = (id) => ref(next.items.find((p) => p.id === id)?.number ?? null);
  if (cut.state === "short")
    return `候補すべて（${next.items.length}件・計 ${cut.total} SP）でも${goal} に届きません`;
  if (cut.state === "ok")
    return cut.count
      ? `${goal} に収まるのは上から ${cut.count}件（${at(next.items[cut.count - 1].id)} まで）・線より上の計 ${cut.total} SP`
      : `最初の ${at(cut.over)} だけで${goal} を超えます（線より上の計 0 SP）`;
  return `${at(cut.at)} の SP が${cut.state === "unset" ? "未設定の" : "確かめられない"}ため、${goal} に収まる位置を出せません${cut.count ? `（上から ${cut.count}件で計 ${cut.total} SP）` : ""}`;
}

/**
 * 画面の「次の Sprint の候補」の節を描く（候補が届いたとき・ベロシティが届いたときに呼ぶ）。
 * @param {HTMLElement} root renderReview と同じ root
 * @param {ReturnType<typeof nextCandidates> | {loading: true} | {skip: string}} next
 */
export function renderNext(root, next) {
  const box = root.querySelector("#review-next");
  if (!box) return;
  if ("loading" in next || "skip" in next) {
    box.replaceChildren(
      el(
        "p",
        { class: "review-unset" },
        "skip" in next ? next.skip : "読み込み中…",
      ),
    );
    return;
  }
  const index = nextCutIndex(next);
  const list = next.items.length
    ? el(
        "ol",
        { class: "review-next-list" },
        ...next.items.map((p, i) =>
          el(
            "li",
            {
              "data-review-next": p.id,
              class: i === index ? "review-cut" : "",
            },
            link(p.url, `${ref(p.number)} ${p.title}`),
            el(
              "span",
              {
                class: `review-next-sp${p.sp === null ? " review-unset" : ""}`,
              },
              p.spUnknown
                ? "SP —"
                : `${spText(p)}${p.sp === null ? "" : " SP"}`,
            ),
          ),
        ),
      )
    : null;
  box.classList.toggle("review-next-top-cut", index === -1);
  box.replaceChildren(
    ...(list ? [list] : []),
    el(
      "p",
      {
        id: "review-next-text",
        class:
          next.target && next.items.length ? "review-cut-text" : "review-unset",
      },
      nextCutText(next),
    ),
  );
}

/**
 * 次の Sprint の候補の画像（白地・16:9）。
 * @param {ReturnType<typeof reviewModel>} m
 * @param {ReturnType<typeof nextCandidates>} next
 * @returns {{markup: string, width: number, height: number}}
 */
export function nextImageSvg(m, next) {
  const W = NEXT_IMAGE_WIDTH,
    H = NEXT_IMAGE_HEIGHT,
    pad = 32,
    top = 108,
    headHeight = 44,
    rowHeight = 48,
    numberWidth = 120,
    spWidth = 160,
    titleWidth = W - pad * 2 - numberWidth - spWidth;
  const x = {
    number: pad,
    title: pad + numberWidth,
    sp: pad + numberWidth + titleWidth,
  };
  const text = (tx, ty, size, weight, fill, value, extra = "") =>
    `<text x="${tx}" y="${ty}" font-size="${size}" font-weight="${weight}" fill="${fill}" font-family="sans-serif"${extra}>${xml(value)}</text>`;
  const middle = ' text-anchor="middle"';
  const shown = next.items.slice(0, NEXT_IMAGE_ROWS),
    hidden = next.items.length - shown.length;
  const out = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`,
    `<rect width="${W}" height="${H}" fill="${boardPalette.background}"/>`,
    text(pad, 54, 28, 700, boardPalette.ink, NEXT_LABEL),
    text(
      pad,
      86,
      16,
      400,
      boardPalette.muted,
      fit(
        `共有手動順の上から・${m.sprint ? `${m.sprint}に` : "今の Sprint に"}入っていない Open の PBI ${next.items.length}件`,
        W - pad * 2,
        16,
      ).line,
    ),
  ];
  if (!next.items.length) {
    out.push(
      text(
        W / 2,
        H / 2 + 20,
        48,
        700,
        boardPalette.muted,
        "なし",
        ' text-anchor="middle" data-next-none=""',
      ),
      "</svg>",
    );
    return { markup: out.join(""), width: W, height: H };
  }
  const tableBottom = top + headHeight + rowHeight * shown.length;
  out.push(
    `<rect x="${pad}" y="${top}" width="${W - pad * 2}" height="${headHeight}" fill="${boardPalette.head}"/>`,
    text(x.number + 14, top + 29, 17, 700, boardPalette.ink, "#"),
    text(x.title + 14, top + 29, 17, 700, boardPalette.ink, "PBI"),
    text(x.sp + spWidth / 2, top + 29, 17, 700, boardPalette.ink, "SP", middle),
  );
  shown.forEach((p, r) => {
    const y = top + headHeight + rowHeight * r,
      base = y + 32;
    out.push(
      `<g data-next-row="${r}" data-number="${p.number ?? ""}" data-sp="${xml(spText(p))}">`,
      `<rect x="${pad}" y="${y}" width="${W - pad * 2}" height="${rowHeight}" fill="${r % 2 ? boardPalette.lane : boardPalette.background}"/>`,
      text(x.number + 14, base, 20, 700, boardPalette.ink, ref(p.number)),
      text(
        x.title + 14,
        base,
        20,
        500,
        boardPalette.ink,
        fit(p.title, titleWidth - 28, 20).line,
      ),
      text(
        x.sp + spWidth / 2,
        base,
        20,
        700,
        p.sp === null ? boardPalette.muted : boardPalette.ink,
        spText(p),
        middle,
      ),
      "</g>",
    );
  });
  const grid = [];
  for (let r = 0; r <= shown.length; r++) {
    const y = top + headHeight + rowHeight * r;
    grid.push(`<line x1="${pad}" x2="${W - pad}" y1="${y}" y2="${y}"/>`);
  }
  grid.push(`<line x1="${pad}" x2="${W - pad}" y1="${top}" y2="${top}"/>`);
  for (const gx of [x.number, x.title, x.sp, W - pad])
    grid.push(`<line x1="${gx}" x2="${gx}" y1="${top}" y2="${tableBottom}"/>`);
  out.push(
    `<g stroke="${boardPalette.line}" stroke-width="1">${grid.join("")}</g>`,
  );
  // 線は収まる最後の行の下辺（最初の 1 件で超えるときは表の上辺）に、PBI 一覧の画像と同じ accent の点線で引く。
  // 線の位置が「ほか N件」に隠れた行の下なら、画像には引かずに文で位置を言う。
  const index = nextCutIndex(next);
  let line = nextCutText(next);
  if (index !== null && index < shown.length) {
    const y = top + headHeight + rowHeight * (index + 1);
    out.push(
      `<line x1="${pad}" x2="${W - pad}" y1="${y}" y2="${y}" stroke="${cutColor}" stroke-width="3" stroke-dasharray="10 6" data-next-cut="${index}"/>`,
    );
  } else if (index !== null) line += "（線は画像に入らない行の下）";
  let y = tableBottom + 40;
  if (hidden > 0) {
    out.push(
      text(
        pad,
        y,
        20,
        700,
        boardPalette.ink,
        `ほか ${hidden}件（共有手動順でこの下に続きます）`,
        ' data-next-hidden=""',
      ),
    );
    y += 36;
  }
  out.push(
    text(
      pad,
      y,
      18,
      700,
      next.target ? cutColor : boardPalette.muted,
      fit(line, W - pad * 2, 18).line,
      ' data-next-text=""',
    ),
    "</svg>",
  );
  return { markup: out.join(""), width: W, height: H };
}
