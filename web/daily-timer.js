// デイリーの経過時間（D、#142）。表示だけを決める純粋な関数で、GitHub へは何も書かず読み取りも増やさない。
//
// 状態は { start, speaker, speakerStart }（時刻は epoch ms）。speaker は担当者の絞り込みの値で、
// "" は「全員」（話している人を決めていない）。同じタブの再読み込みで続きから計れるよう、
// 呼び出し側が sessionStorage に置く。壊れた値は読まなかったことにして、勝手に計り始めない。

// デイリースクラムの枠（15 分）。超えたら「超過」と文言で知らせる（色だけにしない）。
export const DAILY_LIMIT_MS = 15 * 60 * 1000;

/** @param {number} ms */
export function clockText(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(total / 60),
    seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

/**
 * @param {unknown} value
 * @param {number} now
 * @returns {{start: number, speaker: string, speakerStart: number} | null}
 */
export function parseTimer(value, now) {
  if (!value || typeof value !== "object") return null;
  const { start, speaker, speakerStart } = /** @type {any} */ (value);
  // 未来の開始・12 時間より前の開始は、時計のずれか消し忘れ。続きとして見せない。
  const valid = (t) =>
    Number.isFinite(t) && t <= now + 1000 && now - t < 12 * 3600 * 1000;
  if (!valid(start) || typeof speaker !== "string") return null;
  return {
    start,
    speaker,
    speakerStart:
      valid(speakerStart) && speakerStart >= start ? speakerStart : start,
  };
}

/**
 * 担当者の絞り込みが変わったら、話している人の時間を数え直す。同じなら同じ状態を返す。
 * @param {{start: number, speaker: string, speakerStart: number}} timer
 * @param {string} speaker
 * @param {number} now
 */
export function withSpeaker(timer, speaker, now) {
  if (timer.speaker === speaker) return timer;
  return { ...timer, speaker, speakerStart: now };
}

/**
 * @param {{start: number, speaker: string, speakerStart: number}} timer
 * @param {number} now
 * @param {string} speakerName 読み上げ用の名前（「全員」のときは使わない）
 */
export function timerView(timer, now, speakerName = "") {
  const elapsed = Math.max(0, now - timer.start),
    over = elapsed >= DAILY_LIMIT_MS,
    total = clockText(elapsed),
    lap = timer.speaker ? clockText(now - timer.speakerStart) : null;
  const label =
    `デイリーの経過 ${total}` +
    (over
      ? `（15分を ${clockText(elapsed - DAILY_LIMIT_MS)} 超過）`
      : "（枠 15分）") +
    (lap ? `、${speakerName || timer.speaker} ${lap}` : "");
  return { total, over, lap, label };
}
