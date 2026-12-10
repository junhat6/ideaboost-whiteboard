/**
 * 学校のスクラムの記録（ADR 032）。作業ボード自身が持つ Sprint・PBI・Task・重み・Status と、その変更の履歴。
 *
 * - GitHub Issues（engineer-first/idea-boost）には書かない。学校用の PBI・Task は先生に見せる記録で、AI が仕事をする
 *   根拠ではないため、Idea Boost 本体の Issue と混ぜない（オーナーの決定、2026-12-09）。
 * - 保存は Durable Object の SQLite（全体で 1 つ、ScrumCoordinator）。表は sprints・items（PBI と Task）・events（履歴）・
 *   requests（送り直しの判定）・baselines（スプリント最初の重み）。
 * - 書き込みは 1 回の呼び出しに複数の操作（ops）を並べ、全部が通るか、何もしないかのどちらか（transactionSync）。
 *   requestId が同じで本文も同じなら前回の結果を返す（二重に書かない）。本文が違えば request_id_reused。
 * - 変わった項目は 1 つずつ events に残す（いつ・誰が・どの項目が・前→後）。バーンダウンと「途中で増えた・抜けた」は
 *   events を時刻まで再生して計算する（sprintFlow）。
 * - 読み出しは人が見る画面と bot のためのもの。AI エージェントの実装の根拠に戻す道は作らない（MCP の読み取りは本文を返さない）。
 */

/** Cloudflare の SqlStorage のうち、ここで使う形だけ（試験では node:sqlite で同じ形を作る）。 */
export interface ScrumSql {
  exec(
    query: string,
    ...bindings: (string | number | null | ArrayBuffer)[]
  ): { toArray(): Record<string, unknown>[] };
}
export interface ScrumStorage {
  sql: ScrumSql;
  transactionSync<T>(fn: () => T): T;
}

/** Project 3 の Status の選択肢と同じ並び（GitHub から取り込んだ値をそのまま持てるように）。 */
export const SCRUM_STATUSES = [
  "未整理",
  "壁打ち中",
  "着手可能",
  "作業中",
  "レビュー中",
  "完了",
  "見送り",
] as const;
export type ScrumStatus = (typeof SCRUM_STATUSES)[number];

/** PBI のジャンル（画面の絞り込みと予定の段）。bot が PBI ごとに書く。 */
export const SCRUM_GENRES = ["ハッカソン", "アプリ", "発信", "その他"] as const;
export type ScrumGenre = (typeof SCRUM_GENRES)[number];
/** 予定（マスタースケジュール）の段。スプリントの段とジャンルの段。 */
export const PLAN_LANES = ["スプリント", ...SCRUM_GENRES] as const;
export type PlanLane = (typeof PLAN_LANES)[number];
/**
 * 予定の 1 行。節目（date だけ）か帯（start〜end）。ref は bot が決める外の鍵で、同じ ref は上書きする。
 * 日付は JST の YYYY-MM-DD。
 */
export type PlanEntry = {
  ref: string;
  kind: "milestone" | "band";
  lane: PlanLane;
  title: string;
  start: string;
  end: string | null;
  updatedAt: number;
};

export const SCRUM_LIMITS = {
  /** 1 回の呼び出しの操作の数。Sprint 1 つ分（PBI 20・Task 60 程度）を 1 回で書ける幅。 */
  ops: 300,
  /** 保存できる PBI と Task の合計。学校の 1 年分（数十 Sprint）でも足りる。 */
  items: 5000,
  title: 256,
  body: 60000,
  goal: 4000,
  assignees: 10,
  points: 100,
  estimate: 200,
  /** 予定（節目・帯）の件数と題の長さ。 */
  plan: 200,
  planTitle: 40,
  /** メンバー（呼び名・Discord の ID、2026-12-10）の人数、呼び名の数と長さ。 */
  members: 20,
  callNames: 8,
  callName: 20,
  /** アイコン 1 枚の大きさ（WebP）。96px・192px の顔の絵は数 KB〜数十 KB。 */
  avatarBytes: 64 * 1024,
  /** requestId を覚えておく日数と件数。 */
  requestDays: 30,
  requests: 3000,
} as const;

