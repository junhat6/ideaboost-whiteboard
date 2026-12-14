/**
 * Laminar の学校のスクラムの口（/bot/scrum、Laminar の docs/SCHOOL-SCRUM.md）へ、Projektor の issue に器の無いもの
 * （ジャンル・並び・履歴・予定）を写す部品。scrum-sync-laminar.mjs が使う。今のボードは読むだけ。
 *
 * - ジャンルと並び: Laminar の get_scrum（GET /bot/scrum）は school_items の genre・rank から読むので、pbi の genre と
 *   order の op で書く。違う所だけ送り、読み直して照らす。Laminar の Backlog の画面で並べた後は並びが Laminar の物に
 *   なる（get_scrum の order が "laminar"）ので、並びは送らず照らさない（Laminar の docs/SCHOOL-SCRUM.md「PBI の並び」）。
 * - 履歴（events）と予定（plan）: Laminar の器と op の形は別の worker が作っている途中。形が決まったら EXTRAS の
 *   中だけを差し替える（ほかは形に依らない）。器が無い間は送らず、JSON に残す。
 */
import { createHash } from "node:crypto";

const GENRES = ["ハッカソン", "アプリ", "発信", "その他"];
/** 書き出しの Story のジャンル（ラベルのうちジャンルの語）。 */
const genreOf = (issue) => issue.labels.find((l) => GENRES.includes(l)) ?? null;

/** 書くたびに新しい requestId（Laminar は 12〜80 文字の [A-Za-z0-9_.:-]）。 */
export function requestId(kind, ops) {
  const h = createHash("sha256")
    .update(JSON.stringify(ops))
    .digest("hex")
    .slice(0, 12);
  return `sync-${kind}-${Date.now()}-${h}`;
}

/** Laminar の記録を読む（本文なし）。 */
export async function readLaminarScrum(api) {
  const r = await api.get("/bot/scrum?body=0");
  if (!Array.isArray(r?.pbis))
    throw new Error("Laminar の /bot/scrum の形が違います");
  return r;
}

/**
 * 今のボード（書き出し）と Laminar の get_scrum のジャンル・並びを比べ、送る op を作る。
 * 並びは今のボードの全体で 1 本の順（extras.order）を、Laminar の order の op 1 つで 1..n の rank にする。
 * order の op は Sprint を 1 つ名指す決まりなので、Laminar にある最後の Sprint を使う（PBI の Sprint は確かめない口）。
 * Laminar が並びを持つ（lam.order === "laminar"）ときは並びの op を作らない（送っても Laminar は何も変えない）。
 */
export function genreOrderPlan(doc, lam) {
  const boardRefs = doc.extras.order.map((o) => o.ref);
  const boardGenre = new Map(
    doc.issues
      .filter((i) => i.type === "story")
      .map((i) => [i.externalRef, genreOf(i)]),
  );
  const lamByRef = new Map(
    lam.pbis.filter((p) => p.ref).map((p) => [p.ref, p]),
  );
  const ops = [];
  for (const [ref, genre] of boardGenre) {
    const p = lamByRef.get(ref);
    if (p && (p.genre ?? null) !== genre) ops.push({ op: "pbi", ref, genre });
  }
  const orderByLaminar = lam.order === "laminar";
  if (orderByLaminar)
    return { ops, orderSame: true, orderByLaminar, present: 0 };
  // Laminar の pbis は rank の順（同じなら番号の順）。今のボードにある ref だけの並びで比べる。
  const lamOrder = lam.pbis.map((p) => p.ref).filter((r) => boardGenre.has(r));
  const present = boardRefs.filter((r) => lamByRef.has(r));
  const orderSame =
    present.length === lamOrder.length &&
    present.every((r, i) => r === lamOrder[i]);
  if (!orderSame && present.length) {
    if (present.length > 200)
      throw new Error("並べる PBI が 200 件を超えました（order の op の上限）");
    const sprint = Math.max(...lam.sprints.map((s) => s.number));
    ops.push({ op: "order", sprint, pbis: present });
  }
  return { ops, orderSame, orderByLaminar, present: present.length };
}

