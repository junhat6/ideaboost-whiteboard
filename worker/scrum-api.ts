/**
 * 学校のスクラムの記録の HTTP の入口（ADR 032）。Hono 5 で書く。
 *
 * - `/bot/scrum`: ideaboost bot（mini）用。Access の外に置き、合言葉（secret `SCRUM_BOT_SECRET`、32 文字以上）の
 *   Bearer を持つ要求だけを受ける。無ければ経路ごと 404。1 回の POST で、Sprint を立てる・PBI をまとめて書く・
 *   重みを付ける・Task を足す / 閉じる・並べ替える・最初の重みを残す、と読み直しまでできる。
 * - `/api/scrum`: ログイン済みのメンバー（Access の内側）。今は読むだけ（画面の読み元の切り替えに使う）。
 * - どちらも ScrumCoordinator（DO）の RPC を呼ぶだけで、GitHub には行かない。書き手（actor）は Worker が決める。
 * - 送った本文・合言葉はログに出さない。
 */
import { Hono, type Context } from "hono";
import type {
  ApplyResult,
  FlowPoint,
  ScrumEvent,
  ScrumSnapshot,
  ScrumSprint,
} from "./scrum-store";
import { sprintSummary } from "./scrum-store";

/** DO の RPC のうち、ここで使うもの（試験では ScrumStore を直接渡す）。 */
export interface ScrumBackend {
  read(q: {
    sprint?: number;
    body?: boolean;
  }): ScrumSnapshot | Promise<ScrumSnapshot>;
  apply(
    actor: string,
    requestId: unknown,
    ops: unknown,
  ): ApplyResult | Promise<ApplyResult>;
  history(q: {
    since?: number;
    limit?: number;
  }): ScrumEvent[] | Promise<ScrumEvent[]>;
  flow(
    sprint: number,
  ):
    | { sprint: ScrumSprint; points: FlowPoint[] }
    | null
    | Promise<{ sprint: ScrumSprint; points: FlowPoint[] } | null>;
  baseline(sprint: number): unknown;
  /** アイコンの置き換え・外し（bot だけ、2026-12-10）。 */
  setAvatar?(
    login: string,
    images: Partial<Record<string, Uint8Array>>,
  ): Promise<
    { ok: true; hash: string; changed: boolean } | { ok: false; error: string }
  >;
  clearAvatar?(
    login: string,
  ):
    | { ok: true; changed: boolean }
    | { ok: false; error: string }
    | Promise<{ ok: true; changed: boolean } | { ok: false; error: string }>;
}

export type ScrumBindings = {
  store: () => ScrumBackend;
  /** /bot/scrum の合言葉。32 文字未満・未設定なら /bot/scrum は 404。 */
  botSecret?: string;
  /** /api/scrum の検証済みの利用者（Worker の認証を通ったときだけ）。 */
  member?: string;
  /**
   * レビュー用まとめの理由・反省（#224）を Sprint ごとに読む（bot だけ、読むだけ）。観測 DO の GET /api/review-notes を
   * そのまま呼ぶ（公開範囲の確かめも DO が行う）。無ければ /bot/scrum/review-notes は 503。
   */
  reviewNotes?: (sprint: number) => Promise<Response>;
  /**
   * 学校日程（画面の「学校日程」で選んだ登校日）を Sprint ごとに読む（bot だけ、読むだけ）。観測 DO の
   * GET /api/burndown/schedule をそのまま呼ぶ。無ければ /bot/scrum/schedule は 503。
   */
  schedule?: (sprint: number) => Promise<Response>;
};
type E = { Bindings: ScrumBindings };

export const SCRUM_BOT_PATH = "/bot/scrum";
export const SCRUM_MEMBER_PATH = "/api/scrum";
/** 1 回の書き込みの本文の上限（300 操作 × 本文込みでも収まる幅）。 */
export const SCRUM_BODY_MAX = 512 * 1024;

