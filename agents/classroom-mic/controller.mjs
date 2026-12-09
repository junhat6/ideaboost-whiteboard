// 教室のマイク（#266）の聞き取りの開始と停止の判断。入出力（中継・音声認識・録音）は deps から受け取る。
// 守ること: 進行役が「教室のマイク」で音声入力を始めた回（session）の間だけマイクを開いて送る。
// それ以外の間は録音の処理を起動しない（音を一切送らない）。1 回は 30 分まで。
// 回の途中で音声認識やマイクの読み取りが切れたら、同じ回の中で自動でつなぎ直す（2026-12-07、続けて 5 回まで）。
// つなぎ直しの間の音は 5 秒まで貯めて、つながったら送る。時間切れ・回数の上限・設定の誤りで止まった回は自動でやり直さない。

export const VOICE_MAX_MS = 30 * 60_000;
/** 進行役の画面が切れたとき（止めたのではないとき）に、つなぎ直しを待つ時間。 */
export const GRACE_MS = 45_000;
/** 続けて失敗してよい回数（音声の一時トークンは 1 日の回数をチームで共有するので、無限には回さない）。 */
export const RETRY_MAX = 5;
const RETRY_BASE_MS = 1000;
/** これだけ聞き取りが続いたら、失敗の数を数え直す。 */
const STEADY_MS = 60_000;
/** つなぎ直しの間に貯める音（100ms × 50 = 5 秒）。 */
const BUFFER_CHUNKS = 50;
const BEAT_MS = 10_000;
/** つなぎ直しても直らない失敗（その回は止める）。 */
const FATAL = new Set([
  "mic_missing",
  "voice_daily_limit",
  "voice_not_configured",
  "device_not_allowed",
]);

/**
 * @param {{
 *   sendLive: (m: object) => boolean,
 *   voiceToken: () => Promise<{ok: boolean, data: any}>,
 *   openRecognizer: (o: {token: any, terms: string[], onPartial: (t: string) => void, onCommitted: (t: string) => void, onOpen: () => void, onFail: (code: string) => void}) => {send: (pcm: Buffer) => void, close: () => void},
 *   startCapture: (o: {onData: (pcm: Buffer) => void, onExit: () => void}) => {stop: () => void},
 *   log?: (m: string) => void,
 *   onActive?: (active: boolean) => void,
 *   setTimeout?: typeof setTimeout, clearTimeout?: typeof clearTimeout, now?: () => number,
 * }} deps
 */