/** ジャンルごとの PBI の件数と並びの一致（数字だけ）。 */
export function genreOrderCheck(doc, lam) {
  const refs = new Set(
    doc.issues.filter((i) => i.type === "story").map((i) => i.externalRef),
  );
  const count = (pairs) => {
    const c = Object.fromEntries([...GENRES, "なし"].map((g) => [g, 0]));
    for (const g of pairs) c[g ?? "なし"] = (c[g ?? "なし"] ?? 0) + 1;
    return c;
  };
  const board = count(
    doc.issues.filter((i) => i.type === "story").map(genreOf),
  );
  const laminar = count(
    lam.pbis.filter((p) => refs.has(p.ref)).map((p) => p.genre ?? null),
  );
  const plan = genreOrderPlan(doc, lam);
  const genreDiff = plan.ops.filter((o) => o.op === "pbi").length;
  return {
    genres: Object.keys(board).map((g) => ({
      genre: g,
      board: board[g],
      laminar: laminar[g],
    })),
    genreDiff,
    orderSame: plan.orderSame,
    orderByLaminar: plan.orderByLaminar,
    ok: genreDiff === 0 && plan.orderSame,
  };
}

export function formatGenreOrder(c) {
  return [
    "| ジャンル | 今のボード | Laminar | 一致 |",
    "|---|---|---|---|",
    ...c.genres.map(
      (g) =>
        `| ${g.genre} | ${g.board} | ${g.laminar} | ${g.board === g.laminar ? "○" : "×"} |`,
    ),
    `| 項目ごとのジャンルの違い | 0 | ${c.genreDiff} | ${c.genreDiff ? "×" : "○"} |`,
    c.orderByLaminar
      ? "| PBI の並び | — | Laminar で並べる | — |"
      : `| PBI の並び | — | — | ${c.orderSame ? "○" : "×"} |`,
  ].join("\n");
}

/**
 * 履歴と予定。Laminar の器と op の形が決まったら、ここだけを差し替える。
 * - supports: Laminar の読み取り（GET /bot/scrum）と、履歴の読み口を見て、器があるかを返す。
 * - planOps / eventOps: 今のボードの形（docs/SCRUM-BOT.md の plan・history）を Laminar の op にする。
 * - flowPath: Laminar の日ごとの残りの読み口。
 * 今の中身は今のボードの /bot/scrum と同じ形を仮に置いている（Laminar の /bot/scrum は今のボードと同じ ops を受ける作り）。
 */
export const EXTRAS = {
  supports: async (api, lam) => {
    const plan = Array.isArray(lam.plan);
    let events = false;
    try {
      const r = await api.get("/bot/scrum/history?since=0&limit=1");
      events = Array.isArray(r?.events);
    } catch {
      events = false; // 口が無い（画面の HTML や 404）。
    }
    return { plan, events };
  },
  planOps: (plan) =>
    plan.map((p) =>
      p.kind === "milestone"
        ? {
            op: "plan",
            ref: p.ref,
            lane: p.lane,
            title: p.title,
            date: p.start,
          }
        : {
            op: "plan",
            ref: p.ref,
            lane: p.lane,
            title: p.title,
            start: p.start,
            end: p.end,
          },
    ),
  /**
   * 今のボードの履歴 1 行を Laminar の op event に（junhat6/laminar#13 の形。at はミリ秒、同じ seq は 1 回だけ残る）。
   * item と、親を指す値（create の new.pbi・field pbi の new）は今のボードの記録の id なので、照合キー（ref）に直す。
   * 数のまま送ると Laminar は今の親を使う。Laminar に無い ref と、バーンダウンに使わない field は Laminar が読み飛ばす。
   */
  eventOps: (events, itemIds) => {
    const refOf = (id) =>
      id === null || id === undefined ? null : (itemIds[String(id)] ?? null);
    return events.map((e) => {
      let value = e.new;
      if (
        e.field === "create" &&
        value &&
        typeof value === "object" &&
        "pbi" in value
      )
        value = { ...value, pbi: refOf(value.pbi) };
      if (e.field === "pbi") value = refOf(value);
      return {
        op: "event",
        seq: e.seq,
        at: e.at,
        actor: e.actor,
        ref: refOf(e.item),
        sprint: e.sprint,
        field: e.field,
        old: e.old,
        new: value,
      };
    });
  },
  flowPath: (sprint) => `/bot/scrum/flow?sprint=${sprint}`,
};