const STATUS: Record<string, number> = {
  invalid_request: 400,
  invalid_request_id: 400,
  invalid_ops: 400,
  invalid_op: 400,
  invalid_query: 400,
  title_required: 400,
  pbi_required: 400,
  kind_mismatch: 400,
  item_not_found: 404,
  pbi_not_found: 404,
  sprint_not_found: 404,
  plan_not_found: 404,
  conflict: 409,
  ref_taken: 409,
  request_id_reused: 409,
  items_full: 507,
  plan_full: 507,
  member_not_found: 404,
  members_full: 507,
  invalid_image: 400,
};
/** アイコンの本文（base64 の WebP 2 枚）の上限。 */
const AVATAR_BODY_MAX = 256 * 1024;
const LOGIN_PATH = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/;

/** base64 を読む。崩れていれば null。 */
function fromBase64(v: unknown) {
  if (typeof v !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(v)) return null;
  try {
    return Uint8Array.from(atob(v), (ch) => ch.charCodeAt(0));
  } catch {
    return null;
  }
}

/** 合言葉の比較（長さと中身で時間が変わりにくい形）。 */
function sameSecret(given: string, expected: string) {
  const a = new TextEncoder().encode(given),
    b = new TextEncoder().encode(expected);
  let diff = a.length ^ b.length;
  for (let i = 0; i < b.length; i++) diff |= (a[i] ?? 0) ^ b[i];
  return diff === 0;
}

function sprintQuery(c: Context<E>, required: boolean) {
  const v = c.req.query("sprint");
  if (v === undefined) return required ? null : undefined;
  return /^[1-9]\d{0,3}$/.test(v) ? Number(v) : null;
}
const onlyKeys = (c: Context<E>, keys: string[]) =>
  Object.keys(c.req.query()).every((k) => keys.includes(k));

/** 読み出しの形。Sprint ごとの数字のまとめを添える。 */
async function readView(
  store: ScrumBackend,
  sprint: number | undefined,
  body: boolean,
) {
  const snap = await store.read({ sprint, body });
  const numbers = snap.sprints.map((s) => sprintSummary(snap, s.number));
  return { ok: true, ...snap, summary: numbers };
}

