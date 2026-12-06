// デイリーの「みんなのやること」（#288 の一部）。DOM に依らない決まりだけを置き、DO と画面の両方から読む。
// 人ごとに、最後にデイリーで言った「今日やること」の各行を出し、同じ項目を前の記録の日から続けて言っている回数を数える。
// AI は使わない（neurons を使わず、毎回同じ結果になる）。続きかどうかは、言い方の一致・Issue/PR 番号の一致で決める。
import { schoolDayOnOrAfter, schoolDaysBetween } from "./daily-school-days.js";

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

const bigrams = (key) => {
  const out = new Set();
  for (let i = 0; i + 1 < key.length; i++) out.add(key.slice(i, i + 2));
  return out;
};

/**
 * 「昨日やったこと」や言い換えた行で、その項目に触れているか。samePlan より緩く、言い方の揺れ（「直す」と「直した」など）を
 * 2 文字ずつの重なり（Dice 係数 0.5 以上）で拾う。番号が両方にあるときは番号だけで決める。
 * 持ち越しの数え方には使わず、「その後出てこない」から外すときだけ使う（取りこぼしても項目が残るだけの側に倒す）。
 */
export function touchesPlan(item, line) {
  if (samePlan(item, line)) return true;
  const ra = planRefs(item),
    rb = planRefs(line);
  if (ra.length && rb.length) return false;
  const a = bigrams(planKey(item)),
    b = bigrams(planKey(line));
  if (a.size < 3 || b.size < 3) return false;
  let both = 0;
  for (const g of a) if (b.has(g)) both++;
  return (2 * both) / (a.size + b.size) >= 0.5;
}

// 整えは予定の言い方を頭に置き、詳しいことを後ろの括弧に足す（TIDY_RULES）。括弧の補足で照合が外れないよう、
// 括弧を除いた形でも比べる。#番号は括弧の外に残る書き方なので、番号が両方にあるときは元の形の番号だけで決める。
const withoutNotes = (line) =>
  String(line || "")
    .replace(/[（(][^（）()]*[）)]/g, "")
    .trim();
const bothRefs = (a, b) => planRefs(a).length > 0 && planRefs(b).length > 0;

/**
 * 同じ項目を言っているか（samePlan に、括弧の補足を除いた形での比較を足したもの）。持ち越しの回数・Sprint のまとめで使う。
 * 「台本を書く（金曜まで）」と「台本を書く（残り半分）」を同じ項目に数える。
 */
export function sameItem(a, b) {
  if (samePlan(a, b)) return true;
  if (bothRefs(a, b)) return false;
  return samePlan(withoutNotes(a), withoutNotes(b));
}

/**
 * 項目に触れている行があるか（touchesPlan に、括弧の補足を除いた形での比較を足したもの）。
 * 今の番の印（planSpoken）・翌日の「その後出てこない」（carryover）・約束が済んだか（promiseSettled）・
 * 長く続いている項目の一覧で同じ判定にし、その日に「話した」と出た項目が翌日「その後出てこない」に出る食い違いを作らない。
 */
export function touchesAny(item, lines) {
  const bare = withoutNotes(item);
  return lines.some(
    (l) =>
      touchesPlan(item, l) ||
      (!bothRefs(item, l) &&
        (touchesPlan(item, withoutNotes(l)) ||
          touchesPlan(bare, withoutNotes(l)))),
  );
}

/**
 * 前日に言った「今日やること」の 1 項目に、今の番の発言（整えた欄。書いている途中の下書きも）で触れたか（#288）。
 * continued: 今日やることにも出てくる（続ける）。spoken: 昨日やったことにだけ出てくる（話した）。untouched: どちらにも無い。
 * 今日やることを先に見る: 昨日少し進めて今日も続ける項目は「続ける」の方が正しい。照合は touchesAny（AI は使わない）。
 * 言い換えを拾えないと untouched に見えるが、進行役が聞けば済む側に倒す（項目を消さない）。
 * 翌日の carryover の dropped は、この判定が untouched だった項目と同じになる（保存は増やさず、同じ記入から同じ判定を作る）。
 */
export function planSpoken(item, yesterday, today) {
  if (touchesAny(item, planLines(today))) return "continued";
  if (touchesAny(item, planLines(yesterday))) return "spoken";
  return "untouched";
}