/** 器のあるものだけ op にして 200 件ずつ送る。返り値は送った件数。 */
export async function pushExtras(
  api,
  doc,
  lam,
  { dryRun = false, log = console.log, adapter = EXTRAS } = {},
) {
  const can = await adapter.supports(api, lam);
  const sent = { plan: 0, events: 0 };
  const batches = [];
  if (can.plan) batches.push(["plan", adapter.planOps(doc.extras.plan)]);
  else
    log(
      `予定: Laminar に器が無いので送らない（${doc.extras.plan.length} 件は JSON のまま）`,
    );
  if (can.events)
    batches.push([
      "events",
      adapter.eventOps(doc.extras.events, doc.extras.itemIds),
    ]);
  else
    log(
      `履歴: Laminar に器が無いので送らない（${doc.extras.events.length} 件は JSON のまま）`,
    );
  for (const [kind, ops] of batches) {
    log(
      `${kind === "plan" ? "予定" : "履歴"}: ${ops.length} 件${dryRun ? "（--dry-run: 送らない）" : "を送る"}`,
    );
    if (dryRun) continue;
    for (let i = 0; i < ops.length; i += 200) {
      const chunk = ops.slice(i, i + 200);
      await api.post("/bot/scrum", {
        requestId: requestId(kind, chunk),
        ops: chunk,
      });
    }
    sent[kind] = ops.length;
  }
  return { can, sent };
}

/** JST の日付。 */
const day = (ms) => new Date(ms + 9 * 3600_000).toISOString().slice(0, 10);
const round = (n) => Math.round(n * 100) / 100;

/**
 * 今のボードの履歴を時刻まで再生する（worker/scrum-store.ts の replay と同じ決め方）。
 * 返り値は記録の id → その時点の項目。
 */
export function replayBoard(events, at) {
  const FIELDS = [
    "pbi",
    "sprint",
    "estimate",
    "points",
    "status",
    "state",
    "reason",
    "title",
  ];
  const items = new Map();
  for (const e of events) {
    if (e.at > at) break;
    if (e.item === null) continue;
    if (e.field === "create") {
      items.set(e.item, { ...e.new });
      continue;
    }
    const i = items.get(e.item);
    if (i && FIELDS.includes(e.field)) i[e.field] = e.new;
  }
  return items;
}

/**
 * 今のボードの日ごとの数字を、履歴の再生から数える。残り・全体・見積なし（worker/scrum-store.ts の sprintFlow）と、
 * 見送りの h・見積なしの未完了（worker/burndown.ts の deferredHours・openUnestimated）。
 * 今のボードの /bot/scrum/flow は前の 3 つしか返さないので、後の 2 つをここで数え、前の 3 つで再生が正しいか確かめる。
 */
