import test from "node:test";
import assert from "node:assert/strict";
import {
  DailyLiveHub,
  HOST_TIMEOUT_MS,
  type LiveSocket,
  type LiveState,
} from "../worker/daily-live.ts";
import { createWorker } from "../worker/index.ts";

// 同じ日の画面どうしの中継（ADR 028 改訂 3）が今後も守る契約:
// 進行役は 1 日に 1 画面・番と字幕は進行役だけが流せる・字幕は保存しない・
// 進行役が切れたり生存通知が途絶えたら代われる・会員の同じ origin からだけつなげる。

class FakeSocket implements LiveSocket {
  inbox: Record<string, unknown>[] = [];
  attachment: unknown = null;
  closed = false;
  send(m: string) {
    this.inbox.push(JSON.parse(m));
  }
  close() {
    this.closed = true;
  }
  serializeAttachment(v: unknown) {
    this.attachment = structuredClone(v);
  }
  deserializeAttachment() {
    return structuredClone(this.attachment);
  }
  last(t?: string) {
    return [...this.inbox].reverse().find((m) => !t || m.t === t);
  }
}
class FakeState implements LiveState {
  sockets: { ws: FakeSocket; tags: string[] }[] = [];
  alarmAt = 0;
  acceptWebSocket(ws: LiveSocket, tags: string[]) {
    this.sockets.push({ ws: ws as FakeSocket, tags });
  }
  getWebSockets(tag?: string) {
    return this.sockets
      .filter((s) => !s.ws.closed && (!tag || s.tags.includes(tag)))
      .map((s) => s.ws);
  }
  ensureAlarm(at: number) {
    if (!this.alarmAt || this.alarmAt > at) this.alarmAt = at;
  }
}
function hub() {
  let now = Date.parse("2026-12-03T00:30:00Z");
  let n = 0;
  const state = new FakeState();
  const h = new DailyLiveHub(
    state,
    () => now,
    () => "c" + ++n,
  );
  const join = (user: string, date = "2026-12-03") => {
    const ws = new FakeSocket();
    h.join(ws, user, date);
    return ws;
  };
  const say = (ws: FakeSocket, m: object) => h.message(ws, JSON.stringify(m));
  return {
    h,
    state,
    join,
    say,
    tick: (ms: number) => (now += ms),
  };
}

test("進行役は 1 日に 1 画面。番と字幕は進行役だけが同じ日の他の画面へ流せる", () => {
  const { join, say } = hub();
  const a = join("member:alice");
  const b = join("member:bob");
  const other = join("member:bob", "2026-12-02");
  assert.deepEqual(a.last("hello"), { t: "hello", you: "c1", host: null });

  say(a, { t: "claim", phase: "alice" });
  assert.deepEqual(b.last("host"), {
    t: "host",
    host: { id: "c1", user: "member:alice", phase: "alice" },
  });
  assert.equal(other.last("host"), undefined, "別の日の画面には届かない");

  // 見ている画面は進行役を奪えず、番も字幕も流せない。
  say(b, { t: "claim", phase: "bob" });
  assert.equal(b.last()?.t, "denied");
  const before = a.inbox.length;
  say(b, { t: "phase", phase: "bob" });
  say(b, { t: "caption", phase: "bob", lines: ["x"], partial: "" });
  assert.equal(a.inbox.length, before);

  say(a, { t: "phase", phase: "bob" });
  assert.deepEqual(b.last(), { t: "phase", phase: "bob" });
  assert.equal(a.last()?.t, "host", "自分の送った番は自分へ返さない");
  const late = join("member:bob");
  assert.equal(
    (late.last("hello")?.host as { phase: string }).phase,
    "bob",
    "後から開いた画面にも今の番を伝える",
  );

  say(a, {
    t: "caption",
    phase: "bob",
    lines: ["1", "2", "3", "4", "x".repeat(1000)],
    partial: "話している途中",
  });
  const c = b.last("caption") as { lines: string[]; partial: string };
  assert.deepEqual(c.lines.slice(0, 2), ["3", "4"]);
  assert.equal(c.lines[2].length, 400);
  assert.equal(c.partial, "話している途中");
  // 字幕はどこにも持たない（ソケットの attachment にも残さない）。
  assert.ok(!JSON.stringify(a.attachment).includes("話している途中"));
  assert.equal(other.last("caption"), undefined);

  // 不正な番の名前・長すぎる・JSON でないものは流さない。
  const n = b.inbox.length;
  say(a, { t: "phase", phase: "../x" });
  say(a, { t: "caption", phase: "bob", lines: ["y".repeat(5000)] });
  say(a, "not json");
  assert.equal(b.inbox.length, n);
});