/**
 * 人ごとの最後の「今日やること」と、各項目が何回続いているか。
 * dropped は、1 つ前の記入で言った項目のうち、最後の記入の「今日やること」にも「昨日やったこと」にも出てこないもの
 * （終わったとも続けるとも言わずに消えた項目。#288 の「触れていない」）。「昨日やったこと」に出てくる項目は終わったとみなして出さない。
 * @param {Array<{date: string, entries: Record<string, {today?: string, yesterday?: string, absent?: boolean}>}>} days 記録の日（新しい順、基準日以前）
 * @param {string[]} roster 並び順の名簿
 * @returns {Array<{login: string, date: string|null, items: Array<{text: string, refs: number[], count: number, since: string}>, more: number, dropped: {date: string, items: Array<{text: string, refs: number[]}>} | null}>}
 */
export function carryover(days, roster) {
  return roster.map((login) => {
    const said = [];
    for (const day of days) {
      const e = day?.entries?.[login];
      if (!e || e.absent) continue;
      const lines = planLines(e.today);
      if (!lines.length) continue;
      said.push({ date: day.date, lines, done: planLines(e.yesterday) });
      if (said.length >= PLANS_LOOKBACK) break;
    }
    if (!said.length)
      return { login, date: null, items: [], more: 0, dropped: null };
    const [latest, ...older] = said;
    const items = latest.lines.slice(0, PLAN_ITEMS_MAX).map((text) => {
      let count = 1,
        since = latest.date;
      for (const prev of older) {
        if (!prev.lines.some((l) => sameItem(text, l))) break;
        count++;
        since = prev.date;
      }
      return { text, refs: planRefs(text), count, since };
    });
    const prev = older[0];
    const gone = prev
      ? prev.lines
          // 前の日の番で「まだ触れていない」と出た項目（planSpoken と同じ判定）。
          .filter(
            (text) =>
              !touchesAny(text, latest.lines) && !touchesAny(text, latest.done),
          )
          .slice(0, PLAN_ITEMS_MAX)
          .map((text) => ({ text, refs: planRefs(text) }))
      : [];
    return {
      login,
      date: latest.date,
      items,
      more: Math.max(0, latest.lines.length - PLAN_ITEMS_MAX),
      dropped: gone.length ? { date: prev.date, items: gone } : null,
    };
  });
}

// ---- ツッコミで出た約束（#285）----
// 発表の後のツッコミで分かった期限は、AI の整えが項目に括弧で足す（「SEO 対策の Issue（明後日まで）」、ADR 028 改訂 2）。
// 新しい保存先を作らず、保存済みの「今日やること」から期限の言い方を読み、期限の日（と過ぎた日）にその人の番へ出す。
// 「昨日やったこと」に出てきたら済んだとみなして出さない。人に印・入力を求めない。AI は使わない。

/**
 * 期限を過ぎてから出し続ける日数。学校のカレンダーがあれば登校日で数え、無ければ暦の日
 * （週末をはさんでも 1 週間ほどは聞ける）。
 */
export const PROMISE_OVERDUE_DAYS = 7;
/** 1 人の番に出す約束の上限。 */
export const PROMISES_MAX = 5;

const WEEKDAYS = "日月火水木金土";
const DUE_RE =
  /(今日|本日|明日|あした|明後日|あさって|今週|来週(?:の?[月火水木金土日]曜日?)?|[月火水木金土日]曜日?|\d{1,2}\/\d{1,2}|\d{1,2}月\d{1,2}日|\d{1,2}日)(中|末)?(まで|中)/u;

const utc = (date) => {
  const [y, m, d] = date.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
};
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
/** 暦の日を足す（YYYY-MM-DD）。 */
export const shiftDate = (date, n) => iso(utc(date) + n * 86400000);
/** b - a の日数。 */
export const daysBetween = (a, b) => Math.round((utc(b) - utc(a)) / 86400000);

function validYmd(y, m, d) {
  if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31)) return null;
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCMonth() === m - 1 ? iso(t.getTime()) : null;
}

