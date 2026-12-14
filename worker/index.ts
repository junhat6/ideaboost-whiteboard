import { authenticate, AccessError, type AuthConfig } from "./auth";
import { handleApi, githubWritesDisabled } from "../server/github.mjs";
import { handleMcp, MCP_BODY_MAX } from "./mcp";
import { handleMeetings } from "../server/meetings.mjs";
import { handleDaily, dailyJstDate } from "../server/daily.mjs";
import { handleWorkTrace } from "./work-trace";
import { handleGoalIngest, INGEST_PATH } from "./goal-counts";
import {
  scrumApp,
  isScrumPath,
  SCRUM_BOT_PATH,
  type ScrumBackend,
} from "./scrum-api";
import {
  handleSheetRelay,
  parseSheetRows,
  RELAY_PATH,
  sheetDateAllowed,
} from "./daily-sheet";
import { aiAvailable } from "../server/ai.mjs";
import { parseSchoolCalendar } from "../web/daily-school-days.js";
export interface Env extends AuthConfig {
  ASSETS: Fetcher;
  /** 出し直すたびに変わる版の印。画面が開きっぱなしの古い JS に「読み込み直す」を出すのに使う。 */
  CF_VERSION_METADATA?: { id: string };
  AUTH_MODE?: string;
  PUBLIC_PATH?: string;
  /**
   * チームモードへの移行期間だけ置く、旧 public-temporary の path（`/b/<48桁の16進>`）。
   * 置かれていれば、その下への GET/HEAD をルートの同じ相対位置へ 308 で転送する（runbook 5 章）。
   * POST は転送しない（本文ごとの自動再送をしない）。移行が終わったら外す。
   */
  LEGACY_PUBLIC_PATH?: string;
  PUBLIC_LIMITER?: RateLimit;
  MUTATIONS?: DurableObjectNamespace;
  HISTORY?: DurableObjectNamespace;
  TEAM_NOTES?: DurableObjectNamespace;
  /** "true" のときだけ /api/team-notes を開く。未設定・それ以外は存在しない経路として 404。 */
  TEAM_NOTES_ENABLED?: string;
  /** "true" かつ付箋も有効、かつチームモード（ログイン必須）のときだけ /mcp（リモート MCP）を開く。 */
  TEAM_NOTES_MCP_ENABLED?: string;
  /** MCP 経由の書き込みの、利用者ごとのレート制限。無ければ MCP の書き込みは閉じる。 */
  MCP_LIMITER?: RateLimit;
  /** 付箋からの Issue 作成の上限（ADR 019）。無ければ作成は閉じる（503）。 */
  NOTE_ISSUE_LIMITER?: RateLimit;
  /** 会議まとめの AI 生成（Workers AI の無料枠を使う）の、利用者ごとの上限（ADR 015）。AI が有効なら、無ければ生成は閉じる（503）。 */
  MEETINGS_LIMITER?: RateLimit;
  /** 未設定（本番）だけ GitHub へ書ける。dev は "disabled"。"enabled" 以外の値は全て書き込みを止める。 */
  GITHUB_WRITES?: string;
  ESTIMATE_HOURS_READ_ENABLED?: string;
  ESTIMATE_HOURS_FIELD_ID?: string;
  ESTIMATE_HOURS_NODE_ID?: string;
  ESTIMATE_HOURS_PROJECT_FIELD_ID?: string;
  STORY_POINTS_READ_ENABLED?: string;
  GITHUB_APP_ID?: string;
  GITHUB_INSTALLATION_ID?: string;
  GITHUB_APP_PRIVATE_KEY?: string;
  MEETINGS_AI_ENABLED?: string;
  /**
   * Cloudflare Workers AI の binding（ADR 015）。アカウントは Workers Paid で、無料枠を超えると課金されるため、
   * MEETINGS_BUDGET の 1 日の予算と組で使う（どちらかが無ければ AI を呼ばない）。
   */
  AI?: Ai;
  /** 会議まとめの Workers AI の 1 日の neurons の予算（worker/meetings-budget.ts）。 */
  MEETINGS_BUDGET?: DurableObjectNamespace<import("./entry").MeetingsBudget>;
  /**
   * "true" の間だけ、CI の service token に会議まとめの「貼り付け」での生成（POST /api/meetings/digest）を許す。
   * 本番での動作確認の間だけ `wrangler secret put` で置き、終わったら消す（OPERATIONS.md）。
   */
  MEETINGS_SERVICE_SMOKE?: string;
  /**
   * "true" の間だけ、CI の service token にデイリーの本番確認の経路（GET /api/daily/features・
   * POST /api/daily/voice-token・POST /api/daily/ai・GET /api/daily/activity）を許す。記録（/api/daily）は読めない。
   * 確認の間だけ `wrangler secret put` で置き、終わったら消す（OPERATIONS.md）。
   */
  DAILY_SERVICE_SMOKE?: string;
  /** デイリースクラムの記録（ADR 028）。無ければ /api/daily は 503。 */
  DAILY?: DurableObjectNamespace<import("./entry").DailyScrumCoordinator>;
  /** デイリーの既定の並び（login のカンマ区切り）。画面で並べ替えた順が優先する。 */
  DAILY_DEFAULT_ORDER?: string;
  /**
   * 音声で呼ぶときの既定の別名（secret。JSON で {login: "じゅん、ジュンイチ"}）。実名を含むのでリポジトリに置かない。
   * 読むときに defaultAliases として別に返し、画面は別名を保存していない人の呼び名の照合にだけ使う（保存しない）。
   */
  DAILY_MEMBER_ALIASES?: string;
  /**
   * 学校の DS 管理簿の行の順と氏名（secret。JSON で [{"login": "...", "name": "氏名"}, …] を管理簿の順に）。
   * 実名なのでリポジトリ・DO に置かない。日の記録を読むときに sheetMembers として返し、画面は「管理簿の形でコピー」にだけ使う。
   */
  DAILY_SHEET_MEMBERS?: string;
  /**
   * 学校のカレンダーの登校日（secret。JSON、形は web/daily-school-days.js）。学校の予定表なので公開リポジトリに置かない。
   * scripts/school-calendar.mjs で学校のスプレッドシートから取り込み直す（docs/OPERATIONS.md）。無ければデイリーは平日を登校日とみなす。
   */
  SCHOOL_CALENDAR?: string;
  /** 作業の跡（PR の推定の直し・振り返りの 3 行、2026-12-07）。無ければ /api/work-trace は 503。 */
  WORK_TRACE?: DurableObjectNamespace<import("./entry").WorkTraceCoordinator>;
  /**
   * PostHog の送り先（Hog function）が利用の数を送る受け口の合言葉（secret、32 文字以上）。無ければ受け口は 404。
   * 値は 1Password の Automation 保管庫と wrangler secret にだけ置く（ADR 030）。
   */
  POSTHOG_INGEST_SECRET?: string;
  /**
   * mini の常駐の中継（scripts/daily-sheet/relay.mjs）が「管理簿へ入れる」の頼みを受け取る合言葉（secret、32 文字以上）。
   * 無ければ受け口は 404、画面のボタンはコピーのまま（ADR 031）。値は mini のキーチェーンと 1Password の Automation 保管庫にだけ置く。
   */
  DAILY_SHEET_RELAY_SECRET?: string;
  /** 学校のスクラムの記録（ADR 032）。無ければ /bot/scrum・/api/scrum は 503。 */
  SCRUM?: DurableObjectNamespace<import("./entry").ScrumCoordinator>;
  /**
   * ideaboost bot が /bot/scrum に書く合言葉（secret、32 文字以上）。無ければ /bot/scrum は 404。
   * 値は 1Password の Automation 保管庫・mini のキーチェーン・wrangler secret にだけ置く（ADR 032）。
   */
  SCRUM_BOT_SECRET?: string;
  /** Gemini API のキー（secret）。無ければデイリーの AI は閉じる（ADR 028）。 */
  GEMINI_API_KEY?: string;
  /** ElevenLabs の API キー（secret）。Worker の外へ出さず、音声認識の一時トークンだけを発行する。無ければ音声は閉じる。 */
  ELEVENLABS_API_KEY?: string;
}
/** デイリーのメンバー（login）。MEMBER_DIRECTORY のキーを、既定の並びを先にして返す。 */
/** デイリーの画面がボタンを出す補助（表示用。認可は各経路）。 */
export function dailyFeatures(env: Env) {
  return {
    // Gemini のキーか、Workers AI（会議まとめと同じ予算）のどちらかがあれば使える。
    ai: aiAvailable(env),
    voice: !!env.ELEVENLABS_API_KEY,
    // 管理簿へ入れる（ADR 031）。中継の合言葉と管理簿の氏名の両方があるときだけ。
    sheet:
      !!env.DAILY_SHEET_RELAY_SECRET &&
      env.DAILY_SHEET_RELAY_SECRET.length >= 32 &&
      dailySheetMembers(env, dailyRoster(env)).length > 0,
    github:
      !!env.GITHUB_APP_ID &&
      !!env.GITHUB_INSTALLATION_ID &&
      !!env.GITHUB_APP_PRIVATE_KEY,
  };
}

