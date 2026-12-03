// デイリーの「みんなのやること」（#288 の一部）。DOM に依らない決まりだけを置き、DO と画面の両方から読む。
// 人ごとに、最後にデイリーで言った「今日やること」の各行を出し、同じ項目を前の記録の日から続けて言っている回数を数える。
// AI は使わない（neurons を使わず、毎回同じ結果になる）。続きかどうかは、言い方の一致・Issue/PR 番号の一致で決める。

/** 遡る記録の日の上限（その人が記入した日だけを数える。6 日の Sprint 2 つ分強）。 */
export const PLANS_LOOKBACK = 14;
/** 1 人の項目の上限（長い記入で画面を埋めない）。 */
export const PLAN_ITEMS_MAX = 12;
const CONTAIN_MIN = 6;

/** 箇条書きの印・番号を外した 1 行ずつの項目。空行と同じ行の重複は捨てる。 */
export function planLines(text) {
  const out = [];
  for (const raw of String(text || "").split("\n")) {
    const line = raw.replace(/^\s*(?:[-*・●○◯]|\d+[.)．）])\s*/, "").trim();
    if (line && !out.includes(line)) out.push(line);
  }
  return out;
}

/** 比べるための形: 全角半角・大文字小文字・空白・記号の違いを消す。 */
export function planKey(line) {
  return String(line || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, "");
}

/** 行に出てくる Issue / PR の番号（#123）。 */
export function planRefs(line) {
  return [
    ...new Set(
      [
        ...String(line || "")
          .normalize("NFKC")
          .matchAll(/(?:^|[^\w&/#])#(\d{1,7})(?!\d)/g),
      ].map((m) => Number(m[1])),
    ),
  ];
}

/** 同じ項目を言っているか。番号が共通する、言い方が同じ、片方がもう片方を含む（短すぎる語は除く）。 */
export function samePlan(a, b) {
  const ra = planRefs(a),
    rb = planRefs(b);
  if (ra.length && rb.length) return ra.some((n) => rb.includes(n));
  const ka = planKey(a),
    kb = planKey(b);
  if (!ka || !kb) return false;
  if (ka === kb) return true;
  const [short, long] = ka.length <= kb.length ? [ka, kb] : [kb, ka];
  return short.length >= CONTAIN_MIN && long.includes(short);
}

/**
 * 人ごとの最後の「今日やること」と、各項目が何回続いているか。
 * @param {Array<{date: string, entries: Record<string, {today?: string, absent?: boolean}>}>} days 記録の日（新しい順、基準日以前）
 * @param {string[]} roster 並び順の名簿
 * @returns {Array<{login: string, date: string|null, items: Array<{text: string, refs: number[], count: number, since: string}>, more: number}>}
 */
export function carryover(days, roster) {
  return roster.map((login) => {
    const said = [];
    for (const day of days) {
      const e = day?.entries?.[login];
      if (!e || e.absent) continue;
      const lines = planLines(e.today);
      if (!lines.length) continue;
      said.push({ date: day.date, lines });
      if (said.length >= PLANS_LOOKBACK) break;
    }
    if (!said.length) return { login, date: null, items: [], more: 0 };
    const [latest, ...older] = said;
    const items = latest.lines.slice(0, PLAN_ITEMS_MAX).map((text) => {
      let count = 1,
        since = latest.date;
      for (const prev of older) {
        if (!prev.lines.some((l) => samePlan(text, l))) break;
        count++;
        since = prev.date;
      }
      return { text, refs: planRefs(text), count, since };
    });
    return {
      login,
      date: latest.date,
      items,
      more: Math.max(0, latest.lines.length - PLAN_ITEMS_MAX),
    };
  });
}
