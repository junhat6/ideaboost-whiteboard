/**
 * Laminar の学校のスクラムの口（/bot/scrum、Laminar の docs/SCHOOL-SCRUM.md）へ、Projektor の issue に器の無いもの
 * （ジャンル・並び・履歴・予定）を写す部品。scrum-sync-laminar.mjs が使う。今のボードは読むだけ。
 *
 * - ジャンルと並び: Laminar の get_scrum（GET /bot/scrum）は school_items の genre・rank から読むので、pbi の genre と
 *   order の op で書く。違う所だけ送り、読み直して照らす。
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
  return { ops, orderSame, present: present.length };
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
    `| PBI の並び | — | — | ${c.orderSame ? "○" : "×"} |`,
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
  /** item は今のボードの記録の id。照合キー（ref）に直して送る。seq で照らし、同じ seq は上書きする想定。 */
  eventOps: (events, itemIds) =>
    events.map((e) => ({
      op: "event",
      seq: e.seq,
      at: e.at,
      actor: e.actor,
      ref: e.item === null ? null : (itemIds[String(e.item)] ?? null),
      sprint: e.sprint,
      field: e.field,
      old: e.old,
      new: e.new,
    })),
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

/**
 * 日ごとの残り h を比べる。どちらも「日の終わりの点」と最後の「今」の点を持つ形（今のボードの /bot/scrum/flow の points）。
 * 今の点は読む時刻がずれるので比べず、日の終わりの点だけを日付で照らす。
 */
export function compareFlow(boardPoints, laminarPoints) {
  const byDay = (pts) => {
    const m = new Map();
    for (const p of pts.slice(0, -1)) m.set(day(p.at - 1), p.remainingHours);
    return m;
  };
  const a = byDay(boardPoints),
    b = byDay(laminarPoints);
  const days = [...new Set([...a.keys(), ...b.keys()])].sort();
  const rows = days.map((d) => ({
    day: d,
    board: a.get(d) ?? null,
    laminar: b.get(d) ?? null,
  }));
  return {
    rows,
    ok: rows.length > 0 && rows.every((r) => r.board === r.laminar),
  };
}

export function formatFlow({ rows }) {
  return [
    "| 日（JST） | 今のボードの残り h | Laminar の残り h | 一致 |",
    "|---|---|---|---|",
    ...rows.map(
      (r) =>
        `| ${r.day} | ${r.board ?? "—"} | ${r.laminar ?? "—"} | ${r.board === r.laminar ? "○" : "×"} |`,
    ),
  ].join("\n");
}
