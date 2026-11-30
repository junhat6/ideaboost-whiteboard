// デイリーで話す人の順に、担当者の絞り込みを送る（A / Shift+A、#94）。
// 表示の絞り込みだけを選ぶ純粋な関数。GitHub へは何も書かず、読み取りも増やさない。
//
// order は担当者の選択肢の並び（login、「全員」の "" を除く）。present は表示中の PBI の作業に
// 担当として出てくる login。作業の無い候補者を映すと空のボードになるため、送る先は present だけにする。
// 並びは選択肢に合わせ、ツールバーで見える順と A で送る順を一致させる。
// 最後の人の次は「全員」（""）に戻り、もう一度押すと先頭の人へ（Shift+A は逆順）。
// 今の選択が送る対象外（作業の無い人・候補外）のときは、選択肢の並びで次（前）の対象者へ進む。
// 返り値は { value, index, total }。index は 1 始まりの何人目（「全員」は 0）。送る相手が居なければ null。
/**
 * @param {string[]} order
 * @param {Iterable<string>} present
 * @param {string} current
 * @param {1|-1} direction
 * @returns {{value: string, index: number, total: number} | null}
 */
export function cycleAssignee(order, present, current, direction) {
  const has = new Set(present);
  const people = [...new Set(order)].filter((login) => login && has.has(login));
  if (!people.length) return null;
  const total = people.length;
  const at = (i) => ({ value: people[i], index: i + 1, total });
  const all = { value: "", index: 0, total };
  if (!current) return direction > 0 ? at(0) : at(total - 1);
  const index = people.indexOf(current);
  if (index >= 0) {
    const next = index + direction;
    return next < 0 || next >= total ? all : at(next);
  }
  // 対象外の人を選んでいる: 選択肢の並びでの位置から、その先（手前）の対象者を探す。
  const position = order.indexOf(current);
  if (position < 0) return direction > 0 ? at(0) : at(total - 1);
  const rank = (login) => order.indexOf(login);
  if (direction > 0) {
    const i = people.findIndex((login) => rank(login) > position);
    return i < 0 ? all : at(i);
  }
  const before = people.filter((login) => rank(login) < position);
  return before.length ? at(before.length - 1) : all;
}