test("進行役が止める・切れる・生存通知が途絶えると、他の画面が代われる", () => {
  const { h, state, join, say, tick } = hub();
  const a = join("member:alice");
  const b = join("member:bob");
  say(a, { t: "claim", phase: "general" });
  say(a, { t: "release" });
  assert.deepEqual(b.last(), { t: "host", host: null });
  say(b, { t: "claim", phase: "general" });
  assert.equal((a.last("host")?.host as { user: string }).user, "member:bob");

  // 切れたら、残った画面へ「いない」を知らせる。
  b.closed = true;
  h.close(b);
  assert.deepEqual(a.last(), { t: "host", host: null });

  // 生存通知が途絶えた進行役は、時間切れで代われる（alarm でも知らせる）。
  say(a, { t: "claim", phase: "alice" });
  const c = join("member:bob");
  tick(HOST_TIMEOUT_MS / 2);
  say(a, { t: "beat" });
  tick(HOST_TIMEOUT_MS / 2 + 1);
  say(c, { t: "claim" });
  assert.equal(c.last()?.t, "denied", "通知が続いていれば譲らない");
  assert.ok(state.alarmAt > 0);
  tick(HOST_TIMEOUT_MS);
  state.alarmAt = 0; // 鳴った alarm は消える
  h.alarm();
  assert.deepEqual(c.last(), { t: "host", host: null });
  say(c, { t: "claim", phase: "bob" });
  assert.equal(
    (a.last("host")?.host as { user: string }).user,
    "member:bob",
    "時間切れの進行役の画面にも、代わったことが届く",
  );
  say(a, { t: "phase", phase: "general" });
  assert.notDeepEqual(c.last(), { t: "phase", phase: "general" });
});

test("同じタブのつなぎ直しは古い席から名乗り直せる。別のタブ・別の人は断る", () => {
  const { join, say } = hub();
  const old = join("member:alice");
  say(old, { t: "claim", phase: "bob", tab: "tab00001" });
  const viewer = join("member:bob");
  // 古い接続の close が DO に届く前に、同じタブが新しい接続で名乗る。
  const again = join("member:alice");
  say(again, { t: "claim", tab: "tab00002" });
  assert.equal(again.last()?.t, "denied", "別のタブは断る");
  const thief = join("member:bob");
  say(thief, { t: "claim", tab: "tab00001" });
  assert.equal(thief.last()?.t, "denied", "別の人は同じ印でも断る");
  say(again, { t: "claim", tab: "tab00001" });
  assert.deepEqual(viewer.last(), {
    t: "host",
    host: { id: again.last("hello")!.you, user: "member:alice", phase: "bob" },
  });
  // 古い席はもう進行役ではない（番も字幕も流せない）。
  const n = viewer.inbox.length;
  say(old, { t: "phase", phase: "carol" });
  assert.equal(viewer.inbox.length, n);
});

test("alarm は一番早い進行役の期限に合わせ、別の日の生存通知で先へ延ばさない。流す回数と日付の範囲を絞る", () => {
  const { h, state, join, say, tick } = hub();
  const a = join("member:alice", "2026-12-03");
  const b = join("member:bob", "2026-12-02");
  const watcher = join("member:carol", "2026-12-02");
  say(a, { t: "claim" });
  say(b, { t: "claim" });
  const first = state.alarmAt;
  tick(10_000);
  say(a, { t: "beat" }); // b は通知が途絶えた
  assert.equal(state.alarmAt, first, "早い alarm を後ろへずらさない");
  tick(HOST_TIMEOUT_MS);
  state.alarmAt = 0;
  const next = h.alarm();
  assert.deepEqual(watcher.last(), { t: "host", host: null });
  assert.ok(next > 0, "残った進行役のために鳴らし直す");

  const viewer = join("member:carol", "2026-12-03");
  for (let i = 0; i < 30; i++)
    say(a, { t: "caption", phase: "alice", lines: [String(i)], partial: "" });
  assert.equal(
    viewer.inbox.filter((m) => m.t === "caption").length,
    20,
    "1 秒に 20 回まで",
  );

  const far = (date: string) =>
    h.accept(
      new Request("https://x/api/daily/live?date=" + date, {
        headers: { "x-verified-user-id": "member:alice", Upgrade: "websocket" },
      }),
    ).status;
  assert.equal(far("9999-12-31"), 400);
  assert.equal(far("2026-13-45"), 400);
});