const DAY_MS = 86400_000;
const REF = /^[A-Za-z0-9][A-Za-z0-9:_.#/-]{0,79}$/;
const LOGIN = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const REQUEST_ID = /^[A-Za-z0-9_-]{12,80}$/;

export type ItemKind = "pbi" | "task";
export type CloseReason = "completed" | "not_planned";
export type ScrumItem = {
  id: number;
  /**
   * 人に見せる番号（#番号）。記録の中で重ならない。GitHub から取り込んだもの（ref が github:<番号>）は元の Issue 番号、
   * 記録だけのものは作った時点の最大の番号の次（Sprint 14 の続きの短い番号）。
   */
  number: number;
  kind: ItemKind;
  ref: string | null;
  /** Task の親の PBI の id。PBI では null。 */
  pbi: number | null;
  /** PBI の Sprint。Task では、親と違う Sprint に置いたときだけ値があり、null なら親の Sprint に従う。 */
  sprint: number | null;
  /** PBI の並び順（小さいほど上）。 */
  rank: number | null;
  title: string;
  body: string;
  status: ScrumStatus | null;
  /** PBI の Story points。 */
  points: number | null;
  /** Task の見積もり時間（h）。 */
  estimate: number | null;
  /** PBI のジャンル（SCRUM_GENRES）。Task と未設定は null。 */
  genre: ScrumGenre | null;
  assignees: string[];
  state: "open" | "closed";
  reason: CloseReason | null;
  createdAt: number;
  updatedAt: number;
  closedAt: number | null;
  revision: number;
};
export type ScrumSprint = {
  number: number;
  title: string;
  /** 開始日（JST の YYYY-MM-DD）。 */
  start: string | null;
  /** レビュー日（JST の YYYY-MM-DD）。 */
  review: string | null;
  goal: string;
  updatedAt: number;
};
export type ScrumEvent = {
  seq: number;
  at: number;
  actor: string;
  item: number | null;
  sprint: number | null;
  field: string;
  old: unknown;
  new: unknown;
};

export class ScrumError extends Error {
  constructor(
    public code: string,
    public index: number | null = null,
    public detail?: string,
  ) {
    super(code);
  }
}

/** バーンダウンと同じ「済み」の決め方（server/github.mjs の /api/burndown）。 */
export function itemComplete(i: {
  status: string | null;
  state: string;
  reason: string | null;
}) {
  return (
    !itemDropped(i) &&
    (i.status === "完了" || (i.state === "closed" && i.reason === "completed"))
  );
}
/** 見送り（Status が見送り、または予定外で閉じた）。残りにも済みにも数えない。 */
export function itemDropped(i: {
  status: string | null;
  state: string;
  reason: string | null;
}) {
  return (
    i.status === "見送り" ||
    (i.state === "closed" && i.reason === "not_planned")
  );
}

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS sprints (number INTEGER PRIMARY KEY, title TEXT NOT NULL, start TEXT, review TEXT, goal TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS items (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, ref TEXT UNIQUE, parent INTEGER, sprint INTEGER, rank REAL, title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', status TEXT, points REAL, estimate REAL, assignees TEXT NOT NULL DEFAULT '[]', state TEXT NOT NULL DEFAULT 'open', reason TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, closed_at INTEGER, revision INTEGER NOT NULL DEFAULT 1)`,
  `CREATE INDEX IF NOT EXISTS items_sprint ON items (sprint)`,
  `CREATE INDEX IF NOT EXISTS items_parent ON items (parent)`,
  `CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, actor TEXT NOT NULL, item INTEGER, sprint INTEGER, field TEXT NOT NULL, old TEXT, new TEXT, request TEXT)`,
  `CREATE INDEX IF NOT EXISTS events_item ON events (item)`,
  `CREATE TABLE IF NOT EXISTS requests (id TEXT PRIMARY KEY, hash TEXT NOT NULL, at INTEGER NOT NULL, result TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS baselines (sprint INTEGER PRIMARY KEY, at INTEGER NOT NULL, actor TEXT NOT NULL, snapshot TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS plan (ref TEXT PRIMARY KEY, lane TEXT NOT NULL, title TEXT NOT NULL, start TEXT NOT NULL, end TEXT, updated_at INTEGER NOT NULL)`,
  // メンバーの呼び名（声で話し手を切り替える）と Discord の ID（アイコンの同期）。2026-12-10。実名は公開リポジトリに
  // 置かないので、値は bot（/bot/scrum）・MCP が書くこの表にだけ持つ。
  `CREATE TABLE IF NOT EXISTS members (login TEXT PRIMARY KEY, call_names TEXT NOT NULL DEFAULT '[]', discord TEXT, updated_at INTEGER NOT NULL)`,
  // Discord のアイコンの控え（WebP、96px と 192px）。画面は Discord の CDN を読まず、ここから配る。
  `CREATE TABLE IF NOT EXISTS avatars (login TEXT NOT NULL, size INTEGER NOT NULL, hash TEXT NOT NULL, data BLOB NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (login, size))`,
];
/** 控えるアイコンの大きさ（px）。画面は 1x に 96、2x に 192 を使う。 */
export const AVATAR_SIZES = [96, 192] as const;
export type AvatarSize = (typeof AVATAR_SIZES)[number];
export type ScrumMember = {
  login: string;
  callNames: string[];
  discord: string | null;
  /** 今のアイコンの印（バイト列の SHA-256 の先頭 16 桁）。無ければ null。 */
  avatar: string | null;
};
const DISCORD_ID = /^\d{15,22}$/;

type Row = Record<string, unknown>;
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

function rowItem(r: Row): ScrumItem {
  return {
    id: Number(r.id),
    number: Number(r.number),
    kind: r.kind as ItemKind,
    ref: (r.ref as string) ?? null,
    pbi: num(r.parent),
    sprint: num(r.sprint),
    rank: num(r.rank),
    title: String(r.title),
    body: String(r.body ?? ""),
    status: (r.status as ScrumStatus) ?? null,
    points: num(r.points),
    estimate: num(r.estimate),
    genre: (r.genre as ScrumGenre) ?? null,
    assignees: JSON.parse(String(r.assignees ?? "[]")),
    state: r.state === "closed" ? "closed" : "open",
    reason: (r.reason as CloseReason) ?? null,
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
    closedAt: num(r.closed_at),
    revision: Number(r.revision),
  };
}
function rowSprint(r: Row): ScrumSprint {
  return {
    number: Number(r.number),
    title: String(r.title),
    start: (r.start as string) ?? null,
    review: (r.review as string) ?? null,
    goal: String(r.goal ?? ""),
    updatedAt: Number(r.updated_at),
  };
}

function rowPlan(r: Row): PlanEntry {
  return {
    ref: String(r.ref),
    kind: r.end ? "band" : "milestone",
    lane: r.lane as PlanLane,
    title: String(r.title),
    start: String(r.start),
    end: (r.end as string) ?? null,
    updatedAt: Number(r.updated_at),
  };
}

// ---- 入力の検査（書き込み前に全部の op を確かめる） ----

type Target = { id?: number; ref?: string };
export type ScrumOp =
  | {
      op: "sprint";
      number: number;
      title?: string;
      start?: string | null;
      review?: string | null;
      goal?: string;
    }
  | ({
      op: "pbi";
      sprint?: number | null;
      title?: string;
      body?: string;
      status?: ScrumStatus | null;
      points?: number | null;
      genre?: ScrumGenre | null;
      assignees?: string[];
      rank?: number | null;
      newRef?: string;
      revision?: number;
    } & Target)
  | ({
      op: "task";
      pbi?: number | string;
      sprint?: number | null;
      title?: string;
      body?: string;
      status?: ScrumStatus | null;
      estimate?: number | null;
      assignees?: string[];
      newRef?: string;
      revision?: number;
    } & Target)
  | ({ op: "close"; reason?: CloseReason; revision?: number } & Target)
  | ({ op: "reopen"; revision?: number } & Target)
  | { op: "order"; sprint: number; pbis: (number | string)[] }
  | { op: "baseline"; sprint: number; replace?: boolean }
  | {
      op: "plan";
      ref: string;
      lane: PlanLane;
      title: string;
      date?: string;
      start?: string;
      end?: string;
    }
  | { op: "unplan"; ref: string }
  | {
      op: "member";
      login: string;
      callNames?: string[];
      discord?: string | null;
    }
  | { op: "unmember"; login: string };

const OP_KEYS: Record<string, string[]> = {
  sprint: ["op", "number", "title", "start", "review", "goal"],
  pbi: [
    "op",
    "id",
    "ref",
    "newRef",
    "sprint",
    "title",
    "body",
    "status",
    "points",
    "genre",
    "assignees",
    "rank",
    "revision",
  ],
  task: [
    "op",
    "id",
    "ref",
    "newRef",
    "pbi",
    "sprint",
    "title",
    "body",
    "status",
    "estimate",
    "assignees",
    "revision",
  ],
  close: ["op", "id", "ref", "reason", "revision"],
  reopen: ["op", "id", "ref", "revision"],
  order: ["op", "sprint", "pbis"],
  baseline: ["op", "sprint", "replace"],
  plan: ["op", "ref", "lane", "title", "date", "start", "end"],
  unplan: ["op", "ref"],
  member: ["op", "login", "callNames", "discord"],
  unmember: ["op", "login"],
};

const sprintNumber = (v: unknown) =>
  Number.isSafeInteger(v) && (v as number) >= 1 && (v as number) <= 9999;
const itemId = (v: unknown) =>
  Number.isSafeInteger(v) && (v as number) >= 1 && (v as number) < 1e9;
const text = (v: unknown, max: number, min = 0) =>
  typeof v === "string" && [...v].length >= min && [...v].length <= max;
const weight = (v: unknown, max: number) =>
  v === null ||
  (typeof v === "number" &&
    Number.isFinite(v) &&
    v >= 0 &&
    v <= max &&
    Math.round(v * 100) === v * 100);
const realDate = (v: string) =>
  DATE.test(v) && new Date(v + "T00:00:00Z").toISOString().startsWith(v);

/** 1 つの op の形を確かめる。誤りは ScrumError（index 付き）で返す。 */
export function validateOp(raw: unknown, index: number): ScrumOp {
  const bad = (detail: string) => new ScrumError("invalid_op", index, detail);
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw bad("op は object");
  const v = raw as Record<string, unknown>;
  const keys = OP_KEYS[v.op as string];
  if (!keys) throw bad("op は " + Object.keys(OP_KEYS).join("・"));
  for (const k of Object.keys(v))
    if (!keys.includes(k)) throw bad(`${v.op} に ${k} は使えない`);
  if (v.id !== undefined && !itemId(v.id)) throw bad("id は正の整数");
  if (v.ref !== undefined && !(typeof v.ref === "string" && REF.test(v.ref)))
    throw bad("ref は英数字と :_.#/- の 80 文字まで");
  if (
    v.newRef !== undefined &&
    !(typeof v.newRef === "string" && REF.test(v.newRef))
  )
    throw bad("newRef は英数字と :_.#/- の 80 文字まで");
  if (v.id !== undefined && v.ref !== undefined)
    throw bad("id と ref はどちらか 1 つ");
  if (
    v.revision !== undefined &&
    !(Number.isSafeInteger(v.revision) && (v.revision as number) >= 1)
  )
    throw bad("revision は正の整数");
  if (v.title !== undefined && !text(v.title, SCRUM_LIMITS.title, 1))
    throw bad(`title は 1〜${SCRUM_LIMITS.title} 文字`);
  if (v.body !== undefined && !text(v.body, SCRUM_LIMITS.body))
    throw bad(`body は ${SCRUM_LIMITS.body} 文字まで`);
  if (
    v.status !== undefined &&
    v.status !== null &&
    !SCRUM_STATUSES.includes(v.status as ScrumStatus)
  )
    throw bad("status は " + SCRUM_STATUSES.join("・") + " か null");
  if (
    v.assignees !== undefined &&
    !(
      Array.isArray(v.assignees) &&
      v.assignees.length <= SCRUM_LIMITS.assignees &&
      v.assignees.every((a) => typeof a === "string" && LOGIN.test(a)) &&
      new Set(v.assignees).size === v.assignees.length
    )
  )
    throw bad("assignees は GitHub の login（英小文字）の配列、重複なし");
  if (
    v.sprint !== undefined &&
    !(v.sprint === null && (v.op === "pbi" || v.op === "task")) &&
    !sprintNumber(v.sprint)
  )
    throw bad("sprint は 1〜9999 の整数");
  switch (v.op) {
    case "sprint":
      if (v.number === undefined || !sprintNumber(v.number))
        throw bad("number は 1〜9999 の整数");
      for (const k of ["start", "review"] as const)
        if (
          v[k] !== undefined &&
          v[k] !== null &&
          !(typeof v[k] === "string" && realDate(v[k] as string))
        )
          throw bad(`${k} は YYYY-MM-DD`);
      if (v.goal !== undefined && !text(v.goal, SCRUM_LIMITS.goal))
        throw bad(`goal は ${SCRUM_LIMITS.goal} 文字まで`);
      break;
    case "pbi":
      if (v.points !== undefined && !weight(v.points, SCRUM_LIMITS.points))
        throw bad(
          `points は 0〜${SCRUM_LIMITS.points}（小数 2 桁まで）か null`,
        );
      if (
        v.genre !== undefined &&
        v.genre !== null &&
        !SCRUM_GENRES.includes(v.genre as ScrumGenre)
      )
        throw bad("genre は " + SCRUM_GENRES.join("・") + " か null");
      if (
        v.rank !== undefined &&
        v.rank !== null &&
        !(typeof v.rank === "number" && Number.isFinite(v.rank))
      )
        throw bad("rank は数");
      break;
    case "task":
      if (
        v.pbi !== undefined &&
        !itemId(v.pbi) &&
        !(typeof v.pbi === "string" && REF.test(v.pbi))
      )
        throw bad("pbi は PBI の id（数）か ref（文字列）");
      if (
        v.estimate !== undefined &&
        !weight(v.estimate, SCRUM_LIMITS.estimate)
      )
        throw bad(
          `estimate は 0〜${SCRUM_LIMITS.estimate} 時間（小数 2 桁まで）か null`,
        );
      break;
    case "close":
      if (v.id === undefined && v.ref === undefined)
        throw bad("id か ref が要る");
      if (
        v.reason !== undefined &&
        v.reason !== "completed" &&
        v.reason !== "not_planned"
      )
        throw bad("reason は completed か not_planned");
      break;
    case "reopen":
      if (v.id === undefined && v.ref === undefined)
        throw bad("id か ref が要る");
      break;
    case "order":
      if (!sprintNumber(v.sprint)) throw bad("sprint は 1〜9999 の整数");
      if (
        !Array.isArray(v.pbis) ||
        !v.pbis.length ||
        v.pbis.length > 500 ||
        !v.pbis.every(
          (p) => itemId(p) || (typeof p === "string" && REF.test(p)),
        )
      )
        throw bad("pbis は PBI の id か ref の配列");
      break;
    case "baseline":
      if (!sprintNumber(v.sprint)) throw bad("sprint は 1〜9999 の整数");
      if (v.replace !== undefined && typeof v.replace !== "boolean")
        throw bad("replace は true / false");
      break;
    case "plan": {
      if (v.ref === undefined) throw bad("ref が要る");
      if (!PLAN_LANES.includes(v.lane as PlanLane))
        throw bad("lane は " + PLAN_LANES.join("・"));
      if (!text(v.title, SCRUM_LIMITS.planTitle, 1))
        throw bad(`title は 1〜${SCRUM_LIMITS.planTitle} 文字`);
      const day = (k: string) =>
        typeof v[k] === "string" && realDate(v[k] as string);
      const milestone =
        v.date !== undefined && v.start === undefined && v.end === undefined;
      const band = v.date === undefined && day("start") && day("end");
      if (milestone ? !day("date") : !band)
        throw bad("節目は date、帯は start と end（YYYY-MM-DD）");
      if (band && (v.start as string) > (v.end as string))
        throw bad("start は end より前");
      break;
    }
    case "unplan":
      if (v.ref === undefined) throw bad("ref が要る");
      break;
    case "member":
    case "unmember":
      if (typeof v.login !== "string" || !LOGIN.test(v.login))
        throw bad("login は GitHub の login（英小文字）");
      if (
        v.callNames !== undefined &&
        !(
          Array.isArray(v.callNames) &&
          v.callNames.length <= SCRUM_LIMITS.callNames &&
          v.callNames.every(
            (n) =>
              typeof n === "string" &&
              n.trim() === n &&
              text(n, SCRUM_LIMITS.callName, 1) &&
              !/[\s、,，]/.test(n),
          ) &&
          new Set(v.callNames).size === v.callNames.length
        )
      )
        throw bad(
          `callNames は空白・読点を含まない 1〜${SCRUM_LIMITS.callName} 文字の配列（${SCRUM_LIMITS.callNames} 個まで、重複なし）`,
        );
      if (
        v.discord !== undefined &&
        v.discord !== null &&
        !(typeof v.discord === "string" && DISCORD_ID.test(v.discord))
      )
        throw bad("discord は Discord のユーザー ID（数字）か null");
      break;
  }
  return v as ScrumOp;
}

/** 本文の比較用の印（requestId の送り直しの判定）。キーの順をそろえて文字列にする。 */
function stable(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(stable).join(",") + "]";
  if (value && typeof value === "object")
    return (
      "{" +
      Object.keys(value)
        .sort()
        .map(
          (k) =>
            JSON.stringify(k) +
            ":" +
            stable((value as Record<string, unknown>)[k]),
        )
        .join(",") +
      "}"
    );
  return JSON.stringify(value);
}

export type ApplyResult =
  | {
      ok: true;
      alreadyProcessed?: true;
      results: {
        op: string;
        id?: number;
        number?: number;
        ref?: string | null;
        sprint?: number;
        created?: boolean;
        changed: string[];
      }[];
      revision: number;
    }
  | { ok: false; error: string; index?: number | null; detail?: string };

export type ScrumSnapshot = {
  sprints: ScrumSprint[];
  pbis: ScrumItem[];
  tasks: ScrumItem[];
  baselines: { sprint: number; at: number }[];
  /** 予定（マスタースケジュールの節目と帯）。Sprint で絞っても全部返す。 */
  plan: PlanEntry[];
  /** メンバーの呼び名・Discord の ID・アイコンの印（2026-12-10）。Sprint で絞っても全部返す。 */
  members: ScrumMember[];
  /** 最後の履歴の番号。変わっていなければ同じ値。 */
  revision: number;
};

/** Task が数えられる Sprint（自分の値が無ければ親の PBI の Sprint）。 */
export function effectiveSprint(task: ScrumItem, pbis: Map<number, ScrumItem>) {
  return task.sprint ?? pbis.get(task.pbi ?? -1)?.sprint ?? null;
}

export class ScrumStore {
  constructor(
    private storage: ScrumStorage,
    private now: () => number = Date.now,
  ) {
    for (const s of SCHEMA) storage.sql.exec(s);
    // 第 2 段（2026-12-09）で足した番号の列。古い表には足して、無い行に番号を振る。
    const columns = storage.sql
      .exec(`PRAGMA table_info(items)`)
      .toArray()
      .map((c) => c.name);
    if (!columns.includes("number"))
      storage.sql.exec(`ALTER TABLE items ADD COLUMN number INTEGER`);
    // 2026-12-09 に足した PBI のジャンル。
    if (!columns.includes("genre"))
      storage.sql.exec(`ALTER TABLE items ADD COLUMN genre TEXT`);
    for (const r of this.q(
      `SELECT id, ref FROM items WHERE number IS NULL ORDER BY id`,
    ))
      this.q(
        `UPDATE items SET number = ? WHERE id = ?`,
        this.nextNumber(r.ref as string | null),
        Number(r.id),
      );
    storage.sql.exec(
      `CREATE UNIQUE INDEX IF NOT EXISTS items_number ON items (number)`,
    );
  }
  /** 新しい行の番号。github:<番号> の ref で、その番号が空いていればそれ、ほかは最大の次。 */
  private nextNumber(ref: string | null) {
    const gh = /^github:(\d{1,9})$/.exec(ref ?? "");
    if (
      gh &&
      !this.q(`SELECT id FROM items WHERE number = ?`, Number(gh[1])).length
    )
      return Number(gh[1]);
    return (
      Number(this.q(`SELECT COALESCE(MAX(number), 0) AS n FROM items`)[0].n) + 1
    );
  }
  private q(query: string, ...b: (string | number | null)[]) {
    return this.storage.sql.exec(query, ...b).toArray();
  }
  private revision() {
    return Number(this.q(`SELECT COALESCE(MAX(seq), 0) AS r FROM events`)[0].r);
  }
  private item(t: Target, index: number, kind?: ItemKind): ScrumItem | null {
    const rows =
      t.id !== undefined
        ? this.q(`SELECT * FROM items WHERE id = ?`, t.id)
        : t.ref !== undefined
          ? this.q(`SELECT * FROM items WHERE ref = ?`, t.ref)
          : [];
    if (!rows.length) return null;
    const i = rowItem(rows[0]);
    if (kind && i.kind !== kind)
      throw new ScrumError(
        "kind_mismatch",
        index,
        `${t.id ?? t.ref} は ${i.kind}`,
      );
    return i;
  }
  private pbiOf(p: number | string, index: number) {
    const found = this.item(
      typeof p === "number" ? { id: p } : { ref: p },
      index,
    );
    if (!found) throw new ScrumError("pbi_not_found", index, String(p));
    if (found.kind !== "pbi")
      throw new ScrumError("kind_mismatch", index, `${p} は PBI ではない`);
    return found;
  }

  /** 全部（または 1 つの Sprint）を読む。 */
  read(q: { sprint?: number; body?: boolean } = {}): ScrumSnapshot {
    const sprints = this.q(`SELECT * FROM sprints ORDER BY number`).map(
      rowSprint,
    );
    const items = this.q(`SELECT * FROM items ORDER BY id`).map(rowItem);
    let pbis = items.filter((i) => i.kind === "pbi");
    let tasks = items.filter((i) => i.kind === "task");
    const byId = new Map(pbis.map((p) => [p.id, p]));
    if (q.sprint !== undefined) {
      tasks = tasks.filter((t) => effectiveSprint(t, byId) === q.sprint);
      const used = new Set(tasks.map((t) => t.pbi));
      pbis = pbis.filter((p) => p.sprint === q.sprint || used.has(p.id));
    }
    // 並び順は全体で 1 本（板の PBI の並べ替えは Sprint をまたいで見えている順を入れ替える）。
    pbis.sort((a, b) => (a.rank ?? 1e12) - (b.rank ?? 1e12) || a.id - b.id);
    if (q.body === false) for (const i of [...pbis, ...tasks]) i.body = "";
    return {
      sprints:
        q.sprint === undefined
          ? sprints
          : sprints.filter((s) => s.number === q.sprint),
      pbis,
      tasks,
      plan: this.q(`SELECT * FROM plan ORDER BY start, ref`).map(rowPlan),
      members: this.members(),
      baselines: this.q(`SELECT sprint, at FROM baselines ORDER BY sprint`)
        .map((r) => ({ sprint: Number(r.sprint), at: Number(r.at) }))
        .filter((b) => q.sprint === undefined || b.sprint === q.sprint),
      revision: this.revision(),
    };
  }

  /** メンバーの呼び名・Discord の ID・アイコンの印（login の順）。 */
  members(): ScrumMember[] {
    const avatars = new Map(
      this.q(`SELECT login, hash FROM avatars WHERE size = ?`, 96).map((r) => [
        String(r.login),
        String(r.hash),
      ]),
    );
    return this.q(`SELECT * FROM members ORDER BY login`).map((r) => ({
      login: String(r.login),
      callNames: JSON.parse(String(r.call_names)) as string[],
      discord: r.discord === null ? null : String(r.discord),
      avatar: avatars.get(String(r.login)) ?? null,
    }));
  }

  /**
   * アイコンを置き換える（mini の同期が 1 日 1 回呼ぶ）。全部の大きさを WebP で受け、印が同じなら書かない。
   * メンバーの表に無い login は断る（知らない人の絵を貯めない）。
   */
  async setAvatar(
    login: string,
    images: Partial<Record<string, Uint8Array>>,
  ): Promise<
    { ok: true; hash: string; changed: boolean } | { ok: false; error: string }
  > {
    if (!LOGIN.test(login)) return { ok: false, error: "invalid_request" };
    if (!this.q(`SELECT login FROM members WHERE login = ?`, login).length)
      return { ok: false, error: "member_not_found" };
    const keys = Object.keys(images);
    if (
      keys.length !== AVATAR_SIZES.length ||
      !AVATAR_SIZES.every((n) => images[String(n)] instanceof Uint8Array)
    )
      return { ok: false, error: "invalid_request" };
    for (const n of AVATAR_SIZES) {
      const b = images[String(n)]!;
      if (b.length > SCRUM_LIMITS.avatarBytes || !isWebp(b))
        return { ok: false, error: "invalid_image" };
    }
    // 印は 96px と 192px をつないだバイト列の SHA-256。URL に付けて長いキャッシュを効かせる。
    const all = new Uint8Array(
      AVATAR_SIZES.reduce((a, n) => a + images[String(n)]!.length, 0),
    );
    let at = 0;
    for (const n of AVATAR_SIZES) {
      all.set(images[String(n)]!, at);
      at += images[String(n)]!.length;
    }
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", all));
    const hash = [...digest.slice(0, 8)]
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    const old = this.q(
      `SELECT hash FROM avatars WHERE login = ? AND size = ?`,
      login,
      96,
    )[0];
    if (old?.hash === hash) return { ok: true, hash, changed: false };
    const now = this.now();
    this.storage.transactionSync(() => {
      for (const n of AVATAR_SIZES)
        this.storage.sql.exec(
          `INSERT OR REPLACE INTO avatars (login, size, hash, data, updated_at) VALUES (?, ?, ?, ?, ?)`,
          login,
          n,
          hash,
          images[String(n)]!.slice().buffer as ArrayBuffer,
          now,
        );
    });
    return { ok: true, hash, changed: true };
  }
  /** アイコンを外す（Discord でアイコンを外した人）。 */
  clearAvatar(login: string) {
    if (!LOGIN.test(login))
      return { ok: false as const, error: "invalid_request" };
    const n = Number(
      this.q(`SELECT COUNT(*) AS n FROM avatars WHERE login = ?`, login)[0].n,
    );
    this.q(`DELETE FROM avatars WHERE login = ?`, login);
    return { ok: true as const, changed: n > 0 };
  }
  /** 配るアイコン。無ければ null。 */
  avatar(login: string, size: number) {
    if (!LOGIN.test(login) || !AVATAR_SIZES.includes(size as AvatarSize))
      return null;
    const r = this.q(
      `SELECT hash, data FROM avatars WHERE login = ? AND size = ?`,
      login,
      size,
    )[0];
    if (!r) return null;
    return {
      hash: String(r.hash),
      data: new Uint8Array(r.data as ArrayBuffer),
    };
  }

  /** 履歴（古い順、since より後を上限件数まで）。 */
  history(q: { since?: number; limit?: number } = {}): ScrumEvent[] {
    const limit = Math.min(Math.max(q.limit ?? 2000, 1), 100_000);
    return this.q(
      `SELECT seq, at, actor, item, sprint, field, old, new FROM events WHERE seq > ? ORDER BY seq LIMIT ?`,
      q.since ?? 0,
      limit,
    ).map((r) => ({
      seq: Number(r.seq),
      at: Number(r.at),
      actor: String(r.actor),
      item: num(r.item),
      sprint: num(r.sprint),
      field: String(r.field),
      old: r.old === null ? null : JSON.parse(String(r.old)),
      new: r.new === null ? null : JSON.parse(String(r.new)),
    }));
  }

  /**
   * Sprint のバーンダウンの点。開始日からレビュー日（今日がそれより前なら今）までの、JST の各日の終わりの時点。
   * 開始日・レビュー日の無い Sprint は今の 1 点だけ。
   */
  flow(sprint: number) {
    const s = this.q(`SELECT * FROM sprints WHERE number = ?`, sprint).map(
      rowSprint,
    )[0];
    if (!s) return null;
    const now = this.now();
    const points: number[] = [];
    if (s.start && s.review) {
      const jstMidnight = (d: string) => Date.parse(d + "T00:00:00+09:00");
      for (
        let t = jstMidnight(s.start) + DAY_MS;
        t <= jstMidnight(s.review) + DAY_MS && points.length < 120;
        t += DAY_MS
      ) {
        if (t > now) break;
        points.push(t);
      }
    }
    points.push(now);
    return {
      sprint: s,
      points: sprintFlow(this.history({ limit: 100_000 }), sprint, points),
    };
  }

  baseline(sprint: number) {
    const r = this.q(
      `SELECT at, actor, snapshot FROM baselines WHERE sprint = ?`,
      sprint,
    )[0];
    return r
      ? {
          sprint,
          at: Number(r.at),
          actor: String(r.actor),
          ...JSON.parse(String(r.snapshot)),
        }
      : null;
  }

  /**
   * 書き込み。ops を順に、全部が通るか何もしないかで行う。
   * actor は Worker が決める（bot / MCP の利用者 / 取り込み）。引数からは受け取らない。
   */
  apply(actor: string, requestId: unknown, rawOps: unknown): ApplyResult {
    if (typeof requestId !== "string" || !REQUEST_ID.test(requestId))
      return {
        ok: false,
        error: "invalid_request_id",
        detail: "requestId は英数字・_・- の 12〜80 文字",
      };
    if (
      !Array.isArray(rawOps) ||
      !rawOps.length ||
      rawOps.length > SCRUM_LIMITS.ops
    )
      return {
        ok: false,
        error: "invalid_ops",
        detail: `ops は 1〜${SCRUM_LIMITS.ops} 件の配列`,
      };
    let ops: ScrumOp[];
    try {
      ops = rawOps.map(validateOp);
    } catch (e) {
      if (e instanceof ScrumError)
        return { ok: false, error: e.code, index: e.index, detail: e.detail };
      throw e;
    }
    const hash = stable({ actor, ops });
    const seen = this.q(
      `SELECT hash, result FROM requests WHERE id = ?`,
      requestId,
    )[0];
    if (seen) {
      if (seen.hash !== hash) return { ok: false, error: "request_id_reused" };
      return {
        ...(JSON.parse(String(seen.result)) as ApplyResult & { ok: true }),
        alreadyProcessed: true,
      };
    }
    const at = this.now();
    try {
      return this.storage.transactionSync(() => {
        const results = ops.map((op, index) =>
          this.applyOne(op, index, actor, requestId, at),
        );
        const result: ApplyResult = {
          ok: true,
          results,
          revision: this.revision(),
        };
        this.q(
          `INSERT INTO requests (id, hash, at, result) VALUES (?, ?, ?, ?)`,
          requestId,
          hash,
          at,
          JSON.stringify(result),
        );
        this.q(
          `DELETE FROM requests WHERE at < ?`,
          at - SCRUM_LIMITS.requestDays * DAY_MS,
        );
        this.q(
          `DELETE FROM requests WHERE id IN (SELECT id FROM requests ORDER BY at DESC LIMIT -1 OFFSET ?)`,
          SCRUM_LIMITS.requests,
        );
        return result;
      });
    } catch (e) {
      if (e instanceof ScrumError)
        return { ok: false, error: e.code, index: e.index, detail: e.detail };
      throw e;
    }
  }

  private log(
    at: number,
    actor: string,
    request: string,
    item: number | null,
    sprint: number | null,
    field: string,
    old: unknown,
    value: unknown,
  ) {
    this.q(
      `INSERT INTO events (at, actor, item, sprint, field, old, new, request) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      at,
      actor,
      item,
      sprint,
      field,
      old === undefined ? null : JSON.stringify(old),
      value === undefined ? null : JSON.stringify(value),
      request,
    );
  }

  private applyOne(
    op: ScrumOp,
    index: number,
    actor: string,
    request: string,
    at: number,
  ) {
    const log = (
      item: number | null,
      sprint: number | null,
      field: string,
      old: unknown,
      value: unknown,
    ) => this.log(at, actor, request, item, sprint, field, old, value);
    if (op.op === "sprint") {
      const old = this.q(
        `SELECT * FROM sprints WHERE number = ?`,
        op.number,
      ).map(rowSprint)[0];
      if (!old && op.title === undefined)
        throw new ScrumError(
          "title_required",
          index,
          "新しい Sprint には title が要る",
        );
      const next = {
        title: op.title ?? old!.title,
        start: op.start !== undefined ? op.start : (old?.start ?? null),
        review: op.review !== undefined ? op.review : (old?.review ?? null),
        goal: op.goal ?? old?.goal ?? "",
      };
      if (next.start && next.review && next.start > next.review)
        throw new ScrumError("invalid_op", index, "start はレビュー日より前");
      const changed = (["title", "start", "review", "goal"] as const).filter(
        (k) => !old || old[k] !== next[k],
      );
      if (!old) {
        this.q(
          `INSERT INTO sprints (number, title, start, review, goal, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
          op.number,
          next.title,
          next.start,
          next.review,
          next.goal,
          at,
        );
        log(null, op.number, "sprint.create", null, next);
      } else if (changed.length) {
        this.q(
          `UPDATE sprints SET title = ?, start = ?, review = ?, goal = ?, updated_at = ? WHERE number = ?`,
          next.title,
          next.start,
          next.review,
          next.goal,
          at,
          op.number,
        );
        for (const k of changed)
          log(null, op.number, "sprint." + k, old[k], next[k]);
      }
      return { op: op.op, sprint: op.number, created: !old, changed };
    }
    if (op.op === "order") {
      const ids = op.pbis.map((p) => this.pbiOf(p, index));
      if (new Set(ids.map((p) => p.id)).size !== ids.length)
        throw new ScrumError(
          "invalid_op",
          index,
          "pbis に同じ PBI が 2 回ある",
        );
      const changed: string[] = [];
      for (const p of ids)
        if (p.sprint !== op.sprint)
          throw new ScrumError(
            "invalid_op",
            index,
            `${p.ref ?? p.id} は Sprint ${op.sprint} に無い`,
          );
      // 並べた PBI が今持っている順位を小さい順に取り、並べた順に配り直す（ほかの PBI の順位は動かさない）。
      let top = Number(
        this.q(
          `SELECT COALESCE(MAX(rank), 0) AS r FROM items WHERE kind = 'pbi'`,
        )[0].r,
      );
      const ranks = ids.map((p) => p.rank ?? ++top).sort((a, b) => a - b);
      ids.forEach((p, n) => {
        const rank = ranks[n];
        if (p.rank === rank) return;
        this.q(
          `UPDATE items SET rank = ?, updated_at = MAX(?, updated_at + 1), revision = revision + 1 WHERE id = ?`,
          rank,
          at,
          p.id,
        );
        log(p.id, p.sprint, "rank", p.rank, rank);
        changed.push(String(p.id));
      });
      return { op: op.op, sprint: op.sprint, changed };
    }
    if (op.op === "plan") {
      const old = this.q(`SELECT * FROM plan WHERE ref = ?`, op.ref).map(
        rowPlan,
      )[0];
      const next = {
        lane: op.lane,
        title: op.title,
        start: op.date ?? op.start!,
        end: op.date !== undefined ? null : op.end!,
      };
      const changed = (["lane", "title", "start", "end"] as const).filter(
        (k) => !old || old[k] !== next[k],
      );
      if (!old) {
        const count = Number(this.q(`SELECT COUNT(*) AS n FROM plan`)[0].n);
        if (count >= SCRUM_LIMITS.plan)
          throw new ScrumError("plan_full", index);
      }
      if (changed.length) {
        this.q(
          `INSERT OR REPLACE INTO plan (ref, lane, title, start, end, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
          op.ref,
          next.lane,
          next.title,
          next.start,
          next.end,
          at,
        );
        log(null, null, "plan", old ?? null, {
          ref: op.ref,
          ...next,
        });
      }
      return { op: op.op, ref: op.ref, created: !old, changed };
    }
    // メンバーは Sprint の記録の履歴（バーンダウン）に入れない。呼び名の直しは履歴の重みに関わらないため。
    if (op.op === "member") {
      const old = this.q(`SELECT * FROM members WHERE login = ?`, op.login)[0];
      if (!old) {
        const count = Number(this.q(`SELECT COUNT(*) AS n FROM members`)[0].n);
        if (count >= SCRUM_LIMITS.members)
          throw new ScrumError("members_full", index);
      }
      const prev = {
        callNames: old ? (JSON.parse(String(old.call_names)) as string[]) : [],
        discord: old?.discord == null ? null : String(old.discord),
      };
      const next = {
        callNames: op.callNames ?? prev.callNames,
        discord: op.discord === undefined ? prev.discord : op.discord,
      };
      const changed = [
        ...(stable(next.callNames) !== stable(prev.callNames)
          ? ["callNames"]
          : []),
        ...(next.discord !== prev.discord ? ["discord"] : []),
      ];
      if (!old || changed.length)
        this.q(
          `INSERT OR REPLACE INTO members (login, call_names, discord, updated_at) VALUES (?, ?, ?, ?)`,
          op.login,
          JSON.stringify(next.callNames),
          next.discord,
          at,
        );
      return { op: op.op, ref: op.login, created: !old, changed };
    }
    if (op.op === "unmember") {
      if (!this.q(`SELECT login FROM members WHERE login = ?`, op.login).length)
        throw new ScrumError("member_not_found", index, op.login);
      this.q(`DELETE FROM members WHERE login = ?`, op.login);
      this.q(`DELETE FROM avatars WHERE login = ?`, op.login);
      return { op: op.op, ref: op.login, changed: ["member"] };
    }
    if (op.op === "unplan") {
      const old = this.q(`SELECT * FROM plan WHERE ref = ?`, op.ref).map(
        rowPlan,
      )[0];
      if (!old) throw new ScrumError("plan_not_found", index, op.ref);
      this.q(`DELETE FROM plan WHERE ref = ?`, op.ref);
      log(null, null, "plan", old, null);
      return { op: op.op, ref: op.ref, changed: ["plan"] };
    }
    if (op.op === "baseline") {
      if (
        !this.q(`SELECT number FROM sprints WHERE number = ?`, op.sprint).length
      )
        throw new ScrumError("sprint_not_found", index, String(op.sprint));
      const exists =
        this.q(`SELECT at FROM baselines WHERE sprint = ?`, op.sprint).length >
        0;
      if (exists && !op.replace)
        return { op: op.op, sprint: op.sprint, created: false, changed: [] };
      const snap = this.read({ sprint: op.sprint, body: false });
      const snapshot = {
        pbis: snap.pbis.map((p) => ({
          id: p.id,
          ref: p.ref,
          title: p.title,
          points: p.points,
          rank: p.rank,
        })),
        tasks: snap.tasks.map((t) => ({
          id: t.id,
          ref: t.ref,
          pbi: t.pbi,
          title: t.title,
          estimate: t.estimate,
          complete: itemComplete(t),
          dropped: itemDropped(t),
        })),
      };
      this.q(
        `INSERT OR REPLACE INTO baselines (sprint, at, actor, snapshot) VALUES (?, ?, ?, ?)`,
        op.sprint,
        at,
        actor,
        JSON.stringify(snapshot),
      );
      log(null, op.sprint, "baseline", null, {
        pbis: snapshot.pbis.length,
        tasks: snapshot.tasks.length,
      });
      return {
        op: op.op,
        sprint: op.sprint,
        created: true,
        changed: ["baseline"],
      };
    }
    const target: Target = { id: op.id, ref: op.ref };
    const kind: ItemKind | undefined =
      op.op === "pbi" ? "pbi" : op.op === "task" ? "task" : undefined;
    const old =
      op.id !== undefined || op.ref !== undefined
        ? this.item(target, index, kind)
        : null;
    if (op.op === "close" || op.op === "reopen") {
      if (!old)
        throw new ScrumError("item_not_found", index, String(op.id ?? op.ref));
      if (op.revision !== undefined && op.revision !== old.revision)
        throw new ScrumError(
          "conflict",
          index,
          `revision は今 ${old.revision}`,
        );
      // 開いているものの reopen は何もしない（Status を動かさない）。
      if (op.op === "reopen" && old.state === "open")
        return { op: op.op, id: old.id, ref: old.ref, changed: [] };
      const next =
        op.op === "close"
          ? {
              state: "closed" as const,
              reason: op.reason ?? "completed",
              status:
                (op.reason ?? "completed") === "completed"
                  ? ("完了" as const)
                  : ("見送り" as const),
            }
          : {
              state: "open" as const,
              reason: null,
              status:
                old.status === "完了" || old.status === "見送り"
                  ? ("作業中" as const)
                  : old.status,
            };
      const changed = (["state", "reason", "status"] as const).filter(
        (k) => old[k] !== next[k],
      );
      if (!changed.length)
        return { op: op.op, id: old.id, ref: old.ref, changed };
      this.q(
        `UPDATE items SET state = ?, reason = ?, status = ?, closed_at = ?, updated_at = MAX(?, updated_at + 1), revision = revision + 1 WHERE id = ?`,
        next.state,
        next.reason,
        next.status,
        next.state === "closed" ? at : null,
        at,
        old.id,
      );
      const sprint = this.sprintOfItem(old);
      for (const k of changed) log(old.id, sprint, k, old[k], next[k]);
      return { op: op.op, id: old.id, ref: old.ref, changed };
    }
    // pbi / task の作成・更新
    if (op.op !== "pbi" && op.op !== "task")
      throw new ScrumError("invalid_op", index);
    if (
      op.sprint !== undefined &&
      op.sprint !== null &&
      !this.q(`SELECT number FROM sprints WHERE number = ?`, op.sprint).length
    )
      throw new ScrumError("sprint_not_found", index, String(op.sprint));
    let parent: ScrumItem | null = null;
    if (op.op === "task" && op.pbi !== undefined)
      parent = this.pbiOf(op.pbi, index);
    if (op.newRef !== undefined && op.newRef !== (old?.ref ?? op.ref)) {
      const other = this.q(`SELECT id FROM items WHERE ref = ?`, op.newRef)[0];
      if (other && Number(other.id) !== old?.id)
        throw new ScrumError("ref_taken", index, op.newRef);
    }
    if (!old) {
      if (op.id !== undefined)
        throw new ScrumError("item_not_found", index, String(op.id));
      if (op.title === undefined)
        throw new ScrumError(
          "title_required",
          index,
          `新しい ${op.op} には title が要る`,
        );
      if (op.op === "task" && !parent)
        throw new ScrumError(
          "pbi_required",
          index,
          "新しい task には pbi が要る",
        );
      const count = Number(this.q(`SELECT COUNT(*) AS n FROM items`)[0].n);
      if (count >= SCRUM_LIMITS.items)
        throw new ScrumError("items_full", index);
      const ref = op.newRef ?? op.ref ?? null;
      const sprint = op.sprint ?? null;
      let rank: number | null = null;
      if (op.op === "pbi")
        rank =
          op.rank ??
          Number(
            this.q(
              `SELECT COALESCE(MAX(rank), 0) AS r FROM items WHERE kind = 'pbi'`,
            )[0].r,
          ) + 1;
      const status = op.status ?? "未整理";
      const row = this.q(
        `INSERT INTO items (number, kind, ref, parent, sprint, rank, title, body, status, points, estimate, genre, assignees, state, reason, created_at, updated_at, closed_at, revision)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', NULL, ?, ?, NULL, 1) RETURNING *`,
        this.nextNumber(ref),
        op.op,
        ref,
        parent?.id ?? null,
        sprint,
        rank,
        op.title,
        op.body ?? "",
        status,
        op.op === "pbi" ? (op.points ?? null) : null,
        op.op === "task" ? (op.estimate ?? null) : null,
        op.op === "pbi" ? (op.genre ?? null) : null,
        JSON.stringify(op.assignees ?? []),
        at,
        at,
      ).map(rowItem)[0];
      log(row.id, this.sprintOfItem(row), "create", null, {
        kind: row.kind,
        ref: row.ref,
        pbi: row.pbi,
        sprint: row.sprint,
        rank: row.rank,
        title: row.title,
        status: row.status,
        points: row.points,
        estimate: row.estimate,
        genre: row.genre,
        assignees: row.assignees,
        state: row.state,
        reason: row.reason,
      });
      return {
        op: op.op,
        id: row.id,
        number: row.number,
        ref: row.ref,
        created: true,
        changed: ["create"],
      };
    }
    if (op.revision !== undefined && op.revision !== old.revision)
      throw new ScrumError("conflict", index, `revision は今 ${old.revision}`);
    const next: Partial<ScrumItem> = {};
    if (op.title !== undefined) next.title = op.title;
    if (op.body !== undefined) next.body = op.body;
    if (op.status !== undefined) next.status = op.status;
    if (op.assignees !== undefined) next.assignees = op.assignees;
    if (op.sprint !== undefined) next.sprint = op.sprint;
    if (op.newRef !== undefined) next.ref = op.newRef;
    if (op.op === "pbi") {
      if (op.points !== undefined) next.points = op.points;
      if (op.genre !== undefined) next.genre = op.genre;
      if (op.rank !== undefined) next.rank = op.rank;
    } else {
      if (op.estimate !== undefined) next.estimate = op.estimate;
      if (parent) next.pbi = parent.id;
    }
    const changed = (Object.keys(next) as (keyof ScrumItem)[]).filter(
      (k) => JSON.stringify(old[k]) !== JSON.stringify(next[k]),
    );
    if (!changed.length)
      return {
        op: op.op,
        id: old.id,
        ref: old.ref,
        created: false,
        changed: [],
      };
    const column: Record<string, string> = { pbi: "parent" };
    const sets = changed.map((k) => `${column[k] ?? k} = ?`).join(", ");
    const values = changed.map((k) => {
      const v = next[k];
      return k === "assignees"
        ? JSON.stringify(v)
        : (v as string | number | null);
    });
    this.q(
      // updated_at は項目ごとに必ず進める（板の版 expectedRevision はこの時刻。同じミリ秒の 2 回目の変更も別の版にする）。
      `UPDATE items SET ${sets}, updated_at = MAX(?, updated_at + 1), revision = revision + 1 WHERE id = ?`,
      ...values,
      at,
      old.id,
    );
    const before = this.sprintOfItem(old);
    for (const k of changed)
      // 本文の前後は履歴に写さない（長く、数えるのに使わない）。変わったことだけ残す。
      log(
        old.id,
        k === "sprint"
          ? before
          : this.sprintOfItem({ ...old, ...next } as ScrumItem),
        k,
        k === "body" ? null : old[k],
        k === "body" ? null : next[k],
      );
    return {
      op: op.op,
      id: old.id,
      ref: next.ref ?? old.ref,
      created: false,
      changed,
    };
  }

  private sprintOfItem(i: ScrumItem) {
    if (i.kind === "pbi" || i.sprint !== null) return i.sprint;
    const p = this.q(`SELECT sprint FROM items WHERE id = ?`, i.pbi ?? -1)[0];
    return p ? num(p.sprint) : null;
  }
}

// ---- 履歴の再生（バーンダウン・途中で増えた / 抜けた） ----

type Replayed = {
  kind: ItemKind;
  pbi: number | null;
  sprint: number | null;
  estimate: number | null;
  points: number | null;
  status: string | null;
  state: string;
  reason: string | null;
  title: string;
};

/** events を時刻 at まで再生し、その時点の PBI と Task の状態を返す。 */
export function replay(events: ScrumEvent[], at: number) {
  const items = new Map<number, Replayed>();
  for (const e of events) {
    if (e.at > at) break;
    if (e.item === null) continue;
    if (e.field === "create") {
      const v = e.new as Replayed;
      items.set(e.item, { ...v });
      continue;
    }
    const i = items.get(e.item);
    if (!i) continue;
    if (
      [
        "pbi",
        "sprint",
        "estimate",
        "points",
        "status",
        "state",
        "reason",
        "title",
      ].includes(e.field)
    )
      (i as Record<string, unknown>)[e.field] = e.new;
  }
  return items;
}

export type FlowPoint = {
  at: number;
  /** その時点で Sprint に入っている Task の見積もりの合計（見送りを除く）。 */
  totalHours: number;
  /** 残り（済みでも見送りでもない Task の見積もりの合計）。 */
  remainingHours: number;
  /** 見積もりの無い Task の数（合計を断定しないための印）。 */
  unestimated: number;
  points: number;
  tasks: number;
  /** 前の点から Sprint に入った / 抜けた Task の id。 */
  added: number[];
  removed: number[];
};

/** Sprint のバーンダウンの点（checkpoints の各時刻）を events から計算する。 */
export function sprintFlow(
  events: ScrumEvent[],
  sprint: number,
  checkpoints: number[],
): FlowPoint[] {
  const out: FlowPoint[] = [];
  let prev: Set<number> | null = null;
  for (const at of checkpoints) {
    const items = replay(events, at);
    const members = new Set<number>();
    let total = 0,
      remaining = 0,
      unestimated = 0,
      points = 0;
    for (const [id, i] of items) {
      if (i.kind === "pbi") {
        if (i.sprint === sprint && !itemDropped(i)) points += i.points ?? 0;
        continue;
      }
      const s = i.sprint ?? items.get(i.pbi ?? -1)?.sprint ?? null;
      if (s !== sprint) continue;
      members.add(id);
      if (itemDropped(i)) continue;
      if (i.estimate === null) unestimated++;
      total += i.estimate ?? 0;
      if (!itemComplete(i)) remaining += i.estimate ?? 0;
    }
    out.push({
      at,
      totalHours: Math.round(total * 100) / 100,
      remainingHours: Math.round(remaining * 100) / 100,
      unestimated,
      points: Math.round(points * 100) / 100,
      tasks: members.size,
      added: prev ? [...members].filter((id) => !prev!.has(id)) : [],
      removed: prev ? [...prev].filter((id) => !members.has(id)) : [],
    });
    prev = members;
  }
  return out;
}

/** Sprint の数字のまとめ（PBI の件数・SP・Task の時間）。取り込みの照合と bot の確かめに使う。 */
export function sprintSummary(snap: ScrumSnapshot, sprint: number) {
  const pbis = snap.pbis.filter((p) => p.sprint === sprint);
  const byId = new Map(snap.pbis.map((p) => [p.id, p]));
  const tasks = snap.tasks.filter((t) => effectiveSprint(t, byId) === sprint);
  const live = tasks.filter((t) => !itemDropped(t));
  const round = (n: number) => Math.round(n * 100) / 100;
  return {
    sprint,
    pbis: pbis.length,
    points: round(pbis.reduce((s, p) => s + (p.points ?? 0), 0)),
    pointsUnset: pbis.filter((p) => p.points === null).length,
    tasks: tasks.length,
    hours: round(live.reduce((s, t) => s + (t.estimate ?? 0), 0)),
    hoursUnset: live.filter((t) => t.estimate === null).length,
    doneHours: round(
      live.filter(itemComplete).reduce((s, t) => s + (t.estimate ?? 0), 0),
    ),
    closedTasks: tasks.filter((t) => t.state === "closed").length,
  };
}

/** WebP（RIFF....WEBP）か。中身の検査はブラウザに任せ、形の入口だけ見る。 */
function isWebp(b: Uint8Array) {
  const tag = (o: number) => String.fromCharCode(...b.slice(o, o + 4));
  return b.length > 12 && tag(0) === "RIFF" && tag(8) === "WEBP";
}
