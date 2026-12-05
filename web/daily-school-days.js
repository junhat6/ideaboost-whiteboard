// 学校のカレンダー（登校日）。デイリースクラムは学校がある日だけ行う（2026-12-05 オーナー、ADR 028 追記）。
// 正本は学校の「プロジェクトカレンダー」（Google スプレッドシート、灰色でない行が登校日）。本番の Worker は Google を
// 読めないので、scripts/school-calendar.mjs で取り込んだ形を secret SCHOOL_CALENDAR に置き、GET /api/daily/calendar で配る。
// 学校の予定表は公開リポジトリに置かない（ADR 028 追記）。ここには形と数え方だけを置き、Worker・DO・画面が同じ関数を使う。
//
// 置く形（JSON、5 KB の secret に収まるよう日付は MMDD で持つ。年は from からの 1 年以内で決まる）:
// {
//   "v": 1,
//   "from": "2026-04-15", "to": "2027-02-10",      // カレンダーを信じる範囲（両端を含む）。外は分からない日。
//   "sprints": [["PBL3 #7", "1130:1 1201:2 …"]],   // スプリントの名前と、その登校日（MMDD:何日目）
//   "other": "1121 1218",                          // スプリントに入らない登校日（発表会・準備・代休予定など）
//   "events": {"1218": "代休予定？", "1221": "冬休み"} // 行事の短い名前（休みの日にも付く）
// }

export const CALENDAR_MAX_BYTES = 5000;
const NAME_MAX = 24;
const EVENT_MAX = 24;
const DAY = 86400000;
const WEEK = "日月火水木金土";

const time = (d) => Date.parse(d + "T00:00:00Z");
const iso = (t) => new Date(t).toISOString().slice(0, 10);
const shift = (d, n) => iso(time(d) + n * DAY);
const validDate = (d) =>
  typeof d === "string" &&
  /^\d{4}-\d{2}-\d{2}$/.test(d) &&
  Number.isFinite(time(d)) &&
  iso(time(d)) === d;
const text = (v, max) =>
  typeof v === "string" && v.trim() && [...v.trim()].length <= max
    ? v.trim()
    : null;

/** MMDD を from〜to の中の日付に直す。範囲の外・ありえない日は null。 */
function fromMmdd(mmdd, from, to) {
  if (!/^\d{4}$/.test(mmdd)) return null;
  const year = Number(from.slice(0, 4));
  for (const y of [year, year + 1]) {
    const d = `${y}-${mmdd.slice(0, 2)}-${mmdd.slice(2)}`;
    if (validDate(d) && d >= from && d <= to) return d;
  }
  return null;
}
export const mmdd = (date) => date.slice(5, 7) + date.slice(8, 10);

/**
 * 置いた形を読む。形が崩れていれば null（画面はカレンダーなしの動き＝今までどおりに戻る）。
 * @returns {{from: string, to: string, school: Map<string, {sprint: string|null, day: number|null, event: string}>,
 *   events: Map<string, string>, sprints: Map<string, string[]>} | null}
 */
