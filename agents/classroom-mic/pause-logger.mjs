// デイリーで教室のマイクを使っている間だけ、同じ PC の meeting-logger を止め、終わったら元に戻す（2026-12-07 オーナー）。
// 止めるのは「その時に動いていた」ユニットだけで、戻すのもそれだけ。有効・無効（enable）や設定は変えない。
// 止めている間に常駐プログラムが落ちても戻せるよう、止めたユニットをファイルに書き、次に起きたときに戻す。
import { readFile, writeFile, rm, mkdir } from "node:fs/promises";
import { dirname } from "node:path";

/**
 * 止める順（先に watchdog を止める: 止めた録音を 2 分おきに起こし直すため）。
 * 録音（ffmpeg）と、5 分おきに CPU を 8 スレッド使う文字起こしの両方を止める。
 */
export const LOGGER_UNITS = [
  "meeting-logger-watchdog.timer",
  "meeting-logger-record.timer",
  "meeting-logger-transcribe-live.timer",
  "meeting-logger-record.service",
  "meeting-logger-transcribe-live.service",
];
/** 戻さないユニット（タイマーが次の回に起こす。途中で止めた分はタイマーと夕方の取り直しが拾う）。 */
const LEFT_TO_TIMER = new Set(["meeting-logger-transcribe-live.service"]);
/** 回が終わってから戻すまで待つ時間（押し直し・つなぎ直しのたびに録音を止めたり起こしたりしない）。 */
export const RESUME_DELAY_MS = 2 * 60_000;

/**
 * @param {{
 *   systemctl: (args: string[]) => Promise<{code: number, stdout: string}>,
 *   stateFile: string,
 *   log?: (m: string) => void,
 *   setTimeout?: typeof setTimeout, clearTimeout?: typeof clearTimeout,
 * }} deps
 */
export function createLoggerPause(deps) {
  const log = deps.log ?? (() => {});
  const later = deps.setTimeout ?? setTimeout;
  const cancel = deps.clearTimeout ?? clearTimeout;
  /** @type {string[] | null} 止めたユニット（止めていなければ null） */
  let paused = null;
  let want = false; // 止めておきたいか（最後に届いた回の状態）
  let timer = null;
  let chain = Promise.resolve();
  // 止める・戻すは順に 1 つずつ（systemctl の途中で次の指示が来ても追い越さない）。
  const serial = (fn) => (chain = chain.then(fn, fn));

  async function readSaved() {
    try {
      const v = JSON.parse(await readFile(deps.stateFile, "utf8"));
      return Array.isArray(v?.units)
        ? v.units.filter((u) => LOGGER_UNITS.includes(u))
        : [];
    } catch {
      return [];
    }
  }

  async function pause() {
    if (!want || paused) return;
    const active = [];
    for (const unit of LOGGER_UNITS) {
      const r = await deps.systemctl(["is-active", unit]).catch(() => null);
      const s = r?.stdout.trim();
      if (s === "active" || s === "activating") active.push(unit);
    }
    paused = active;
    if (!active.length) return log("logger idle");
    // 先に書く（止めた直後に落ちても、次に起きたときに戻せる）。
    await mkdir(dirname(deps.stateFile), { recursive: true }).catch(() => {});
    await writeFile(deps.stateFile, JSON.stringify({ units: active })).catch(
      () => {},
    );
    const r = await deps
      .systemctl(["stop", ...active])
      .catch(() => ({ code: 1, stdout: "" }));
    log(
      r.code === 0 ? `logger paused ${active.length}` : "logger pause failed",
    );
  }

  async function resume(units = paused) {
    paused = null;
    const back = (units ?? []).filter((u) => !LEFT_TO_TIMER.has(u)).reverse(); // 録音を起こしてから、タイマー（watchdog は最後）
    if (back.length) {
      const r = await deps
        .systemctl(["start", ...back])
        .catch(() => ({ code: 1, stdout: "" }));
      log(
        r.code === 0 ? `logger resumed ${back.length}` : "logger resume failed",
      );
      if (r.code !== 0) return; // 戻せなかった記録は残す（次に起きたときにもう一度戻す）
    }
    await rm(deps.stateFile, { force: true }).catch(() => {});
  }

  return {
    /** 起きたとき: 前の常駐プログラムが止めたまま落ちていたら戻す。 */
    recover: () =>
      serial(async () => {
        const saved = await readSaved();
        if (saved.length && !want) await resume(saved);
        else if (!saved.length)
          await rm(deps.stateFile, { force: true }).catch(() => {});
      }),
    /** 教室のマイクの回が始まった（true）・終わった（false）。 */
    active(on) {
      want = on;
      cancel(timer);
      timer = null;
      if (on) return serial(pause);
      timer = later(() => {
        timer = null;
        if (!want) serial(() => (paused ? resume() : undefined));
      }, RESUME_DELAY_MS);
      return chain;
    },
    /** 終わるとき: 待たずに戻す。 */
    restoreNow() {
      want = false;
      cancel(timer);
      timer = null;
      return serial(() => (paused ? resume() : undefined));
    },
    get paused() {
      return paused;
    },
  };
}
