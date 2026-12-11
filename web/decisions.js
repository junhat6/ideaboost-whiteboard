// まだ決めていないこと・決めたことを、Task の題の先頭の文字だけで見分ける（PBI の画面、2026-12-11）。
// bot が毎日、記録（ScrumCoordinator）へ「未決：…」の開いた Task と「決定：…」の閉じた Task を書く。
// 記録の形と /bot/scrum の入口は変えず、本文・ラベル・担当からは推測しない（人の入力を増やさない）。
// 純粋な関数だけを置き、画面（views.js）が読み込んで使う。

export const UNDECIDED = "未決：";
export const DECIDED = "決定：";

const head = (t) => String(t?.title ?? "").trimStart();
const closed = (t) => t?.state === "CLOSED";

/** まだ決めていないこと: 題が「未決：」で始まる開いた Task。 */
export const isUndecided = (t) => !closed(t) && head(t).startsWith(UNDECIDED);

/** 決めたこと: 題が「決定：」で始まる閉じた Task（閉じ方は問わない）。 */
export const isDecision = (t) => closed(t) && head(t).startsWith(DECIDED);

export const undecidedCount = (tasks) =>
  (tasks || []).filter(isUndecided).length;

/** Task の並び: 未決を上、ふつうの Task を中、決めたことを下にまとめる。それぞれの中は元の順。 */
export function decisionOrder(tasks) {
  const list = tasks || [];
  return [
    ...list.filter(isUndecided),
    ...list.filter((t) => !isUndecided(t) && !isDecision(t)),
    ...list.filter(isDecision),
  ];
}
