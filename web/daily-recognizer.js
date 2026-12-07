// 音声認識（ElevenLabs Scribe の realtime）へのつなぎ方（ADR 028）。進行役の画面の音声入力と、
// マイク役の画面（#266）の両方が使う。音はこのタブから音声認識へ直接送り、Worker にも保存先にも置かない。

/** 1 回の聞き取りの上限。過ぎたら止める（音声認識の費用の上限）。 */
export const VOICE_MAX_MS = 30 * 60_000;

/**
 * マイクを開く。deviceId を渡すとそのマイクだけを使う。
 * autoGain: false は、ブラウザに入力の音量（OS の設定）を動かさせない（同じマイクで録音しているほかの処理の設定を変えない）。
 */
export function openMicrophone({ deviceId = "", autoGain } = {}) {
  return navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: true,
      noiseSuppression: true,
      channelCount: 1,
      ...(autoGain === false ? { autoGainControl: false } : {}),
      ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
    },
  });
}

/**
 * 音声認識へつなぎ、マイクの音を 16kHz の PCM で流す。
 * token は POST /api/daily/voice-token の結果（token と params）。keyterms は聞き取りやすくする名前。
 * 返す stop() で止める（止めた後は onFail を呼ばない）。
 */
export function startRecognizer({
  token,
  keyterms = [],
  stream,
  onPartial,
  onCommitted,
  onReady,
  onAudio,
  onFail,
}) {
  const params = new URLSearchParams({ ...token.params, token: token.token });
  for (const n of keyterms) params.append("keyterms", n);
  const ws = new WebSocket(
    "wss://api.elevenlabs.io/v1/speech-to-text/realtime?" + params,
  );
  const ctx = new AudioContext({ sampleRate: 16000 });
  let stopped = false;
  const fail = (code) => {
    if (stopped) return;
    stop();
    onFail?.(code);
  };
  function stop() {
    if (stopped) return;
    stopped = true;
    try {
      ws.close();
    } catch {
      /* 閉じ済み */
    }
    ctx.close?.().catch?.(() => {});
  }
  ws.addEventListener("message", (e) => {
    if (stopped) return;
    let m;
    try {
      m = JSON.parse(e.data);
    } catch {
      return;
    }
    if (m.message_type === "partial_transcript") onPartial?.(m.text || "");
    else if (
      m.message_type === "committed_transcript" ||
      m.message_type === "committed_transcript_with_timestamps"
    )
      onCommitted?.(m.text || "");
    else if (/error/i.test(m.message_type || "")) fail("recognizer_error");
  });
  ws.addEventListener("close", () => fail("recognizer_closed"));
  ws.addEventListener("open", async () => {
    try {
      await ctx.audioWorklet.addModule("daily-pcm-worklet.js");
      if (stopped) return;
      const source = ctx.createMediaStreamSource(stream);
      const node = new AudioWorkletNode(ctx, "pcm16-chunker");
      node.port.onmessage = (e) => {
        if (stopped) return;
        onAudio?.();
        if (ws.readyState !== WebSocket.OPEN) return;
        ws.send(
          JSON.stringify({
            message_type: "input_audio_chunk",
            audio_base_64: base64(e.data),
            commit: false,
            sample_rate: 16000,
          }),
        );
      };
      source.connect(node);
      // 操作から時間がたってから作ると止まった状態で始まることがあるので、動かす。
      await ctx.resume?.();
      onReady?.(ctx);
    } catch {
      fail("audio_failed");
    }
  });
  return { stop };
}

function base64(buffer) {
  const bytes = new Uint8Array(buffer);
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

// 区切りの途中で番を替えたときの切り分け（番を替えた直後の字幕）。確定前の文字と確定した文字は句読点や空白の
// 入り方が違うことがあるので、位置は「句読点・空白を除いた文字の数」で数える。
const MARK = /[\s、。，．,.!?！？…・「」『』（）()]/u;
/** 句読点・空白を除いた文字の数。 */
export function spokenLength(text) {
  let n = 0;
  for (const c of text || "") if (!MARK.test(c)) n++;
  return n;
}
/** 句読点・空白を除いて n 文字より後ろ（先頭の句読点・空白は外す）。 */
export function afterSpoken(text, n) {
  const chars = [...(text || "")];
  let i = 0;
  for (let seen = 0; i < chars.length && seen < n; i++)
    if (!MARK.test(chars[i])) seen++;
  while (i < chars.length && MARK.test(chars[i])) i++;
  return chars.slice(i).join("");
}