/**
 * 行に書かれた期限（「明後日まで」「金曜まで」「12/5 まで」「今週中」など）を、言った日を基準に日付へ直す。
 * 「まで / 中」が続く言い方だけを読む（「12/5 の発表」のような予定の日付は期限としない）。読めなければ null。
 * 今週・今週末は言った週の金曜（学校のデイリーは平日だけ）、来週はその次の週の金曜、曜日だけなら次に来るその曜日。
 * @returns {{due: string, phrase: string} | null}
 */
export function promiseDue(line, said) {
  const m = String(line || "")
    .normalize("NFKC")
    .replace(/\s+/g, "")
    .match(DUE_RE);
  if (!m || !/^\d{4}-\d{2}-\d{2}$/.test(String(said || ""))) return null;
  const word = m[1];
  const dow = new Date(utc(said)).getUTCDay();
  const [sy, sm, sd] = said.split("-").map(Number);
  let due = null;
  if (word === "今日" || word === "本日") due = said;
  else if (word === "明日" || word === "あした") due = shiftDate(said, 1);
  else if (word === "明後日" || word === "あさって") due = shiftDate(said, 2);
  else if (word === "今週")
    // 土曜に言った「今週中」はその日、日曜はその週（月曜始まりで次の週）の金曜。
    due = shiftDate(said, dow === 6 ? 0 : dow === 0 ? 5 : 5 - dow);
  else if (word.startsWith("来週")) {
    const monday = shiftDate(said, (8 - dow) % 7 || 7);
    const wd = word.match(/[月火水木金土日]/)?.[0];
    due = shiftDate(monday, wd ? (WEEKDAYS.indexOf(wd) + 6) % 7 : 4);
  } else if (/^[月火水木金土日]曜/.test(word)) {
    const target = WEEKDAYS.indexOf(word[0]);
    due = shiftDate(said, (target - dow + 7) % 7 || 7);
  } else {
    const md = word.match(/^(\d{1,2})(?:\/|月)(\d{1,2})日?$/);
    if (md) {
      const [mo, d] = [Number(md[1]), Number(md[2])];
      due = validYmd(sy, mo, d);
      // 年をまたぐ言い方（12 月に「1/8 まで」）は翌年にする。
      if (due && daysBetween(due, said) > 60) due = validYmd(sy + 1, mo, d);
    } else {
      const d = Number(word.replace("日", ""));
      due =
        d >= sd
          ? validYmd(sy, sm, d)
          : sm === 12
            ? validYmd(sy + 1, 1, d)
            : validYmd(sy, sm + 1, d);
    }
  }
  return due ? { due, phrase: m[0] } : null;
}

/** 期限の括弧書き（「（明後日まで）」）を外した項目の本体。照らし合わせで期限の文字に引きずられないようにする。 */
export function promiseBody(line) {
  return String(line || "")
    .replace(/[（(][^（()）]*(?:まで|中)[^（()）]*[)）]/gu, "")
    .trim();
}

/**
 * 基準日に出す約束。人ごとに、基準日より前の記入の「今日やること」で期限を書いた項目のうち、期限が基準日以前で、
 * 過ぎて PROMISE_OVERDUE_DAYS 日以内、言った日の後（基準日まで）の「昨日やったこと」に出てこないもの。
 * 同じ項目を後の日に言い直していれば、新しい方の期限だけを見る（期限を延ばした・言い直した）。
 * 基準日の「昨日やったこと」は保存済みの分で外す。画面は書いている途中の欄でも同じく外す（promiseSettled）。
 * @param {Array<{date: string, entries: Record<string, {today?: string, yesterday?: string, absent?: boolean}>}>} days 記録の日（新しい順、基準日以前）
 * @param {ReturnType<typeof import("./daily-school-days.js").parseSchoolCalendar>} [cal] 学校のカレンダー（無ければ暦の日で数える）
 * @returns {Record<string, Array<{text: string, said: string, due: string, phrase: string, late: number}>>}
 */
