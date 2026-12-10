import { DurableObject } from "cloudflare:workers";
import { createHandler } from "../server/github.mjs";
import { BoardReader, withReadInvalidation } from "./reader";
import { MutationCoordinator } from "./coordinator";
import { BurnHistory } from "./burndown";
import { TeamNotesStore } from "./team-notes";
import { MeetingsBudgetStore } from "./meetings-budget";
import { WorkTraceStore, type Verdict } from "./work-trace";
import { GoalCountStore, type GoalDay, type GoalKind } from "./goal-counts";
import {
  CLEAR_UNDO_MS,
  DailyScrumStore,
  type DailyQuotaKind,
} from "./daily-scrum";
import { DailyLiveHub, type LiveSocket } from "./daily-live";
import {
  DailySheetQueue,
  type SheetResult,
  type SheetRowInput,
} from "./daily-sheet";
import { ScrumStore, type ScrumSql } from "./scrum-store";
import { parseSchoolCalendar } from "../web/daily-school-days.js";
import type { Env } from "./index";
export { default } from "./index";
export class HistoryCoordinator extends DurableObject<Env> {
  private history: BurnHistory;
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const handler = createHandler();
    this.history = new BurnHistory(ctx.storage, async (options) => {
      const response = await handler(
        new Request(
          `https://internal/api/burndown${options?.comments ? "?comments=1" : ""}`,
          {
            headers: { "x-verified-user-id": "history-observer" },
          },
        ),
        env,
      );
      return (
        response ??
        Response.json({ error: "observation_unavailable" }, { status: 503 })
      );
    });
  }
  fetch(request: Request) {
    return this.history.fetch(request);
  }
  alarm() {
    return this.history.alarm();
  }
}
/** 内部の照会で渡すコメント id の列（"1,2,3"）。数でないものは捨てる。 */
function commentIds(value: string | null) {
  return (value ?? "")
    .split(",")
    .slice(0, 100)
    .map(Number)
    .filter((id) => Number.isSafeInteger(id) && id > 0);
}
export class IssueCoordinator extends DurableObject<Env> {
  private coordinator: MutationCoordinator;
  private reader: BoardReader;
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const handler = createHandler();
    this.reader = new BoardReader(
      (request) => handler(request, env),
      async (request) => {
        const url = new URL(request.url);
        url.pathname = "/api/scope";
        url.search = "";
        return (await handler(new Request(url, request), env))!;
      },
    );
    this.coordinator = new MutationCoordinator(ctx.storage, (request) =>
      handler(request, env),
    );
  }
  async fetch(request: Request) {
    const path = new URL(request.url).pathname;
    if (path === "/internal/read-invalidation" && request.method === "POST") {
      const value = await request.json<{ id: string; begin: boolean }>();
      if (
        typeof value.id !== "string" ||
        value.id.length > 80 ||
        typeof value.begin !== "boolean"
      )
        return new Response(null, { status: 400 });
      const accepted = this.reader.invalidate(value.id, value.begin);
      return new Response(null, { status: accepted ? 204 : 503 });
    }
    if (path === "/api/board" && request.method === "GET")
      return this.reader.fetch(request);
    // 付箋への Issue の結び付けの照合（ADR 019）。Worker の内部からだけ届く（外の経路は転送しない）。
    if (path === "/internal/note-issued" && request.method === "GET")
      return Response.json({ issued: await this.coordinator.issued() });
    // 自分が投稿したコメント id（#184）。Worker の内部からだけ届く（外の経路は転送しない）。
    // ボードから付けたリアクション（#232）も、表示中のコメント id（ids、最大 100）について一緒に返す。
    if (path === "/internal/comments-owned" && request.method === "GET") {
      const user = request.headers.get("x-verified-user-id") ?? "";
      return Response.json({
        ids: await this.coordinator.ownedComments(user),
        reactions: await this.coordinator.reactionsFor(
          user,
          commentIds(new URL(request.url).searchParams.get("ids")),
        ),
      });
    }
    const reader = this.env.MUTATIONS!.getByName(
      "engineer-first/idea-boost:board-reader",
    );
    const id = crypto.randomUUID();
    const invalidate = (begin: boolean) =>
      reader.fetch(
        new Request("https://internal/internal/read-invalidation", {
          method: "POST",
          body: JSON.stringify({ id, begin }),
        }),
      );
    return withReadInvalidation(
      () => this.coordinator.fetch(request),
      invalidate,
    );
  }
}
/** チームの付箋。ボード 1 枚につき 1 つ。GitHub には書かない。 */
export class TeamNotesCoordinator extends DurableObject<Env> {
  private store: TeamNotesStore;
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.store = new TeamNotesStore(ctx.storage);
  }
  fetch(request: Request) {
    return this.store.fetch(request);
  }
}
/** 会議まとめの Workers AI の 1 日の予算（ADR 015）。全体で 1 つ。Worker の内部から RPC でだけ呼ぶ。 */
export class MeetingsBudget extends DurableObject<Env> {
  private store: MeetingsBudgetStore;
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.store = new MeetingsBudgetStore(ctx.storage);
  }
  reserve(day: string, estimate: number) {
    return this.store.reserve(day, estimate);
  }
  settle(day: string, estimate: number, actual: number) {
    return this.store.settle(day, estimate, actual);
  }
}
/** デイリースクラムの記録（ADR 028）。全体で 1 つ。GitHub には書かない。 */
export class DailyScrumCoordinator extends DurableObject<Env> {
  private store: DailyScrumStore;
  private live: DailyLiveHub;
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // 学校のカレンダー（secret）は出し直しで変わるので、DO の寿命の間だけ読んだ形を使い回す。
    const calendar = parseSchoolCalendar(env.SCHOOL_CALENDAR ?? "");
    this.store = new DailyScrumStore(
      ctx.storage,
      undefined,
      undefined,
      () => calendar,
    );
    this.live = new DailyLiveHub({
      acceptWebSocket: (ws, tags) =>
        ctx.acceptWebSocket(ws as unknown as WebSocket, tags),
      getWebSockets: (tag) => ctx.getWebSockets(tag) as unknown as LiveSocket[],
      ensureAlarm: (at) => this.ensureAlarm(at),
    });
  }
  private async ensureAlarm(at: number) {
    const current = await this.ctx.storage.getAlarm();
    if (current === null || current > at) await this.ctx.storage.setAlarm(at);
  }
  async fetch(request: Request) {
    if (new URL(request.url).pathname === "/api/daily/live")
      return this.live.accept(request);
    if (request.method !== "POST") return this.store.fetch(request);
    // 保存が済んだら、同じ日を開いている画面へ知らせる（本文は会員にだけ届く。字幕と違い記録は保存済みのもの）。
    // 写しを読むのを待たずに queue へ入れる（届いた順に処理する）。
    const copy = request.clone().text();
    const response = await this.store.fetch(request);
    const raw = await copy.catch(() => "");
    if (response.status === 200) {
      try {
        const op = JSON.parse(raw) as { op?: string; date?: string };
        const body = (await response.clone().json()) as {
          entry?: unknown;
          alreadyProcessed?: boolean;
        };
        if (!body.alreadyProcessed) {
          if (op.op === "entry" && body.entry)
            this.live.notify(op.date!, {
              t: "entry",
              login: (op as { login?: string }).login,
              entry: body.entry,
            });
          else if (op.op === "clear" || op.op === "clear-undo") {
            // 全部の画面で手元の下書き・聞こえた言葉を捨てさせる（消した発言を整え直して戻さない）。
            this.live.notify(op.date!, { t: "cleared" });
            // 控えは元に戻せる時間を過ぎたら、書き込みが無くても消す。
            if (op.op === "clear")
              await this.ensureAlarm(Date.now() + CLEAR_UNDO_MS + 1000);
          } else if (op.op === "settings" || op.op === "duties")
            this.live.notify(null, { t: "changed" });
          else if (typeof op.date === "string")
            this.live.notify(op.date, { t: "changed" });
        }
      } catch {
        /* 知らせられなくても保存の結果はそのまま返す */
      }
    }
    return response;
  }
  webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    this.live.message(ws as unknown as LiveSocket, message);
  }
  webSocketClose(ws: WebSocket) {
    this.live.close(ws as unknown as LiveSocket);
  }
  webSocketError(ws: WebSocket) {
    this.live.close(ws as unknown as LiveSocket);
  }
  async alarm() {
    // 鳴っている最中の getAlarm は今の alarm を返しうるので、ここでは比べずに次の時刻を直接置く。
    const host = this.live.alarm();
    const backup = await this.store.purgeClearBackup();
    const next = [host, backup ? backup + 1000 : 0].filter(Boolean);
    if (next.length) await this.ctx.storage.setAlarm(Math.min(...next));
  }
  /** AI・音声の 1 日の回数の上限（全体）。Worker の内部から RPC でだけ呼ぶ。 */
  reserve(kind: DailyQuotaKind, day: string, limit: number, amount = 1) {
    return this.store.reserve(kind, day, limit, amount);
  }
  /**
   * 管理簿へ入れる頼み（ADR 031）。名前 "engineer-first/idea-boost:daily-sheet" のインスタンスでだけ使う
   * （デイリーの記録のインスタンスとは storage が別）。Worker の内部から RPC でだけ呼ぶ。
   */
  private sheet?: DailySheetQueue;
  private sheetQueue() {
    return (this.sheet ??= new DailySheetQueue(this.ctx.storage));
  }
  sheetEnqueue(
    requestId: string,
    date: string,
    rows: SheetRowInput[],
    by: string,
  ) {
    return this.sheetQueue().enqueue(requestId, date, rows, by);
  }
  sheetStatus(q: { id?: string; date?: string }) {
    return this.sheetQueue().status(q);
  }
  sheetClaim() {
    return this.sheetQueue().claim();
  }
  sheetFinish(id: string, result: SheetResult) {
    return this.sheetQueue().finish(id, result);
  }
}
/** 作業の跡（PDCA の P と A、2026-12-07）。全体で 1 つ。Worker の内部から RPC でだけ呼ぶ。GitHub には書かない。 */
export class WorkTraceCoordinator extends DurableObject<Env> {
  private store: WorkTraceStore;
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.store = new WorkTraceStore(ctx.storage);
    this.goals = new GoalCountStore(ctx.storage);
  }
  private goals: GoalCountStore;
  /** 利用の数（PostHog の送り先から、2026-12-08）。同じ DO に置く（作業の跡の C）。 */
  recordGoal(uuid: string, kind: GoalKind, at: number) {
    return this.goals.record(uuid, kind, at);
  }
  backfillGoals(days: GoalDay[], before: string) {
    return this.goals.backfill(days, before);
  }
  recentGoals(days?: number) {
    return this.goals.recent(days);
  }
  firstGoalDay() {
    return this.goals.firstDay();
  }
  links() {
    return this.store.links();
  }
  setLink(pr: number, pbi: number | null) {
    return this.store.setLink(pr, pbi);
  }
  saveAiLinks(entries: { pr: number; pbi: number | null }[]) {
    return this.store.saveAiLinks(entries);
  }
  reserveAi(day: string, limit?: number) {
    return this.store.reserveAi(day, limit);
  }
  retro(milestone: number) {
    return this.store.retro(milestone);
  }
  saveRetro(milestone: number, day: string, lines: string[]) {
    return this.store.saveRetro(milestone, day, lines);
  }
  setVerdict(milestone: number, day: string, index: number, verdict: Verdict) {
    return this.store.setVerdict(milestone, day, index, verdict);
  }
}
/**
 * 学校のスクラムの記録（ADR 032）。全体で 1 つ。SQLite に Sprint・PBI・Task・重み・Status と変更の履歴を持つ。
 * GitHub には書かない。Worker の内部から RPC でだけ呼ぶ（/bot/scrum・/api/scrum・/mcp）。
 */
export class ScrumCoordinator extends DurableObject<Env> {
  private store: ScrumStore;
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.store = new ScrumStore({
      sql: ctx.storage.sql as unknown as ScrumSql,
      transactionSync: (fn) => ctx.storage.transactionSync(fn),
    });
  }
  read(q: { sprint?: number; body?: boolean } = {}) {
    return this.store.read(q);
  }
  apply(actor: string, requestId: unknown, ops: unknown) {
    return this.store.apply(actor, requestId, ops);
  }
  history(q: { since?: number; limit?: number } = {}) {
    return this.store.history(q);
  }
  flow(sprint: number) {
    return this.store.flow(sprint);
  }
  baseline(sprint: number) {
    return this.store.baseline(sprint);
  }
  members() {
    return this.store.members();
  }
  setAvatar(login: string, images: Partial<Record<string, Uint8Array>>) {
    return this.store.setAvatar(login, images);
  }
  clearAvatar(login: string) {
    return this.store.clearAvatar(login);
  }
  avatar(login: string, size: number) {
    return this.store.avatar(login, size);
  }
}
