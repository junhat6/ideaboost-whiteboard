// 教室のマイク（#266）の聞き取りの開始と停止の判断。入出力（中継・音声認識・録音）は deps から受け取る。
// 守ること: 進行役が「教室のマイク」で音声入力を始めた回（session）の間だけマイクを開いて送る。
// それ以外の間は録音の処理を起動しない（音を一切送らない）。1 回は 30 分まで。止まった回は自動でやり直さない。

export const VOICE_MAX_MS = 30 * 60_000;
/** 進行役の画面が切れたとき（止めたのではないとき）に、つなぎ直しを待つ時間。 */
export const GRACE_MS = 45_000;
const BEAT_MS = 10_000;

/**
 * @param {{
 *   sendLive: (m: object) => boolean,
 *   voiceToken: () => Promise<{ok: boolean, data: any}>,
 *   openRecognizer: (o: {token: any, terms: string[], onPartial: (t: string) => void, onCommitted: (t: string) => void, onOpen: () => void, onFail: (code: string) => void}) => {send: (pcm: Buffer) => void, close: () => void},
 *   startCapture: (o: {onData: (pcm: Buffer) => void, onExit: () => void}) => {stop: () => void},
 *   log?: (m: string) => void,
 *   setTimeout?: typeof setTimeout, clearTimeout?: typeof clearTimeout, now?: () => number,
 * }} deps
 */
export function createController(deps) {
  const log = deps.log ?? (() => {});
  const later = deps.setTimeout ?? setTimeout;
  const cancel = deps.clearTimeout ?? clearTimeout;
  const now = deps.now ?? Date.now;
  /** @type {null | {session: string, rec: any, capture: any, limit: any, grace: any, beatAt: number, stopped: boolean}} */
  let cur = null;
  const done = new Set(); // 止まった回（時間切れ・失敗）。同じ回を自動でやり直さない。

  function report(state, session, error) {
    deps.sendLive({
      t: "mic-state",
      state,
      ...(session ? { session } : {}),
      ...(error ? { error } : {}),
    });
  }

  function stop(state = "idle", error) {
    const c = cur;
    if (!c) return;
    cur = null;
    c.stopped = true;
    cancel(c.limit);
    cancel(c.grace);
    try {
      c.capture?.stop();
    } catch {
      /* 止まっている */
    }
    try {
      c.rec?.close();
    } catch {
      /* 閉じている */
    }
    log(`stopped ${state}${error ? " " + error : ""}`);
    report(state, c.session, error);
  }

  function fail(session, code) {
    if (cur?.session !== session) return;
    done.add(session);
    stop("error", code);
  }

  async function start(session, terms) {
    stop("idle");
    const c = {
      session,
      rec: null,
      capture: null,
      limit: null,
      grace: null,
      beatAt: 0,
      stopped: false,
    };
    cur = c;
    log("starting");
    let r;
    try {
      r = await deps.voiceToken();
    } catch {
      r = { ok: false, data: {} };
    }
    if (c.stopped) return;
    if (!r.ok)
      return fail(session, safeCode(r.data?.error) || "voice_unavailable");
    c.rec = deps.openRecognizer({
      token: r.data,
      terms,
      onPartial: (text) => {
        if (!c.stopped)
          deps.sendLive({ t: "heard", kind: "partial", text, session });
      },
      onCommitted: (text) => {
        if (!c.stopped)
          deps.sendLive({ t: "heard", kind: "commit", text, session });
      },
      onFail: (code) => fail(session, code),
      onOpen: () => {
        if (c.stopped) return;
        // 音声認識につながってから、初めてマイクを開く。
        c.capture = deps.startCapture({
          onData: (pcm) => {
            if (c.stopped) return;
            c.rec.send(pcm);
            if (now() - c.beatAt >= BEAT_MS) {
              c.beatAt = now();
              deps.sendLive({ t: "beat" });
            }
          },
          onExit: () => fail(session, "mic_unavailable"),
        });
        c.limit = later(() => {
          done.add(session);
          stop("idle", "time_limit");
        }, VOICE_MAX_MS);
        log("listening");
        report("listening", session);
      },
    });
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
        void start(session, Array.isArray(terms) ? terms : []);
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
    /** 中継につなぎ直したとき。聞き取り中なら、その状態を伝え直す。 */
    reconnected() {
      if (cur?.capture) report("listening", cur.session);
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
