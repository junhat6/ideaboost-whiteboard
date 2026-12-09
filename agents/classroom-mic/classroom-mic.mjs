#!/usr/bin/env node
// 教室のマイク（#266）。教室の PC に常駐し、作業ボードのデイリーの中継（/api/daily/live）に専用の
// Access service token でつながって待つ。進行役の画面が「教室のマイク」で音声入力を始めたときだけ、
// PipeWire のマイクを読み、音声認識（ElevenLabs）へ送って、聞こえた言葉を中継へ返す。
// 言葉も音も保存しない（ログにも出さない）。同じマイクを使うほかの処理の設定（既定の入力・音量）は変えない。
//
// 設定（環境変数。~/.config/ideaboost-classroom-mic/env、権限 600）:
//   IDEABOOST_ORIGIN         作業ボードの origin（https://...）
//   CF_ACCESS_CLIENT_ID      Access service token（ideaboost-classroom-mic）の Client ID
//   CF_ACCESS_CLIENT_SECRET  同じく Client Secret
//   MIC_SOURCE               読む PipeWire の source の名前（無ければ既定の入力）
//   PAUSE_MEETING_LOGGER     0 にすると、聞き取りの間も meeting-logger を止めない（既定は止める）
import { execFile, spawn } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { createController } from "./controller.mjs";
import { createLoggerPause } from "./pause-logger.mjs";

const ORIGIN = (process.env.IDEABOOST_ORIGIN || "").replace(/\/+$/, "");
const ID = process.env.CF_ACCESS_CLIENT_ID || "";
const SECRET = process.env.CF_ACCESS_CLIENT_SECRET || "";
const SOURCE = process.env.MIC_SOURCE || "";
if (!/^https:\/\/[a-z0-9.-]+$/.test(ORIGIN) || !ID || !SECRET) {
  console.error(
    "IDEABOOST_ORIGIN・CF_ACCESS_CLIENT_ID・CF_ACCESS_CLIENT_SECRET を設定してください",
  );
  process.exit(78); // EX_CONFIG: systemd の再起動で回し続けない
}
const auth = {
  "CF-Access-Client-Id": ID,
  "CF-Access-Client-Secret": SECRET,
  Origin: ORIGIN,
};
const log = (m) => console.log(m); // journal へ。言葉・token・秘密は渡さない
const IDLE_BEAT_MS = 20_000;
const CHUNK = 3200; // 100ms（16kHz・16bit・1ch）

const jstDate = () =>
  new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);

let live = null;
let date = "";
let retry = 0;
let timer = null;
// 中継から最後に何かが届いた時刻と、この接続で生存通知の返事（ack）が届いたか。
// 回線が黙って切れた（相手の close が届かない半開きの）接続は、送っても失敗にならず何分も気づけない。
// 返事が途絶えたら自分で閉じてつなぎ直す（ack を返さない古い Worker では、この判定をしない）。
let heardAt = 0;
let acked = false;
const SILENT_MS = 50_000;

function sendLive(m) {
  if (live?.readyState !== WebSocket.OPEN) return false;
  live.send(JSON.stringify(m));
  return true;
}

// デイリーで教室のマイクを使っている間だけ meeting-logger を止め、終わったら戻す（2026-12-07 オーナー）。
const loggerPause =
  process.env.PAUSE_MEETING_LOGGER === "0"
    ? null
    : createLoggerPause({
        log,
        stateFile: join(
          process.env.XDG_STATE_HOME || join(homedir(), ".local/state"),
          "ideaboost-classroom-mic/paused-units.json",
        ),
        systemctl: (args) =>
          new Promise((resolve) =>
            execFile(
              "systemctl",
              ["--user", ...args],
              { timeout: 60_000 },
              (error, stdout) =>
                resolve({
                  code: error ? Number(error.code) || 1 : 0,
                  stdout: String(stdout || ""),
                }),
            ),
          ),
      });
void loggerPause?.recover();

