// デイリーの経過時間（D、#142）。表示だけを決める純粋な関数で、GitHub へは何も書かず読み取りも増やさない。
//
// 状態は { start, speaker, speakerStart, spoken }（時刻は epoch ms）。speaker は担当者の絞り込みの値で、
// "" は「全員」（話している人を決めていない）。spoken は人ごとに話し終えた時間の合計（ms、#145）。同じタブの再読み込みで続きから計れるよう、
// 呼び出し側が sessionStorage に置く。壊れた値は読まなかったことにして、勝手に計り始めない。

// デイリースクラムの枠（15 分）。超えたら「超過」と文言で知らせる（色だけにしない）。
export const DAILY_LIMIT_MS = 15 * 60 * 1000;
// この時間以上話していれば「話した」に数える（#145）。A を連打して通り過ぎた人は数えない。
export const SPOKEN_MIN_MS = 10 * 1000;
const MAX_AGE_MS = 12 * 3600 * 1000;
// 1 人の番の目安（#337）。15 分の枠を全体の連絡・6 人・講評で分けたおおよそで、Jira のスタンドアップの 1 人 2 分と同じ。
// 超えたら番の経過の色と文言を変えるだけで、音は鳴らさず、番も自動では送らない（番の切り替えは人が手で行う）。
export const TURN_TARGET_MS = 2 * 60 * 1000;

/** @typedef {{start: number, speaker: string, speakerStart: number, spoken: Record<string, number>}} Timer */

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
 * @returns {Timer | null}
 */
export function parseTimer(value, now) {
  if (!value || typeof value !== "object") return null;
  const { start, speaker, speakerStart, spoken } = /** @type {any} */ (value);
  // 未来の開始・12 時間より前の開始は、時計のずれか消し忘れ。続きとして見せない。
  const valid = (t) =>
    Number.isFinite(t) && t <= now + 1000 && now - t < MAX_AGE_MS;
  if (!valid(start) || typeof speaker !== "string") return null;
  return {
    start,
    speaker,
    speakerStart:
      valid(speakerStart) && speakerStart >= start ? speakerStart : start,
    spoken: parseSpoken(spoken, now - start),
  };
}

// 話した記録は、経過より長い・負・数でない値を捨てる（壊れた 1 人ぶんで全体を捨てない）。
function parseSpoken(value, elapsed) {
  /** @type {Record<string, number>} */
  const spoken = {};
  if (!value || typeof value !== "object" || Array.isArray(value))
    return spoken;
  for (const [login, ms] of Object.entries(value))
    if (login && Number.isFinite(ms) && ms > 0 && ms <= elapsed + 1000)
      spoken[login] = ms;
  return spoken;
}

/**
 * 担当者の絞り込みが変わったら、話している人の時間を数え直す。同じなら同じ状態を返す。
 * 送られる前の人が話していた時間は spoken に足す（同じ人に戻ってきたら合計で数える）。
 * @param {Timer} timer
 * @param {string} speaker
 * @param {number} now
 */
export function withSpeaker(timer, speaker, now) {
  if (timer.speaker === speaker) return timer;
  const spoken = { ...timer.spoken };
  if (timer.speaker)
    spoken[timer.speaker] =
      (spoken[timer.speaker] || 0) + Math.max(0, now - timer.speakerStart);
  return { ...timer, speaker, speakerStart: now, spoken };
}

/**
 * 話し終えた人と、まだの人（#145）。people は表示中の PBI に作業がある人を A の順に並べたもの。
 * 今話している人は「まだ」に入れない（話し終えるのは送られたとき）。
 * @param {Timer} timer
 * @param {{value: string, name: string}[]} people
 */
export function roundView(timer, people) {
  const done = people.filter(
    (p) => (timer.spoken[p.value] || 0) >= SPOKEN_MIN_MS,
  );
  const waiting = people.filter(
    (p) => !done.includes(p) && p.value !== timer.speaker,
  );
  const count = `${done.length}/${people.length}`;
  const text = !people.length
    ? ""
    : done.length === people.length
      ? `全員話しました ${count}`
      : `話した ${count}` +
        (waiting.length
          ? ` · まだ ${waiting.map((p) => p.name).join("・")}`
          : "");
  return { done: done.length, total: people.length, waiting, text };
}

/**
 * 左の進行に付ける「話した」の印（#337）。話し終えた人（SPOKEN_MIN_MS 以上）にだけ、話した時間の合計を添える。
 * 今話している人は、その番に入る前に話した分だけで数える（初めての番なら付かない。今の経過は時計の側に出る）。
 * @param {Timer} timer
 * @param {string[]} logins
 * @returns {Map<string, string>}
 */
export function spokeMarks(timer, logins) {
  const marks = new Map();
  for (const login of logins) {
    const ms = timer.spoken[login] || 0;
    // 前の番へ戻って話している人も、それまでに話した分の印は残す（押し間違いで戻っても消さない。2026-12-07）。
    if (ms >= SPOKEN_MIN_MS) marks.set(login, `✓ 話した ${clockText(ms)}`);
  }
  return marks;
}

/**
 * @param {Timer} timer
 * @param {number} now
 * @param {string} speakerName 読み上げ用の名前（「全員」のときは使わない）
 */
export function timerView(timer, now, speakerName = "") {
  const elapsed = Math.max(0, now - timer.start),
    over = elapsed >= DAILY_LIMIT_MS,
    total = clockText(elapsed),
    lapMs = timer.speaker ? Math.max(0, now - timer.speakerStart) : null,
    lap = lapMs === null ? null : clockText(lapMs),
    long = lapMs !== null && lapMs >= TURN_TARGET_MS;
  const label =
    `デイリーの経過 ${total}` +
    (over
      ? `（15分を ${clockText(elapsed - DAILY_LIMIT_MS)} 超過）`
      : "（枠 15分）") +
    (lap
      ? `、${speakerName || timer.speaker} ${lap}` +
        (long ? "（目安の 2分を超えました）" : "")
      : "");
  return { total, over, lap, long, label };
}

// 止めたときに残す記録（#156）。1 分未満は押し間違いとして残さない（null）。名前は入れず、数だけ。
export const RECORD_MIN_MS = 60 * 1000;
/**
 * @param {Timer} timer
 * @param {number} now
 * @param {{done: number, total: number}} round 止めた時点の話した人数（roundView の結果）
 */
export function dailyRecord(timer, now, round) {
  const durationMs = Math.floor(now - timer.start);
  if (!(durationMs >= RECORD_MIN_MS)) return null;
  return { durationMs, done: round.done, total: round.total };
}
