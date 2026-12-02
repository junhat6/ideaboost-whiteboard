// PBI の詳細で受け入れ条件のチェックを付け外しする（#195）。
// スプリントレビューでデモしながら 1 つずつ確かめるとき、本文の `- [ ]` を手で `- [x]` に
// 書き換えて保存する手間をなくす。ここは本文のどの文字を書き換えるかを決めるだけで、保存は
// 呼び出し側（app.js）が通常の本文保存と同じ Issue 別の保存 job（DO 経由・revision で競合検出）で行う。
//
// 数える範囲はボードの Demo goal 欄の済み数（#191、app.js の goalSections / goalChecks）と同じ:
// Demo goal の見出しの節の中で、コードフェンスと HTML コメントの外にある `- [ ]` / `- [x]` の行。
// 済み数と付け外しできる項目が食い違わないよう、見出しの一覧は app.js の GOAL_HEADINGS を受け取る。
// 書き換えるのは印の 1 文字（` ` ↔ `x`）だけで、改行コード・字下げ・箇条の記号・他の行は変えない。

// Demo goal の見出し。ボードの済み数（app.js の GOAL_HEADINGS）と同じ一覧で、リモート MCP の
// board_pbis・board_tasks（worker/mcp.ts、#203）もこれで数える。app.js は classic script で
// 同期に描くので同じ一覧を持ち、tests/goal-checks.test.ts で一致を確かめる。
export const GOAL_HEADINGS = [
  "ユーザーに提供する体験",
  "受け入れ条件・デモ確認内容",
  "受け入れ条件",
  "デモゴール",
  "提供したい体験",
  "Demo goal",
  "デモのゴール",
];

// 文の無い項目は数えない（ボードの GOAL_CHECK_LINE と同じ。節の末尾の空白の有無で揺れないように）。
const CHECK_LINE = /^(\s*[-*+]\s+\[)([ xX])\]\s+\S/;

/**
 * 本文の受け入れ条件のチェック項目を、本文の順に返す。
 * @param {string} body PBI の本文（原文）
 * @param {string[]} headings Demo goal の見出し（app.js の GOAL_HEADINGS）
 * @returns {{index: number, checked: boolean, line: string, text: string, offset: number}[]}
 *   offset は原文の中の印（` ` / `x`）の位置。line は改行を除いた行の原文。
 */
export function goalCheckItems(body, headings) {
  const raw = String(body ?? "");
  // HTML コメントを除いた文字列と、その各文字が原文のどこにあったかの対応。
  // app.js の goalSections は先にコメントを消してから行に分けるので、同じ形で読む。
  let clean = "";
  const at = [];
  for (let i = 0; i < raw.length;) {
    if (raw.startsWith("<!--", i)) {
      const end = raw.indexOf("-->", i + 4);
      if (end < 0) break;
      i = end + 3;
      continue;
    }
    clean += raw[i];
    at.push(i);
    i++;
  }
  const names = new Set(headings);
  const items = [];
  let fence = null,
    current = null,
    start = 0;
  for (const line of clean.split("\n")) {
    const lineStart = start;
    start += line.length + 1;
    const f = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (f) {
      if (!fence) fence = f[1];
      else if (
        f[1][0] === fence[0] &&
        f[1].length >= fence.length &&
        !f[2].trim()
      )
        fence = null;
      continue;
    }
    if (fence) continue;
    const h = line.match(/^ {0,3}(#{1,6})\s+(.+?)\s*#*$/);
    if (h) {
      if (current && h[1].length <= current.level) current = null;
      if (names.has(h[2].trim())) {
        current = { level: h[1].length };
        continue;
      }
    }
    if (!current) continue;
    const m = line.match(CHECK_LINE);
    if (!m) continue;
    const text = line.replace(/\r$/, "");
    items.push({
      index: items.length,
      checked: m[2] !== " ",
      line: text,
      text: text.slice(m[1].length + 2).trim(),
      offset: at[lineStart + m[1].length],
    });
  }
  return items;
}

/**
 * index 番目のチェックを付け外しした本文を返す。画面で見ていた項目（行の原文と状態）と
 * 今の本文が食い違えば null（本文が先に変わっている。読み直してから押し直す）。
 * @param {string} body
 * @param {string[]} headings
 * @param {number} index
 * @param {{line: string, checked: boolean}} expected
 * @returns {string|null}
 */
export function toggleGoalCheck(body, headings, index, expected) {
  const raw = String(body ?? "");
  const item = goalCheckItems(raw, headings)[index];
  if (
    !item ||
    item.line !== expected?.line ||
    item.checked !== expected?.checked
  )
    return null;
  return (
    raw.slice(0, item.offset) +
    (item.checked ? " " : "x") +
    raw.slice(item.offset + 1)
  );
}