const controller = createController({
  sendLive,
  log,
  onActive: (on) => void loggerPause?.active(on),
  voiceToken: async () => {
    const r = await fetch(ORIGIN + "/api/daily/voice-token", {
      method: "POST",
      headers: { ...auth, "content-type": "application/json" },
      body: "{}",
      redirect: "manual",
      signal: AbortSignal.timeout(20_000),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) log(`voice-token ${r.status} ${data?.error ?? ""}`);
    return { ok: r.ok && data?.ok === true, data };
  },
  openRecognizer: ({
    token,
    terms,
    onPartial,
    onCommitted,
    onOpen,
    onFail,
  }) => {
    const params = new URLSearchParams({ ...token.params, token: token.token });
    for (const n of terms.slice(0, 30)) params.append("keyterms", n);
    const ws = new WebSocket(
      "wss://api.elevenlabs.io/v1/speech-to-text/realtime?" + params,
    );
    let closed = false;
    ws.onopen = onOpen;
    ws.onmessage = (e) => {
      let m;
      try {
        m = JSON.parse(String(e.data));
      } catch {
        return;
      }
      if (m.message_type === "partial_transcript") onPartial(m.text || "");
      else if (
        m.message_type === "committed_transcript" ||
        m.message_type === "committed_transcript_with_timestamps"
      )
        onCommitted(m.text || "");
      else if (/error/i.test(m.message_type || "")) {
        log(`recognizer ${m.message_type}`);
        onFail("recognizer_error");
      }
    };
    ws.onerror = () => {};
    ws.onclose = () => {
      if (!closed) onFail("recognizer_closed");
    };
    return {
      send(pcm) {
        if (ws.readyState !== WebSocket.OPEN) return;
        ws.send(
          JSON.stringify({
            message_type: "input_audio_chunk",
            audio_base_64: pcm.toString("base64"),
            commit: false,
            sample_rate: 16000,
          }),
        );
      },
      close() {
        closed = true;
        try {
          ws.close();
        } catch {
          /* 閉じている */
        }
      },
    };
  },
  startCapture: ({ onData, onExit }) => {
    // PipeWire（pipewire-pulse）から 16kHz・16bit・1ch で読むだけ。source の設定・音量・既定の入力は変えない。
    const args = [
      "--raw",
      "--format=s16le",
      "--rate=16000",
      "--channels=1",
      "--latency-msec=100",
      "--client-name=ideaboost-classroom-mic",
      "--stream-name=daily",
      ...(SOURCE ? ["--device=" + SOURCE] : []),
    ];
    const child = spawn("parec", args, { stdio: ["ignore", "pipe", "ignore"] });
    let stopped = false;
    let buf = Buffer.alloc(0);
    child.stdout.on("data", (d) => {
      buf = Buffer.concat([buf, d]);
      while (buf.length >= CHUNK) {
        onData(buf.subarray(0, CHUNK));
        buf = buf.subarray(CHUNK);
      }
    });
    child.on("error", () => !stopped && onExit());
    child.on("exit", () => !stopped && onExit());
    return {
      stop() {
        stopped = true;
        child.kill("SIGTERM");
      },
    };
  },
});

// 読むマイク（MIC_SOURCE）が PipeWire に見えるか。USB が抜けると消える（2026-12-09 に実機で起きた）。
// 名前を指定していない（既定の入力を読む）ときは確かめない。聞き取り中は parec の終わりで分かるので確かめない。
function checkSource() {
  if (!SOURCE || controller.capturing) return;
  execFile(
    "pactl",
    ["list", "short", "sources"],
    { timeout: 5000 },
    (error, stdout) => {
      if (error) return; // pactl が答えないときは判断しない（誤って「外れた」と出さない）
      controller.present(
        String(stdout)
          .split("\n")
          .some((line) => line.split("\t")[1] === SOURCE),
      );
    },
  );
}

function connect() {
  clearTimeout(timer);
  date = jstDate();
  const url =
    ORIGIN.replace(/^https:/, "wss:") + "/api/daily/live?date=" + date;
  let ws;
  try {
    ws = new WebSocket(url, { headers: auth });
  } catch {
    return schedule();
  }
  live = ws;
  heardAt = Date.now();
  acked = false;
  ws.onmessage = (e) => {
    heardAt = Date.now();
    let m;
    try {
      m = JSON.parse(String(e.data));
    } catch {
      return;
    }
    if (m.t === "hello") {
      retry = 0;
      log(`connected ${date}`);
      controller.reconnected();
      controller.listen(m);
      checkSource();
    } else if (m.t === "listen") controller.listen(m);
    else if (m.t === "ack") acked = true;
  };
  ws.onerror = () => {};
  ws.onclose = (e) => {
    if (live !== ws) return;
    live = null;
    log(`disconnected ${e.code}`);
    // 中継が切れている間は言葉を届けられない。進行役の画面が切れたときと同じく、待ってから止める。
    controller.listen({ session: null });
    // 別の常駐プログラムに置き換えられた（同じ token で 2 つ動いている）ときは、取り合わないよう長く待つ。
    if (e.reason === "replaced") retry = Math.max(retry, 7);
    schedule();
  };
}
function schedule() {
  clearTimeout(timer);
  // 失敗が続くほど間を空ける（認証の失敗で叩き続けない）。最大 5 分。
  timer = setTimeout(connect, Math.min(300_000, 2000 * 2 ** retry++));
}

setInterval(() => {
  if (live && acked && Date.now() - heardAt > SILENT_MS) {
    // 中継から返事が来ない: 黙って切れた接続を閉じ、つなぎ直す（聞き取り中なら回は猶予の間に戻る）。
    const old = live;
    log("relay silent");
    old.onclose?.({ code: 4001, reason: "silent" });
    try {
      old.close();
    } catch {
      /* 閉じている */
    }
    return;
  }
  sendLive({ t: "beat" });
  checkSource();
  // 日付が変わったら、聞き取っていない間に今日の中継へつなぎ直す。
  if (date !== jstDate() && !controller.session && live) {
    const old = live;
    live = null;
    old.close(1000, "new day");
    connect();
  }
}, IDLE_BEAT_MS);

for (const sig of ["SIGTERM", "SIGINT"])
  process.on(sig, () => {
    controller.stop("idle");
    // 止めていた meeting-logger を戻してから終わる（戻せなくても 20 秒で終わる。次に起きたときに戻す）。
    const done = () => process.exit(0);
    setTimeout(done, 20_000);
    Promise.resolve(loggerPause?.restoreNow()).finally(() =>
      setTimeout(done, 300),
    );
  });

connect();
