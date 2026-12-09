/**
 * 学校の DS 管理簿へ、その日のデイリーを入れる計画を立てる（ADR 031）。読むのも書くのもここではしない（純粋な関数）。
 *
 * 管理簿の形（2026-12-09 に「DS管理簿 #3」で確かめた）:
 * - 13 行目が見出し（A 日付・B 氏名・C DS出欠・D 昨日したこと・G 今日すること・J 困っていることや、悩み事）。
 *   D:F・G:I・J:L は行ごとに横に結合されている。1〜10 行目は名簿と出席率の数式（触らない）。
 * - 14 行目から 1 日 = メンバーの人数分の行。日付（A）はその日の 1 行目にだけ入り、残りの行の A は空。
 * - 出欠は「出席」「欠席」「出席（オンライン）」。出席率の数式は C を "*出席*" で数える。
 *
 * 書くのは、その日の行の、渡された内容に当たるセルだけ。
 * - その日の行が無ければ、表の最後の行の次に足す（その日より後の日の行があれば足さない）。
 * - その日の行があれば、氏名（B）で人の行を探し、違うセルだけ書き換える。同じ日を何度入れても行は増えない。
 * - 渡された内容が空の欄・欠席の人の昨日/今日/困りごとは書かない（手で書いた文を消さない）。
 * - 出欠は「出席（オンライン）」のように手で直した出席を「出席」に戻さない。
 * - その日の行の途中に人の行が無く、後ろに別の日の行があるときは、行を差し込まずに止める（ほかの日の行を動かさない）。
 */

/** 見出しの行（1 始まり）。データはこの次の行から。 */
export const HEADER_ROW = 13;
export const COLUMNS = {
  date: 0, // A
  name: 1, // B
  attendance: 2, // C
  yesterday: 3, // D（E/F と結合）
  today: 6, // G（H/I と結合）
  blockers: 9, // J（K/L と結合）
};
const LETTERS = "ABCDEFGHIJKL";
/** 見出しの確かめ（列が変わったタブには書かない）。 */
const HEADER = [
  [COLUMNS.date, /日付/],
  [COLUMNS.attendance, /出欠/],
  [COLUMNS.yesterday, /昨日/],
  [COLUMNS.today, /今日/],
  [COLUMNS.blockers, /困/],
];
const TEXT_FIELDS = ["yesterday", "today", "blockers"];

/** 'YYYY-MM-DD' → スプレッドシートの日付の数（1899-12-30 からの日数）。 */
export function serialOf(date) {
  return Math.round(Date.parse(date + "T00:00:00Z") / 86400000) + 25569;
}
const str = (v) => (v === undefined || v === null ? "" : String(v)).trim();
/** シートの A 列の値（日付の数か、"12/9"・"2026/12/09" の文字）が、その日か。 */
export function dateMatches(cell, date) {
  if (typeof cell === "number") return Math.floor(cell) === serialOf(date);
  const s = str(cell);
  const [y, m, d] = date.split("-").map(Number);
  let r = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/.exec(s);
  if (r) return +r[1] === y && +r[2] === m && +r[3] === d;
  r = /^(\d{1,2})\/(\d{1,2})$/.exec(s);
  if (r) return +r[1] === m && +r[2] === d;
  return false;
}
/** A1 の範囲。タブの名前は引用符で囲む（'DS管理簿 #3'!D225）。 */
export function a1(tab, col, row) {
  return `'${tab.replaceAll("'", "''")}'!${LETTERS[col]}${row}`;
}
/** シートへ書く日付。今年なら管理簿の手書きと同じ "12/9"、年をまたぐときは年つき。 */
export function dateInput(date, thisYear) {
  const [y, m, d] = date.split("-").map(Number);
  return y === thisYear ? `${m}/${d}` : `${y}/${m}/${d}`;
}
/** 見出しの行（values[0]）が管理簿の並びか。 */
export function headerOk(values) {
  const header = values[0] ?? [];
  return HEADER.every(([c, re]) => re.test(str(header[c])));
}
const isPresent = (c) => str(c).startsWith("出席");
const fail = (error, message) => ({ ok: false, error, message });

/**
 * @param {object} p
 * @param {string} p.tab タブの名前
 * @param {unknown[][]} p.values A{HEADER_ROW}:L の値（UNFORMATTED_VALUE。日付は数）
 * @param {string} p.date 'YYYY-MM-DD'
 * @param {{name: string, absent: boolean, yesterday?: string, today?: string, blockers?: string}[]} p.rows 管理簿の順
 * @param {number} p.thisYear 今の年（JST）
 */