export function duePromises(days, roster, base, cal = null) {
  const out = {};
  for (const login of roster) {
    const seen = [],
      list = [];
    let entries = 0;
    for (const day of days) {
      if (day.date >= base) continue;
      const e = day?.entries?.[login];
      if (!e || e.absent || !e.today) continue;
      if (++entries > PLANS_LOOKBACK) break;
      for (const text of planLines(e.today)) {
        const due = promiseDue(text, day.date);
        if (!due) continue;
        // 学校のカレンダーがあれば、休みの日に当たる期限（金曜に言った「明日まで」）は次の登校日にし、
        // 過ぎた日数も登校日で数える（冬休みをはさんでも「2 日過ぎ」のように学校の日で言う）。
        if (cal) due.due = schoolDayOnOrAfter(cal, due.due) ?? due.due;
        const body = promiseBody(text);
        if (seen.some((s) => sameItem(s, body))) continue;
        seen.push(body);
        const late = cal
          ? schoolDaysBetween(cal, due.due, base)
          : daysBetween(due.due, base);
        if (late < 0 || late > PROMISE_OVERDUE_DAYS) continue;
        const settled = days.some(
          (d) =>
            d.date > day.date &&
            d.date <= base &&
            promiseSettled(text, d.entries?.[login]?.yesterday),
        );
        if (!settled)
          list.push({
            text,
            said: day.date,
            due: due.due,
            phrase: due.phrase,
            late,
          });
      }
    }
    if (list.length)
      out[login] = list
        .sort((a, b) => b.late - a.late || a.said.localeCompare(b.said))
        .slice(0, PROMISES_MAX);
  }
  return out;
}

/** 「昨日やったこと」の欄にその約束が出てくるか（出てくれば済んだとみなす）。 */
export function promiseSettled(text, yesterday) {
  return touchesAny(promiseBody(text), planLines(yesterday).map(promiseBody));
}

// ---- この Sprint でやったこと（#306）----
// チームは Issue を立てずに仕事をしていて、やった仕事はデイリーの「昨日やったこと」にしか残らない。スプリントレビューと
// レトロで「この Sprint で誰が何をやったか」を思い出せるよう、期間の記録の「昨日やったこと」を人ごとに同じ項目でまとめる。
// 新しい保存先・AI は使わない。同じ項目かどうかは持ち越しと同じ samePlan（言い方・#番号）で決める。

/** 読む期間の上限（暦の日。6 日の Sprint に週末と祝日をはさんでも足りる）。 */
export const SPRINT_DONE_DAYS = 31;
/** 1 人の項目の上限（長い Sprint で面を埋めない）。 */
export const SPRINT_DONE_MAX = 30;
const NOTHING = new Set([
  "なし",
  "特になし",
  "とくになし",
  "無し",
  "特に無し",
  "ない",
  "特にない",
]);

/**
 * 期間の記録の「昨日やったこと」を人ごとにまとめる。同じ項目（samePlan）は 1 つにし、最後に言った言い方を残す。
 * 「なし」だけの行は数えない。並びは最初に言った日の順。
 * @param {Array<{date: string, entries: Record<string, {yesterday?: string, absent?: boolean}>}>} days 期間の記録の日（順不同）
 * @param {string[]} roster 並び順の名簿
 * @returns {Array<{login: string, days: number, items: Array<{text: string, refs: number[], first: string, last: string, times: number}>, more: number}>}
 */
export function sprintDone(days, roster) {
  const ordered = [...days].sort((a, b) => a.date.localeCompare(b.date));
  return roster.map((login) => {
    const items = [];
    let present = 0;
    for (const day of ordered) {
      const e = day?.entries?.[login];
      if (!e || e.absent) continue;
      const lines = planLines(e.yesterday).filter(
        (l) => !NOTHING.has(planKey(l)),
      );
      if (!lines.length) continue;
      present++;
      const seen = new Set();
      for (const text of lines) {
        const hit = items.find((it) => sameItem(it.text, text));
        if (!hit) {
          items.push({
            text,
            refs: planRefs(text),
            first: day.date,
            last: day.date,
            times: 1,
          });
          seen.add(items.length - 1);
          continue;
        }
        const at = items.indexOf(hit);
        hit.text = text;
        hit.refs = planRefs(text);
        if (!seen.has(at)) {
          seen.add(at);
          hit.last = day.date;
          hit.times++;
        }
      }
    }
    return {
      login,
      days: present,
      items: items.slice(0, SPRINT_DONE_MAX),
      more: Math.max(0, items.length - SPRINT_DONE_MAX),
    };
  });
}

