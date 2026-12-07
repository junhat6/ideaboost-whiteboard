/**
 * Idea Boost の利用の数（PDCA の C、2026-12-08）。PostHog の送り先（Hog function）が、ルームの作成・招待を開いた・完了の
 * 画面閲覧が起きるたびに 1 件ずつ POST し、ここで JST の日ごとに数える。人の操作も PostHog の API キーも要らない。
 *
 * - 受け取るのはイベントの uuid・時刻・パス（`/rooms/:id/start` など、ID は PostHog 側で置換済み）だけ。
 *   uuid は同じイベントの送り直しを 1 回に数えるためだけに、その日と前日の分だけ持ち、日が過ぎたら消す。
 *   distinct_id・person・IP・URL のクエリは受け取らず、保存もしない（数だけ）。
 * - 運営チームの端末（cohort 764202・person の is_team）と utm_source=agent-check は PostHog の送り先の条件で除く。
 * - 受け口は合言葉（secret `POSTHOG_INGEST_SECRET`）を持つ要求だけ。無ければ経路ごと 404（fail closed）。
 */

export type GoalKind = "start" | "join" | "done";
export type GoalDay = {
  day: string;
  start: number;
  join: number;
  done: number;
};

/** PostHog の $pathname（ID 置換済み）→ 数える種類。ほかの画面は数えない。 */
export function goalKind(path: unknown): GoalKind | null {
  if (typeof path !== "string") return null;
  if (path === "/rooms/:id/start") return "start";
  if (/^\/invite\/:code\/?$/.test(path)) return "join";
  if (path === "/completed-rooms/:id") return "done";
  return null;
}

