// デイリースクラムの画面の、DOM に依らない決まり（ADR 028）。単体テストから直接読む。

// ローマ字の login から読みのカタカナを作る（「rion0918」→「リオン」、「mame77」→「マメ」）。
// 音声認識は名前をカタカナで返しやすく、別名を登録していない人でも「次は、リオン」で切り替えられるようにする。
// すべての音を確実に読めるとき（子音 + 母音と「n」だけ）だけ返し、読めなければ null（推測しない）。
const KANA = {
  a: "ア",
  i: "イ",
  u: "ウ",
  e: "エ",
  o: "オ",
  k: "カキクケコ",
  g: "ガギグゲゴ",
  s: "サシスセソ",
  z: "ザジズゼゾ",
  t: "タチツテト",
  d: "ダヂヅデド",
  n: "ナニヌネノ",
  h: "ハヒフヘホ",
  b: "バビブベボ",
  p: "パピプペポ",
  m: "マミムメモ",
  r: "ラリルレロ",
  y: "ヤ_ユ_ヨ",
  w: "ワ___ヲ",
  f: "ファフィフフェフォ",
};
const VOWELS = "aiueo";
export function romajiKana(word) {
  const w = String(word || "").toLowerCase();
  if (!/^[a-z]{2,}$/.test(w)) return null;
  let out = "";
  for (let i = 0; i < w.length;) {
    const c = w[i];
    const v = VOWELS.indexOf(c);
    if (v >= 0) {
      out += KANA[c];
      i++;
      continue;
    }
    const next = w[i + 1];
    const nv = next === undefined ? -1 : VOWELS.indexOf(next);
    if (c === "n" && nv < 0) {
      out += "ン";
      i++;
      continue;
    }
    if (nv < 0 || !KANA[c]) return null;
    const kana =
      c === "f" ? ["ファ", "フィ", "フ", "フェ", "フォ"][nv] : KANA[c][nv];
    if (!kana || kana === "_") return null;
    out += kana;
    i += 2;
  }
  return out;
}

/** 呼び名と別名（読点・カンマ・空白区切り）から、音声で呼ばれうる名前の一覧を作る。2 文字未満は誤反応が多いので使わない。 */
export function callNames({ name = "", aliases = "", login = "" }) {
  const out = new Set();
  for (const raw of [name, ...String(aliases).split(/[、,，\s]+/), login]) {
    const n = String(raw || "").replace(/\s+/g, "");
    if ([...n].length >= 2) out.add(n);
  }
  // login の英字の部分（「k-okamoto213」なら「okamoto」）の読み。
  for (const part of String(login).split(/[^a-z]+/i)) {
    const kana = romajiKana(part);
    if (kana && [...kana].length >= 2) out.add(kana);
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
  // 読点・空白は飛ばして照合する（「次は、リオン」）。ひらがなはカタカナにそろえる（「りおん」）。
  const t = String(text || "").replace(/[\s、，,]+/g, "");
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
      const name = kanaInsensitive(n.replace(/\s+/g, ""));
      // 「次は」の後は、名前で言い切ったときだけ（「次はこの機能を…」で「この」さんに移らない）。
      const re = new RegExp(
        `(?:次は?|つぎは?)${name}(?:さん|くん|ちゃん|君)?(?:で|かな|ね|です)?(?=[。！？!?]|$|${ACTION})|${name}${ACTION}`,
      );
      const m = t.match(re);
      // 文の後ろの方で呼ばれた人を選ぶ（「Aさんありがとうございます。次はBさんお願いします」）。
      if (m && (!best || m.index > best.index))
        best = { key: p.key, index: m.index };
    }
  }
  return best?.key ?? null;
}

// 名前の正規表現を、ひらがな・カタカナのどちらでも当たるようにする（「リオン」と「りおん」）。
const kanaInsensitive = (name) =>
  [...name]
    .map((c) => {
      const code = c.charCodeAt(0);
      if (code >= 0x3041 && code <= 0x3096)
        return `[${c}${String.fromCharCode(code + 0x60)}]`;
      if (code >= 0x30a1 && code <= 0x30f6)
        return `[${c}${String.fromCharCode(code - 0x60)}]`;
      return escape(c);
    })
    .join("");