export function boardFlow(events, sprint, checkpoints) {
  const dropped = (i) =>
    i.status === "見送り" ||
    (i.state === "closed" && i.reason === "not_planned");
  const complete = (i) =>
    !dropped(i) &&
    (i.status === "完了" || (i.state === "closed" && i.reason === "completed"));
  return checkpoints.map((at) => {
    const items = replayBoard(events, at);
    let total = 0,
      remaining = 0,
      unestimated = 0,
      deferred = 0,
      openUnestimated = 0;
    for (const i of items.values()) {
      if (i.kind !== "task") continue;
      const s = i.sprint ?? items.get(i.pbi ?? -1)?.sprint ?? null;
      if (s !== sprint) continue;
      if (i.estimate === null && (dropped(i) || !complete(i)))
        openUnestimated++;
      if (dropped(i)) {
        if (i.estimate !== null && i.estimate > 0) deferred += i.estimate;
        continue;
      }
      if (i.estimate === null) unestimated++;
      total += i.estimate ?? 0;
      if (!complete(i)) remaining += i.estimate ?? 0;
    }
    return {
      at,
      totalHours: round(total),
      remainingHours: round(remaining),
      unestimated,
      deferredHours: round(deferred),
      openUnestimated,
    };
  });
}

export const FLOW_FIELDS = [
  "remainingHours",
  "deferredHours",
  "openUnestimated",
];

/**
 * 日ごとの数字を比べる。どちらも「日の終わりの点」と最後の「今」の点を持つ形（/bot/scrum/flow の points）。
 * 今の点は読む時刻がずれるので比べず、日の終わりの点だけを JST の日付で照らす。Laminar の null の点は「無い」。
 */
/**
 * 今の Sprint の日ごとの数字を照らす。Laminar の /flow が corrected（Laminar で PR の跡などから履歴を直した Sprint。
 * Laminar の docs の school_events の source fix・replaced）なら、今のボードの履歴は書いた時刻のままで合わないので照らさない。
 */
export function laminarFlowCheck(truth, laminar) {
  if (laminar?.corrected)
    return { rows: [], fields: FLOW_FIELDS, ok: true, corrected: true };
  return compareFlow(truth, laminar?.points ?? []);
}

export function compareFlow(boardPoints, laminarPoints, fields = FLOW_FIELDS) {
  const byDay = (pts) => {
    const m = new Map();
    for (const p of pts.slice(0, -1)) if (p) m.set(day(p.at - 1), p);
    return m;
  };
  const a = byDay(boardPoints),
    b = byDay(laminarPoints);
  // 今のボードの日だけを照らす。Laminar の Sprint は学校日程に合わせて前に延びることがあり（sprintDayPlan）、
  // Laminar にだけある日は違いに数えない。今のボードにあって Laminar に無い日は違い。
  const days = [...a.keys()].sort();
  const rows = days.map((d) => {
    const x = a.get(d) ?? null,
      y = b.get(d) ?? null;
    const values = Object.fromEntries(
      fields.map((f) => [
        f,
        { board: x?.[f] ?? null, laminar: y?.[f] ?? null },
      ]),
    );
    return {
      day: d,
      values,
      ok: fields.every(
        (f) =>
          values[f].board !== null && values[f].board === values[f].laminar,
      ),
    };
  });
  return { rows, fields, ok: rows.length > 0 && rows.every((r) => r.ok) };
}

const LABEL = {
  remainingHours: "残り h",
  deferredHours: "見送り h",
  openUnestimated: "見積なし（未完了）件",
  totalHours: "全体 h",
};
export function formatFlow({ rows, fields }) {
  const cell = (v) =>
    v.board === v.laminar
      ? String(v.board ?? "—")
      : `${v.board ?? "—"} → ${v.laminar ?? "—"}`;
  return [
    `| 日（JST） | ${fields.map((f) => LABEL[f] ?? f).join(" | ")} | 一致 |`,
    `|---|${fields.map(() => "---").join("|")}|---|`,
    ...rows.map(
      (r) =>
        `| ${r.day} | ${fields.map((f) => cell(r.values[f])).join(" | ")} | ${r.ok ? "○" : "×"} |`,
    ),
  ].join("\n");
}

