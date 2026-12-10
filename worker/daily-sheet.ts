/**
 * デイリーを学校の DS 管理簿へ入れる頼みの受け渡し（ADR 031）。
 *
 * 作業ボードは学校の Google に入る鍵を持たない。画面の「管理簿へ入れる」は頼みをここへ置くだけで、mini の常駐の
 * 中継（scripts/daily-sheet/relay.mjs、AI なし）が受け取り、mini で許可済みの gog（学校のアカウント）で書いて、結果を返す。
 *
 * - 頼みを作れるのはログイン済みのメンバーが画面のボタンを押したときだけ（/api/daily/sheet、Access の内側）。
 *   AI・MCP・定期実行の経路は持たない。
 * - 中継の受け口（/relay/daily-sheet）は Access の外。合言葉（secret `DAILY_SHEET_RELAY_SECRET`、32 文字以上）を持つ
 *   要求だけ。無ければ 404。できるのは頼みを 1 件受け取ることと結果を返すことだけ（記録・ボードは読めない）。
 * - 氏名（実名）は DO に置かない。頼みは login で持ち、中継へ渡すときに secret `DAILY_SHEET_MEMBERS` で氏名にする。
 * - 受け取った後に結果が返らない頼みは、送り直さずに「結果が分かりません」にする（書いたかどうかは人が管理簿で確かめる）。
 *   管理簿への書き込みは日付と氏名で行を探すので、同じ頼みをもう一度押しても行は増えない。
 */
import { sheetCell } from "../web/daily-phrases.js";

interface Storage {
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
  delete(key: string): Promise<boolean>;
}

export type SheetRowInput = {
  login: string;
  absent: boolean;
  yesterday: string;
  today: string;
  blockers: string;
};
export type SheetResult = {
  ok: boolean;
  error?: string;
  message?: string;
  tab?: string;
  firstRow?: number;
  lastRow?: number;
  appended?: number;
  cells?: string[];
  warnings?: string[];
  /** 書いた行を画面が開くため（ADR 031 追記）。中継の設定の管理簿の ID とタブの gid。 */
  spreadsheetId?: string;
  gid?: number;
};
export type SheetJobState =
  | "pending" // 中継の受け取り待ち
  | "working" // 中継が受け取った
  | "done"
  | "failed"
  | "unknown" // 受け取った後に結果が返らなかった
  | "superseded" // 受け取られる前に、同じ日の新しい頼みに置き換わった
  | "expired"; // 受け取られないまま期限が過ぎた
export type SheetJob = {
  id: string;
  requestId: string;
  date: string;
  rows: SheetRowInput[];
  by: string;
  state: SheetJobState;
  createdAt: number;
  claimedAt?: number;
  finishedAt?: number;
  result?: SheetResult;
};

/** 中継が受け取ってから結果を返すまでの待ち。過ぎたら「結果が分かりません」。gog の 1 回は 60 秒で打ち切る。 */
export const SHEET_LEASE_MS = 5 * 60_000;
/** 受け取られない頼みを待つ時間（mini が止まっていても、戻ったら入れる）。 */
export const SHEET_PENDING_MS = 3 * 86400_000;
/** 頼みの記録を残す時間（画面が結果を読むため）。 */
export const SHEET_KEEP_MS = 7 * 86400_000;
/** 中継が最後に受け取りに来てから、動いているとみなす時間（昼は 5 秒、夜は 60 秒ごとに来る）。 */
export const SHEET_ALIVE_MS = 150_000;
/** 1 日に作れる頼みの数（押し間違いの連打で DO と管理簿を埋めない）。 */
export const SHEET_DAILY_MAX = 60;
const CELL_MAX = 1000; // 管理簿の 1 セル（手で貼る文の 10 倍ほど）。超えたら誰の欄かを返す

const shiftDay = (day: string, delta: number) =>
  new Date(Date.parse(day + "T00:00:00Z") + delta * 86400_000)
    .toISOString()
    .slice(0, 10);
