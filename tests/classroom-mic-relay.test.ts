import test from "node:test";
import assert from "node:assert/strict";
import {
  createRelay,
  HELLO_MS,
  SILENT_MS,
} from "../agents/classroom-mic/relay.mjs";

// 教室のマイク（agents/classroom-mic/relay.mjs）が今後も守る契約: 中継とつながっていない間は、どの切れ方でも
// 必ずつなぎ直しの予定がある。2026-12-09 に実機で、つなぎ直しの WebSocket が「接続中」のまま close も error も
// 来ずに止まり、その日は教室のマイクが「つながっていません」のままになった。

type Sock = {
  readyState: number;
  sent: string[];
  closed: boolean;
  send: (s: string) => void;
  close: () => void;
  onmessage: ((e: { data: string }) => void) | null;
  onclose: ((e: { code: number; reason?: string }) => void) | null;
  onerror: (() => void) | null;
};

function rig() {
  const socks: Sock[] = [];
  const timers: { at: number; fn: () => void; id: number }[] = [];
  const logs: string[] = [];
  let now = 0;
  let id = 0;
  let downs = 0;
  const hellos: unknown[] = [];
  const relay = createRelay({
    open: () => {
      const s: Sock = {
        readyState: 0,
        sent: [],
        closed: false,
        send: (m) => void s.sent.push(m),
        close: () => void (s.closed = true),
        onmessage: null,
        onclose: null,
        onerror: null,
      };
      socks.push(s);
      return s;
    },
    onHello: (m: unknown) => void hellos.push(m),
    onMessage: () => {},
    onDown: () => void downs++,
    log: (m: string) => void logs.push(m),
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
    const end = now + ms;
    for (;;) {
      const due = timers
        .filter((t) => t.at <= end)
        .sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      now = due.at;
      timers.splice(timers.indexOf(due), 1);
      due.fn();
    }
    now = end;
  };
  // 見張り（本物は 20 秒おきの setInterval）を回しながら時間を進める。
  const run = (ms: number) => {
    for (let t = 0; t < ms; t += 20_000) {
      tick(20_000);
      relay.watch();
    }
  };
  const hello = (s: Sock) => {
    s.readyState = 1;
    s.onmessage!({ data: JSON.stringify({ t: "hello", you: "x" }) });
  };
  return {
    relay,
    socks,
    logs,
    hellos,
    tick,
    run,
    hello,
    downs: () => downs,
    pending: () => timers.length,
  };
}

test("教室のマイクの中継: 接続中のまま返事が来ない接続を捨ててつなぎ直す（close が来なくても止まらない）", () => {
  const r = rig();
  r.relay.connect();
  r.hello(r.socks[0]);
  assert.equal(r.relay.connected, true);

  // 中継が黙った（ack も来ない）: 捨ててつなぎ直す。
  r.run(SILENT_MS + 10_000);
  assert.equal(r.socks[0].closed, true);
  assert.ok(r.logs.some((l) => l.startsWith("disconnected silent")));
  assert.equal(r.downs(), 1);
  r.tick(2000);
  assert.equal(r.socks.length, 2, "つなぎ直した");

  // 新しい接続は「接続中」のまま close も error も来ない（12/9 の実機の止まり方）。
  r.run(HELLO_MS + 20_000);
  assert.equal(r.socks[1].closed, true, "hello の来ない接続は捨てる");
  assert.ok(r.socks.length >= 3, "またつなぎ直す");
  assert.ok(r.logs.some((l) => l.startsWith("disconnected no_hello")));

  // 何回続いても、つながっていない間は必ず次の予定がある。
  for (let i = 0; i < 10; i++) {
    r.run(HELLO_MS + 20_000);
    assert.ok(r.pending() > 0 || !r.socks.at(-1)!.closed);
  }
  // 戻れば、つながりも待ち時間も元に戻る。
  const before = r.socks.length;
  r.tick(300_000); // 待ち時間（最大 5 分）がたてば、次の接続を始めている
  assert.equal(r.socks.length, before + 1);
  const last = r.socks.at(-1)!;
  assert.equal(last.closed, false);
  r.hello(last);
  assert.equal(r.relay.connected, true);
  assert.equal(r.hellos.length, 2);
});

test("教室のマイクの中継: 切れたら（close が届けば）すぐつなぎ直し、古い接続の遅れた close では二重につながない", () => {
  const r = rig();
  r.relay.connect();
  r.hello(r.socks[0]);
  r.socks[0].onclose!({ code: 1006 });
  assert.equal(r.downs(), 1);
  r.tick(2000);
  assert.equal(r.socks.length, 2);
  // 古い接続の close がもう一度届いても、今の接続には関係しない。
  r.socks[0].onclose!({ code: 1006 });
  r.tick(10_000);
  assert.equal(r.socks.length, 2);
  assert.equal(r.downs(), 1);
  // 届いている間は捨てない。
  r.hello(r.socks[1]);
  for (let i = 0; i < 10; i++) {
    r.tick(20_000);
    r.socks[1].onmessage!({ data: JSON.stringify({ t: "ack" }) });
    r.relay.watch();
  }
  assert.equal(r.socks[1].closed, false);
  assert.equal(r.relay.send({ t: "beat" }), true);
});
