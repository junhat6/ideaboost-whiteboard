// コメント入力の # 補完（#210）。ボードに読み込み済みの PBI・タスクから、番号か題名で候補を絞る。
// 入力欄の文字列と caret 位置だけを見る純粋な関数で、GitHub への読み取りも書き込みもしない。

const QUERY_MAX = 40;

// caret の直前が「#」に続く 1 文字以上の語なら { start, query } を返す（start は # の位置）。
// 出さない場面:
// - 行頭の `# 見出し`・`## 見出し`（# の直後が空白、または # の前が #）
// - URL の `page#anchor`・HTML 実体参照 `&#123;`・英数字の直後の #（`abc#1`）
// - コードフェンス（``` / ~~~）の中と、行内コード（同じ行で ` が奇数個）の中
/**
 * @param {string} text
 * @param {number} caret
 * @returns {{start: number, query: string} | null}
 */
export function issueRefQuery(text, caret) {
  const before = text.slice(0, caret);
  const m = new RegExp(
    `(?:^|[^A-Za-z0-9_#&/\`.-])#([^\\s#\`]{1,${QUERY_MAX}})$`,
  ).exec(before);
  if (!m) return null;
  const start = caret - m[1].length - 1;
  const lines = before.slice(0, start).split("\n");
  const line = lines.pop() ?? "";
  if (insideFence(lines)) return null;
  if ((line.match(/`/g) || []).length % 2 === 1) return null;
  return { start, query: m[1] };
}

// それより前の行でコードフェンスが開いたままか。閉じは開きと同じ文字で同じ長さ以上（CommonMark）。
function insideFence(lines) {
  let open = null;
  for (const line of lines) {
    const fence = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (!fence) continue;
    const mark = fence[1];
    if (!open) open = mark;
    else if (
      mark[0] === open[0] &&
      mark.length >= open.length &&
      !line.slice(line.indexOf(mark) + mark.length).trim()
    )
      open = null;
  }
  return open !== null;
}

// 候補の絞り込み。数字だけなら番号の前方一致（完全一致を先頭、次に番号の小さい順）。
// それ以外は題名の部分一致（大文字小文字を区別しない、ボードの並び順）。番号の無い項目は出さない。
/**
 * @param {{number: number, title?: string, kind: string}[]} items
 * @param {string} query
 * @param {number} limit
 */
export function issueRefCandidates(items, query, limit = 6) {
  const seen = new Set();
  const usable = items.filter((item) => {
    if (!Number.isSafeInteger(item?.number) || item.number < 1) return false;
    if (seen.has(item.number)) return false;
    seen.add(item.number);
    return true;
  });
  if (/^\d+$/.test(query)) {
    return usable
      .filter((item) => String(item.number).startsWith(query))
      .sort(
        (a, b) =>
          Number(String(b.number) === query) -
            Number(String(a.number) === query) || a.number - b.number,
      )
      .slice(0, limit);
  }
  const q = query.toLowerCase();
  return usable
    .filter((item) =>
      String(item.title || "")
        .toLowerCase()
        .includes(q),
    )
    .slice(0, limit);
}