function routes(actor: (c: Context<E>) => string, writable: boolean) {
  const r = new Hono<E>();
  r.get("/", async (c) => {
    if (!onlyKeys(c, ["sprint", "body"]))
      return c.json({ ok: false, error: "invalid_query" }, 400);
    const sprint = sprintQuery(c, false);
    const body = c.req.query("body");
    if (sprint === null || (body !== undefined && body !== "0" && body !== "1"))
      return c.json({ ok: false, error: "invalid_query" }, 400);
    return c.json(await readView(c.env.store(), sprint, body !== "0"));
  });
  r.get("/history", async (c) => {
    if (!onlyKeys(c, ["since", "limit"]))
      return c.json({ ok: false, error: "invalid_query" }, 400);
    const since = c.req.query("since") ?? "0",
      limit = c.req.query("limit") ?? "2000";
    if (!/^\d{1,12}$/.test(since) || !/^[1-9]\d{0,5}$/.test(limit))
      return c.json({ ok: false, error: "invalid_query" }, 400);
    const events = await c.env
      .store()
      .history({ since: Number(since), limit: Number(limit) });
    return c.json({ ok: true, events });
  });
  r.get("/flow", async (c) => {
    const sprint = sprintQuery(c, true);
    if (!onlyKeys(c, ["sprint"]) || sprint === null || sprint === undefined)
      return c.json({ ok: false, error: "invalid_query" }, 400);
    const flow = await c.env.store().flow(sprint);
    if (!flow) return c.json({ ok: false, error: "sprint_not_found" }, 404);
    return c.json({ ok: true, ...flow });
  });
  r.get("/baseline", async (c) => {
    const sprint = sprintQuery(c, true);
    if (!onlyKeys(c, ["sprint"]) || sprint === null || sprint === undefined)
      return c.json({ ok: false, error: "invalid_query" }, 400);
    const baseline = await c.env.store().baseline(sprint);
    if (!baseline)
      return c.json({ ok: false, error: "baseline_not_found" }, 404);
    return c.json({ ok: true, baseline });
  });
  r.post("/", async (c) => {
    if (!writable)
      return c.json({ ok: false, error: "method_not_allowed" }, 405);
    if (c.req.url.includes("?"))
      return c.json({ ok: false, error: "invalid_query" }, 400);
    if (!/^application\/json(?:;|$)/i.test(c.req.header("content-type") ?? ""))
      return c.json({ ok: false, error: "json_required" }, 415);
    const raw = await c.req.text();
    if (new TextEncoder().encode(raw).byteLength > SCRUM_BODY_MAX)
      return c.json({ ok: false, error: "body_too_large" }, 413);
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return c.json({ ok: false, error: "invalid_request" }, 400);
    }
    if (!body || typeof body !== "object" || Array.isArray(body))
      return c.json({ ok: false, error: "invalid_request" }, 400);
    const { requestId, ops, read, ...rest } = body as Record<string, unknown>;
    if (Object.keys(rest).length)
      return c.json(
        {
          ok: false,
          error: "invalid_request",
          detail: "使える項目は requestId・ops・read",
        },
        400,
      );
    if (
      read !== undefined &&
      read !== true &&
      !(
        read &&
        typeof read === "object" &&
        Object.keys(read).every((k) => k === "sprint") &&
        /^[1-9]\d{0,3}$/.test(String((read as { sprint?: unknown }).sprint))
      )
    )
      return c.json(
        {
          ok: false,
          error: "invalid_request",
          detail: "read は true か {sprint}",
        },
        400,
      );
    const store = c.env.store();
    let result: ApplyResult;
    try {
      result = await store.apply(actor(c), requestId, ops);
    } catch {
      // 保存が済んだかどうか分からない。自動で送り直さず、読み直して確かめてもらう。
      return c.json(
        {
          ok: false,
          error: "result_unknown",
          ambiguous: true,
          detail: "GET で読み直してから、同じ requestId で送るか決めてください",
        },
        503,
      );
    }
    if (!result.ok) return c.json(result, (STATUS[result.error] ?? 400) as 400);
    if (read === undefined) return c.json(result);
    const sprint =
      read === true ? undefined : Number((read as { sprint: number }).sprint);
    return c.json({
      ...result,
      snapshot: await readView(store, sprint, false),
    });
  });
  return r;
}

