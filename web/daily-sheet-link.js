// 「管理簿へ入れる」が入れた行を開くリンク（ADR 031 追記）。管理簿の ID とタブの gid は中継（mini の設定）が結果に付けて返す。
// ID は公開リポジトリに書かないので、ここでは形だけを確かめて組み立てる。形が違えば null（タブを開かずに閉じる）。
const ID = /^[A-Za-z0-9_-]{20,100}$/;
/** 書いた範囲の先頭の行へ飛ぶ URL。複数行でも先頭の行。 */
export function sheetLink(result) {
  const { spreadsheetId: id, gid, firstRow: row } = result ?? {};
  if (typeof id !== "string" || !ID.test(id)) return null;
  if (!Number.isSafeInteger(gid) || gid < 0) return null;
  if (!Number.isSafeInteger(row) || row < 1) return null;
  return `https://docs.google.com/spreadsheets/d/${id}/edit?gid=${gid}#gid=${gid}&range=A${row}`;
}
