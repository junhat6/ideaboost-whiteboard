// デイリーの画面どうしの中継（ADR 028 改訂 3）。同じ日の /daily を開いている全員へ、
// 進行役の画面が選んだ番・聞こえている言葉（字幕）・記録の更新を WebSocket で流す。
// 字幕は中継するだけで保存しない（ログにも出さない）。番は進行役のソケットの attachment にだけ持つ
// （DO が休んでも消えず、進行役がいなくなれば消える）。記録の正本は従来どおり /api/daily の DO の保存。

/** Hibernation の WebSocket のうち、ここで使う部分。 */
export interface LiveSocket {
  send(message: string): void;
  close(code?: number, reason?: string): void;
  serializeAttachment(value: unknown): void;
  deserializeAttachment(): unknown;
}
/** DurableObjectState のうち、ここで使う部分（試験では作り物を渡す）。 */
export interface LiveState {
  acceptWebSocket(ws: LiveSocket, tags: string[]): void;
  getWebSockets(tag?: string): LiveSocket[];
  /** at までに alarm が鳴るようにする（もっと早い alarm があればそのまま。beat ごとに書き込まない）。 */
  ensureAlarm(at: number): void | Promise<void>;
}

interface Seat {
  id: string; // 接続ごとの id（同じ人の 2 つのタブも分ける）
  user: string; // 検証済みの利用者（member:<login>）
  date: string;
  host: boolean;
  beat: number; // 進行役の最後の生存通知
  phase: string | null; // 進行役が選んでいる番
  tab: string; // 進行役のタブの印（同じタブがつなぎ直したら、古い席から名乗り直せる）
}

export const HOST_TIMEOUT_MS = 30_000; // これだけ生存通知が無い進行役は、いないものとして代われる
const MESSAGE_MAX = 4096;
const SEATS_PER_DATE = 40;
const CAPTION_LINES = 3;
const CAPTION_CHARS = 400;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const PHASE = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;
const TAB = /^[a-z0-9]{8,32}$/;
const DATE_SPAN_MS = 400 * 86_400_000; // 保存期間（180 日）より広く、ありえない日付は閉じる
const RELAY_PER_SECOND = 20; // 進行役から流す字幕・番の 1 秒の上限

const seatOf = (ws: LiveSocket) => ws.deserializeAttachment() as Seat | null;
const clip = (v: unknown) =>
  typeof v === "string" ? v.slice(0, CAPTION_CHARS) : "";

export class DailyLiveHub {
  constructor(
    private state: LiveState,
    private now: () => number = Date.now,
    private newId: () => string = () =>
      crypto.randomUUID().replace(/-/g, "").slice(0, 16),
  ) {}

  /** Worker が認証・Origin・日付を確かめた後の Upgrade 要求を受ける。 */
  accept(request: Request): Response {
    const user = request.headers.get("x-verified-user-id");
    const date = new URL(request.url).searchParams.get("date") ?? "";
    if (!user)
      return Response.json({ error: "sign_in_required" }, { status: 401 });
    if (
      !DATE.test(date) ||
      !(Math.abs(Date.parse(date + "T00:00:00Z") - this.now()) <= DATE_SPAN_MS)
    )
      return Response.json({ error: "invalid_date" }, { status: 400 });
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket")
      return Response.json({ error: "upgrade_required" }, { status: 426 });
    if (this.state.getWebSockets(date).length >= SEATS_PER_DATE)
      return Response.json({ error: "too_many_viewers" }, { status: 429 });
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.join(server as unknown as LiveSocket, user, date);
    return new Response(null, { status: 101, webSocket: client });
  }

  /** 接続を受け入れ、今の進行役と番を伝える（試験からも呼ぶ）。 */
  join(ws: LiveSocket, user: string, date: string) {
    const seat: Seat = {
      id: this.newId(),
      user,
      date,
      host: false,
      beat: 0,
      phase: null,
      tab: "",
    };
    this.state.acceptWebSocket(ws, [date]);
    ws.serializeAttachment(seat);
    this.send(ws, { t: "hello", you: seat.id, host: this.hostView(date) });
  }