/*
 * スプリント最初の重み（baseline）と、PBI ごとの重み（貢献の割合）。
 *
 * - 今のボードの baseline は「その時の PBI の SP と Task の見積」を写したもの（ADR 032）。人ごとの割合の器は今のボードに無い。
 * - Laminar の baseline {sprint} は、送った時点の Laminar の値を写し、置き換えない。開始日の次の日以降は、送らなくても
 *   最初の /bot/scrum の書き込みの前に自動で写る。だから同期は、項目を今のボードに合わせた後の最初の /bot/scrum の
 *   書き込みに baseline を入れる（importDoc の ops）。その日のうちに同期が流れれば、今のボードと同じ日の値が写る。
 */

/** 今のボードに baseline があり、Laminar にまだ無い Sprint の baseline op。 */
export function baselineOps(doc, lamBaselines) {
  return doc.extras.baselines
    .filter((b) => b && lamBaselines[b.sprint] == null)
    .map((b) => ({ op: "baseline", sprint: b.sprint }));
}

/** Laminar の baseline を Sprint ごとに読む（無ければ null）。 */
export async function readLaminarBaselines(api, sprints) {
  const out = {};
  for (const n of [...new Set(sprints)].sort((a, b) => a - b))
    out[n] = await api.get(`/bot/scrum/baseline?sprint=${n}`);
  return out;
}

const sum = (xs) => round(xs.reduce((a, b) => a + (b ?? 0), 0));
/** baseline 1 つの数字（PBI の件数・SP、Task の件数・h、重みのある PBI）。 */
function baselineSummary(pbis, tasks) {
  return {
    pbis: pbis.length,
    points: sum(pbis.map((p) => p.points)),
    tasks: tasks.length,
    hours: sum(tasks.map((t) => t.estimate)),
    weighted: pbis.filter((p) => p.weights?.length).length,
  };
}

/**
 * 今のボードと Laminar の baseline を Sprint ごとに照らす。今のボードの項目は extras.itemIds で ref に直し、
 * ref ごとの SP・見積まで比べる。今のボードに無く Laminar だけにある（自動で写った）ものは数えるだけで、失敗にしない。
 */
export function baselineCheck(doc, lamBaselines) {
  const keyOf = (id, ref) => doc.extras.itemIds[String(id)] ?? ref;
  const board = new Map(doc.extras.baselines.map((b) => [b.sprint, b]));
  const sprints = [
    ...new Set([
      ...board.keys(),
      ...Object.keys(lamBaselines)
        .filter((n) => lamBaselines[n])
        .map(Number),
    ]),
  ].sort((a, b) => a - b);
  const rows = sprints.map((n) => {
    const b = board.get(n);
    const l = lamBaselines[n] ?? null;
    const row = {
      sprint: n,
      board: b ? baselineSummary(b.pbis, b.tasks) : null,
      laminar: l ? baselineSummary(l.pbis ?? [], l.tasks ?? []) : null,
      boardDay: b ? day(b.at) : null,
      laminarDay: l ? day(l.at < 1e12 ? l.at * 1000 : l.at) : null,
      diff: 0,
    };
    if (!b) return { ...row, ok: true, laminarOnly: true };
    if (!l) return { ...row, ok: false };
    const want = new Map([
      ...b.pbis.map((p) => [`p:${keyOf(p.id, p.ref)}`, p.points ?? null]),
      ...b.tasks.map((t) => [`t:${keyOf(t.id, t.ref)}`, t.estimate ?? null]),
    ]);
    const got = new Map([
      ...(l.pbis ?? []).map((p) => [`p:${p.ref}`, p.points ?? null]),
      ...(l.tasks ?? []).map((t) => [`t:${t.ref}`, t.estimate ?? null]),
    ]);
    for (const k of new Set([...want.keys(), ...got.keys()]))
      if (!want.has(k) || !got.has(k) || want.get(k) !== got.get(k)) row.diff++;
    return { ...row, ok: row.diff === 0 };
  });
  return { rows, ok: rows.every((r) => r.ok) };
}

