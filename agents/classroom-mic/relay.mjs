// 教室のマイク（#266）と中継（/api/daily/live）とのつながり。つなぐ・見張る・つなぎ直すだけを持つ。
// 守ること: つながっていない間は、必ずつなぎ直しの予定がある（どの切れ方でも止まらない）。
//
// 2026-12-09 に実機で、つなぎ直しの WebSocket が「接続中」のまま close も error も来ずに 40 分以上止まった
// （TCP の接続も予定のタイマーも無い）。それまでの見張りは「一度でも ack が届いた接続」だけを見ていたので、
// 返事の来ない接続中の WebSocket を誰も片付けず、つなぎ直しが永久に止まっていた。いまは:
//   - hello が HELLO_MS 届かない接続は、捨ててつなぎ直す
//   - つないだ後も、何も届かない時間が SILENT_MS を超えたら、捨ててつなぎ直す（ack の有無を問わない）
//   - 見張りのたびに「つながっていない・予定も無い」を見つけたら予定を立て直す

/** hello を待つ時間。 */
export const HELLO_MS = 15_000;
/** つないだ後、中継から何も届かなくてよい時間（中継は 20 秒おきの生存通知に ack を返す）。 */
export const SILENT_MS = 50_000;
const RETRY_BASE_MS = 2000;
const RETRY_MAX_MS = 300_000;

/**
 * @param {{
 *   open: () => {readyState: number, send: (s: string) => void, close: (code?: number, reason?: string) => void,
 *     onmessage: any, onclose: any, onerror: any},
 *   onHello: (m: any) => void,
 *   onMessage: (m: any) => void,
 *   onDown: () => void,
 *   log?: (m: string) => void,
 *   setTimeout?: typeof setTimeout, clearTimeout?: typeof clearTimeout, now?: () => number,
 * }} deps
 */
export function createRelay(deps) {
  const log = deps.log ?? (() => {});
  const later = deps.setTimeout ?? setTimeout;
  const cancel = deps.clearTimeout ?? clearTimeout;
  const now = deps.now ?? Date.now;
  /** @type {any} */
  let live = null;
  let ready = false; // hello が届いた
  let since = 0; // この接続を始めた時刻
  let heardAt = 0; // 最後に何かが届いた時刻
  let retry = 0;
  /** @type {any} */
  let timer = null;

  function schedule() {
    if (timer) return;
    const wait = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** retry++);
    timer = later(() => {
      timer = null;
      connect();
    }, wait);
  }

  /** この接続を捨てる（二度目以降と、もう捨てた接続は何もしない）。 */
  function drop(ws, why) {
    if (!ws || ws !== live) return;
    live = null;
    ready = false;
    log(`disconnected ${why}`);
    try {
      ws.close(4001, String(why).slice(0, 60));
    } catch {
      /* 閉じている */
    }
    deps.onDown();
    schedule();
  }

  function connect() {
    if (timer) {
      cancel(timer);
      timer = null;
    }
    if (live) return;
    let ws;
    try {
      ws = deps.open();
    } catch {
      log("disconnected open_failed");
      return schedule();
    }
    live = ws;
    ready = false;
    since = heardAt = now();
    ws.onmessage = (e) => {
      if (live !== ws) return;
      heardAt = now();
      let m;
      try {
        m = JSON.parse(String(e.data));
      } catch {
        return;
      }
      if (m?.t === "hello") {
        ready = true;
        retry = 0;
        deps.onHello(m);
      } else if (ready) deps.onMessage(m);
    };
    ws.onerror = () => {};
    ws.onclose = (e) => {
      if (live !== ws) return;
      // 同じ token の別の常駐に置き換えられたときは、取り合わないよう長く待つ。
      if (e?.reason === "replaced") retry = Math.max(retry, 7);
      drop(ws, e?.code ?? "closed");
    };
  }

  return {
    connect,
    /** 中継へ送る（つながっていなければ false）。 */
    send(m) {
      if (!live || !ready || live.readyState !== 1) return false;
      try {
        live.send(JSON.stringify(m));
        return true;
      } catch {
        return false;
      }
    },
    /** 見張り（20 秒おき）。切れた接続を捨て、つながっていなければつなぎ直しの予定を必ず置く。 */
    watch() {
      if (live) {
        if (!ready && now() - since > HELLO_MS) drop(live, "no_hello");
        else if (ready && now() - heardAt > SILENT_MS)
          drop(live, `silent ${Math.round((now() - heardAt) / 1000)}s`);
      }
      if (!live) schedule();
    },
    /** 今の接続を閉じてつなぎ直す（日付が変わったとき）。 */
    reconnect(why) {
      retry = 0;
      if (live) drop(live, why);
      else schedule();
    },
    get connected() {
      return !!live && ready;
    },
  };
}
