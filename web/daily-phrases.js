// デイリースクラムの画面の、DOM に依らない決まり（ADR 028）。単体テストから直接読む。

// ローマ字の login から読みのカタカナを作る（「rion0918」→「リオン」、「mame77」→「マメ」）。
// 音声認識へ渡す語彙（keyterms）に読みを足し、別名を登録していない人の名前も聞き取りやすくする。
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

/** 呼び名と別名（読点・カンマ・空白区切り）から、音声で呼ばれうる名前の一覧を作る（音声認識の語彙に渡す）。2 文字未満は誤反応が多いので使わない。 */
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

/** 日付を管理簿の形（12/03）にする。年は書かない（シートの見出しで分かる）。 */
export const sheetDate = (date) => date.slice(5).replace("-", "/");

/**
 * 1 つのセルに収める 1 行の文。記入は 1 項目 1 行なので、行頭の「・」などと行末の句読点を落とし、「、」でつなぐ。
 * 管理簿はセル内の改行で行が高くなるので、改行もタブも残さない。
 */
export function sheetCell(text) {
  return String(text ?? "")
    .split(/\r?\n/)
    .map((l) =>
      l
        .replace(/\t/g, " ")
        .replace(/^\s*(?:[・•●○*‐－]|-(?=\s)|\d+[)．）]|\d+\.(?=\s))\s*/, "")
        .replace(/[、,。．.\s]+$/, "")
        .trim(),
    )
    .filter(Boolean)
    .join("、");
}

/**
 * 管理簿（学校の DS 管理簿）の 1 日分の行。列は A 日付・B 氏名・C 出欠・D 昨日したこと・E/F 空・G 今日すること・
 * H/I 空・J 困っていること。日付はその日の 1 行目だけに入れる。欠席の人は氏名と出欠だけ。
 * members は管理簿の行の順に並べて渡す（発表の順ではない）。
 */
export function sheetRows(date, members, entries) {
  return members.map(({ login, name }, i) => {
    const e = entries[login];
    const absent = !!e?.absent;
    const cell = (k) => (absent ? "" : sheetCell(e?.[k]));
    return [
      i === 0 ? sheetDate(date) : "",
      name,
      absent ? "欠席" : "出席",
      cell("yesterday"),
      "",
      "",
      cell("today"),
      "",
      "",
      cell("blockers"),
    ];
  });
}

/**
 * 管理簿の行の順。secret の並び（氏名つき）を先に、残りの名簿の人を呼び名で後ろに付ける。
 * sheetMembers は [{login, name}]（Worker が名簿の人だけに絞ったもの）。
 */