// 名前を言わずに次の人へ進める言い方（「じゃあ次」「次の人お願いします」）。文の全体がこれだけのときに限る
// （発表の中の「次は〜を作ります」で移らないように）。
// 発表の途中の「えーと、次に」「次は」で移らないよう、進行と分かる形に限る:
// 「じゃあ次」（進行の前置き＋次だけ）、「次の人（お願いします）」、「次いきます / 次お願いします」。
const FILLER = "(?:えー+と?|えっと|ええと|あー+|うーん|んー|まあ)";
const LEAD = "(?:じゃあ|では|それでは|はい|よし|オッケー|OK|ok)";
const GO =
  "(?:いきます|行きます|いこう|行こう|いきましょう|行きましょう|お願いします|おねがいします|どうぞ)";
const NEXT_RE = new RegExp(
  `^(?:${FILLER}[、,]?)*(?:` +
    `(?:${LEAD}[、,]?)+(?:次|つぎ)` +
    `|(?:${LEAD}[、,]?)*(?:次|つぎ)の(?:人|方|かた)(?:へ|に)?${GO}?` +
    `|(?:${LEAD}[、,]?)+(?:次|つぎ)(?:へ|に)?${GO}` +
    // 進行の前置きが無いときは「次お願いします / どうぞ」だけ（「次いきます」は話題を次へ移す意味にもなる）。
    `|(?:次|つぎ)(?:へ|に)?(?:お願いします|おねがいします|どうぞ)` +
    `)$`,
);

/**
 * 確定した区切りの終わりが「じゃあ次」のような、名前の無い進行の言葉か。
 * 戻り値: { next: true, before: その前の文 } か null。
 */
export function detectNext(text) {
  const parts = String(text || "")
    .split(/(?<=[。！？!?])/)
    .map((p) => p.trim())
    .filter(Boolean);
  for (let i = parts.length - 1; i >= 0; i--) {
    const bare = parts[i].replace(/[\s。！？!?…]+/g, "");
    if (!bare) continue;
    if (NEXT_RE.test(bare))
      return { next: true, before: parts.slice(0, i).join("") };
    // 「はい。次。」のように、進行の前置きと「次」が別の文になったとき。
    if (/^(?:次|つぎ)$/.test(bare) && i > 0) {
      const lead = parts[i - 1].replace(/[\s。！？!?…、,]+/g, "");
      if (new RegExp(`^${LEAD}$`).test(lead))
        return { next: true, before: parts.slice(0, i - 1).join("") };
    }
    return null;
  }
  return null;
}

/**
 * LLM が使えないときの予備: 言いよどみと相づちだけの部分を消す。消し切れない言い回しは残す（意味を変えない）。
 */
export function stripFillers(text) {
  return (
    String(text || "")
      .replace(
        /(?:えー+っと|えーと|ええと|えっと|えー+|うーん|んー+|そうっすね|そうですね)[、,。…\s]*/g,
        "",
      )
      // 「まあまあ」「あーる」など語の一部を消さないよう、句読点か空白が続くときだけ消す。
      .replace(/(?:^|(?<=[、。\s]))(?:あー+|あのー*|まあ)[、,。…\s]+/g, "")
      .replace(/(?:^|[。、])\s*(?:はい|うん)[。、]?/g, (m) =>
        m.startsWith("。") ? "。" : "",
      )
      .replace(/[、,]{2,}/g, "、")
      .replace(/。{2,}/g, "。")
      .replace(/^[、。\s…]+|[、\s…]+$/g, "")
      .trim()
  );
}

/** 区切りを文に分ける（。！？の後ろで切る）。 */
export const sentences = (text) =>
  String(text || "")
    .split(/(?<=[。！？!?])/)
    .map((p) => p.trim())
    .filter(Boolean);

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