const jstDay = (ms: number) =>
  new Date(ms + 9 * 3600_000).toISOString().slice(0, 10);

/** 画面から届いた行を検査して整える。名簿・管理簿の氏名に無い人は落とす（落とした数を返す）。 */
export function parseSheetRows(
  raw: unknown,
  named: Set<string>,
):
  | { rows: SheetRowInput[]; skipped: number }
  | { error: "sheet_rows_invalid" | "sheet_cell_too_long"; login?: string } {
  const bad = { error: "sheet_rows_invalid" as const };
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 20) return bad;
  const rows: SheetRowInput[] = [];
  const seen = new Set<string>();
  let skipped = 0;
  for (const r of raw) {
    if (!r || typeof r !== "object" || Array.isArray(r)) return bad;
    const o = r as Record<string, unknown>;
    if (
      Object.keys(o).some(
        (k) =>
          !["login", "absent", "yesterday", "today", "blockers"].includes(k),
      )
    )
      return bad;
    if (typeof o.login !== "string" || typeof o.absent !== "boolean")
      return bad;
    const text: Record<string, string> = {};
    for (const k of ["yesterday", "today", "blockers"]) {
      const v = o[k] ?? "";
      if (typeof v !== "string") return bad;
      const cell = sheetCell(v);
      // 欠席の人の文は入れないので、長さも問わない。
      if (!o.absent && [...cell].length > CELL_MAX)
        return { error: "sheet_cell_too_long", login: o.login };
      text[k] = cell;
    }
    if (seen.has(o.login)) return bad;
    seen.add(o.login);
    if (!named.has(o.login)) {
      skipped++;
      continue;
    }
    rows.push({
      login: o.login,
      absent: o.absent,
      yesterday: o.absent ? "" : text.yesterday,
      today: o.absent ? "" : text.today,
      blockers: o.absent ? "" : text.blockers,
    });
  }
  return { rows, skipped };
}

/** 中継が返した結果を、決めた形だけに絞る（画面に出すので、長さも絞る）。 */
export function parseSheetResult(raw: unknown): SheetResult | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.ok !== "boolean") return null;
  const text = (v: unknown, max: number) =>
    typeof v === "string" ? [...v].slice(0, max).join("") : undefined;
  const num = (v: unknown) =>
    Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) < 1e6
      ? (v as number)
      : undefined;
  const cells = Array.isArray(o.cells)
    ? o.cells
        .filter(
          (c): c is string => typeof c === "string" && /^[A-L]\d{1,6}$/.test(c),
        )
        .slice(0, 200)
    : undefined;
  const warnings = Array.isArray(o.warnings)
    ? o.warnings
        .map((w) => text(w, 200))
        .filter((w): w is string => !!w)
        .slice(0, 3)
    : undefined;
  return {
    ok: o.ok,
    error: o.ok ? undefined : (text(o.error, 40) ?? "failed"),
    message: text(o.message, 300),
    tab: text(o.tab, 60),
    firstRow: num(o.firstRow),
    lastRow: num(o.lastRow),
    appended: num(o.appended),
    cells,
    warnings,
    spreadsheetId:
      typeof o.spreadsheetId === "string" &&
      /^[A-Za-z0-9_-]{20,100}$/.test(o.spreadsheetId)
        ? o.spreadsheetId
        : undefined,
    gid:
      Number.isSafeInteger(o.gid) && (o.gid as number) >= 0
        ? (o.gid as number)
        : undefined,
  };
}

/** 画面へ返す形（記入の中身は返さない）。 */
export type SheetJobView = {
  id: string;
  date: string;
  state: SheetJobState;
  createdAt: number;
  finishedAt?: number;
  result?: SheetResult;
};
const view = (j: SheetJob): SheetJobView => ({
  id: j.id,
  date: j.date,
  state: j.state,
  createdAt: j.createdAt,
  finishedAt: j.finishedAt,
  result: j.result,
});