/** Laminar の PBI の重み: 付いている件数と、合計が 100（±0.01）でない件数。今のボードには重みの器が無い。 */
export function weightsCheck(lam) {
  const weighted = lam.pbis.filter((p) => p.weights?.length);
  const off = weighted.filter(
    (p) => Math.abs(p.weights.reduce((a, w) => a + w.share, 0) - 100) > 0.01,
  );
  return {
    pbis: lam.pbis.length,
    weighted: weighted.length,
    notHundred: off.length,
    ok: off.length === 0,
  };
}

export function formatBaselines({ rows }, w) {
  const s = (x) => (x ? `${x.pbis}/${x.points}/${x.tasks}/${x.hours}` : "—");
  return [
    "| Sprint | 今のボード（PBI/SP/Task/h） | Laminar（PBI/SP/Task/h） | 写した日（ボード → Laminar） | 値の違う項目 | 一致 |",
    "|---|---|---|---|---|---|",
    ...rows.map(
      (r) =>
        `| ${r.sprint} | ${s(r.board)} | ${s(r.laminar)} | ${r.boardDay ?? "—"} → ${r.laminarDay ?? "—"} | ${r.board && r.laminar ? r.diff : "—"} | ${r.laminarOnly ? "Laminar だけ（自動）" : r.ok ? "○" : "×"} |`,
    ),
    ...(rows.length ? [] : ["| （まだ無い） | — | — | — | — | ○ |"]),
    "",
    "| 重み（PBI ごとの割合） | 今のボード | Laminar |",
    "|---|---|---|",
    `| 重みのある PBI | 器なし | ${w.weighted} / ${w.pbis} |`,
    `| 合計が 100 でない PBI | 器なし | ${w.notHundred} |`,
  ].join("\n");
}

/*
 * レビュー用まとめの反省・残った理由（今のボードの review-notes → Laminar の school_review_notes、junhat6/laminar#30）。
 *
 * - 今のボード: GET /bot/scrum/review-notes?sprint=N → {notes: {[field]: {text, revision}}}。field は good・change・
 *   reason:<画面の Task の id>。記録が正本の Sprint では Task の id は `scrum-<記録の id>` なので、extras.itemIds で ref に直す。
 *   GitHub が正本だった頃の理由（GitHub の項目の id）は ref に直せないので、写さずに数える。
 * - Laminar: GET /api/school/review/notes?sprint=N、POST /api/school/review/notes {ops:[{op:"note", sprint, field, text}]}。
 *   revision を付けないと上書き。今のボードにある欄で、文が違うものだけを送る。Laminar にだけある欄（人が書いたもの）は
 *   送らない（消さない・上書きしない）。空の文は送らない（空は Laminar で欄を消す意味になるため）。
 */
export const REVIEW_PATHS = {
  board: (n) => `/review-notes?sprint=${n}`,
  laminar: (n) => `/api/school/review/notes?sprint=${n}`,
  write: "/api/school/review/notes",
};
const REVIEW_KINDS = ["good", "change", "reason"];
const kindOf = (field) => (field.startsWith("reason:") ? "reason" : field);

/** 今のボードの 1 Sprint の欄を Laminar の欄の名前に直す。直せない理由は unmapped に数える。 */
export function mapReviewFields(notes, itemIds, laminarTaskRefs) {
  const out = {};
  let unmapped = 0;
  for (const [field, note] of Object.entries(notes ?? {})) {
    const text = note?.text ?? "";
    if (!text) continue;
    if (field === "good" || field === "change") out[field] = text;
    else if (field.startsWith("reason:")) {
      const m = field.slice(7).match(/^scrum-(\d+)$/);
      const ref = m ? itemIds[m[1]] : undefined;
      if (ref && laminarTaskRefs.has(ref)) out[`reason:${ref}`] = text;
      else unmapped++;
    }
  }
  return { fields: out, unmapped };
}

/** 送る op（今のボードにあって Laminar と文が違う欄だけ）。 */
export function reviewNoteOps(sprint, mapped, laminarNotes) {
  return Object.entries(mapped)
    .filter(([field, text]) => (laminarNotes?.[field]?.text ?? "") !== text)
    .map(([field, text]) => ({ op: "note", sprint, field, text }));
}