export function sheetOrder(roster, sheetMembers, nameOf) {
  const listed = (sheetMembers || []).filter((m) => roster.includes(m.login));
  const seen = new Set(listed.map((m) => m.login));
  return [
    ...listed.map((m) => ({ login: m.login, name: m.name, full: true })),
    ...roster
      .filter((l) => !seen.has(l))
      .map((login) => ({ login, name: nameOf(login), full: false })),
  ];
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
/**
 * 管理簿のセルと同じ書式（黒の細い罫線・Arial・下揃え）。スプレッドシートは HTML を貼ると貼り先の書式を
 * HTML の書式で置き換える（何も書かないと罫線とフォントが消える）ので、管理簿の書式をそのまま書いて渡す。
 * 色・背景・太字・文字の大きさは書かない（管理簿の既定のまま）。
 */
const SHEET_TD =
  'style="border:1px solid #000000;font-family:Arial;vertical-align:bottom"';
/**
 * 管理簿に貼る HTML の表。管理簿の各行は D:F・G:I・J:L が横に結合されているので、昨日・今日・困りごとは
 * colspan="3" にする。タブ区切りの文字や colspan の無い表を貼ると、スプレッドシートは貼り先の結合を外す。
 * rows は sheetRows の 10 列（E/F・H/I は空）。12 列（A〜L）の 9 セルにする。
 */
export function toSheetHtml(rows) {
  const td = (c, span) =>
    `<td ${SHEET_TD}${span ? ' colspan="3"' : ""}>${html(c).replaceAll("\n", "<br>")}</td>`;
  return (
    "<table>" +
    rows
      .map(
        (r) =>
          "<tr>" +
          [
            td(r[0]),
            td(r[1]),
            td(r[2]),
            td(r[3], 1),
            td(r[6], 1),
            td(r[9], 1),
          ].join("") +
          "</tr>",
      )
      .join("") +
    "</table>"
  );
}

/**
 * 管理簿用に短くした文（#324）を、そのまま使ってよいか。数字・英字の語（Issue 番号・固有名詞・製品名など）は
 * 元の記入にあるものだけを許す（AI が数字や名前を変えたら使わない）。長すぎるもの・空も使わない。
 */
export const SHEET_SHORT_MAX = 40;
export function sheetShortOk(short, original) {
  const s = sheetCell(short);
  if (!s || [...s].length > SHEET_SHORT_MAX) return false;
  const norm = (t) => t.normalize("NFKC").toLowerCase();
  const src = norm(String(original ?? ""));
  const tokens =
    norm(s).match(/[0-9]+(?:[.,:/][0-9]+)*|[a-z][a-z0-9_.+-]*/g) || [];
  return tokens.every((t) => src.includes(t.replace(/[.+-]+$/, "")));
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

// 「あとで話す」の置き場（#287）。発表で「〜をやって、あとで共有・相談したい」と言ったことを、
// AI が整えた「今日やること」「困っていること」の行から拾い、最後（先生の講評の前）にまとめて出す。
// 人に印や入力を求めないため、新しい保存先は作らず、保存済みの記入から毎回作り直す。
const LATER_RE =
  /(?:あと|後)で|後ほど|のちほど|(?:あと|後)から|(?:デイリー|朝会|スクラム|DS|これ|会議|ミーティング)の?(?:あと|後)|終わ(?:った|って)(?:あと|後|から)|最後に/i;
const ASK_RE =
  /共有|相談|話(?:し|す|そう|せ)|聞(?:き|く|い|か)|確認|見て|教え|決め|打ち合わせ|すり合わせ|擦り合わせ|レビュー|共有会/;
const WANT_RE =
  /(?:相談|共有|確認|すり合わせ|擦り合わせ|打ち合わせ|レビュー)(?:を)?(?:したい|させて|お願いしたい|してほしい|してもらいたい)|(?:話し|聞き|教えてもらい|見てもらい|決め)たい|(?:話し|聞い|見|教え)(?:て|ておい?て|といて)(?:ほしい|欲しい|もらいたい)/;
const LATER_FIELDS = ["today", "blockers"];

/** 1 行が「あとで話したい」ことか。 */
export const isLaterLine = (line) => {
  const s = String(line || "");
  return (LATER_RE.test(s) && ASK_RE.test(s)) || WANT_RE.test(s);
};

/**
 * 今日の記入から「あとで話す」の一覧を作る。欠席の人は除く。
 * members: [{login, names: 呼ばれうる名前（callNames）}] を発表の順で。
 * 行に出てくるほかのメンバーの名前を「関係する人」（with）にする。
 * @returns {{login: string, field: "today"|"blockers", text: string, with: string[]}[]}
 */
export function laterItems(members, entries) {
  const out = [];
  for (const m of members) {
    const e = entries?.[m.login];
    if (!e || e.absent) continue;
    const seen = new Set();
    for (const field of LATER_FIELDS) {
      for (const raw of String(e[field] || "").split("\n")) {
        const text = raw.replace(/^\s*(?:[-*・●○]|\d+[.)．])\s*/, "").trim();
        if (!text || seen.has(text) || !isLaterLine(text)) continue;
        seen.add(text);
        const withWho = mentioned(text, members).filter((l) => l !== m.login);
        out.push({ login: m.login, field, text, with: withWho });
      }
    }
  }
  return out;
}

/**
 * 文に名前（callNames の呼び名、2 文字以上）が出てくるメンバーの login を、members の順で返す。
 * あとで話すの「関係する人」と、前回の講評（#316）で誰に向けた話かを見るのに使う。
 * @param {string} text
 * @param {{login: string, names?: string[]}[]} members
 */
export function mentioned(text, members) {
  const lower = String(text || "").toLowerCase();
  return members
    .filter((o) =>
      (o.names || []).some(
        (n) => n.length >= 2 && lower.includes(n.toLowerCase()),
      ),
    )
    .map((o) => o.login);
}

// 声で話し手を切り替える（2026-12-10 オーナー）。文字起こしの 1 文が「<呼び名>が話します」「<呼び名>です」など決まった
// 型で始まったときだけ、その人の番へ移る。名前が出てくるだけでは移らない（「担当は〇〇です」「〇〇さんに聞いて」で
// 誤って移らないよう、文の頭（前置きの「はい」「じゃあ」「次は」などの後）から始まる型だけを見る）。
// 2026-12-03 に「次は〇〇」「じゃあ次」で移る形を消した（ADR 028 改訂 3）のは、話の途中の名前で移ったため。
const SWITCH_LEAD =
  /^(?:(?:はい|えー+|えっと|ええと|あー+|じゃあ|では|それでは|続いて|つづいて|次は|つぎは|次に|つぎに|最後は|最後に)[、,]?)*/;
const SWITCH_TAIL =
  /^(?:さん|くん|君|ちゃん)?(?:(?:が|から)(?:話します|話しします|はなします|発表します|はっぴょうします)|です(?=[、,]|$))/;
const kanaFold = (s) =>
  String(s || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/g, "")
    .replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));