export function planWrite({ tab, values, date, rows, thisYear }) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date))
    return fail("invalid_date", "日付の形が違います。");
  if (!rows.length) return fail("no_rows", "入れる人がいません。");
  if (!headerOk(values))
    return fail(
      "header_mismatch",
      `${tab} の ${HEADER_ROW} 行目の見出しが、日付・出欠・昨日・今日・困りごとの並びではありません。書かずに止めました。`,
    );
  const data = values.slice(1);
  const at = (i, c) => (data[i] ?? [])[c];
  const filled = (i) => (data[i] ?? []).slice(0, 12).some((v) => str(v) !== "");
  let last = -1;
  for (let i = 0; i < data.length; i++) if (filled(i)) last = i;
  const rowOf = (i) => HEADER_ROW + 1 + i;

  const starts = [];
  for (let i = 0; i <= last; i++)
    if (dateMatches(at(i, COLUMNS.date), date)) starts.push(i);
  if (starts.length > 1)
    return fail(
      "duplicate_date",
      `${tab} に ${date.slice(5).replace("-", "/")} の行が ${starts.length} か所あります。どちらに入れるか決められないので止めました。`,
    );
  let start, end;
  const exists = starts.length === 1;
  if (exists) {
    start = end = starts[0];
    while (
      end + 1 <= last &&
      str(at(end + 1, COLUMNS.date)) === "" &&
      str(at(end + 1, COLUMNS.name)) !== ""
    )
      end++;
  } else {
    const target = serialOf(date);
    for (let i = 0; i <= last; i++) {
      const v = at(i, COLUMNS.date);
      if (typeof v === "number" && Math.floor(v) > target)
        return fail(
          "later_day_exists",
          `${tab} に ${date.slice(5).replace("-", "/")} より後の日の行があります。前の日の行は表の途中に差し込めないので、手で入れてください。`,
        );
    }
    start = last + 1;
    end = last;
  }

  const byName = new Map();
  for (let i = start; i <= end; i++) {
    const n = str(at(i, COLUMNS.name));
    if (!n) continue;
    if (byName.has(n))
      return fail(
        "duplicate_name",
        "その日の行に同じ氏名が 2 行あります。どちらに入れるか決められないので止めました。",
      );
    byName.set(n, i);
  }
  const missing = rows.filter((r) => !byName.has(r.name));
  if (exists && missing.length && end < last)
    return fail(
      "rows_missing",
      `その日の行に ${missing.length} 人の行がありません。後ろに別の日の行があるため、行を差し込まずに止めました。手で行を足してから、もう一度入れてください。`,
    );

  const cells = [];
  const put = (col, i, value, input = "RAW") => {
    const before = at(i, col);
    if (col !== COLUMNS.date && str(before) === value) return;
    cells.push({
      range: a1(tab, col, rowOf(i)),
      cell: `${LETTERS[col]}${rowOf(i)}`,
      value,
      input,
      row: rowOf(i),
    });
  };
  let next = end + 1;
  let appended = 0;
  for (const r of rows) {
    let i = byName.get(r.name);
    const isNew = i === undefined;
    if (isNew) {
      i = next++;
      appended++;
      if (!exists && i === start)
        put(COLUMNS.date, i, dateInput(date, thisYear), "USER_ENTERED");
      put(COLUMNS.name, i, r.name);
    }
    const c = at(i, COLUMNS.attendance);
    if (r.absent) {
      if (str(c) !== "欠席") put(COLUMNS.attendance, i, "欠席");
    } else if (!isPresent(c)) put(COLUMNS.attendance, i, "出席");
    if (r.absent) continue;
    for (const k of TEXT_FIELDS) {
      const v = str(r[k]);
      if (v) put(COLUMNS[k], i, v);
    }
  }
  return {
    ok: true,
    tab,
    firstRow: rowOf(start),
    lastRow: rowOf(next - 1),
    appended,
    cells,
  };
}

/** 書いた後に読み直した値（UNFORMATTED_VALUE）が、計画どおりか。違うセルの A1 を返す。 */
export function verifyWrite(plan, values, date) {
  const bad = [];
  for (const c of plan.cells) {
    const col = LETTERS.indexOf(c.cell[0]);
    const v = (values[c.row - HEADER_ROW] ?? [])[col];
    const ok = col === COLUMNS.date ? dateMatches(v, date) : str(v) === c.value;
    if (!ok) bad.push(c.cell);
  }
  return bad;
}

/** タブの一覧から、設定のタブより新しい番号の DS 管理簿（期が変わった印）を探す。 */
export function newerTabs(titles, tab) {
  const num = (t) => Number(/^DS管理簿\s*#(\d+)$/.exec(t)?.[1] ?? NaN);
  const mine = num(tab);
  if (!Number.isFinite(mine)) return [];
  return titles.filter((t) => num(t) > mine);
}