/** 既定の別名を、名簿の人・文字列・120 字までに絞って読む。読めなければ空（画面は login の読みで呼べる）。 */
export function dailyDefaultAliases(env: Env, roster: string[]) {
  const out: Record<string, string> = {};
  if (!env.DAILY_MEMBER_ALIASES) return out;
  let raw: unknown;
  try {
    raw = JSON.parse(env.DAILY_MEMBER_ALIASES);
  } catch {
    return out;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const login of roster) {
    const v = (raw as Record<string, unknown>)[login];
    if (typeof v === "string" && v.trim() && [...v].length <= 120)
      out[login] = v.trim();
  }
  return out;
}

/**
 * メンバーの呼び名（声で話し手を切り替える型に使う）と Discord のアイコンの URL（2026-12-10）。学校のスクラムの記録
 * （bot・MCP が書く）から、名簿の人だけを返す。読めなければ空（画面は今までどおり手で番を送り、頭文字の丸を出す）。
 */
export async function dailyPeople(env: Env, roster: string[]) {
  const out: Record<string, { callNames: string[]; avatar: string | null }> =
    {};
  if (!env.SCRUM) return out;
  let members: import("./scrum-store").ScrumMember[];
  try {
    members = await env.SCRUM.getByName(SCRUM_STORE_NAME).members();
  } catch {
    return out;
  }
  for (const m of members) {
    if (!roster.includes(m.login)) continue;
    out[m.login] = {
      callNames: m.callNames,
      avatar: m.avatar ? `api/daily/avatar/${m.login}/96?v=${m.avatar}` : null,
    };
  }
  return out;
}

/** 管理簿の順と氏名を、名簿の人・重複なし・氏名 40 字までに絞って読む。読めなければ空（画面は呼び名で入れる）。 */
export function dailySheetMembers(env: Env, roster: string[]) {
  const out: { login: string; name: string }[] = [];
  if (!env.DAILY_SHEET_MEMBERS) return out;
  let raw: unknown;
  try {
    raw = JSON.parse(env.DAILY_SHEET_MEMBERS);
  } catch {
    return out;
  }
  if (!Array.isArray(raw)) return out;
  const seen = new Set<string>();
  for (const m of raw) {
    if (!m || typeof m !== "object") continue;
    const { login, name } = m as Record<string, unknown>;
    if (typeof login !== "string" || typeof name !== "string") continue;
    const l = login.trim().toLowerCase();
    const n = name.trim();
    if (!roster.includes(l) || seen.has(l) || !n || [...n].length > 40)
      continue;
    seen.add(l);
    out.push({ login: l, name: n });
  }
  return out;
}

