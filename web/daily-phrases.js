// デイリースクラムの画面の、DOM に依らない決まり（ADR 028）。単体テストから直接読む。

/** 呼び名と別名（読点・カンマ・空白区切り）から、音声で呼ばれうる名前の一覧を作る。2 文字未満は誤反応が多いので使わない。 */
export function callNames({ name = "", aliases = "", login = "" }) {
  const out = new Set();
  for (const raw of [name, ...String(aliases).split(/[、,，\s]+/), login]) {
    const n = String(raw || "").replace(/\s+/g, "");
    if ([...n].length >= 2) out.add(n);
  }
  // 「服部 潤一」なら「潤一」「服部」でも呼べるように、空白で分けた部分も加える。
  for (const part of String(name).split(/\s+/))
    if ([...part].length >= 2) out.add(part);
  return [...out];
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const ACTION =
  "(?:が|から|の番|さん|くん|ちゃん|、|。|\\s)*(?:話します|はなします|発表します|はっぴょうします|いきます|行きます|お願いします|おねがいします|始めます|はじめます|どうぞ|の番です)";

/**
 * 確定した文字起こし 1 区切りから、切り替える先のフェーズを探す。見つからなければ null。
 * phases: [{key, names: string[]}]（key は "general"・login・"teacher"）
 */
export function detectPhase(text, phases) {
  const t = String(text || "").replace(/\s+/g, "");
  if (!t) return null;
  if (
    /全体(?:の)?(?:連絡|共有)|連絡事項|共有事項/.test(t) &&
    /(?:から|します|お願いします|始めます|です)/.test(t)
  )
    if (phases.some((p) => p.key === "general")) return "general";
  if (
    /先生(?:から|の)?(?:講評|コメント|お願いします|おねがいします|一言)/.test(t)
  )
    if (phases.some((p) => p.key === "teacher")) return "teacher";
  let best = null;
  for (const p of phases) {
    if (p.key === "general" || p.key === "teacher") continue;
    for (const n of p.names) {
      const name = escape(n.replace(/\s+/g, ""));
      const re = new RegExp(`(?:次は|つぎは)${name}|${name}${ACTION}`);
      const m = t.match(re);
      // 文の後ろの方で呼ばれた人を選ぶ（「Aさんありがとうございます。次はBさんお願いします」）。
      if (m && (!best || m.index > best.index))
        best = { key: p.key, index: m.index };
    }
  }
  return best?.key ?? null;
}

/** 日付を管理簿の形（2026/12/03）にする。 */
export const sheetDate = (date) => date.replaceAll("-", "/");

/** 管理簿の 1 日分の行。日付・氏名・出欠・昨日したこと・今日すること・困っていること。 */
export function sheetRows(date, members, entries) {
  return members.map(({ login, name }) => {
    const e = entries[login];
    return [
      sheetDate(date),
      name,
      e?.absent ? "欠席" : "出席",
      e?.absent ? "" : (e?.yesterday ?? ""),
      e?.absent ? "" : (e?.today ?? ""),
      e?.absent ? "" : (e?.blockers ?? ""),
    ];
  });
}

/** スプレッドシートに貼れる TSV。改行・タブ・引用符を含むセルは引用符で囲む。 */
export function toTsv(rows) {
  return rows
    .map((r) =>
      r
        .map((c) => (/[\t\n"]/.test(c) ? `"${c.replaceAll('"', '""')}"` : c))
        .join("\t"),
    )
    .join("\n");
}
const html = (s) =>
  s.replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c],
  );
/** 同じ行の HTML の表。セル内の改行は <br> にして、貼り付け先で 1 セルに収める。 */
export function toHtmlTable(rows) {
  return (
    "<table>" +
    rows
      .map(
        (r) =>
          "<tr>" +
          r
            .map((c) => `<td>${html(c).replaceAll("\n", "<br>")}</td>`)
            .join("") +
          "</tr>",
      )
      .join("") +
    "</table>"
  );
}

/** 「次へ」で進む先。欠席の人は飛ばす。端なら同じ位置。 */
export function stepPhase(keys, current, delta, absent) {
  let i = keys.indexOf(current);
  for (let n = 0; n < keys.length; n++) {
    i += delta;
    if (i < 0 || i >= keys.length) return current;
    if (!absent.has(keys[i])) return keys[i];
  }
  return current;
}

// 前置きの言い方。話す人は「昨日やったことは〜、今日やることは〜、困っていることは〜」のように区切って話す。
// 「終わっていること・できたこと」は昨日の欄に入れる。前置きそのものは欄に入れない。
const PREFIXES = [
  [
    "yesterday",
    "(?:昨日|きのう)(?:は|やった(?:こと)?(?:は|が)?|した(?:こと)?(?:は|が)?|の(?:作業|こと|進捗)(?:は|が)?)|(?:もう)?終わ(?:って(?:いる|る)|った)(?:こと|もの|作業)(?:は|が)?|完了した(?:こと|もの)(?:は|が)?|できた(?:こと)(?:は|が)?",
  ],
  [
    "today",
    "(?:今日|きょう)(?:は|やる(?:こと)?(?:は|が)?|する(?:こと)?(?:は|が)?|の(?:予定|作業)(?:は|が)?)|これから(?:やる(?:こと)?(?:は|が)?|は)",
  ],
  [
    "blockers",
    "困って(?:いる|る)(?:こと|ところ)(?:は|が)?|困りごと(?:は|が)?|詰まって(?:いる|る)(?:こと|ところ)(?:は|が)?|課題(?:は|が)|相談(?:したい)?(?:こと)?(?:は|が)|ブロッカー(?:は|が)?",
  ],
];
const PREFIX_RE = new RegExp(
  PREFIXES.map(([key, re]) => `(?<${key}>${re})`).join("|"),
  "g",
);

/**
 * 確定した文字起こし 1 区切りを、前置きで欄ごとに分ける。
 * current は直前に入れた欄（前置きの無い続きはそこへ）。無ければ null の欄（振り分け先なし）。
 * @returns {{field: "yesterday"|"today"|"blockers"|null, text: string}[]}
 */
export function routeSegments(text, current = null) {
  const src = String(text || "");
  const out = [];
  let field = current;
  let last = 0;
  for (const m of src.matchAll(PREFIX_RE)) {
    const before = src.slice(last, m.index);
    push(before);
    field = Object.keys(m.groups).find((k) => m.groups[k] !== undefined);
    last = m.index + m[0].length;
  }
  push(src.slice(last));
  return out;
  function push(part) {
    const t = part.replace(/^[\s、。,.：:]+|[\s、,：:]+$/g, "");
    if (t) out.push({ field, text: t });
  }
}