// ---- スプリントのまとめ（#339）----
// スプリントレビューとレトロの材料。「やったこと」（sprintDone）に加えて、同じ期間の記録から
// 「続いていること」「言ったのに出てこなくなったこと」「講評で言われたこと」を、AI を使わずに出す（毎回同じ結果、neurons を使わない）。
// AI のまとめは、この材料を読んで短い文にするだけ（押したときに 1 回）。困りごとの欄はほとんど使われないので、
// 繰り返しの検出は「今日やること」の持ち越しを主にする（#345 の調査）。

/** 「続いていること」に出す回数（同じ項目を続けて言った記録の日の数）。2 回は翌日に続けるだけでもなるので 3 回から。 */
export const SPRINT_LONG_COUNT = 3;
/** 講評のメモの上限（面を埋めない）。 */
export const SPRINT_TEACHER_MAX = 30;

/**
 * 期間の「今日やること」から、人ごとに続いている項目と、出てこなくなった項目を出す。
 * continuing: 期間の最後の記入の「今日やること」の項目のうち、続けて SPRINT_LONG_COUNT 回以上言っているもの。
 * dropped: ある日に言った項目で、その人の後の記入（今日やること・昨日やったこと）のどこにも触れられていないもの
 *   （終わったとも続けるとも言わずに消えた項目）。その人の後の記入が無い項目（最後の記入の分）は出さない。
 * 同じ項目かどうかは持ち越しと同じ（sameItem / touchesAny）。
 * @param {Array<{date: string, entries: Record<string, {today?: string, yesterday?: string, absent?: boolean}>}>} days 期間の記録の日（順不同）
 * @param {string[]} roster 並び順の名簿
 */
export function sprintThreads(days, roster) {
  const ordered = [...days].sort((a, b) => a.date.localeCompare(b.date));
  return roster.map((login) => {
    const said = [];
    for (const day of ordered) {
      const e = day?.entries?.[login];
      if (!e || e.absent) continue;
      const today = planLines(e.today),
        done = planLines(e.yesterday);
      if (today.length || done.length)
        said.push({ date: day.date, today, done });
    }
    const latest = [...said].reverse().find((s) => s.today.length);
    const continuing = [];
    if (latest) {
      const at = said.indexOf(latest);
      for (const text of latest.today.slice(0, PLAN_ITEMS_MAX)) {
        let count = 1,
          since = latest.date;
        for (let i = at - 1; i >= 0; i--) {
          if (!said[i].today.length) continue;
          if (!said[i].today.some((l) => sameItem(text, l))) break;
          count++;
          since = said[i].date;
        }
        if (count >= SPRINT_LONG_COUNT)
          continuing.push({ text, refs: planRefs(text), count, since });
      }
    }
    const dropped = [];
    said.forEach((s, i) => {
      const after = said.slice(i + 1);
      if (!after.length) return;
      for (const text of s.today) {
        if (
          after.some(
            (a) => touchesAny(text, a.today) || touchesAny(text, a.done),
          )
        )
          continue;
        if (dropped.some((d) => sameItem(d.text, text))) continue;
        dropped.push({ text, refs: planRefs(text), date: s.date });
      }
    });
    return {
      login,
      continuing,
      dropped: dropped.slice(0, PLAN_ITEMS_MAX),
      more: Math.max(0, dropped.length - PLAN_ITEMS_MAX),
    };
  });
}

/**
 * 期間の講評のメモ（先生からの講評の番に置いたメモ）を日の順に。空の本文は除く。
 * @param {Array<{date: string, memos?: {teacher?: Array<{text?: string}>}}>} days
 */
export function sprintTeacher(days) {
  const out = [];
  for (const day of [...days].sort((a, b) => a.date.localeCompare(b.date))) {
    const items = (day?.memos?.teacher ?? [])
      .map((m) => String(m?.text ?? "").trim())
      .filter(Boolean);
    if (items.length) out.push({ date: day.date, items });
  }
  let left = SPRINT_TEACHER_MAX;
  return out
    .map((d) => {
      const items = d.items.slice(0, Math.max(0, left));
      left -= items.length;
      return { date: d.date, items };
    })
    .filter((d) => d.items.length);
}