export class DailySheetQueue {
  constructor(
    private storage: Storage,
    private now: () => number = Date.now,
    private newId: () => string = () => crypto.randomUUID(),
  ) {}
  private async ids() {
    return (await this.storage.get<string[]>("sheet-jobs")) ?? [];
  }
  private job(id: string) {
    return this.storage.get<SheetJob>(`sheet-job:${id}`);
  }
  private save(job: SheetJob) {
    return this.storage.put(`sheet-job:${job.id}`, job);
  }
  /** 期限の過ぎた頼みを片付ける（受け取り後に返らない → unknown、待ちすぎ → expired、古い記録は消す）。 */
  private async sweep() {
    const now = this.now();
    const keep: string[] = [];
    for (const id of await this.ids()) {
      const j = await this.job(id);
      if (!j) continue;
      if (now - j.createdAt > SHEET_KEEP_MS) {
        await this.storage.delete(`sheet-job:${id}`);
        await this.storage.delete(`sheet-req:${j.requestId}`);
        continue;
      }
      if (j.state === "working" && now - (j.claimedAt ?? 0) > SHEET_LEASE_MS) {
        j.state = "unknown";
        j.finishedAt = now;
        await this.save(j);
      } else if (
        j.state === "pending" &&
        now - j.createdAt > SHEET_PENDING_MS
      ) {
        j.state = "expired";
        j.finishedAt = now;
        await this.save(j);
      }
      keep.push(id);
    }
    await this.storage.put("sheet-jobs", keep);
    return keep;
  }
  /** 頼みを置く。同じ requestId は 1 件だけ。同じ日のまだ受け取られていない頼みは、新しい方に置き換える。 */
  async enqueue(
    requestId: string,
    date: string,
    rows: SheetRowInput[],
    by: string,
  ): Promise<{ job: SheetJobView } | { error: string }> {
    const prior = await this.storage.get<string>(`sheet-req:${requestId}`);
    if (prior) {
      const j = await this.job(prior);
      if (j) return { job: view(j) };
    }
    const ids = await this.sweep();
    const today = jstDay(this.now());
    const counter = (await this.storage.get<{ day: string; n: number }>(
      "sheet-count",
    )) ?? { day: today, n: 0 };
    if (counter.day !== today) Object.assign(counter, { day: today, n: 0 });
    if (counter.n >= SHEET_DAILY_MAX) return { error: "sheet_daily_limit" };
    for (const id of ids) {
      const j = await this.job(id);
      if (j && j.state === "pending" && j.date === date) {
        j.state = "superseded";
        j.finishedAt = this.now();
        await this.save(j);
      }
    }
    const job: SheetJob = {
      id: this.newId(),
      requestId,
      date,
      rows,
      by,
      state: "pending",
      createdAt: this.now(),
    };
    await this.save(job);
    await this.storage.put(`sheet-req:${requestId}`, job.id);
    await this.storage.put("sheet-jobs", [...ids, job.id]);
    counter.n++;
    await this.storage.put("sheet-count", counter);
    return { job: view(job) };
  }
  /** 画面が結果を読む。id か、その日の一番新しい頼み。中継が動いているかも返す。 */
  async status(q: { id?: string; date?: string }) {
    await this.sweep();
    let job: SheetJob | undefined;
    if (q.id) job = await this.job(q.id);
    else if (q.date)
      for (const id of [...(await this.ids())].reverse()) {
        const j = await this.job(id);
        if (j?.date === q.date) {
          job = j;
          break;
        }
      }
    const seen = (await this.storage.get<number>("sheet-relay-seen")) ?? 0;
    return {
      job: job ? view(job) : null,
      relay: {
        alive: this.now() - seen < SHEET_ALIVE_MS,
        seenAt: seen || null,
      },
    };
  }
  /** 中継が一番古い待ちの頼みを 1 件受け取る。 */
  async claim(): Promise<SheetJob | null> {
    await this.storage.put("sheet-relay-seen", this.now());
    for (const id of await this.sweep()) {
      const j = await this.job(id);
      if (j?.state !== "pending") continue;
      j.state = "working";
      j.claimedAt = this.now();
      await this.save(j);
      return j;
    }
    return null;
  }
  /** 中継が結果を返す。受け取り中の頼みにだけ（期限切れで unknown にした後は受け付けない）。 */
  async finish(id: string, result: SheetResult) {
    await this.sweep();
    const j = await this.job(id);
    if (!j || j.state !== "working") return false;
    j.state = result.ok ? "done" : "failed";
    j.finishedAt = this.now();
    j.result = result;
    await this.save(j);
    return true;
  }
}