/** /bot/scrum と /api/scrum の Hono アプリ。Worker が bindings に store・合言葉・利用者を入れて呼ぶ。 */
export function createScrumApp() {
  const bot = new Hono<E>();
  bot.use(async (c, next) => {
    const secret = c.env.botSecret;
    if (typeof secret !== "string" || secret.length < 32)
      return c.json({ ok: false, error: "not_found" }, 404);
    const auth = c.req.header("authorization") ?? "";
    if (!auth.startsWith("Bearer ") || !sameSecret(auth.slice(7), secret))
      return c.json({ ok: false, error: "unauthorized" }, 401);
    await next();
  });
  // Discord のアイコンの控え（2026-12-10）。mini の同期（scripts/discord-avatars.mjs）が 1 日 1 回、
  // {"images": {"96": "<base64 の WebP>", "192": "…"}} を送る。同じ絵なら書かない。外すのは DELETE。
  bot.put("/avatar/:login", async (c) => {
    const login = c.req.param("login");
    if (!LOGIN_PATH.test(login) || c.req.url.includes("?"))
      return c.json({ ok: false, error: "invalid_request" }, 400);
    if (!/^application\/json(?:;|$)/i.test(c.req.header("content-type") ?? ""))
      return c.json({ ok: false, error: "json_required" }, 415);
    const raw = await c.req.text();
    if (raw.length > AVATAR_BODY_MAX)
      return c.json({ ok: false, error: "body_too_large" }, 413);
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return c.json({ ok: false, error: "invalid_request" }, 400);
    }
    const images = (body as { images?: unknown } | null)?.images;
    if (
      !images ||
      typeof images !== "object" ||
      Object.keys(body as object).length !== 1
    )
      return c.json({ ok: false, error: "invalid_request" }, 400);
    const decoded: Record<string, Uint8Array> = {};
    for (const [k, v] of Object.entries(images)) {
      const b = fromBase64(v);
      if (!b) return c.json({ ok: false, error: "invalid_image" }, 400);
      decoded[k] = b;
    }
    const store = c.env.store();
    if (!store.setAvatar) return c.json({ ok: false, error: "not_found" }, 404);
    const result = await store.setAvatar(login, decoded);
    if (!result.ok) return c.json(result, (STATUS[result.error] ?? 400) as 400);
    return c.json(result);
  });
  bot.delete("/avatar/:login", async (c) => {
    const login = c.req.param("login");
    const store = c.env.store();
    if (!LOGIN_PATH.test(login) || !store.clearAvatar)
      return c.json({ ok: false, error: "invalid_request" }, 400);
    return c.json(await store.clearAvatar(login));
  });
  // レビュー用まとめの理由・反省を読む（2026-12-13、Laminar へ写すため）。読むだけで、書き込みの道は置かない。
  // 合言葉の検査は上の bot.use と同じ（無ければ 404、違えば 401）。/api/scrum（メンバー）には置かない。
  bot.get("/review-notes", async (c) => {
    const sprint = sprintQuery(c, true);
    if (!onlyKeys(c, ["sprint"]) || sprint === null || sprint === undefined)
      return c.json({ ok: false, error: "invalid_query" }, 400);
    if (!c.env.reviewNotes)
      return c.json({ ok: false, error: "review_notes_unavailable" }, 503);
    const r = await c.env.reviewNotes(sprint);
    const body = (await r.json().catch(() => null)) as {
      ok?: boolean;
      fields?: unknown;
    } | null;
    if (r.status === 404)
      return c.json({ ok: false, error: "sprint_not_found" }, 404);
    if (
      !r.ok ||
      body?.ok !== true ||
      !body.fields ||
      typeof body.fields !== "object"
    )
      return c.json({ ok: false, error: "review_notes_unavailable" }, 503);
    return c.json({ ok: true, sprint, notes: body.fields });
  });
  // 学校日程を読む（2026-12-14、Laminar の Sprint の日を登校日に合わせるため）。読むだけで、書き込みの道は置かない。
  bot.get("/schedule", async (c) => {
    const sprint = sprintQuery(c, true);
    if (!onlyKeys(c, ["sprint"]) || sprint === null || sprint === undefined)
      return c.json({ ok: false, error: "invalid_query" }, 400);
    if (!c.env.schedule)
      return c.json({ ok: false, error: "schedule_unavailable" }, 503);
    const r = await c.env.schedule(sprint);
    const body = (await r.json().catch(() => null)) as {
      ok?: boolean;
      schedule?: { schoolDays?: unknown };
    } | null;
    const days = body?.schedule?.schoolDays;
    if (
      !r.ok ||
      body?.ok !== true ||
      !Array.isArray(days) ||
      !days.every((d) => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d))
    )
      return c.json({ ok: false, error: "schedule_unavailable" }, 503);
    return c.json({ ok: true, sprint, schoolDays: [...days].sort() });
  });
  bot.route(
    "/",
    routes(() => "bot", true),
  );
  const member = new Hono<E>();
  member.use(async (c, next) => {
    if (!c.env.member)
      return c.json({ ok: false, error: "sign_in_required" }, 401);
    await next();
  });
  member.route(
    "/",
    routes((c) => c.env.member!, false),
  );
  const app = new Hono<E>();
  app.route(SCRUM_BOT_PATH, bot);
  app.route(SCRUM_MEMBER_PATH, member);
  app.notFound((c) => c.json({ ok: false, error: "not_found" }, 404));
  app.onError((_e, c) =>
    c.json({ ok: false, error: "scrum_unavailable" }, 503),
  );
  return app;
}
export const scrumApp = createScrumApp();
export const isScrumPath = (path: string) =>
  path === SCRUM_BOT_PATH ||
  path.startsWith(SCRUM_BOT_PATH + "/") ||
  path === SCRUM_MEMBER_PATH ||
  path.startsWith(SCRUM_MEMBER_PATH + "/");