/** 欄の種類ごとの件数（中身は数えない）。 */
const countKinds = (fields) => {
  const c = Object.fromEntries(REVIEW_KINDS.map((k) => [k, 0]));
  for (const f of Object.keys(fields)) c[kindOf(f)]++;
  return c;
};

/** Sprint ごとに、今のボード（写せる欄）と Laminar の欄の件数・違う欄の数・直せない理由・Laminar だけの欄を照らす。 */
export function reviewCheck(sprint, mapped, unmapped, laminarNotes) {
  const lam = Object.fromEntries(
    Object.entries(laminarNotes ?? {}).filter(([, n]) => n?.text),
  );
  const diff = Object.entries(mapped).filter(
    ([f, t]) => lam[f]?.text !== t,
  ).length;
  const laminarOnly = Object.keys(lam).filter((f) => !(f in mapped)).length;
  return {
    sprint,
    board: countKinds(mapped),
    laminar: countKinds(lam),
    unmapped,
    laminarOnly,
    diff,
    ok: diff === 0,
  };
}

export function formatReview(rows) {
  const k = (c) => REVIEW_KINDS.map((x) => c[x]).join("/");
  return [
    "| Sprint | 今のボード（good/change/理由） | Laminar（good/change/理由） | 直せない理由 | Laminar だけ（残す） | 違う欄 | 一致 |",
    "|---|---|---|---|---|---|---|",
    ...rows.map(
      (r) =>
        `| ${r.sprint} | ${k(r.board)} | ${k(r.laminar)} | ${r.unmapped} | ${r.laminarOnly} | ${r.diff} | ${r.hidden ? "今のボードで読めない" : r.ok ? "○" : "×"} |`,
    ),
  ].join("\n");
}

/**
 * 今のボードの反省を Laminar へ写して照らす。boardGet(path) は今のボードの /bot/scrum の下を読む関数。
 * 今のボードに読み口が無ければ（404 not_found・503）写さずに知らせる。dryRun なら送らない。
 */
export async function pushReviewNotes(
  api,
  boardGet,
  doc,
  lam,
  sprints,
  { dryRun = false, log = console.log } = {},
) {
  const taskRefs = new Set(lam.tasks.map((t) => t.ref).filter(Boolean));
  const plans = [];
  for (const n of sprints) {
    const b = await boardGet(REVIEW_PATHS.board(n));
    if (b === null) {
      log(`反省: 今のボードに読み口が無いので写さない（Sprint ${n}）`);
      return { rows: [], available: false, sent: 0 };
    }
    const { fields, unmapped } = mapReviewFields(
      b.notes ?? {},
      doc.extras.itemIds,
      taskRefs,
    );
    const l = await api.get(REVIEW_PATHS.laminar(n));
    plans.push({
      n,
      fields,
      unmapped,
      hidden: Boolean(b.hidden),
      ops: reviewNoteOps(n, fields, l.notes),
    });
  }
  const ops = plans.flatMap((p) => p.ops);
  if (dryRun) {
    log(`反省: 送る欄 ${ops.length} 件（--dry-run: 送らない）`);
    return { rows: [], available: true, sent: 0 };
  }
  for (let i = 0; i < ops.length; i += 200)
    await api.post(REVIEW_PATHS.write, { ops: ops.slice(i, i + 200) });
  const rows = [];
  for (const p of plans) {
    const l = await api.get(REVIEW_PATHS.laminar(p.n));
    rows.push({
      ...reviewCheck(p.n, p.fields, p.unmapped, l.notes),
      hidden: p.hidden,
    });
  }
  return { rows, available: true, sent: ops.length };
}