/** Worker が使う DO の口（DailyScrumCoordinator の RPC）。 */
export type SheetQueueApi = {
  sheetClaim(): Promise<SheetJob | null>;
  sheetFinish(id: string, result: SheetResult): Promise<boolean>;
};

export const RELAY_PATH = "/relay/daily-sheet";
/** 合言葉の照合（長さに関わらず全体を比べる）。 */
function sameSecret(given: string, expected: string) {
  const a = new TextEncoder().encode(given),
    b = new TextEncoder().encode(expected);
  let diff = a.length ^ b.length;
  for (let i = 0; i < b.length; i++) diff |= (a[i] ?? 0) ^ b[i];
  return diff === 0;
}
const json = (body: unknown, status = 200) => Response.json(body, { status });

/**
 * mini の中継からの POST（Access の外）。合言葉が無い・違うときは何も読まずに閉じる。
 * names は login → 管理簿の氏名（secret）。受け取った頼みの login を氏名にして渡す。氏名の無い人は渡さない。
 */
export async function handleSheetRelay(
  request: Request,
  env: { DAILY_SHEET_RELAY_SECRET?: string },
  names: Map<string, string>,
  queue: () => SheetQueueApi,
): Promise<Response> {
  const secret = env.DAILY_SHEET_RELAY_SECRET;
  if (typeof secret !== "string" || secret.length < 32)
    return json({ ok: false, error: "not_found" }, 404);
  if (request.method !== "POST")
    return json({ ok: false, error: "method_not_allowed" }, 405);
  const auth = request.headers.get("authorization") ?? "";
  if (!auth.startsWith("Bearer ") || !sameSecret(auth.slice(7), secret))
    return json({ ok: false, error: "unauthorized" }, 401);
  if (new URL(request.url).search)
    return json({ ok: false, error: "invalid_query" }, 400);
  const raw = await request.text();
  if (raw.length > 20_000) return json({ ok: false, error: "too_large" }, 413);
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(raw);
  } catch {
    return json({ ok: false, error: "invalid_request" }, 400);
  }
  if (!body || typeof body !== "object" || Array.isArray(body))
    return json({ ok: false, error: "invalid_request" }, 400);
  if (body.op === "claim" && Object.keys(body).length === 1) {
    const job = await queue().sheetClaim();
    if (!job) return json({ ok: true, job: null });
    return json({
      ok: true,
      job: {
        id: job.id,
        date: job.date,
        rows: job.rows
          .filter((r) => names.has(r.login))
          .map((r) => ({
            name: names.get(r.login)!,
            absent: r.absent,
            yesterday: r.yesterday,
            today: r.today,
            blockers: r.blockers,
          })),
      },
    });
  }
  if (
    body.op === "finish" &&
    typeof body.id === "string" &&
    body.id.length <= 80 &&
    Object.keys(body).every((k) => ["op", "id", "result"].includes(k))
  ) {
    const result = parseSheetResult(body.result);
    if (!result) return json({ ok: false, error: "invalid_request" }, 400);
    const accepted = await queue().sheetFinish(body.id, result);
    return json({ ok: true, accepted });
  }
  return json({ ok: false, error: "invalid_request" }, 400);
}

/** 画面から頼める日（今日と、7 日前まで）。 */
export function sheetDateAllowed(date: unknown, now: number) {
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date))
    return false;
  const today = jstDay(now);
  return date <= today && date >= shiftDay(today, -7);
}