interface Storage {
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
  delete(key: string): Promise<boolean>;
  list<T>(options: { prefix: string }): Promise<Map<string, T>>;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** 1 日に数える上限（壊れた送り先が DO を埋めないように）。今の流入（1 日数十件）の 100 倍。 */
export const GOAL_DAILY_MAX = 2000;
/** 日ごとの数を残す日数。 */
export const GOAL_RETENTION_DAYS = 400;

export const jstDay = (ms: number) =>
  new Date(ms + 9 * 3600_000).toISOString().slice(0, 10);
const shiftDay = (day: string, delta: number) =>
  new Date(Date.parse(day + "T00:00:00Z") + delta * 86400_000)
    .toISOString()
    .slice(0, 10);

export class GoalCountStore {
  constructor(
    private storage: Storage,
    private now: () => number = Date.now,
  ) {}
  private async day(day: string): Promise<GoalDay> {
    return (
      (await this.storage.get<GoalDay>(`goal:${day}`)) ?? {
        day,
        start: 0,
        join: 0,
        done: 0,
      }
    );
  }
  /** 1 件数える。同じ uuid は 1 回だけ。日付は イベントの時刻の JST（受け取った時刻から 2 日より古い・未来は数えない）。 */
  async record(uuid: string, kind: GoalKind, at: number) {
    if (!UUID.test(uuid) || !["start", "join", "done"].includes(kind))
      return "invalid" as const;
    const today = jstDay(this.now());
    const day = jstDay(at);
    if (!Number.isFinite(at) || day > today || day < shiftDay(today, -1))
      return "out_of_range" as const;
    const seenKey = `goal-seen:${day}`;
    const seen = (await this.storage.get<string[]>(seenKey)) ?? [];
    const id = uuid.toLowerCase();
    if (seen.includes(id)) return "duplicate" as const;
    if (seen.length >= GOAL_DAILY_MAX) return "limit" as const;
    const counts = await this.day(day);
    counts[kind]++;
    seen.push(id);
    await this.storage.put(`goal:${day}`, counts);
    await this.storage.put(seenKey, seen);
    // 前日より古い uuid の控えは要らない（数え直しの窓は前日まで）。
    const old = await this.storage.list<string[]>({ prefix: "goal-seen:" });
    for (const key of old.keys())
      if (key.slice(10) < shiftDay(today, -1)) await this.storage.delete(key);
    return "counted" as const;
  }
  /** 過去分の埋め戻し（1 回だけ）。送り先が動き始める前の日だけを、PostHog で数えた値で置く。 */
  async backfill(days: GoalDay[], before: string) {
    if (!DAY.test(before)) return 0;
    let n = 0;
    for (const d of days) {
      if (
        !d ||
        !DAY.test(d.day) ||
        d.day >= before ||
        ![d.start, d.join, d.done].every(
          (v) => Number.isSafeInteger(v) && v >= 0 && v <= GOAL_DAILY_MAX,
        )
      )
        continue;
      await this.storage.put(`goal:${d.day}`, {
        day: d.day,
        start: d.start,
        join: d.join,
        done: d.done,
      });
      n++;
    }
    return n;
  }
  /** 直近 days 日（今日を含む）の日ごとの数。記録の無い日は 0。 */
  async recent(days = 14): Promise<GoalDay[]> {
    const today = jstDay(this.now());
    const all = await this.storage.list<GoalDay>({ prefix: "goal:" });
    for (const key of all.keys())
      if (key.slice(5) < shiftDay(today, -GOAL_RETENTION_DAYS))
        await this.storage.delete(key);
    return Array.from({ length: days }, (_, i) => {
      const day = shiftDay(today, i - days + 1);
      return all.get(`goal:${day}`) ?? { day, start: 0, join: 0, done: 0 };
    });
  }
  /** 一番古い記録の日（埋め戻しや送り先の開始が分かるように）。 */
  async firstDay(): Promise<string | null> {
    const all = await this.storage.list<GoalDay>({ prefix: "goal:" });
    return [...all.keys()].map((k) => k.slice(5)).sort()[0] ?? null;
  }
}

/** 受け口が使う DO の口（WorkTraceCoordinator の RPC）。 */
export type GoalCountApi = {
  recordGoal(uuid: string, kind: GoalKind, at: number): Promise<unknown>;
  backfillGoals(days: GoalDay[], before: string): Promise<number>;
};

/** 合言葉の照合（長さに関わらず全体を比べる）。 */
function sameSecret(given: string, expected: string) {
  const a = new TextEncoder().encode(given),
    b = new TextEncoder().encode(expected);
  let diff = a.length ^ b.length;
  for (let i = 0; i < b.length; i++) diff |= (a[i] ?? 0) ^ b[i];
  return diff === 0;
}
export const INGEST_PATH = "/ingest/posthog";

/**
 * PostHog の送り先からの POST。Access の外（認証の前）で呼ばれるので、合言葉が無い・違うときは何も読まずに閉じる。
 * 受け取った本文の中身はログに出さない。
 */
export async function handleGoalIngest(
  request: Request,
  env: { POSTHOG_INGEST_SECRET?: string },
  store: () => GoalCountApi,
): Promise<Response> {
  const secret = env.POSTHOG_INGEST_SECRET;
  if (typeof secret !== "string" || secret.length < 32)
    return Response.json({ ok: false, error: "not_found" }, { status: 404 });
  if (request.method !== "POST")
    return Response.json(
      { ok: false, error: "method_not_allowed" },
      { status: 405 },
    );
  const auth = request.headers.get("authorization") ?? "";
  if (!auth.startsWith("Bearer ") || !sameSecret(auth.slice(7), secret))
    return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
  if (new URL(request.url).search)
    return Response.json(
      { ok: false, error: "invalid_query" },
      { status: 400 },
    );
  const raw = await request.text();
  if (raw.length > 20_000)
    return Response.json({ ok: false, error: "too_large" }, { status: 413 });
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(raw);
  } catch {
    return Response.json(
      { ok: false, error: "invalid_request" },
      { status: 400 },
    );
  }
  if (!body || typeof body !== "object" || Array.isArray(body))
    return Response.json(
      { ok: false, error: "invalid_request" },
      { status: 400 },
    );
  if (Array.isArray(body.backfill)) {
    if (Object.keys(body).some((k) => !["backfill", "before"].includes(k)))
      return Response.json(
        { ok: false, error: "invalid_request" },
        { status: 400 },
      );
    const n = await store().backfillGoals(
      body.backfill as GoalDay[],
      body.before as string,
    );
    return Response.json({ ok: true, days: n });
  }
  if (Object.keys(body).some((k) => !["uuid", "timestamp", "path"].includes(k)))
    return Response.json(
      { ok: false, error: "invalid_request" },
      { status: 400 },
    );
  const kind = goalKind(body.path);
  // 数えない画面は受け取ったことだけ返す（送り先の条件が広すぎても失敗にしない）。
  if (!kind) return Response.json({ ok: true, result: "ignored" });
  const at = Date.parse(String(body.timestamp));
  const result = (await store().recordGoal(
    String(body.uuid),
    kind,
    at,
  )) as string;
  return Response.json(
    { ok: result !== "invalid", result },
    { status: result === "invalid" ? 400 : 200 },
  );
}