/**
 * 確定した文字起こし 1 区切りから、切り替える先の人を探す。1 区切りに複数あれば後ろの方。
 * members: [{login, names: 呼ばれうる名前（2 文字以上）}]。見つからなければ null。
 * rest は、型の言葉を除いた残り（切り替えた先の人の発言として扱う）。
 * @returns {{login: string, rest: string} | null}
 */
export function spokenSwitch(text, members) {
  const names = [];
  for (const m of members || [])
    for (const n of m.names || []) {
      const f = kanaFold(n);
      if ([...f].length >= 2) names.push({ login: m.login, name: f });
    }
  // 長い名前を先に見る（「まめこ」を「まめ」と取り違えない）。
  names.sort((a, b) => b.name.length - a.name.length);
  const sentences = String(text || "")
    .normalize("NFKC")
    .split(/(?<=[。．.!?！？\n])/);
  let found = null;
  sentences.forEach((raw, i) => {
    const s = kanaFold(raw).replace(/^[、,。\s]+/, "");
    const body = s.replace(SWITCH_LEAD, "");
    for (const { login, name } of names) {
      if (!body.startsWith(name)) continue;
      const tail = SWITCH_TAIL.exec(
        body.slice(name.length).replace(/[。．.!?！？]+$/, ""),
      );
      if (!tail) continue;
      // 型より後ろ（同じ文の続きと、後ろの文）を残りにする。NFKC と仮名・英字の折りたたみは 1 文字ずつなので、
      // 空白と頭の句読点を除いた元の文で同じ文字数を落とせば、型の後ろの位置になる。
      const cut = raw
        .normalize("NFKC")
        .replace(/\s+/g, "")
        .replace(/^[、,。]+/, "")
        .slice(s.length - body.length + name.length + tail[0].length);
      found = {
        login,
        rest: [cut, ...sentences.slice(i + 1)]
          .join("")
          .replace(/^[、,。\s]+/, "")
          .trim(),
      };
      break;
    }
  });
  return found;
}