export function createController(deps) {
  const log = deps.log ?? (() => {});
  const later = deps.setTimeout ?? setTimeout;
  const cancel = deps.clearTimeout ?? clearTimeout;
  const now = deps.now ?? Date.now;
  /**
   * @type {null | {session: string, terms: string[], rec: any, open: boolean, capture: any, limit: any, grace: any,
   *   retry: any, failures: number, listeningSince: number, beatAt: number, buffer: Buffer[], stopped: boolean}}
   */
  let cur = null;
  const done = new Set(); // 止まった回（時間切れ・失敗）。同じ回を自動でやり直さない。
  // 読むはずのマイク（MIC_SOURCE）が教室の PC から見えない（USB が抜けている）。2026-12-09 に実機で起きた。
  // 待機中から進行役の画面へ伝え、押す前に分かるようにする。見えないまま始まった回は、音声の一時トークンを使わずに止める。
  let missing = false;

  function report(state, session, error) {
    deps.sendLive({
      t: "mic-state",
      state,
      ...(session ? { session } : {}),
      ...(error ? { error } : {}),
    });
  }

  function closeRec(c) {
    const rec = c.rec;
    c.rec = null;
    c.open = false;
    try {
      rec?.close();
    } catch {
      /* 閉じている */
    }
  }
  function stopCapture(c) {
    const capture = c.capture;
    c.capture = null;
    try {
      capture?.stop();
    } catch {
      /* 止まっている */
    }
  }

  function stop(state = "idle", error) {
    const c = cur;
    if (!c) return;
    cur = null;
    c.stopped = true;
    cancel(c.limit);
    cancel(c.grace);
    cancel(c.retry);
    stopCapture(c);
    closeRec(c);
    c.buffer = [];
    log(`stopped ${state}${error ? " " + error : ""}`);
    report(state, c.session, error);
    deps.onActive?.(false);
  }

  /** 回を止める失敗（やり直さない）。 */
  function fail(c, code) {
    if (cur !== c) return;
    done.add(c.session);
    stop("error", code);
  }

  /** 音声認識・マイクの読み取りが切れた。回の中でつなぎ直す（続けての失敗が上限を超えたら止める）。 */
  function drop(c, code, part) {
    if (cur !== c || c.stopped) return;
    if (part === "rec") closeRec(c);
    else stopCapture(c);
    // しばらく聞き取れていたなら、たまの切断として数え直す。
    if (c.listeningSince && now() - c.listeningSince >= STEADY_MS)
      c.failures = 0;
    c.listeningSince = 0;
    c.failures++;
    if (c.failures > RETRY_MAX) return fail(c, code);
    log(`reconnecting ${code} ${c.failures}`);
    report("reconnecting", c.session, code);
    if (c.retry) return; // もう一方のつなぎ直しを待っている
    c.retry = later(
      () => {
        c.retry = null;
        if (cur !== c) return;
        if (!c.rec) void connectRec(c);
        if (!c.capture && c.open) openCapture(c);
      },
      RETRY_BASE_MS * 2 ** (c.failures - 1),
    );
  }

  function openCapture(c) {
    if (c.capture || c.stopped) return;
    c.capture = deps.startCapture({
      onData: (pcm) => {
        if (c.stopped) return;
        if (c.open && c.rec) {
          c.rec.send(pcm);
          if (now() - c.beatAt >= BEAT_MS) {
            c.beatAt = now();
            deps.sendLive({ t: "beat" });
          }
        } else {
          // 音声認識をつなぎ直している間の音は貯めておく（話の途中で切れても、つながれば続きから送る）。
          c.buffer.push(pcm);
          if (c.buffer.length > BUFFER_CHUNKS) c.buffer.shift();
        }
      },
      onExit: () => drop(c, "mic_unavailable", "capture"),
    });
    listening(c);
  }

  function listening(c) {
    if (!c.open || !c.capture || c.stopped) return;
    c.listeningSince = now();
    for (const pcm of c.buffer.splice(0)) c.rec.send(pcm);
    log("listening");
    report("listening", c.session);
  }

  async function connectRec(c) {
    let r;
    try {
      r = await deps.voiceToken();
    } catch {
      r = { ok: false, data: {} };
    }
    if (c.stopped || cur !== c) return;
    if (!r.ok) {
      const code = safeCode(r.data?.error) || "voice_unavailable";
      if (FATAL.has(code)) return fail(c, code);
      return drop(c, code, "rec");
    }
    const rec = deps.openRecognizer({
      token: r.data,
      terms: c.terms,
      onPartial: (text) => {
        if (!c.stopped && c.rec === rec)
          deps.sendLive({
            t: "heard",
            kind: "partial",
            text,
            session: c.session,
          });
      },
      onCommitted: (text) => {
        if (!c.stopped && c.rec === rec)
          deps.sendLive({
            t: "heard",
            kind: "commit",
            text,
            session: c.session,
          });
      },
      onFail: (code) => {
        if (c.rec === rec) drop(c, code, "rec");
      },
      onOpen: () => {
        if (c.stopped || c.rec !== rec) return;
        c.open = true;
        // 初めて音声認識につながってから、マイクを開く。30 分はそこから数える。
        if (!c.limit)
          c.limit = later(() => {
            done.add(c.session);
            stop("idle", "time_limit");
          }, VOICE_MAX_MS);
        if (c.capture) listening(c);
        else openCapture(c);
      },
    });
    c.rec = rec;
  }

  function start(session, terms) {
    stop("idle");
    if (missing) {
      done.add(session);
      log("stopped error mic_missing");
      report("error", session, "mic_missing");
      return;
    }
    const c = {
      session,
      terms,
      rec: null,
      open: false,
      capture: null,
      limit: null,
      grace: null,
      retry: null,
      failures: 0,
      listeningSince: 0,
      beatAt: 0,
      buffer: [],
      stopped: false,
    };
    cur = c;
    log("starting");
    deps.onActive?.(true);
    void connectRec(c);
  }

  return {
    /** 中継から届いた「今の回」。session が null なら、進行役が教室のマイクを使っていない。 */
    listen({ session, terms = [], ended = false }) {
      if (session) {
        if (cur?.session === session) {
          cancel(cur.grace);
          cur.grace = null;
          return;
        }
        if (done.has(session)) return;
        start(session, Array.isArray(terms) ? terms : []);
        return;
      }
      if (!cur) return;
      if (ended) return stop("idle");
      if (!cur.grace) {
        const session = cur.session;
        // 待っても戻らなかった回は終わりにする（後で同じ印が届いても、人が押し直すまで再開しない）。
        cur.grace = later(() => {
          done.add(session);
          stop("idle", "host_gone");
        }, GRACE_MS);
      }
    },
    /** 中継につなぎ直したとき。聞き取り中・つなぎ直し中なら、その状態を伝え直す。 */
    reconnected() {
      if (!cur) {
        if (missing) report("idle", null, "mic_missing");
        return;
      }
      if (cur.open && cur.capture) report("listening", cur.session);
      else if (cur.failures) report("reconnecting", cur.session);
    },
    /** 読むマイクが見えるか（待機中に定期的に確かめた結果）。変わったときだけ伝える（回の間は回の状態を優先）。 */
    present(ok) {
      if (missing === !ok) return;
      missing = !ok;
      log(missing ? "mic missing" : "mic present");
      if (!cur) report("idle", null, missing ? "mic_missing" : undefined);
    },
    stop,
    get session() {
      return cur?.session ?? null;
    },
    get capturing() {
      return !!cur?.capture;
    },
  };
}

const safeCode = (v) =>
  typeof v === "string" && /^[a-z_]{1,40}$/.test(v) ? v : "";