  message(ws: LiveSocket, raw: string | ArrayBuffer) {
    const seat = seatOf(ws);
    if (!seat || typeof raw !== "string" || raw.length > MESSAGE_MAX) return;
    let m: Record<string, unknown>;
    try {
      m = JSON.parse(raw);
    } catch {
      return;
    }
    if (!m || typeof m !== "object") return;
    const now = this.now();
    switch (m.t) {
      case "claim": {
        // 進行役は 1 日に 1 画面。いる間は譲らない（見ている人が番や欄を動かして発表を崩さないため）。
        // ただし同じ人の同じタブがつなぎ直した（古い接続の close がまだ届かない）ときは、古い席から名乗り直せる。
        const tab = typeof m.tab === "string" && TAB.test(m.tab) ? m.tab : "";
        const current = this.liveHost(seat.date);
        const prior = current && seatOf(current);
        if (current && current !== ws) {
          if (!tab || prior?.user !== seat.user || prior?.tab !== tab) {
            this.send(ws, { t: "denied", host: this.hostView(seat.date) });
            return;
          }
          prior.host = false;
          current.serializeAttachment(prior);
        }
        this.dropStale(seat.date);
        seat.host = true;
        seat.beat = now;
        seat.tab = tab;
        seat.phase = this.phase(m.phase) ?? prior?.phase ?? seat.phase;
        ws.serializeAttachment(seat);
        void this.state.ensureAlarm(now + HOST_TIMEOUT_MS + 1000);
        this.broadcast(seat.date, {
          t: "host",
          host: this.hostView(seat.date),
        });
        return;
      }
      case "release": {
        if (!seat.host) return;
        seat.host = false;
        seat.phase = null;
        ws.serializeAttachment(seat);
        this.broadcast(seat.date, { t: "host", host: null });
        return;
      }
      case "beat": {
        if (!seat.host) return;
        seat.beat = now;
        ws.serializeAttachment(seat);
        void this.state.ensureAlarm(now + HOST_TIMEOUT_MS + 1000);
        return;
      }
      case "phase": {
        const phase = this.phase(m.phase);
        if (!seat.host || !phase || this.flooded(ws, now)) return;
        seat.phase = phase;
        seat.beat = now;
        ws.serializeAttachment(seat);
        this.broadcast(seat.date, { t: "phase", phase }, ws);
        return;
      }
      case "caption": {
        // 字幕は保存しない。進行役から同じ日の他の画面へ流すだけ。
        const phase = this.phase(m.phase);
        if (!seat.host || !phase || this.flooded(ws, now)) return;
        const lines = Array.isArray(m.lines)
          ? m.lines.slice(-CAPTION_LINES).map(clip)
          : [];
        this.broadcast(
          seat.date,
          { t: "caption", phase, lines, partial: clip(m.partial) },
          ws,
        );
        return;
      }
    }
  }

  close(ws: LiveSocket) {
    const seat = seatOf(ws);
    try {
      ws.close(1000, "bye");
    } catch {
      /* 閉じ済み */
    }
    if (seat?.host) {
      seat.host = false;
      ws.serializeAttachment(seat);
      this.broadcast(seat.date, { t: "host", host: null }, ws);
    }
  }

  /** 生存通知が途絶えた進行役を外し、他の画面に「代われる」ことを伝える。 */
  alarm() {
    const dates = new Set<string>();
    let next = 0;
    for (const ws of this.state.getWebSockets()) {
      const seat = seatOf(ws);
      if (!seat?.host) continue;
      if (this.stale(seat)) dates.add(seat.date);
      else {
        const at = seat.beat + HOST_TIMEOUT_MS + 1000;
        next = next ? Math.min(next, at) : at;
      }
    }
    for (const date of dates) {
      this.dropStale(date);
      this.broadcast(date, { t: "host", host: this.hostView(date) });
    }
    if (next) void this.state.ensureAlarm(next);
  }

  /** 記録の保存が済んだことを、その日を開いている画面へ知らせる（date が null なら全員）。 */
  notify(date: string | null, payload: Record<string, unknown>) {
    if (date) this.broadcast(date, { ...payload, date });
    else for (const ws of this.state.getWebSockets()) this.send(ws, payload);
  }

  // 送信の回数はメモリーだけで数える（休んだら数え直してよい。attachment に毎回書かない）。
  private counts = new WeakMap<LiveSocket, { second: number; n: number }>();
  private flooded(ws: LiveSocket, now: number) {
    const second = Math.floor(now / 1000);
    const c = this.counts.get(ws);
    if (!c || c.second !== second) {
      this.counts.set(ws, { second, n: 1 });
      return false;
    }
    return ++c.n > RELAY_PER_SECOND;
  }
  private phase(v: unknown) {
    return typeof v === "string" && PHASE.test(v) ? v : null;
  }
  private stale(seat: Seat) {
    return this.now() - seat.beat > HOST_TIMEOUT_MS;
  }
  private liveHost(date: string) {
    return (
      this.state.getWebSockets(date).find((ws) => {
        const s = seatOf(ws);
        return s?.host && !this.stale(s);
      }) ?? null
    );
  }
  private dropStale(date: string) {
    for (const ws of this.state.getWebSockets(date)) {
      const s = seatOf(ws);
      if (s?.host && this.stale(s)) {
        s.host = false;
        s.phase = null;
        ws.serializeAttachment(s);
      }
    }
  }
  private hostView(date: string) {
    const ws = this.liveHost(date);
    const s = ws && seatOf(ws);
    return s ? { id: s.id, user: s.user, phase: s.phase } : null;
  }
  private broadcast(date: string, payload: unknown, except?: LiveSocket) {
    for (const ws of this.state.getWebSockets(date))
      if (ws !== except) this.send(ws, payload);
  }
  private send(ws: LiveSocket, payload: unknown) {
    try {
      ws.send(JSON.stringify(payload));
    } catch {
      /* 切れたソケットは close で片付く */
    }
  }
}