/**
 * Sprint の日を学校日程に合わせる（2026-12-14）。今のボードの Sprint の開始日・レビュー日は GitHub の milestone の
 * 自動割当の期間で、登校日（画面の「学校日程」）とは別の物。Laminar は開始日を 0 日目（基準）に置き、その後の
 * 登校日からレビュー日までを Sprint の日にするので、学校日程があれば 開始日 = 最初の登校日の前の日、
 * レビュー日 = 最後の登校日 にする。終わった Sprint（今のボードのレビュー日が今日より前）は触らない。
 * 今のボードの記録（自動割当が使う期間）は書き換えない。
 */
export const addDay = (d, n) =>
  new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400_000)
    .toISOString()
    .slice(0, 10);

/** 今のボードの学校日程を Sprint ごとに読む（GET /bot/scrum/schedule）。読めない・未設定の Sprint は入れない。 */
export async function readSchedules(read, sprints) {
  const out = new Map();
  for (const n of sprints) {
    const r = await read(`/schedule?sprint=${n}`);
    const days = r?.schoolDays;
    if (Array.isArray(days) && days.length) out.set(n, [...days].sort());
  }
  return out;
}

/**
 * 書き出し（doc）の Sprint の開始日・終了日・状態を学校日程に合わせる。doc はそのまま、直した写しと直した Sprint を返す。
 * board: 今のボードの Sprint（number・start・review）。today: JST の日付。
 */
export function sprintDayPlan(doc, board, schedules, today) {
  const sec = (d, end) =>
    Math.floor(Date.parse(`${d}T00:00:00+09:00`) / 1000) + (end ? 86399 : 0);
  const changes = [];
  const want = new Map();
  for (const s of board) {
    const days = schedules.get(s.number);
    if (!days || (s.review && s.review < today)) continue;
    const start = addDay(days[0], -1);
    const review = days[days.length - 1];
    want.set(s.number, { start, review, days });
    if (start !== s.start || review !== s.review)
      changes.push({
        sprint: s.number,
        from: { start: s.start, review: s.review },
        to: { start, review },
        days,
      });
  }
  const sprints = doc.sprints.map((x) => {
    const w = want.get(Number(x.externalRef.replace(/^sprint:/, "")));
    if (!w) return x;
    const status =
      w.review < today ? "completed" : w.start <= today ? "active" : "planned";
    return {
      ...x,
      status,
      startDate: sec(w.start, false),
      endDate: sec(w.review, true),
    };
  });
  return { doc: { ...doc, sprints }, changes, want };
}

/** Laminar の学校の Sprint（school_sprints）を直す sprint の op。日付が違う Sprint だけ。 */
export function sprintDayOps(lam, want) {
  const ops = [];
  for (const [number, w] of want) {
    const cur = (lam.sprints ?? []).find((s) => s.number === number);
    if (!cur || cur.start !== w.start || cur.review !== w.review)
      ops.push({ op: "sprint", number, start: w.start, review: w.review });
  }
  return ops;
}

/** Laminar の Sprint の日付が学校日程どおりかを照らす。 */
export function sprintDayCheck(lam, want) {
  return [...want].map(([number, w]) => {
    const cur = (lam.sprints ?? []).find((s) => s.number === number);
    return {
      sprint: number,
      days: w.days,
      start: cur?.start ?? null,
      review: cur?.review ?? null,
      ok: cur?.start === w.start && cur?.review === w.review,
    };
  });
}

export function formatSprintDays(rows) {
  if (!rows.length)
    return "学校日程のある Sprint はありません（今のボードの日付のまま）";
  const md = (d) => d.slice(5).replace("-", "/");
  return [
    "| Sprint | 学校日程 | Laminar の開始日（0 日目） | レビュー日 | 照合 |",
    "|---|---|---|---|---|",
    ...rows.map(
      (r) =>
        `| ${r.sprint} | ${r.days.map(md).join("・")}（${r.days.length} 日） | ${r.start ?? "—"} | ${r.review ?? "—"} | ${r.ok ? "一致" : "違う"} |`,
    ),
  ].join("\n");
}
