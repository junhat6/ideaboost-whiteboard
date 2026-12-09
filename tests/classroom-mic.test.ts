import test from "node:test";
import assert from "node:assert/strict";
import {
  createController,
  GRACE_MS,
  RETRY_MAX,
  VOICE_MAX_MS,
} from "../agents/classroom-mic/controller.mjs";

// 教室のマイク（#266、agents/classroom-mic）が今後も守る契約: 進行役が教室のマイクで始めた回の間だけ
// マイクを開いて送る。回が無い間は録音の処理を起動しない。止めたらすぐ、切れたら少し待って止める。
// 30 分で止め、止まった回（時間切れ・設定の誤り・つなぎ直しの上限）は自動でやり直さない。
// 回の途中で音声認識・マイクの読み取りが切れたら、同じ回の中でつなぎ直し、その間の音を落とさない（2026-12-07）。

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

test("教室のマイク: 進行役が切れたら少し待って止め、戻れば続ける。30 分と回数の上限の回はやり直さない", async () => {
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

test("教室のマイク: 回の途中で音声認識やマイクが切れたら、つなぎ直して続け、その間の音を送る。続けて失敗したら止める", async () => {
  const r = rig();
  r.c.listen({ session: "sess0001" });
  await r.flush();
  r.recognizers[0].opts.onOpen();
  const cap = r.captures[0] as any;
  r.recognizers[0].opts.onFail("recognizer_closed");
  assert.equal(r.recognizers[0].closed, true);
  assert.equal(cap.stopped, false, "マイクは開いたまま");
  assert.deepEqual(r.sent.at(-1), {
    t: "mic-state",
    state: "reconnecting",
    session: "sess0001",
    error: "recognizer_closed",
  });
  // つなぎ直しの間に話した音は貯めておき、つながったら送る。
  cap.onData(Buffer.alloc(3200));
  cap.onData(Buffer.alloc(3200));
  r.tick(1000);
  await r.flush();
  assert.equal(r.tokens(), 2);
  // 切れた後の古い認識からの言葉は流さない。
  r.recognizers[0].opts.onCommitted("古い");
  assert.notEqual((r.sent.at(-1) as any).text, "古い");
  r.recognizers[1].opts.onOpen();
  assert.equal(r.recognizers[1].sent, 2);
  assert.equal(r.captures.length, 1, "マイクは開き直さない");
  assert.deepEqual(r.sent.at(-1), {
    t: "mic-state",
    state: "listening",
    session: "sess0001",
  });

  // マイクの読み取りが止まったら、開き直す。
  cap.onExit();
  assert.equal((r.sent.at(-1) as any).state, "reconnecting");
  r.tick(2000);
  assert.equal(r.captures.length, 2);
  assert.equal((r.sent.at(-1) as any).state, "listening");

  // 続けて失敗が上限を超えたら止め、同じ回は自動でやり直さない。
  for (let i = 0; i < RETRY_MAX; i++) {
    const rec = r.recognizers.at(-1)!;
    rec.opts.onFail("recognizer_error");
    r.tick(60_000);
    await r.flush();
    r.recognizers.at(-1)!.opts.onOpen?.();
  }
  r.recognizers.at(-1)!.opts.onFail("recognizer_error");
  assert.deepEqual(r.sent.at(-1), {
    t: "mic-state",
    state: "error",
    session: "sess0001",
    error: "recognizer_error",
  });
  assert.equal(r.captures.at(-1)!.stopped, true);
  const before = r.tokens();
  r.c.listen({ session: "sess0001" });
  await r.flush();
  assert.equal(r.tokens(), before);
});

test("教室のマイク: 聞き取りの間だけ動いていた meeting-logger を止め、終わって少したったらそれだけを戻す。落ちても次に戻す", async () => {
  const { createLoggerPause, RESUME_DELAY_MS } =
    await import("../agents/classroom-mic/pause-logger.mjs");
  const { mkdtemp, readFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const stateFile = join(
    await mkdtemp(join(tmpdir(), "classroom-mic-")),
    "paused.json",
  );
  const active = new Set([
    "meeting-logger-watchdog.timer",
    "meeting-logger-record.service",
    "meeting-logger-transcribe-live.service",
  ]);
  const calls: string[][] = [];
  const timers: (() => void)[] = [];
  const make = () =>
    createLoggerPause({
      stateFile,
      systemctl: async (args: string[]) => {
        calls.push(args);
        if (args[0] === "is-active")
          return {
            code: 0,
            stdout: active.has(args[1]) ? "active\n" : "inactive\n",
          };
        if (args[0] === "stop") args.slice(1).forEach((u) => active.delete(u));
        if (args[0] === "start") args.slice(1).forEach((u) => active.add(u));
        return { code: 0, stdout: "" };
      },
      setTimeout: ((fn: () => void, ms: number) => {
        assert.equal(ms, RESUME_DELAY_MS);
        timers.push(fn);
        return timers.length;
      }) as unknown as typeof setTimeout,
      clearTimeout: (() => {}) as unknown as typeof clearTimeout,
    });
  const p = make();
  await p.active(true);
  assert.deepEqual(
    calls.filter((c) => c[0] === "stop"),
    [
      [
        "stop",
        "meeting-logger-watchdog.timer",
        "meeting-logger-record.service",
        "meeting-logger-transcribe-live.service",
      ],
    ],
  );
  assert.equal(active.size, 0);
  // 押し直し（すぐ次の回）では止め直さない。
  await p.active(false);
  await p.active(true);
  assert.equal(calls.filter((c) => c[0] === "stop").length, 1);
  assert.equal(calls.filter((c) => c[0] === "start").length, 0);
  // 終わって少したったら、止めたものだけを戻す（文字起こしはタイマーに任せる。enable は触らない）。
  await p.active(false);
  timers.at(-1)!();
  await p.active(false);
  timers.length = 0;
  assert.deepEqual(
    calls.filter((c) => c[0] === "start"),
    [
      [
        "start",
        "meeting-logger-record.service",
        "meeting-logger-watchdog.timer",
      ],
    ],
  );
  assert.ok(!calls.some((c) => c[0] === "enable" || c[0] === "disable"));

  // 止めたまま落ちたら、次に起きたときに戻す。
  await p.active(true);
  assert.ok((await readFile(stateFile, "utf8")).includes("watchdog"));
  calls.length = 0;
  await make().recover();
  assert.deepEqual(calls, [
    ["start", "meeting-logger-record.service", "meeting-logger-watchdog.timer"],
  ]);
  await assert.rejects(readFile(stateFile, "utf8"));
});

test("教室のマイク: 読むマイクが外れたら待機中に伝え、外れたまま始まった回は一時トークンを使わずに止める", async () => {
  // 2026-12-09 に実機で、会議用マイクの USB が抜けたまま常駐だけが「待機中」に見えていた。
  const r = rig();
  r.c.present(false);
  assert.deepEqual(r.sent.at(-1), {
    t: "mic-state",
    state: "idle",
    error: "mic_missing",
  });
  const before = r.sent.length;
  r.c.present(false);
  assert.equal(r.sent.length, before, "変わらなければ送らない");

  r.c.listen({ session: "sess0004" });
  await r.flush();
  assert.equal(r.tokens(), 0, "音声の一時トークンを使わない");
  assert.equal(r.captures.length, 0);
  assert.deepEqual(r.sent.at(-1), {
    t: "mic-state",
    state: "error",
    session: "sess0004",
    error: "mic_missing",
  });

  // 差し直したら待機中に戻る。新しい回は聞き取れる（止まった回は自動でやり直さない）。
  r.c.present(true);
  assert.deepEqual(r.sent.at(-1), { t: "mic-state", state: "idle" });
  r.c.listen({ session: "sess0004" });
  await r.flush();
  assert.equal(r.tokens(), 0);
  r.c.listen({ session: "sess0005" });
  await r.flush();
  assert.equal(r.tokens(), 1);
});