export function parseSchoolCalendar(raw) {
  let data = raw;
  if (typeof raw === "string") {
    try {
      data = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!data || typeof data !== "object" || data.v !== 1) return null;
  const { from, to } = data;
  if (!validDate(from) || !validDate(to) || from > to) return null;
  if (time(to) - time(from) > 365 * DAY) return null;
  if (!Array.isArray(data.sprints) || data.sprints.length > 80) return null;
  if (data.other !== undefined && typeof data.other !== "string") return null;
  const events = new Map();
  if (data.events !== undefined) {
    if (!data.events || typeof data.events !== "object") return null;
    for (const [k, v] of Object.entries(data.events)) {
      const d = fromMmdd(k, from, to);
      const t = text(v, EVENT_MAX);
      if (!d || !t) return null;
      events.set(d, t);
    }
  }
  const school = new Map();
  const sprints = new Map();
  for (const s of data.sprints) {
    if (!Array.isArray(s) || s.length !== 2) return null;
    const name = text(s[0], NAME_MAX);
    if (!name || sprints.has(name) || typeof s[1] !== "string") return null;
    const days = [];
    for (const part of s[1].split(/\s+/).filter(Boolean)) {
      const m = part.match(/^(\d{4}):(\d{1,2})$/);
      const d = m && fromMmdd(m[1], from, to);
      if (!d || school.has(d)) return null;
      school.set(d, {
        sprint: name,
        day: Number(m[2]),
        event: events.get(d) || "",
      });
      days.push(d);
    }
    if (!days.length) return null;
    sprints.set(name, days.sort());
  }
  for (const part of (data.other || "").split(/\s+/).filter(Boolean)) {
    const d = fromMmdd(part, from, to);
    if (!d || school.has(d)) return null;
    school.set(d, { sprint: null, day: null, event: events.get(d) || "" });
  }
  if (!school.size) return null;
  return { from, to, school, events, sprints };
}

/** その日がカレンダーの範囲の中か（外は登校日か分からない）。 */
export const known = (cal, date) =>
  !!cal && validDate(date) && date >= cal.from && date <= cal.to;

/**
 * 登校日か。カレンダーの範囲の外とカレンダーが無いときは、平日を登校日とみなす
 * （土日は休み。分からない日を休みと言い切らない）。
 */
export function isSchoolDay(cal, date) {
  if (known(cal, date)) return cal.school.has(date);
  const w = new Date(time(date)).getUTCDay();
  return w !== 0 && w !== 6;
}

/** カレンダーの範囲の中の休みの日（灰色の行）。範囲の外は false（休みと言い切らない）。 */
export const isHoliday = (cal, date) =>
  known(cal, date) && !cal.school.has(date);

/** date より後（step=1）または前（step=-1）の、最初の登校日。60 日先まで探して無ければ null。 */
export function nearSchoolDay(cal, date, step) {
  let d = date;
  for (let i = 0; i < 60; i++) {
    d = shift(d, step);
    if (isSchoolDay(cal, d)) return d;
  }
  return null;
}

/** date 以前（date を含む）の登校日を新しい順に n 日。 */
export function schoolDaysUpTo(cal, date, n) {
  const out = [];
  let d = date;
  for (let i = 0; i < 120 && out.length < n; i++, d = shift(d, -1))
    if (isSchoolDay(cal, d)) out.push(d);
  return out;
}

/** a より後で b 以前（(a, b]）の登校日の数。a > b なら負の数（b より後で a 以前の数）。 */
export function schoolDaysBetween(cal, a, b) {
  if (a === b) return 0;
  const [lo, hi, sign] = a < b ? [a, b, 1] : [b, a, -1];
  let n = 0;
  for (let d = shift(lo, 1); d <= hi; d = shift(d, 1))
    if (isSchoolDay(cal, d)) n++;
  return n * sign;
}

/** date 以後（date を含む）の最初の登校日。 */
export const schoolDayOnOrAfter = (cal, date) =>
  isSchoolDay(cal, date) ? date : nearSchoolDay(cal, date, 1);

/**
 * その日のスプリント。登校日でスプリントに入っていればその名前・何日目・全体の日数・最初と最後の日。
 * それ以外（休み・スプリント外の登校日・範囲の外）は null。
 */
export function sprintOn(cal, date) {
  const s = known(cal, date) ? cal.school.get(date) : null;
  if (!s?.sprint) return null;
  const days = cal.sprints.get(s.sprint);
  return {
    name: s.sprint,
    day: s.day,
    total: days.length,
    first: days[0],
    last: days.at(-1),
    days,
  };
}

/** 日付の短い言い方（12/7（月））。 */
export const dayLabel = (date) =>
  `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}（${WEEK[new Date(time(date)).getUTCDay()]}）`;

let cached = null;
/**
 * 画面用: GET /api/daily/calendar を 1 度だけ読む（同じページのモジュールで使い回す）。
 * 読めない・置かれていない・形が崩れていれば null（カレンダーなしの動きに戻る）。
 */
export function loadSchoolCalendar() {
  if (!cached)
    cached = fetch("api/daily/calendar", {
      cache: "no-store",
      credentials: "same-origin",
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) =>
        d?.ok === true && d.calendar ? parseSchoolCalendar(d.calendar) : null,
      )
      .catch(() => null);
  return cached;
}
