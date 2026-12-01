// PBI の優先順（Project の共有手動順）の並べ替え（ADR 023）。GitHub を呼ばない純粋な部分。
// 画面は「いま見えている PBI 行の順」を前提として送り、サーバーは Project 全体の順から
// 同じ PBI だけを抜き出して照合する。違えば誰かが先に動かしたので、動かさずに競合を返す。
// 向きは up / down（隣と 1 つ入れ替える）と top（表示中の先頭の PBI の直前へ、#189）。
const NODE_ID = /^[A-Za-z0-9_=-]{1,100}$/;
export const MAX_EXPECTED_LANES = 200;
export class LaneOrderError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}
export function validateLaneMove(v) {
  if (
    !v ||
    typeof v !== "object" ||
    Array.isArray(v) ||
    Object.keys(v).some(
      (k) => !["direction", "expectedOrder", "requestId"].includes(k),
    )
  )
    throw new LaneOrderError(400, "invalid_fields");
  if (!["up", "down", "top"].includes(v.direction))
    throw new LaneOrderError(400, "invalid_direction");
  if (
    !Array.isArray(v.expectedOrder) ||
    v.expectedOrder.length < 2 ||
    v.expectedOrder.length > MAX_EXPECTED_LANES ||
    v.expectedOrder.some((id) => typeof id !== "string" || !NODE_ID.test(id)) ||
    new Set(v.expectedOrder).size !== v.expectedOrder.length
  )
    throw new LaneOrderError(400, "invalid_expected_order");
  if (
    typeof v.requestId !== "string" ||
    !/^[A-Za-z0-9_-]{16,100}$/.test(v.requestId)
  )
    throw new LaneOrderError(400, "invalid_precondition");
  return v;
}
/**
 * expectedOrder の中で、動かす PBI の基準になる PBI。up / down は入れ替わる隣、
 * top は表示中の先頭（その直前へ入る）。
 */
export function laneNeighbor(expectedOrder, movingId, direction) {
  const at = expectedOrder.indexOf(movingId);
  if (at < 0) throw new LaneOrderError(400, "lane_not_expected");
  const neighbor =
    direction === "top"
      ? at > 0
        ? expectedOrder[0]
        : undefined
      : expectedOrder[direction === "up" ? at - 1 : at + 1];
  if (!neighbor) throw new LaneOrderError(400, "lane_at_edge");
  return neighbor;
}
/** 動かした後に、表示中の PBI がこの順になっていれば移動は反映済み。 */
export function movedOrder(expectedOrder, movingId, direction) {
  const neighbor = laneNeighbor(expectedOrder, movingId, direction);
  if (direction === "top")
    return [movingId, ...expectedOrder.filter((id) => id !== movingId)];
  return expectedOrder.map((id) =>
    id === movingId ? neighbor : id === neighbor ? movingId : id,
  );
}
/**
 * items: Project 全体の項目（POSITION ASC、アーカイブ済みを含む）。
 *   { itemId, contentId, archived, pbi }
 * expectedOrder に含まれる PBI を Project の順で抜き出す。足りない・PBI でないものは null。
 */
export function relativeOrder(items, expectedOrder) {
  const wanted = new Set(expectedOrder);
  const found = items.filter(
    (i) => !i.archived && i.contentId && wanted.has(i.contentId),
  );
  if (found.length !== expectedOrder.length || found.some((i) => !i.pbi))
    return null;
  return found.map((i) => i.contentId);
}
/**
 * Project でアーカイブ済みの PBI は、画面に「Project 外の親」として出ることがある（親の補完が
 * アーカイブ済みの item も拾うため）。その行は共有手動順の比較から外し、動かす対象・隣にはしない。
 */
export function activeExpectedOrder(items, expectedOrder, movingId, direction) {
  const archived = new Set(
    items.filter((i) => i.archived && i.contentId).map((i) => i.contentId),
  );
  // top の基準は「アーカイブされていない先頭」なので、アーカイブ済みの行が先頭にあっても止めない。
  const neighbor =
    direction === "top"
      ? null
      : laneNeighbor(expectedOrder, movingId, direction);
  if (archived.has(movingId) || (neighbor && archived.has(neighbor)))
    throw new LaneOrderError(409, "lane_archived");
  return expectedOrder.filter((id) => !archived.has(id));
}
const same = (a, b) =>
  !!a && a.length === b.length && a.every((v, i) => v === b[i]);
/**
 * 送る移動を決める。前提（表示中の順）が Project と違えば 409 conflict。
 * 上へ: 隣の PBI の直前の（アーカイブされていない）項目の後ろへ。無ければ afterId なし＝Project の先頭へ。
 * 先頭へ（top）: 上へと同じ置き方を、隣ではなく表示中の先頭の PBI に向けて使う。表示していない
 *   PBI やタスクを Project の先頭まで追い越さない（フィルター外の順を変えないため）。
 * 下へ: 隣の PBI の後ろへ。
 */
export function planLaneMove(items, expectedOrder, movingId, direction) {
  const expected = activeExpectedOrder(
    items,
    expectedOrder,
    movingId,
    direction,
  );
  const neighbor = laneNeighbor(expected, movingId, direction);
  if (!same(relativeOrder(items, expected), expected))
    throw new LaneOrderError(409, "conflict");
  const moving = items.find((i) => i.contentId === movingId && !i.archived);
  if (direction === "down")
    return {
      itemId: moving.itemId,
      afterId: items.find((i) => i.contentId === neighbor && !i.archived)
        .itemId,
    };
  const at = items.findIndex((i) => i.contentId === neighbor && !i.archived);
  const before = items
    .slice(0, at)
    .reverse()
    .find((i) => !i.archived);
  return { itemId: moving.itemId, afterId: before ? before.itemId : null };
}
/**
 * 読み直した順で、表示中の PBI が動かした後の順（入れ替え後・先頭へ移した後）になっているか。
 * 送った後に基準の PBI がアーカイブされるなどで判定できなければ false（例外は外へ出さない。
 * 書き込み済みかもしれない応答を、送っていない失敗として返さないため）。
 */
export function laneMoveApplied(items, expectedOrder, movingId, direction) {
  try {
    const expected = activeExpectedOrder(
      items,
      expectedOrder,
      movingId,
      direction,
    );
    return same(
      relativeOrder(items, expected),
      movedOrder(expected, movingId, direction),
    );
  } catch {
    return false;
  }
}
