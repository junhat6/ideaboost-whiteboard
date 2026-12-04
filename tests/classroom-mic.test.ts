import test from "node:test";
import assert from "node:assert/strict";
import {
  createController,
  GRACE_MS,
  VOICE_MAX_MS,
} from "../agents/classroom-mic/controller.mjs";

// 教室のマイク（#266、agents/classroom-mic）が今後も守る契約: 進行役が教室のマイクで始めた回の間だけ
// マイクを開いて送る。回が無い間は録音の処理を起動しない。止めたらすぐ、切れたら少し待って止める。
// 30 分で止め、止まった回（時間切れ・失敗）は自動でやり直さない。

function rig({ tokenOk = true } = {}) {
  const sent: Record<string, unknown>[] = [];
  const timers: { at: number; fn: () => void; id: number }[] = [];
  let now = 0;
  let id = 0;
  const captures: { stopped: boolean }[] = [];
  const recognizers: {
    opts: Record<string, any>;
    sent: number;
    closed: boolean;
  }[] = [];
  let tokens = 0;
  const c = createController({
    sendLive: (m: Record<string, unknown>) => (sent.push(m), true),
    voiceToken: async () => {
      tokens++;
      return tokenOk
        ? { ok: true, data: { token: "t", params: {} } }
        : { ok: false, data: { error: "voice_daily_limit" } };
    },
    openRecognizer: (opts: Record<string, any>) => {
      const r = { opts, sent: 0, closed: false };
      recognizers.push(r);
      return {
        send: () => void r.sent++,
        close: () => void (r.closed = true),
      };
    },
    startCapture: (o: { onData: (b: Buffer) => void }) => {
      const cap = { stopped: false, ...o };
      captures.push(cap);
      return { stop: () => void (cap.stopped = true) };
    },
    setTimeout: ((fn: () => void, ms: number) => {
      timers.push({ at: now + ms, fn, id: ++id });
      return id;
    }) as unknown as typeof setTimeout,
    clearTimeout: ((t: number) => {
      const i = timers.findIndex((x) => x.id === t);
      if (i >= 0) timers.splice(i, 1);
    }) as unknown as typeof clearTimeout,
    now: () => now,
  });
  const tick = (ms: number) => {
    now += ms;
    for (const t of [...timers].filter((t) => t.at <= now)) {
      timers.splice(timers.indexOf(t), 1);
      t.fn();
    }
  };
  const flush = () => new Promise((r) => setImmediate(r));
  return {
    c,
    sent,
    captures,
    recognizers,
    tick,
    flush,
    tokens: () => tokens,
  };
}

test("教室のマイク: 回が来るまでマイクを開かず、音声認識につながってから開いて送る", async () => {
  const r = rig();
  r.c.listen({ session: null });
  await r.flush();
  assert.equal(r.tokens(), 0);
  assert.equal(r.captures.length, 0, "回が無い間は録音の処理を起動しない");

  r.c.listen({ session: "sess0001", terms: ["アリス"] });
  await r.flush();
  assert.equal(r.tokens(), 1);
  assert.deepEqual(r.recognizers[0].opts.terms, ["アリス"]);
  assert.equal(r.captures.length, 0, "音声認識につながるまでは開かない");
  r.recognizers[0].opts.onOpen();
  assert.equal(r.captures.length, 1);
  assert.deepEqual(r.sent.at(-1), {
    t: "mic-state",
    state: "listening",
    session: "sess0001",
  });
  (r.captures[0] as any).onData(Buffer.alloc(3200));
  assert.equal(r.recognizers[0].sent, 1);
  r.recognizers[0].opts.onCommitted("昨日は企画書");
  assert.deepEqual(r.sent.at(-1), {
    t: "heard",
    kind: "commit",
    text: "昨日は企画書",
    session: "sess0001",
  });

  // 同じ回がもう一度届いても（つなぎ直し）、開き直さない。
  r.c.listen({ session: "sess0001" });
  await r.flush();
  assert.equal(r.tokens(), 1);

  // 止めたらすぐ止める。
  r.c.listen({ session: null, ended: true });
  assert.equal(r.captures[0].stopped, true);
  assert.equal(r.recognizers[0].closed, true);
  assert.deepEqual(r.sent.at(-1), {
    t: "mic-state",
    state: "idle",
    session: "sess0001",
  });
});

test("教室のマイク: 進行役が切れたら少し待って止め、戻れば続ける。30 分と失敗の回はやり直さない", async () => {
  const r = rig();
  r.c.listen({ session: "sess0001" });
  await r.flush();
  r.recognizers[0].opts.onOpen();
  r.c.listen({ session: null });
  r.tick(GRACE_MS - 1);
  r.c.listen({ session: "sess0001" }); // 戻った
  r.tick(GRACE_MS);
  assert.equal(r.captures[0].stopped, false);
  r.c.listen({ session: null });
  r.tick(GRACE_MS);
  assert.equal(r.captures[0].stopped, true);
  assert.deepEqual(r.sent.at(-1), {
    t: "mic-state",
    state: "idle",
    session: "sess0001",
    error: "host_gone",
  });
  r.c.listen({ session: "sess0001" });
  await r.flush();
  assert.equal(
    r.tokens(),
    1,
    "待っても戻らなかった回は、同じ印が来ても再開しない",
  );

  r.c.listen({ session: "sess0002" });
  await r.flush();
  r.recognizers[1].opts.onOpen();
  r.tick(VOICE_MAX_MS);
  assert.equal(r.captures[1].stopped, true);
  assert.deepEqual(r.sent.at(-1), {
    t: "mic-state",
    state: "idle",
    session: "sess0002",
    error: "time_limit",
  });
  r.c.listen({ session: "sess0002" });
  await r.flush();
  assert.equal(r.tokens(), 2, "時間切れの回は自動でやり直さない");

  r.c.listen({ session: "sess0003" });
  await r.flush();
  r.recognizers[2].opts.onOpen();
  r.recognizers[2].opts.onFail("recognizer_closed");
  assert.equal(r.captures[2].stopped, true);
  assert.deepEqual(r.sent.at(-1), {
    t: "mic-state",
    state: "error",
    session: "sess0003",
    error: "recognizer_closed",
  });
  r.c.listen({ session: "sess0003" });
  await r.flush();
  assert.equal(r.tokens(), 3, "失敗した回は自動でやり直さない");

  const limited = rig({ tokenOk: false });
  limited.c.listen({ session: "sess0004" });
  await limited.flush();
  assert.equal(limited.captures.length, 0);
  assert.deepEqual(limited.sent.at(-1), {
    t: "mic-state",
    state: "error",
    session: "sess0004",
    error: "voice_daily_limit",
  });
});
