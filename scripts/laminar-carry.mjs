/**
 * Laminar の自動の繰り越し（junhat6/laminar の apps/api/src/school/scrum/carry.ts）と同じ決まりを、同期で送る形に当てる。
 *
 * 決まり: ある Sprint のレビューの日が終わり（JST でレビューの日より後）、その後の Sprint が始まっていれば、その Sprint で
 * 開いたままの PBI・Task（完了・見送りでない物）は今の Sprint（始まった中で一番新しい Sprint）へ移る。完了・見送りは
 * 移らない。次の Sprint がまだ無ければ何も移らない。
 *
 * 今のボードは繰り越しを自分ではしない（bot が次の Sprint を立てるときに移す）。Laminar は自分で移すので、同期がボードの
 * 値（前の Sprint）へ戻すと毎朝食い違う。そこで同期は、送る形（書き出し）にも同じ決まりを当ててから取り込み・照らす。
 * 今のボードは読むだけで、書き換えない。
 */
import { STATUSES } from "./scrum-export-projektor.mjs";

const CATEGORY = new Map(STATUSES.map((s) => [s.key, s.category]));
const num = (ref) => Number(String(ref).replace(/^sprint:/, ""));
/** JST の YYYY-MM-DD の始まり（unix ミリ秒）。 */
const jstStartMs = (day) => Date.parse(`${day}T00:00:00+09:00`);
const nextDay = (day) =>
  new Date(jstStartMs(day) + 36 * 3600_000 + 9 * 3600_000)
    .toISOString()
    .slice(0, 10);
export const jstToday = (ms = Date.now()) =>
  new Date(ms + 9 * 3600_000).toISOString().slice(0, 10);

/**
 * 書き出し（toProjektor の形）に繰り越しを当てた写しと、移した項目を返す。元の doc は変えない。
 * closedOf: 照合キー → 閉じているか（完了・見送り）。既定は書き出しの Status の category。
 */
export function carryDoc(doc, today = jstToday()) {
  const dates = new Map(
    (doc.extras?.sprintDates ?? []).map((d) => [num(d.sprint), d]),
  );
  const numbers = [...dates.keys()].sort((a, b) => a - b);
  const current = numbers
    .filter((n) => dates.get(n).start && dates.get(n).start <= today)
    .at(-1);
  if (current === undefined) return { doc, moved: [], to: null };
  const ended = new Set(
    numbers.filter(
      (n) => n < current && dates.get(n).review && dates.get(n).review < today,
    ),
  );
  const closed = (i) => {
    const c = CATEGORY.get(i.statusKey);
    return c === "done" || c === "cancelled";
  };
  const moved = [];
  const issues = doc.issues.map((i) => {
    if (!i.sprintId || !ended.has(num(i.sprintId)) || closed(i)) return i;
    moved.push({
      ref: i.externalRef,
      type: i.type,
      from: num(i.sprintId),
      to: current,
      at: jstStartMs(nextDay(dates.get(num(i.sprintId)).review)) + 1,
    });
    return { ...i, sprintId: `sprint:${current}` };
  });
  return { doc: moved.length ? { ...doc, issues } : doc, moved, to: current };
}

/**
 * 今のボードの履歴の再生（laminar-school.mjs の boardFlow）に足す、繰り越しの分の Sprint の変化。レビューの日の
 * 次の日の始まり（の 1 ミリ秒後）に起きたものとする: Laminar は毎時の cron（か同期の carry の op）で移すので、日の終わりの
 * 点では同じになる。移った PBI の下の済んだ Task は、済ませた Sprint に残す（Laminar と同じ）。
 */
export function carryEvents(doc, moved) {
  if (!moved.length) return [];
  const idOf = new Map(
    Object.entries(doc.extras?.itemIds ?? {}).map(([id, ref]) => [
      ref,
      Number(id),
    ]),
  );
  const movedRefs = new Map(moved.map((m) => [m.ref, m]));
  const out = [];
  for (const i of doc.issues) {
    if (i.type !== "task" || movedRefs.has(i.externalRef)) continue;
    const parent = movedRefs.get(i.parentId);
    if (!parent || !i.sprintId) continue;
    out.push({
      at: parent.at,
      item: idOf.get(i.externalRef) ?? null,
      field: "sprint",
      new: num(i.sprintId),
    });
  }
  for (const m of moved)
    out.push({
      at: m.at,
      item: idOf.get(m.ref) ?? null,
      field: "sprint",
      new: m.to,
    });
  return out.filter((e) => e.item !== null);
}

/** 時刻の順に並べた履歴（同じ時刻は元の順）。 */
export function withEvents(events, extra) {
  return [...events, ...extra]
    .map((e, k) => ({ e, k }))
    .sort((a, b) => a.e.at - b.e.at || a.k - b.k)
    .map(({ e }) => e);
}