export function dailyRoster(env: Env) {
  const order = (env.DAILY_DEFAULT_ORDER ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter((s) => /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/.test(s));
  let members: string[] = [];
  if (env.MEMBER_DIRECTORY !== undefined) {
    try {
      members = Object.keys(JSON.parse(env.MEMBER_DIRECTORY)).map((k) =>
        k.toLowerCase(),
      );
    } catch {
      members = [];
    }
  } else members = order;
  const known = new Set(members);
  return [
    ...order.filter((l) => known.has(l)),
    ...members.filter((l) => !order.includes(l)),
  ].slice(0, 20);
}
const DAILY_PAGES = ["/daily", "/daily.html"];
/** 管理簿へ入れる頼みの置き場（DAILY の別のインスタンス。デイリーの記録とは storage を分ける）。 */
const SHEET_QUEUE_NAME = "engineer-first/idea-boost:daily-sheet";
/** 学校のスクラムの記録の DO の名前（全体で 1 つ、ADR 032）。 */
export const SCRUM_STORE_NAME = "engineer-first/idea-boost:scrum";
/** DO の RPC の stub を、入口が使う形として渡す（stub の型の展開が深すぎるので形だけ合わせる）。 */
const scrumBackend = (
  ns: DurableObjectNamespace<import("./entry").ScrumCoordinator>,
) => ns.getByName(SCRUM_STORE_NAME) as unknown as ScrumBackend;
const isScrumBotPath = (path: string) =>
  path === SCRUM_BOT_PATH || path.startsWith(SCRUM_BOT_PATH + "/");
const isDailyPath = (path: string) =>
  DAILY_PAGES.includes(path) ||
  /^\/daily(?:\.|-|\/)/.test(path) ||
  path === "/api/daily" ||
  path.startsWith("/api/daily/");
// 作業の跡（PR の推定の直し・振り返りの 3 行）。AI の回数を使い、匿名で書かせないので、公開モードでは存在しない経路と同じにする。
const isWorkTracePath = (path: string) =>
  path === "/api/work-trace" || path.startsWith("/api/work-trace/");
/**
 * この isolate が動かしている版の印（version metadata の id）。isolate は 1 つの版だけを動かすので、
 * 要求ごとに同じ値を入れ直すだけになる。応答に付け、開きっぱなしの画面が新しい版に気づけるようにする。
 */
let appVersion = "";
function secure(response: Response, page: "board" | "daily" = "board") {
  const r = new Response(response.body, response);
  if (appVersion) r.headers.set("X-App-Version", appVersion);
  r.headers.set("Cache-Control", "private, no-store");
  r.headers.set("X-Content-Type-Options", "nosniff");
  r.headers.set("Referrer-Policy", "no-referrer");
  r.headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
  r.headers.set("X-Frame-Options", "DENY");
  r.headers.set(
    "Permissions-Policy",
    // デイリーの画面だけ、発表に使う PC のマイクを同じ origin に許す（ADR 028）。
    page === "daily"
      ? "camera=(), microphone=(self), geolocation=()"
      : "camera=(), microphone=(), geolocation=()",
  );
  r.headers.set(
    "Content-Security-Policy",
    `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https://avatars.githubusercontent.com https://github.com/user-attachments/ https://user-images.githubusercontent.com https://github-production-user-asset-6210df.s3.amazonaws.com; media-src https://github.com/user-attachments/ https://user-images.githubusercontent.com https://github-production-user-asset-6210df.s3.amazonaws.com; connect-src 'self'${page === "daily" ? " wss://api.elevenlabs.io" : ""}; worker-src 'self'; font-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`,
  );
  return r;
}
/**
 * application/json と text/event-stream の両方を明示した、という MCP の Accept。
 * `*\/*` だけの要求は通さない（SDK も 406 にする。Worker で先に同じ 406 を返し、拒否の形をそろえる）。
 */
function acceptsMcp(accept: string) {
  const types = accept
    .toLowerCase()
    .split(",")
    .map((t) => t.split(";")[0].trim());
  return (
    types.includes("application/json") && types.includes("text/event-stream")
  );
}
/**
 * リモート MCP（ADR 016 の M2）。認証（チームモードの Access の JWT）を通った要求だけが来る。
 * MCP クライアントはボードの Origin を送らないので、POST の Origin 一致の代わりに、
 * ブラウザの単純リクエストでは作れないヘッダー（JSON の Content-Type・MCP の Accept）を必須にし、
 * CORS を一切許可しない。他サイトの Origin が付いた要求は、MCP 仕様（DNS rebinding 対策）どおり 403。
 */
async function routeMcp(
  request: Request,
  env: Env,
  user: { id: string },
  api: typeof handleApi,
) {
  // 匿名の MCP は作らない。MCP が無効なら、存在しない経路と同じ 404。付箋が無効（2026-12-09 に画面から外した）でも
  // 読むだけの board_* は使えるよう MCP は開き、付箋の道具だけを出さない。
  if (
    env.AUTH_MODE === "public-temporary" ||
    env.TEAM_NOTES_MCP_ENABLED !== "true"
  )
    throw new AccessError(404, "not_found");
  if (request.method !== "POST")
    // 状態なしの MCP なので GET（SSE の待ち受け）・DELETE も使わない。OPTIONS にも CORS の許可を返さない。
    return new Response(null, { status: 405, headers: { Allow: "POST" } });
  const origin = request.headers.get("Origin");
  if (
    (origin !== null && origin !== env.APP_ORIGIN) ||
    request.headers.get("Sec-Fetch-Site") === "cross-site"
  )
    throw new AccessError(403, "origin_mismatch");
  if (
    !/^application\/json(?:;|$)/i.test(
      request.headers.get("content-type") ?? "",
    )
  )
    throw new AccessError(415, "json_required");
  if (!acceptsMcp(request.headers.get("accept") ?? ""))
    throw new AccessError(406, "mcp_accept_required");
  if (new URL(request.url).search) throw new AccessError(400, "invalid_query");
  if (Number(request.headers.get("content-length") ?? 0) > MCP_BODY_MAX)
    throw new AccessError(413, "body_too_large");
  const notesEnabled = env.TEAM_NOTES_ENABLED === "true";
  if (notesEnabled && !env.TEAM_NOTES)
    throw new AccessError(503, "team_notes_not_configured");
  // JSON-RPC の batch（配列の本文）は受け付けない。2025-06-18 以降の MCP 仕様に batch は無く、
  // 2025 版の経路（SDK の legacy）で受けると、1 回の要求で道具を何十回も呼べてしまう
  // （制限の無い notes_list を並べれば DO の全件読みが重なる）。1 要求 1 メッセージに限る。
  const body = await request.text();
  if (new TextEncoder().encode(body).byteLength > MCP_BODY_MAX)
    throw new AccessError(413, "body_too_large");
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    // 構文の誤りは SDK が JSON-RPC の parse error として返す。
  }
  if (Array.isArray(parsed))
    throw new AccessError(400, "mcp_batch_not_supported");
  const notes = notesEnabled
    ? env.TEAM_NOTES!.getByName("engineer-first/idea-boost:team-notes")
    : undefined;
  const response = await handleMcp(new Request(request, { body }), {
    ...(notes ? { notes } : {}),
    limiter: env.MCP_LIMITER,
    user,
    // board_pbis の読み取り（#135）。画面の既定の読み取りと同じ GET /api/board を、検証済みの利用者で
    // 同じ経路（board-reader の DO の写しと同時読みの上限）を通して読む。書き込みの経路は渡さない。
    board: async () => {
      const board = new Request(new URL("/api/board", request.url), {
        headers: { "x-verified-user-id": user.id, "X-Board-Snapshot": "1" },
      });
      if (env.MUTATIONS)
        return env.MUTATIONS.getByName(
          "engineer-first/idea-boost:board-reader",
        ).fetch(board);
      return (
        (await api(board, env)) ??
        Response.json({ error: "not_found" }, { status: 404 })
      );
    },
    // board_comments の読み取り（#239）。画面のコメント欄と同じ GET /api/issues/:n/comments を、検証済みの利用者で読む。
    // サーバーの範囲検査（Project の PBI・子タスクで公開リポジトリ）も同じく通る。書き込みの経路は渡さない。
    comments: async (number, page) => {
      const url = new URL(`/api/issues/${number}/comments`, request.url);
      url.searchParams.set("page", String(page));
      return (
        (await api(
          new Request(url, { headers: { "x-verified-user-id": user.id } }),
          env,
        )) ?? Response.json({ error: "not_found" }, { status: 404 })
      );
    },
    // board_sprint の読み取り（#252）。画面と同じ GET /api/current-sprint・GET /api/velocity を検証済みの利用者で読み、
    // 学校日程は観測 DO の保存済みの日程だけを読む（GitHub の観測は走らせない）。書き込みの経路は渡さない。
    sprint: {
      current: async () =>
        (await api(
          new Request(new URL("/api/current-sprint", request.url), {
            headers: { "x-verified-user-id": user.id },
          }),
          env,
        )) ?? Response.json({ error: "not_found" }, { status: 404 }),
      velocity: async () =>
        (await api(
          new Request(new URL("/api/velocity", request.url), {
            headers: { "x-verified-user-id": user.id },
          }),
          env,
        )) ?? Response.json({ error: "not_found" }, { status: 404 }),
      ...(env.HISTORY && env.ESTIMATE_HOURS_READ_ENABLED === "true"
        ? {
            schedule: (milestone: number) => {
              const url = new URL("/api/burndown/schedule", request.url);
              url.searchParams.set("milestone", String(milestone));
              return env
                .HISTORY!.getByName("engineer-first/idea-boost:observations-v1")
                .fetch(
                  new Request(url, {
                    headers: { "x-verified-user-id": user.id },
                  }),
                );
            },
          }
        : {}),
    },
    // board_review の読み取り（#303）。画面のレビュー用まとめと同じ GET /api/review-notes を観測 DO から読む（同じ有効化の条件）。
    // DO は読むたびに公開範囲を確かめる。範囲（今の Sprint と直近の終わった Sprint）は board_review が先に絞る。書き込みの経路は渡さない。
    ...(env.HISTORY && env.ESTIMATE_HOURS_READ_ENABLED === "true"
      ? {
          review: (milestone: number) => {
            const url = new URL("/api/review-notes", request.url);
            url.searchParams.set("milestone", String(milestone));
            return env
              .HISTORY!.getByName("engineer-first/idea-boost:observations-v1")
              .fetch(
                new Request(url, {
                  headers: { "x-verified-user-id": user.id },
                }),
              );
          },
        }
      : {}),
    // 学校のスクラムの記録（ADR 032）。bot の /bot/scrum と同じ DO の RPC。
    ...(env.SCRUM ? { scrum: () => scrumBackend(env.SCRUM!) } : {}),
    // board_daily の読み取り（#270）。画面と同じデイリーの記録の DO の GET を、名簿を付けて読む。
    // /mcp はチームモード（ログイン必須）でだけ開くので、公開モードで /daily を 404 にする境界と同じ範囲になる。書き込みの経路は渡さない。
    ...(env.DAILY
      ? {
          daily: (date: string) => {
            const url = new URL("/api/daily", request.url);
            url.searchParams.set("date", date);
            return env
              .DAILY!.getByName("engineer-first/idea-boost:daily-scrum")
              .fetch(
                new Request(url, {
                  headers: {
                    "x-verified-user-id": user.id,
                    "x-daily-roster": dailyRoster(env).join(","),
                  },
                }),
              );
          },
        }
      : {}),
  });
  // SDK が何を付けても、CORS の許可はブラウザへ返さない。
  const headers = new Headers(response.headers);
  const cors: string[] = [];
  headers.forEach((_, key) => {
    if (key.toLowerCase().startsWith("access-control-")) cors.push(key);
  });
  for (const key of cors) headers.delete(key);
  return new Response(response.body, { status: response.status, headers });
}
export function createWorker(
  auth = authenticate,
  api = handleApi,
  meetings = handleMeetings,
  daily = handleDaily,
) {
  return {
    async fetch(request: Request, env: Env): Promise<Response> {
      appVersion = env.CF_VERSION_METADATA?.id ?? "";
      try {
        // PostHog の送り先からの利用の数（ADR 030）。PostHog は Access の内側に入れないので、認証の前に、この 1 つの
        // path の POST だけを合言葉で受ける。できるのは日ごとの数を 1 つ増やすことだけ（読めない・ほかの経路へ進めない）。
        // 公開モードでは置かない（チームモードの本番だけ）。
        if (
          new URL(request.url).pathname === INGEST_PATH &&
          env.AUTH_MODE !== "public-temporary"
        ) {
          const ns = env.WORK_TRACE;
          if (!ns) throw new AccessError(404, "not_found");
          return secure(
            await handleGoalIngest(request, env, () =>
              ns.getByName("engineer-first/idea-boost:work-trace"),
            ),
          );
        }
        // mini の中継が管理簿へ入れる頼みを受け取る口（ADR 031）。mini は Access の内側に入らないので、認証の前に、
        // この 1 つの path の POST だけを合言葉で受ける。できるのは頼みを 1 件受け取ることと結果を返すことだけ。
        // 公開モードでは置かない（デイリーは公開モードに無い）。
        if (
          new URL(request.url).pathname === RELAY_PATH &&
          env.AUTH_MODE !== "public-temporary"
        ) {
          const ns = env.DAILY;
          if (!ns) throw new AccessError(404, "not_found");
          const names = new Map(
            dailySheetMembers(env, dailyRoster(env)).map((m) => [
              m.login,
              m.name,
            ]),
          );
          return secure(
            await handleSheetRelay(request, env, names, () =>
              ns.getByName(SHEET_QUEUE_NAME),
            ),
          );
        }
        // ideaboost bot が学校のスクラムの記録を書く口（ADR 032）。mini は Access の内側に入らないので、認証の前に、
        // /bot/scrum の下だけを合言葉で受ける。できるのはスクラムの記録の読み書きだけ（Issue・付箋・デイリーへは進めない）。
        // 公開モードでは置かない。
        if (
          isScrumBotPath(new URL(request.url).pathname) &&
          env.AUTH_MODE !== "public-temporary"
        ) {
          const ns = env.SCRUM;
          if (!ns) throw new AccessError(404, "not_found");
          return secure(
            await scrumApp.fetch(request, {
              store: () => scrumBackend(ns),
              botSecret: env.SCRUM_BOT_SECRET,
              // 反省・理由を読むだけ（board_review と同じ DO の GET。公開範囲は DO が確かめる）。書き込みは渡さない。
              ...(env.HISTORY && env.ESTIMATE_HOURS_READ_ENABLED === "true"
                ? {
                    reviewNotes: (sprint: number) => {
                      const url = new URL("/api/review-notes", request.url);
                      url.searchParams.set("milestone", String(sprint));
                      return env
                        .HISTORY!.getByName(
                          "engineer-first/idea-boost:observations-v1",
                        )
                        .fetch(
                          new Request(url, {
                            headers: { "x-verified-user-id": "scrum-bot" },
                          }),
                        );
                    },
                    // 学校日程を読むだけ（MCP の board_sprint と同じ DO の GET）。保存の道は渡さない。
                    schedule: (sprint: number) => {
                      const url = new URL(
                        "/api/burndown/schedule",
                        request.url,
                      );
                      url.searchParams.set("milestone", String(sprint));
                      return env
                        .HISTORY!.getByName(
                          "engineer-first/idea-boost:observations-v1",
                        )
                        .fetch(
                          new Request(url, {
                            headers: { "x-verified-user-id": "scrum-bot" },
                          }),
                        );
                    },
                  }
                : {}),
            }),
          );
        }
        let user;
        if (env.AUTH_MODE === "public-temporary") {
          const url = new URL(request.url);
          if (
            !env.APP_ORIGIN ||
            !env.PUBLIC_PATH ||
            !/^\/b\/[a-f0-9]{48}$/.test(env.PUBLIC_PATH)
          )
            throw new AccessError(503, "public_mode_not_configured");
          if (url.origin !== env.APP_ORIGIN)
            throw new AccessError(403, "hostname_not_allowed");
          if (url.pathname === env.PUBLIC_PATH && request.method === "GET")
            return secure(
              Response.redirect(url.origin + env.PUBLIC_PATH + "/", 308),
            );
          if (!url.pathname.startsWith(env.PUBLIC_PATH + "/"))
            throw new AccessError(404, "not_found");
          url.pathname = url.pathname.slice(env.PUBLIC_PATH.length);
          request = new Request(url, request);
          // デイリースクラムの発言は私的データ。匿名の公開モードでは画面も API も存在しない経路と同じにする（ADR 028）。
          if (
            isDailyPath(url.pathname) ||
            isWorkTracePath(url.pathname) ||
            isScrumPath(url.pathname) ||
            url.pathname === "/api/goal-counts"
          )
            throw new AccessError(404, "not_found");
          // 無効な付箋の経路は DO も GitHub も呼ばず 404 で終わる。画面が読み込みごとに
          // 1 回確かめるだけなので、共有の public-read 枠を使わせない。
          const disabledTeamNotes =
            url.pathname === "/api/team-notes" &&
            env.TEAM_NOTES_ENABLED !== "true";
          if (url.pathname.startsWith("/api/") && !disabledTeamNotes) {
            if (!env.PUBLIC_LIMITER)
              throw new AccessError(503, "rate_limit_not_configured");
            // Approximate per-location limit; shared key prevents easy evasion by client identity spoofing.
            if (
              !(
                await env.PUBLIC_LIMITER.limit({
                  // 付箋は棚が 30 秒ごとに読み直すため、ボードの読み書きと別の共有 key にする。
                  // 同じ key だと、数人が棚を開いているだけでボードの読み取りが 429 になる。
                  // 付箋の Issue 化（/api/team-notes/<id>/issue）は GitHub への書き込みなので、
                  // 付箋の枠ではなく Issue の編集と同じ public-write の枠を使う。
                  // まとめの理由・反省の共有（#224）も、数人が同時に書くとボードの編集を 429 にしないよう別の key。
                  key:
                    (url.pathname === "/api/team-notes"
                      ? "public-notes-"
                      : url.pathname === "/api/review-notes" ||
                          url.pathname === "/api/board-display"
                        ? "public-review-"
                        : "public-") +
                    (request.method === "POST" ? "write" : "read"),
                })
              ).success
            )
              throw new AccessError(429, "rate_limited");
          }
          // Public is deliberately anonymous. This is a routing principal, never a verified person.
          user = { id: "public-anonymous", email: "" };
        } else {
          const url = new URL(request.url);
          const legacy = env.LEGACY_PUBLIC_PATH;
          const isLegacy =
            !!legacy &&
            /^\/b\/[a-f0-9]{48}$/.test(legacy) &&
            (url.pathname === legacy || url.pathname.startsWith(legacy + "/"));
          // 旧ホスト（workers.dev）の旧 public path は、新しいホストのルートへ 1 回の 308 で送る。
          // 旧ホストは Access の背後に無く、ここで認証しても hostname_not_allowed になるだけなので、
          // 認証の前に転送する。転送先は APP_ORIGIN（Access の背後）に固定し、利用者の入力から作らない
          // （open redirect を作らない）。旧 path 以外は今までどおり hostname_not_allowed で、認証も API も呼ばない。
          if (env.APP_ORIGIN && url.origin !== env.APP_ORIGIN) {
            if (!isLegacy) throw new AccessError(403, "hostname_not_allowed");
            if (request.method !== "GET" && request.method !== "HEAD")
              throw new AccessError(404, "not_found");
            const rest = url.pathname.slice(legacy!.length) || "/";
            return secure(
              Response.redirect(env.APP_ORIGIN + rest + url.search, 308),
            );
          }
          user = await auth(request, env);
          // 同じホストの旧 public path の転送（移行期間だけ）。認証の後に行うので、転送が認証を迂回する入口にならない。
          // 転送先は同じ origin のルート配下の同じ相対 path に限る（open redirect を作らない）。
          if (isLegacy) {
            if (request.method !== "GET" && request.method !== "HEAD")
              throw new AccessError(404, "not_found");
            const rest = url.pathname.slice(legacy!.length) || "/";
            return secure(
              Response.redirect(url.origin + rest + url.search, 308),
            );
          }
          // CI の service token は読み取り専用。スモークが読む経路と静的ファイルの GET/HEAD だけ。
          // 漏れても実 Issue・付箋・MCP には書けない（runbook 4.3）。
          // 教室のマイク（#266）: デイリーの中継につなぐことと、音声の一時トークン（1 日の回数の枠を共有）だけ。
          // 記録・ボード・MCP は読めない。中継でも記録・字幕は届かない（worker/daily-live.ts のタグを分けている）。
          if ("device" in user && user.device) {
            if (!(
              (url.pathname === "/api/daily/live" &&
                request.method === "GET") ||
              (url.pathname === "/api/daily/voice-token" &&
                request.method === "POST")
            ))
              throw new AccessError(403, "device_not_allowed");
          } else if ("service" in user && user.service) {
            const readable =
              ["/api/health", "/api/current-sprint", "/api/burndown"].includes(
                url.pathname,
              ) ||
              (!url.pathname.startsWith("/api/") && url.pathname !== "/mcp");
            // 例外は会議まとめの本番確認だけ（明示の secret がある間）。GitHub へは読みにも書きにも行かず、
            // 送った本文を整理して返すだけ。漏れたときの影響は AI の 1 日の予算を使われることに限られる。
            const meetingSmoke =
              env.MEETINGS_SERVICE_SMOKE === "true" &&
              url.pathname === "/api/meetings/digest" &&
              request.method === "POST";
            // デイリーの本番確認（明示の secret がある間）。使える補助の表示・音声の一時トークン・
            // 作り物の発言での AI の整え・GitHub の履歴の読み取りだけ。発言の記録（/api/daily）は読めも書けもしない。
            // 漏れたときの影響は音声と AI の 1 日の回数・予算を使われることと、履歴を読まれることに限られる。
            const dailySmoke =
              env.DAILY_SERVICE_SMOKE === "true" &&
              ((["/api/daily/voice-token", "/api/daily/ai"].includes(
                url.pathname,
              ) &&
                request.method === "POST") ||
                (["/api/daily/features", "/api/daily/activity"].includes(
                  url.pathname,
                ) &&
                  request.method === "GET"));
            if (
              !meetingSmoke &&
              !dailySmoke &&
              (!readable ||
                (request.method !== "GET" && request.method !== "HEAD"))
            )
              throw new AccessError(403, "service_token_read_only");
            // AI は整え（作り物の短い発言）と温めだけ。汎用の AI の中継にさせない。
            if (dailySmoke && url.pathname === "/api/daily/ai") {
              const raw = await request.clone().text();
              let mode: unknown;
              try {
                mode = (JSON.parse(raw) as { mode?: unknown })?.mode;
              } catch {
                mode = undefined;
              }
              if (
                raw.length > 4000 ||
                !["tidy", "warm"].includes(mode as string)
              )
                throw new AccessError(403, "service_token_read_only");
              // service token の AI は 1 日 20 回まで（チームの 300 回の枠を使い切らせない）。数えられなければ閉じる。
              let allowed = false;
              try {
                allowed = !!(await env.DAILY?.getByName(
                  "engineer-first/idea-boost:daily-scrum",
                ).reserve("ai-smoke", dailyJstDate(Date.now()), 20));
              } catch {
                allowed = false;
              }
              if (!allowed) throw new AccessError(429, "ai_daily_limit");
            }
          }
        }
        if (new URL(request.url).pathname === "/mcp")
          return secure(await routeMcp(request, env, user, api));
        // 学校のスクラムの記録の読み取り（ADR 032）。ログイン済みのメンバーだけ（service token・マイクは上で止まる）。
        if (isScrumPath(new URL(request.url).pathname)) {
          if (!env.SCRUM) throw new AccessError(503, "scrum_not_configured");
          const ns = env.SCRUM;
          return secure(
            await scrumApp.fetch(request, {
              store: () => scrumBackend(ns),
              member: user.id,
            }),
          );
        }
        if (!["GET", "HEAD", "POST"].includes(request.method))
          return secure(new Response(null, { status: 405 }));
        if (
          request.method === "POST" &&
          (request.headers.get("Origin") !== env.APP_ORIGIN ||
            request.headers.get("Sec-Fetch-Site") === "cross-site")
        ) {
          throw new AccessError(403, "origin_mismatch");
        }
        // Remove client identity headers. Public mode uses one explicit anonymous principal.
        const headers = new Headers(request.headers);
        headers.delete("oai-authenticated-user-id");
        // 付箋の書き手の種別（ai）は Worker の内部の入口（M2 の MCP）だけが付ける。
        // ブラウザから届いた同名ヘッダーは消し、AI を名乗っても権限が増えないようにする。
        headers.delete("x-team-notes-actor");
        headers.set("x-verified-user-id", user.id);
        const internal = new Request(request, { headers });
        if (
          [
            "/api/burndown",
            "/api/burndown/schedule",
            "/api/burndown/daily",
          ].includes(new URL(request.url).pathname)
        ) {
          // schedule（学校日程）と daily（デイリーの時間の記録、#156）は POST だけ。GET は読み取りだけ。
          const settings = new URL(request.url).pathname !== "/api/burndown";
          if (request.method !== (settings ? "POST" : "GET"))
            throw new AccessError(405, "method_not_allowed");
          const params = new URL(request.url).searchParams;
          let invalidKey = false;
          // comments=1 はデイリーの強調（#81）が最終コメントの時刻も頼む印。GET だけ・値は 1 だけ。
          params.forEach((value, key) => {
            if (
              key !== "milestone" &&
              !(key === "comments" && value === "1" && !settings)
            )
              invalidKey = true;
          });
          if (
            invalidKey ||
            params.getAll("milestone").length > 1 ||
            params.getAll("comments").length > 1
          )
            throw new AccessError(400, "invalid_query");
          if (!env.HISTORY || env.ESTIMATE_HOURS_READ_ENABLED !== "true")
            throw new AccessError(503, "estimate_hours_unavailable");
          return secure(
            await env.HISTORY.getByName(
              "engineer-first/idea-boost:observations-v1",
            ).fetch(internal),
          );
        }
        // ボードの表示の共有（ADR 033）。どの PBI を出すかを観測履歴と同じ DO に 1 件だけ置き、GitHub へは書かない。
        // GET・POST とも query なし。
        if (new URL(request.url).pathname === "/api/board-display") {
          if (new URL(request.url).search)
            throw new AccessError(400, "invalid_query");
          if (request.method !== "GET" && request.method !== "POST")
            throw new AccessError(405, "method_not_allowed");
          if (!env.HISTORY)
            throw new AccessError(503, "board_display_unavailable");
          return secure(
            await env.HISTORY.getByName(
              "engineer-first/idea-boost:observations-v1",
            ).fetch(internal),
          );
        }
        // レビュー用まとめの理由・反省の共有（#224）。観測履歴と同じ DO に置き、GitHub へは書かない。
        // GET は milestone を 1 つだけ、POST は query なし（milestone は本文）。
        if (new URL(request.url).pathname === "/api/review-notes") {
          const params = new URL(request.url).searchParams;
          const keys = [...params.keys()];
          if (
            request.method === "GET"
              ? keys.length !== 1 || keys[0] !== "milestone"
              : keys.length !== 0
          )
            throw new AccessError(400, "invalid_query");
          if (!env.HISTORY || env.ESTIMATE_HOURS_READ_ENABLED !== "true")
            throw new AccessError(503, "review_notes_unavailable");
          return secure(
            await env.HISTORY.getByName(
              "engineer-first/idea-boost:observations-v1",
            ).fetch(internal),
          );
        }
        if (new URL(request.url).pathname === "/api/goal-counts") {
          // 利用の数の読み取り（ADR 030）。ログイン済みの人だけ。日ごとの数だけで、人を特定できる値は持っていない。
          if (request.method !== "GET")
            return secure(new Response(null, { status: 405 }));
          if (new URL(request.url).search)
            throw new AccessError(400, "invalid_query");
          if (!env.WORK_TRACE || !env.POSTHOG_INGEST_SECRET)
            throw new AccessError(503, "goal_counts_not_configured");
          const store = env.WORK_TRACE.getByName(
            "engineer-first/idea-boost:work-trace",
          );
          const [days, first] = await Promise.all([
            store.recentGoals(14),
            store.firstGoalDay(),
          ]);
          return secure(Response.json({ ok: true, days, since: first }));
        }
        if (isWorkTracePath(new URL(request.url).pathname)) {
          if (!env.WORK_TRACE)
            throw new AccessError(503, "work_trace_not_configured");
          const store = env.WORK_TRACE.getByName(
            "engineer-first/idea-boost:work-trace",
          );
          const read = (path: string) => async () => {
            const r = new Request(new URL(path, request.url), {
              headers: {
                "x-verified-user-id": user.id,
                ...(path === "/api/board" ? { "X-Board-Snapshot": "1" } : {}),
              },
            });
            if (path === "/api/board" && env.MUTATIONS)
              return env.MUTATIONS.getByName(
                "engineer-first/idea-boost:board-reader",
              ).fetch(r);
            return (
              (await api(r, env)) ??
              Response.json({ error: "not_found" }, { status: 404 })
            );
          };
          try {
            const result = await handleWorkTrace(internal, env, {
              store,
              openWork: read("/api/open-work"),
              board: read("/api/board"),
            });
            return secure(
              result ??
                Response.json(
                  { ok: false, error: "not_found" },
                  { status: 404 },
                ),
            );
          } catch {
            // 保存が済んだかは分からない。自動で送り直させず、読み直してもらう。
            return secure(
              Response.json(
                {
                  ok: false,
                  error:
                    request.method === "POST"
                      ? "work_trace_outcome_unresolved"
                      : "service_unavailable",
                  ambiguous: request.method === "POST",
                },
                { status: 503 },
              ),
            );
          }
        }
        const issue = new URL(request.url).pathname.match(
          /^\/api\/issues\/([1-9]\d{0,8})(\/comments(?:\/[1-9]\d{0,14}(?:\/reactions)?)?|\/position)?$/,
        );
        if (request.method === "POST" && issue) {
          // dev から実チームの Issue へ書かせない。DO の queue・記録にも入れずに止める。
          if (githubWritesDisabled(env))
            throw new AccessError(403, "github_writes_disabled");
          if (!env.MUTATIONS)
            throw new AccessError(503, "mutation_coordinator_not_configured");
          // PBI の並べ替えは Project の共有手動順という 1 つの資源を書くので、Issue ごとではなく
          // Project 全体で 1 つの DO に直列化する（ADR 023）。他の書き込みは Issue ごと。
          const coordinator = env.MUTATIONS.getByName(
            issue[2] === "/position"
              ? "engineer-first/idea-boost:project-order"
              : `engineer-first/idea-boost:${issue[1]}`,
          );
          try {
            return secure(await coordinator.fetch(internal));
          } catch {
            // Dispatch may have committed remotely before transport failed. Never imply a safe retry.
            return secure(
              Response.json(
                {
                  ok: false,
                  error: "mutation_outcome_unresolved",
                  ambiguous: true,
                },
                { status: 503 },
              ),
            );
          }
        }
        // コメント一覧に「自分が投稿したコメント」（#184）を添える。編集ボタンを出すかの目印だけで、
        // 書き込みの可否は編集の POST で DO が改めて照合する。匿名・DO が無い・読めないときは添えない。
        if (
          request.method === "GET" &&
          issue?.[2] === "/comments" &&
          env.AUTH_MODE !== "public-temporary" &&
          env.MUTATIONS
        ) {
          const result = await api(internal, env);
          if (!result?.ok)
            return secure(result ?? new Response(null, { status: 404 }));
          const data = (await result.json()) as {
            comments?: { id?: unknown }[];
          };
          const shown = new Set(data.comments?.map((c) => c.id));
          let mine: number[] = [];
          // ボードから付けたリアクション（#232）。種類ごとの人数と自分が付けているかだけ。
          let boardReactions: Record<string, unknown> = {};
          try {
            const shownIds = [...shown].filter(
              (id): id is number =>
                Number.isSafeInteger(id) && (id as number) > 0,
            );
            const owned = await env.MUTATIONS.getByName(
              `engineer-first/idea-boost:${issue[1]}`,
            ).fetch(
              new Request(
                "https://internal/internal/comments-owned?ids=" +
                  shownIds.slice(0, 100).join(","),
                { headers: { "x-verified-user-id": user.id } },
              ),
            );
            const read = owned.ok
              ? ((await owned.json()) as { ids?: unknown; reactions?: unknown })
              : null;
            if (Array.isArray(read?.ids))
              mine = read.ids.filter((id): id is number =>
                Number.isSafeInteger(id),
              );
            if (
              read?.reactions &&
              typeof read.reactions === "object" &&
              !Array.isArray(read.reactions)
            )
              boardReactions = Object.fromEntries(
                Object.entries(read.reactions).filter(([id]) =>
                  shown.has(Number(id)),
                ),
              );
          } catch {
            // 記録を読めなければ編集・自分の印を出さないだけ（fail closed）。一覧は返す。
          }
          const headers = new Headers(result.headers);
          headers.delete("content-length");
          return secure(
            Response.json(
              {
                ...data,
                mine: mine.filter((id) => shown.has(id)),
                boardReactions,
              },
              { status: result.status, headers },
            ),
          );
        }
        const pbiTask = new URL(request.url).pathname.match(
          /^\/api\/issues\/([1-9]\d{0,8})\/tasks$/,
        );
        if (pbiTask) {
          // PBI からその場で子タスクを作る（ADR 025）。付箋の Issue 化と同じ水準で守る。
          if (request.method !== "POST")
            throw new AccessError(405, "method_not_allowed");
          if (githubWritesDisabled(env))
            throw new AccessError(403, "github_writes_disabled");
          if (!env.MUTATIONS)
            throw new AccessError(503, "mutation_coordinator_not_configured");
          // 作成専用の枠は付箋の Issue 化と同じ binding・同じ key で数える（経路を変えて作成の枠を
          // 2 倍にしない）。binding が無い構成では閉じる。
          if (!env.NOTE_ISSUE_LIMITER)
            throw new AccessError(503, "rate_limit_not_configured");
          if (
            !(
              await env.NOTE_ISSUE_LIMITER.limit({
                key:
                  env.AUTH_MODE === "public-temporary"
                    ? "public-note-issue"
                    : "note-issue:" + user.id,
              })
            ).success
          )
            throw new AccessError(429, "rate_limited");
          // PBI ごとの DO で直列化し、requestId ごとの受領と結果不明の fence を持つ。
          // PBI 自身の編集の DO とは分ける（作成の fence で PBI の編集まで止めないため）。
          const coordinator = env.MUTATIONS.getByName(
            `engineer-first/idea-boost:pbi-task:${pbiTask[1]}`,
          );
          try {
            return secure(await coordinator.fetch(internal));
          } catch {
            // 転送で失敗しても Issue はできているかもしれない。再送を促さない。
            return secure(
              Response.json(
                {
                  ok: false,
                  error: "mutation_outcome_unresolved",
                  ambiguous: true,
                },
                { status: 503 },
              ),
            );
          }
        }
        const pbiCreate = new URL(request.url).pathname.match(
          /^\/api\/pbi-drafts\/(d_[a-z0-9]{16,32})\/issue$/,
        );
        if (pbiCreate) {
          // ツールバーから付箋を経ずに PBI を作る（#225、ADR 027）。付箋の Issue 化と同じ水準で守る。
          // 付箋の棚とは独立（TEAM_NOTES_ENABLED に依らない、＋タスクと同じ）。
          if (request.method !== "POST")
            throw new AccessError(405, "method_not_allowed");
          if (githubWritesDisabled(env))
            throw new AccessError(403, "github_writes_disabled");
          if (!env.MUTATIONS)
            throw new AccessError(503, "mutation_coordinator_not_configured");
          // 作成専用の枠は付箋の Issue 化・＋タスクと同じ binding・同じ key で数える（入口を増やして
          // 作成の枠を増やさない）。binding が無い構成では閉じる。
          if (!env.NOTE_ISSUE_LIMITER)
            throw new AccessError(503, "rate_limit_not_configured");
          if (
            !(
              await env.NOTE_ISSUE_LIMITER.limit({
                key:
                  env.AUTH_MODE === "public-temporary"
                    ? "public-note-issue"
                    : "note-issue:" + user.id,
              })
            ).success
          )
            throw new AccessError(429, "rate_limited");
          // 下書きごとの DO で直列化し、requestId ごとの受領・「この下書きの PBI」・結果不明の fence を持つ。
          const coordinator = env.MUTATIONS.getByName(
            `engineer-first/idea-boost:pbi-create:${pbiCreate[1]}`,
          );
          try {
            return secure(await coordinator.fetch(internal));
          } catch {
            // 転送で失敗しても Issue はできているかもしれない。再送を促さない。
            return secure(
              Response.json(
                {
                  ok: false,
                  error: "mutation_outcome_unresolved",
                  ambiguous: true,
                },
                { status: 503 },
              ),
            );
          }
        }
        const noteIssue = new URL(request.url).pathname.match(
          /^\/api\/team-notes\/(n_[a-z0-9]{8,32})\/issue$/,
        );
        if (noteIssue) {
          // 付箋の Issue 化（ADR 019）。付箋が無効なら存在しない経路と同じ 404。
          if (env.TEAM_NOTES_ENABLED !== "true")
            throw new AccessError(404, "not_found");
          if (request.method !== "POST")
            throw new AccessError(405, "method_not_allowed");
          if (githubWritesDisabled(env))
            throw new AccessError(403, "github_writes_disabled");
          if (!env.MUTATIONS)
            throw new AccessError(503, "mutation_coordinator_not_configured");
          // 実 Issue は画面から消せないので、編集の枠とは別の低い枠で数える。public-temporary では
          // 匿名全体を 1 つの key にまとめる（利用者を名乗り替えて枠を増やせないように）。
          if (!env.NOTE_ISSUE_LIMITER)
            throw new AccessError(503, "rate_limit_not_configured");
          if (
            !(
              await env.NOTE_ISSUE_LIMITER.limit({
                key:
                  env.AUTH_MODE === "public-temporary"
                    ? "public-note-issue"
                    : "note-issue:" + user.id,
              })
            ).success
          )
            throw new AccessError(429, "rate_limited");
          // 付箋ごとの DO で直列化し、requestId と「この付箋の Issue」を記録する。
          const coordinator = env.MUTATIONS.getByName(
            `engineer-first/idea-boost:note-issue:${noteIssue[1]}`,
          );
          try {
            return secure(await coordinator.fetch(internal));
          } catch {
            // 転送で失敗しても Issue はできているかもしれない。再送を促さない。
            return secure(
              Response.json(
                {
                  ok: false,
                  error: "mutation_outcome_unresolved",
                  ambiguous: true,
                },
                { status: 503 },
              ),
            );
          }
        }
        if (
          request.method === "GET" &&
          new URL(request.url).pathname === "/api/board" &&
          env.MUTATIONS
        ) {
          return secure(
            await env.MUTATIONS.getByName(
              "engineer-first/idea-boost:board-reader",
            ).fetch(internal),
          );
        }
        if (new URL(request.url).pathname === "/api/team-notes") {
          // ログイン必須化（#10）までは本番で匿名に書かせない。無効時は DO へ転送せず、
          // 問い合わせ文字列の検査より先に、存在しない経路と同じ 404 を返す。
          if (env.TEAM_NOTES_ENABLED !== "true")
            throw new AccessError(404, "not_found");
          if (new URL(request.url).search)
            throw new AccessError(400, "invalid_query");
          if (!env.TEAM_NOTES)
            throw new AccessError(503, "team_notes_not_configured");
          const notes = env.TEAM_NOTES.getByName(
            "engineer-first/idea-boost:team-notes",
          );
          let forward = internal;
          if (request.method === "POST") {
            // 付箋に Issue を結び付ける op は、その付箋から実際に作った Issue（付箋ごとの DO の受領）だけ通す。
            // 任意の番号を結び付けて、その付箋から二度と作れなくすることを防ぐ（ADR 019）。
            const text = await internal.text();
            let data: { op?: unknown; id?: unknown; number?: unknown } | null =
              null;
            try {
              data = text.length <= 16000 ? JSON.parse(text) : null;
            } catch {
              /* 形の誤りは DO が 400 で返す */
            }
            if (data?.op === "issue") {
              if (
                typeof data.id !== "string" ||
                !/^n_[a-z0-9]{8,32}$/.test(data.id)
              )
                throw new AccessError(400, "invalid_issue");
              if (!env.MUTATIONS)
                throw new AccessError(
                  503,
                  "mutation_coordinator_not_configured",
                );
              const receipt = await env.MUTATIONS.getByName(
                `engineer-first/idea-boost:note-issue:${data.id}`,
              ).fetch(new Request("https://internal/internal/note-issued"));
              const issued = receipt.ok
                ? ((await receipt.json()) as { issued?: { number?: number } })
                    .issued
                : null;
              if (!issued || issued.number !== data.number)
                throw new AccessError(409, "issue_not_from_note");
            }
            forward = new Request(internal, { body: text });
            // 読み直した本文の長さは元の Content-Length と違うことがある。転送では付け直させる。
            forward.headers.delete("content-length");
          }
          try {
            return secure(await notes.fetch(forward));
          } catch {
            // 転送で失敗しても、DO 側で書き込みが済んでいる可能性がある。再送を促さない。
            return secure(
              Response.json(
                {
                  ok: false,
                  error:
                    request.method === "POST"
                      ? "notes_outcome_unresolved"
                      : "service_unavailable",
                  ambiguous: request.method === "POST",
                },
                { status: 503 },
              ),
            );
          }
        }
        const dailyPath = new URL(request.url).pathname;
        const avatarPath =
          /^\/api\/daily\/avatar\/([a-z0-9-]{1,39})\/(96|192)$/.exec(dailyPath);
        if (avatarPath) {
          // メンバーの Discord のアイコン（2026-12-10）。mini の同期が学校のスクラムの記録に控えた WebP を配る。
          // 画面は Discord の CDN を読まない。URL の v（印）が今の絵と同じときだけ長くキャッシュさせる。
          if (request.method !== "GET")
            return secure(new Response(null, { status: 405 }));
          const [, login, size] = avatarPath;
          const params = new URL(request.url).searchParams;
          if ([...params.keys()].some((k) => k !== "v"))
            throw new AccessError(400, "invalid_query");
          if (!env.SCRUM || !dailyRoster(env).includes(login))
            throw new AccessError(404, "not_found");
          const found = await env.SCRUM.getByName(SCRUM_STORE_NAME).avatar(
            login,
            Number(size),
          );
          if (!found) throw new AccessError(404, "not_found");
          const r = secure(
            new Response(found.data, {
              headers: { "Content-Type": "image/webp" },
            }),
            "daily",
          );
          if (params.get("v") === found.hash)
            r.headers.set(
              "Cache-Control",
              "private, max-age=31536000, immutable",
            );
          return r;
        }
        if (dailyPath === "/api/daily") {
          // デイリーの記録（ADR 028）。GET は date だけ（DO が検査）、POST は query なし。
          if (request.method === "POST" && new URL(request.url).search)
            throw new AccessError(400, "invalid_query");
          if (!env.DAILY) throw new AccessError(503, "daily_not_configured");
          const headers = new Headers(internal.headers);
          headers.set("x-daily-roster", dailyRoster(env).join(","));
          let response: Response;
          try {
            response = await env.DAILY.getByName(
              "engineer-first/idea-boost:daily-scrum",
            ).fetch(new Request(internal, { headers }));
          } catch {
            // 転送で失敗しても DO 側で書き込みが済んでいる可能性がある。再送を促さない。
            return secure(
              Response.json(
                {
                  ok: false,
                  error:
                    request.method === "POST"
                      ? "daily_outcome_unresolved"
                      : "service_unavailable",
                  ambiguous: request.method === "POST",
                },
                { status: 503 },
              ),
            );
          }
          if (request.method !== "GET" || !response.ok) return secure(response);
          // 使える補助（AI・音声）は秘密の有無で決まる。画面はこれを見てボタンを出す（表示用。認可は各経路）。
          const data = (await response.json()) as Record<string, unknown>;
          // 既定の別名は settings に混ぜず別に返す（画面は呼び名の照合にだけ使い、保存しない。DO に実名を書かない）。
          data.defaultAliases = dailyDefaultAliases(env, dailyRoster(env));
          // 管理簿の順と氏名（secret）も同じく別に返す。日の記録を読むときだけ（view=plans などには付けない）。
          if (!new URL(request.url).searchParams.has("view")) {
            data.sheetMembers = dailySheetMembers(env, dailyRoster(env));
            data.people = await dailyPeople(env, dailyRoster(env));
          }
          return secure(
            Response.json({ ...data, features: dailyFeatures(env) }),
          );
        }
        if (dailyPath === "/api/daily/sheet") {
          // 管理簿へ入れる（ADR 031）。POST は画面のボタンが頼みを置く。GET は id か date でその結果を読む。
          // 記入の中身は返さない。中継の合言葉が無ければ経路ごと無い（画面はコピーのまま）。
          if (!env.DAILY || !dailyFeatures(env).sheet)
            throw new AccessError(404, "not_found");
          const queue = env.DAILY.getByName(SHEET_QUEUE_NAME);
          if (request.method === "GET") {
            const params = new URL(request.url).searchParams;
            const id = params.get("id") ?? undefined;
            const date = params.get("date") ?? undefined;
            if (
              [...params.keys()].some((k) => k !== "id" && k !== "date") ||
              (!id && !date) ||
              (id !== undefined && !/^[0-9a-f-]{36}$/.test(id)) ||
              (date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(date))
            )
              throw new AccessError(400, "invalid_query");
            return secure(
              Response.json({
                ok: true,
                ...(await queue.sheetStatus({ id, date })),
              }),
            );
          }
          if (request.method !== "POST")
            return secure(new Response(null, { status: 405 }));
          if (new URL(request.url).search)
            throw new AccessError(400, "invalid_query");
          let body: Record<string, unknown>;
          try {
            // 本文は internal から読む。internal を作ったときに元の request の本文はそちらへ移っていて、
            // request.text() は「使用済み」で失敗する（2026-12-09 の本番の invalid_request の原因）。
            const raw = await internal.text();
            if (raw.length > 30_000) throw new Error("too_large");
            body = JSON.parse(raw);
          } catch {
            throw new AccessError(400, "invalid_request");
          }
          if (
            !body ||
            typeof body !== "object" ||
            Object.keys(body).some(
              (k) => !["requestId", "date", "rows"].includes(k),
            ) ||
            typeof body.requestId !== "string" ||
            !/^[A-Za-z0-9_-]{8,80}$/.test(body.requestId)
          )
            throw new AccessError(400, "invalid_request");
          if (!sheetDateAllowed(body.date, Date.now()))
            throw new AccessError(400, "invalid_date");
          const named = new Set(
            dailySheetMembers(env, dailyRoster(env)).map((m) => m.login),
          );
          const parsed = parseSheetRows(body.rows, named);
          if ("error" in parsed)
            return secure(
              Response.json(
                { ok: false, error: parsed.error, login: parsed.login },
                { status: 400 },
              ),
            );
          if (!parsed.rows.length) throw new AccessError(400, "no_sheet_rows");
          let queued;
          try {
            queued = await queue.sheetEnqueue(
              body.requestId,
              body.date as string,
              parsed.rows,
              user.id,
            );
          } catch {
            // 置けたかどうか分からない。同じ requestId で読み直せば重ならないが、自動では送り直さない。
            return secure(
              Response.json(
                {
                  ok: false,
                  error: "sheet_outcome_unresolved",
                  ambiguous: true,
                },
                { status: 503 },
              ),
            );
          }
          if ("error" in queued) throw new AccessError(429, queued.error);
          const status = await queue.sheetStatus({ id: queued.job.id });
          return secure(
            Response.json({ ok: true, skipped: parsed.skipped, ...status }),
          );
        }
        if (dailyPath === "/api/daily/live") {
          // 同じ日の画面どうしの中継（ADR 028 改訂 3）。ログイン済みの会員と教室のマイク（device）だけ（CI の service token は上で 403、公開モードは 404）。
          // WebSocket は CORS の対象外なので、他サイトのページからの接続（CSWSH）を Origin で閉じる。
          const params = new URL(request.url).searchParams;
          if (
            request.method !== "GET" ||
            request.headers.get("Upgrade")?.toLowerCase() !== "websocket"
          )
            throw new AccessError(426, "upgrade_required");
          if (
            request.headers.get("Origin") !== env.APP_ORIGIN ||
            request.headers.get("Sec-Fetch-Site") === "cross-site"
          )
            throw new AccessError(403, "origin_mismatch");
          if (
            [...params.keys()].some((k) => k !== "date") ||
            !/^\d{4}-\d{2}-\d{2}$/.test(params.get("date") ?? "")
          )
            throw new AccessError(400, "invalid_query");
          if (!env.DAILY) throw new AccessError(503, "daily_not_configured");
          // 101 の応答は secure() で包み直さない（webSocket が落ちる）。本文を持たないので見出しも要らない。
          return env.DAILY.getByName(
            "engineer-first/idea-boost:daily-scrum",
          ).fetch(internal);
        }
        if (dailyPath === "/api/daily/calendar") {
          // 学校のカレンダーの登校日（ADR 028 追記）。記録は含まない。形が崩れていれば置かれていないのと同じに扱う。
          if (request.method !== "GET")
            return secure(new Response(null, { status: 405 }));
          if (new URL(request.url).search)
            throw new AccessError(400, "invalid_query");
          const parsed = parseSchoolCalendar(env.SCHOOL_CALENDAR ?? "");
          return secure(
            Response.json({
              ok: true,
              calendar: parsed
                ? JSON.parse(env.SCHOOL_CALENDAR as string)
                : null,
            }),
          );
        }
        if (dailyPath === "/api/daily/features") {
          // 使える補助だけ（記録は含まない）。本番確認で画面のボタンが出るかを確かめるのに使う。
          if (request.method !== "GET")
            return secure(new Response(null, { status: 405 }));
          return secure(
            Response.json({ ok: true, features: dailyFeatures(env) }),
          );
        }
        if (dailyPath.startsWith("/api/daily/")) {
          if (!env.DAILY) throw new AccessError(503, "daily_not_configured");
          const store = env.DAILY.getByName(
            "engineer-first/idea-boost:daily-scrum",
          );
          const result = await daily(internal, env, {
            roster: dailyRoster(env),
            reserve: async (
              kind: "ai" | "voice" | "ai-neurons",
              limit: number,
              amount = 1,
            ) => {
              try {
                return await store.reserve(
                  kind,
                  dailyJstDate(Date.now()),
                  limit,
                  amount,
                );
              } catch {
                return false; // 上限を確かめられないときは外部 API を呼ばない（fail closed）。
              }
            },
            // 前日の「今日やること」は記録の DO から読む（URL に本文を載せない）。
            plan: async (date: string, login: string) => {
              const url = new URL("/api/daily", request.url);
              url.searchParams.set("date", date);
              const r = await store.fetch(
                new Request(url, {
                  headers: {
                    "x-verified-user-id": user.id,
                    "x-daily-roster": dailyRoster(env).join(","),
                  },
                }),
              );
              if (!r.ok) return "";
              const data = (await r.json()) as {
                previous?: { plans?: Record<string, string> } | null;
              };
              return data.previous?.plans?.[login] ?? "";
            },
            board: async () => {
              const board = new Request(new URL("/api/board", request.url), {
                headers: {
                  "x-verified-user-id": user.id,
                  "X-Board-Snapshot": "1",
                },
              });
              if (env.MUTATIONS)
                return env.MUTATIONS.getByName(
                  "engineer-first/idea-boost:board-reader",
                ).fetch(board);
              return (
                (await api(board, env)) ??
                Response.json({ error: "not_found" }, { status: 404 })
              );
            },
          });
          return secure(
            result ??
              Response.json({ ok: false, error: "not_found" }, { status: 404 }),
          );
        }
        // 会議まとめの生成は Workers AI の 1 日の無料枠をチームで分け合う。isolate ごとの同時実行 409 だけでは
        // 上限にならないので、AI が有効なチームモードでは利用者ごとの枠で数え、binding が無い構成では閉じる。
        if (
          new URL(request.url).pathname === "/api/meetings/digest" &&
          request.method === "POST" &&
          env.AUTH_MODE !== "public-temporary" &&
          env.MEETINGS_AI_ENABLED === "true"
        ) {
          if (!env.MEETINGS_LIMITER)
            throw new AccessError(503, "rate_limit_not_configured");
          if (
            !(await env.MEETINGS_LIMITER.limit({ key: "meetings:" + user.id }))
              .success
          )
            throw new AccessError(429, "rate_limited");
        }
        // 会議まとめは読み取り専用でIssue mutationを持たないため、DO queueを通さない。
        const meeting = await meetings(internal, env);
        if (meeting) return secure(meeting);
        const result = await api(internal, env);
        if (result) return secure(result);
        if (request.method === "POST")
          return secure(new Response(null, { status: 405 }));
        return secure(
          await env.ASSETS.fetch(request),
          DAILY_PAGES.includes(new URL(request.url).pathname)
            ? "daily"
            : "board",
        );
      } catch (error) {
        const status = error instanceof AccessError ? error.status : 503;
        const code =
          error instanceof AccessError ? error.code : "service_unavailable";
        return secure(Response.json({ ok: false, error: code }, { status }));
      }
    },
  };
}
export default createWorker();