test("記録の保存は、その日を開いている画面へ知らせる（並び・第一責任は全員へ）", () => {
  const { h, join } = hub();
  const a = join("member:alice");
  const old = join("member:bob", "2026-12-01");
  h.notify("2026-12-03", { t: "entry", login: "alice", entry: { rev: 2 } });
  assert.deepEqual(a.last(), {
    t: "entry",
    login: "alice",
    entry: { rev: 2 },
    date: "2026-12-03",
  });
  assert.equal(old.last("entry"), undefined);
  h.notify(null, { t: "changed" });
  assert.deepEqual(old.last(), { t: "changed" });
});

const env = (extra: object = {}) =>
  ({
    APP_ORIGIN: "https://board.example",
    ASSETS: { fetch: async () => new Response("page") },
    MEMBER_DIRECTORY: JSON.stringify({ alice: ["a@example.com"] }),
    ...extra,
  }) as any;
const upgrade = (
  path = "/api/daily/live?date=2026-12-03",
  headers: Record<string, string> = {},
) =>
  new Request("https://board.example" + path, {
    headers: {
      Upgrade: "websocket",
      Origin: "https://board.example",
      ...headers,
    },
  });

test("中継には会員だけが同じ origin からつなげる（service token・他サイト・公開モードは閉じる）", async () => {
  const seen: Request[] = [];
  const DAILY = {
    getByName: () => ({
      fetch: async (r: Request) => {
        seen.push(r);
        return new Response("relay");
      },
    }),
  };
  const member = createWorker(
    async () => ({ id: "member:alice", email: "a@example.com" }),
    async () => null,
    async () => null,
  );
  const ok = await member.fetch(
    upgrade("/api/daily/live?date=2026-12-03", {
      "x-verified-user-id": "member:mallory",
    }),
    env({ DAILY }),
  );
  assert.equal(await ok.text(), "relay");
  assert.equal(seen[0].headers.get("x-verified-user-id"), "member:alice");

  const status = async (r: Request, w = member, e = env({ DAILY })) =>
    (await w.fetch(r, e)).status;
  assert.equal(
    await status(upgrade(undefined, { Origin: "https://evil.example" })),
    403,
  );
  assert.equal(
    await status(
      new Request("https://board.example/api/daily/live?date=2026-12-03"),
    ),
    426,
  );
  assert.equal(await status(upgrade("/api/daily/live?date=x")), 400);
  assert.equal(
    await status(upgrade("/api/daily/live?date=2026-12-03&x=1")),
    400,
  );
  const service = createWorker(
    async () => ({ id: "service:ci-smoke", email: "", service: true as const }),
    async () => null,
    async () => null,
  );
  assert.equal(
    await status(
      upgrade(),
      service,
      env({ DAILY, DAILY_SERVICE_SMOKE: "true" }),
    ),
    403,
  );
  const path = "/b/" + "a".repeat(48);
  const anon = createWorker(
    async () => {
      throw Error("no auth in public");
    },
    async () => null,
    async () => null,
  );
  assert.equal(
    await status(
      upgrade(path + "/api/daily/live?date=2026-12-03"),
      anon,
      env({
        DAILY,
        AUTH_MODE: "public-temporary",
        PUBLIC_PATH: path,
        PUBLIC_LIMITER: { limit: async () => ({ success: true }) },
      }),
    ),
    404,
  );
  assert.equal(seen.length, 1);
});
