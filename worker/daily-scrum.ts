/**
 * デイリースクラムの記録（ADR 028）。GitHub には書かない。
 * 全体で 1 つの Durable Object に、日ごとの「昨日 / 今日 / 困りごと・欠席」と、全体連絡・先生の講評のメモ、
 * 並び順・呼び名の設定を置く。書き込みは明示 queue で 1 件ずつ処理し、項目ごとの rev で楽観的競合を検出し、
 * requestId の記録で同じ要求の二重適用を防ぐ（付箋の DO と同じ規則）。
 * 発言の内容は私的データなので、ログ・エラー応答へ本文を出さない。保存期間は RETENTION_DAYS 日。
 */
import type { Ledger } from "./coordinator";
import {
  carryover,
  duePromises,
  PLANS_LOOKBACK,
  sprintDone,
  sprintTeacher,
  sprintThreads,
  SPRINT_DONE_DAYS,
} from "../web/daily-plans.js";
import { parseSchoolCalendar } from "../web/daily-school-days.js";
import { laterItems } from "../web/daily-phrases.js";

type SchoolCalendar = NonNullable<ReturnType<typeof parseSchoolCalendar>>;

export interface DailyEntry {
  yesterday: string;
  today: string;
  blockers: string;
  absent: boolean;
  rev: number;
  by: string;
  at: number;
}
export interface DailyMemo {
  id: string;
  text: string;
  rev: number;
  by: string;
  at: number;
  /** AI が番の発言から取り出した項目（op \`memo-ai\` だけが作り直す）。人が直すと外れる。 */
  ai?: true;
}
export type MemoPhase = "general" | "teacher";
export interface DailyDay {
  date: string;
  entries: Record<string, DailyEntry>;
  memos: Record<MemoPhase, DailyMemo[]>;
  /** 人が消した AI の項目の本文。次の取り出しで同じものを作り直させないため（番ごと、新しい順に上限まで）。 */
  dropped?: Partial<Record<MemoPhase, string[]>>;
  /** 「あとで話す」で話し終えた項目（#340）。この日の記入から拾った項目のうち、人が「話した」を押したもの。 */
  laterDone?: LaterDone[];
}
export interface LaterDone {
  login: string;
  text: string;
  by: string;
  at: number;
}
export interface DailyMember {
  /** 画面に出す呼び名。空ならボードの名前か login。 */
  name?: string;
  /** 音声でのフェーズ切り替えに使う別名（読点・カンマ区切り）。 */
  aliases?: string;
}
export interface DailySettings {
  rev: number;
  order: string[];
  members: Record<string, DailyMember>;
  // 聞き取り用の用語（#341）。チームの固有名詞・略語を音声認識の keyterms と AI の整えに渡す。無ければ省く。
  terms?: string[];
}
interface RequestRecord {
  digest: string;
  status: number;
  body: unknown;
  at: number;
}

// ai: AI の回数、ai-neurons: デイリーが使う Workers AI の見積り neurons、voice: 音声の一時トークンの回数。
// ai-smoke: 本番確認の service token の AI の回数（漏れてもデイリーの枠を使い切れないように）。
export type DailyQuotaKind = "ai" | "voice" | "ai-neurons" | "ai-smoke";
const QUOTA_KINDS: DailyQuotaKind[] = ["ai", "voice", "ai-neurons", "ai-smoke"];
export const FIELD_MAX = 2000;
export const MEMO_MAX = 2000;
export const MEMOS_PER_PHASE_MAX = 50;
/** AI が 1 回の取り出しで置ける項目の数と、人が消した AI の項目を覚える数（番ごと）。 */
export const AI_MEMOS_MAX = 20;
export const DROPPED_MAX = 30;
export const NAME_MAX = 40;
export const ALIASES_MAX = 120;
// 用語の数と 1 語の長さ（#341）。教室のマイクの中継は語彙を 30 語で切る（worker/daily-live.ts）ので、6 人の 1 つ目の
// 呼び名と合わせて 30 語に収まる 24 語にする。1 語 20 字は ElevenLabs のリアルタイムの keyterms の古い上限に合わせた。
export const TERMS_MAX = 24;
export const TERM_MAX = 20;
/** 1 日あたりの「話した」の印の数（#340）。あとで話すは 1 日に数件なので余裕を持たせた上限。 */
export const LATER_DONE_MAX = 50;
/** 持ち越しを探す日数（記録のある日、#340）。2 Sprint（登校 12 日）ほど話せていない項目まで出す。 */
export const LATER_CARRY_DAYS = 12;
/** 人ごとの第一責任（担当・命題）。日をまたいで残る。 */
export const DUTIES_MAX = 3;
export const DUTY_MAX = 60;
export interface DailyDuties {
  duties: string[];
  rev: number;
  by: string;
  at: number;
}
/** 記録を残す日数。学期（半年）を振り返れる長さに限り、それより古い日は書き込みのたびに消す。 */
export const RETENTION_DAYS = 180;
const REQUESTS_KEEP = 300;
/** 「今日の分をクリア」を元に戻せる時間。控えはこれを過ぎるか、その日に書き込みがあれば消す。 */
export const CLEAR_UNDO_MS = 10 * 60_000;
interface ClearBackup {
  date: string;
  day: DailyDay; // 消す前の内容
  revs: Record<string, number>; // 消した直後の rev（その後に書き込みが無いかを確かめる）
  at: number;
}
const BODY_MAX = 32000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const LOGIN = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/;
const REQUEST_ID = /^[A-Za-z0-9_-]{12,80}$/;
const MEMO_ID = /^m_[a-z0-9]{8,32}$/;
export const FIELDS = ["yesterday", "today", "blockers"] as const;

const json = (body: unknown, status = 200) => Response.json(body, { status });
const fail = (error: string, status = 400, extra: object = {}) =>
  json({ ok: false, error, ...extra }, status);

async function sha(value: string) {
  return [
    ...new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
    ),
  ]
    .map((n) => n.toString(16).padStart(2, "0"))
    .join("");
}

/** 日本時間の日付（YYYY-MM-DD）。 */
export function jstDate(at: number) {
  return new Date(at + 9 * 3600_000).toISOString().slice(0, 10);
}
export function addDays(date: string, days: number) {
  return new Date(Date.parse(date + "T00:00:00Z") + days * 86400_000)
    .toISOString()
    .slice(0, 10);
}
export function validDate(value: unknown): value is string {
  return (
    typeof value === "string" &&
    DATE.test(value) &&
    Number.isFinite(Date.parse(value + "T00:00:00Z")) &&
    new Date(value + "T00:00:00Z").toISOString().slice(0, 10) === value
  );
}

/** 複数行の文。改行とタブは残し、ほかの制御文字は空白にする。長すぎれば null。 */
export function normalizeMultiline(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const text = value
    .replace(/\r\n?/g, "\n")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/g, " ")
    .replace(/[ \t]+$/gm, "")
    .trim();
  return [...text].length > max ? null : text;
}
function normalizeLine(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  // eslint-disable-next-line no-control-regex
  const text = value.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  return [...text].length > max ? null : text;
}

type Fields = Partial<Record<(typeof FIELDS)[number], string>> & {
  absent?: boolean;
};
type Op =
  | { op: "entry"; date: string; login: string; rev: number; fields: Fields }
  | { op: "memo-add"; date: string; phase: MemoPhase; text: string }
  | {
      op: "memo-edit";
      date: string;
      phase: MemoPhase;
      id: string;
      rev: number;
      text: string;
    }
  | {
      op: "memo-remove";
      date: string;
      phase: MemoPhase;
      id: string;
      rev: number;
    }
  | {
      // AI が番の発言全体から取り出した項目で、その番の AI の項目だけを置き換える（人のメモは触らない）。
      // base は置き換える前の AI の項目の「id:rev」。今の AI の項目と違えば競合（人が直した・消した・別の置き換え）。
      op: "memo-ai";
      date: string;
      phase: MemoPhase;
      base: string[];
      texts: string[];
    }
  | {
      op: "settings";
      rev: number;
      order: string[];
      members: Record<string, DailyMember>;
      terms?: string[];
    }
  | { op: "duties"; login: string; rev: number; duties: string[] }
  | {
      // 「あとで話す」の項目に「話した」を付ける・外す（#340）。date は画面で開いている日（知らせる先）、
      // from は項目を言った日（印を置く日）。付け外しは集合の操作なので、同じ要求をくり返しても結果は同じ。
      op: "later";
      date: string;
      from: string;
      login: string;
      text: string;
      done: boolean;
    }
  | { op: "clear"; date: string }
  | { op: "clear-undo"; date: string };

const validRev = (v: unknown, min = 1): v is number =>
  Number.isSafeInteger(v) && (v as number) >= min;
const validPhase = (v: unknown): v is MemoPhase =>
  v === "general" || v === "teacher";

export function parseOp(data: unknown): Op | string {
  if (!data || typeof data !== "object") return "invalid_fields";
  const d = data as Record<string, unknown>;
  if (d.op !== "settings" && d.op !== "duties" && !validDate(d.date))
    return "invalid_date";
  switch (d.op) {
    case "entry": {
      if (typeof d.login !== "string" || !LOGIN.test(d.login))
        return "invalid_member";
      // rev 0 は「まだ記録が無い」と見て書く（初回の作成）。
      if (!validRev(d.rev, 0)) return "invalid_fields";
      if (!d.fields || typeof d.fields !== "object") return "invalid_fields";
      const f = d.fields as Record<string, unknown>;
      const fields: Fields = {};
      for (const key of Object.keys(f)) {
        if (key === "absent") {
          if (typeof f.absent !== "boolean") return "invalid_fields";
          fields.absent = f.absent;
          continue;
        }
        if (!(FIELDS as readonly string[]).includes(key))
          return "invalid_fields";
        const text = normalizeMultiline(f[key], FIELD_MAX);
        if (text === null) return "text_too_long";
        fields[key as (typeof FIELDS)[number]] = text;
      }
      if (!Object.keys(fields).length) return "invalid_fields";
      return {
        op: "entry",
        date: d.date as string,
        login: d.login,
        rev: d.rev,
        fields,
      };
    }
    case "memo-add": {
      if (!validPhase(d.phase)) return "invalid_phase";
      const text = normalizeMultiline(d.text, MEMO_MAX);
      if (text === null) return "text_too_long";
      if (!text) return "invalid_text";
      return { op: "memo-add", date: d.date as string, phase: d.phase, text };
    }
    case "memo-edit":
    case "memo-remove": {
      if (!validPhase(d.phase)) return "invalid_phase";
      if (typeof d.id !== "string" || !MEMO_ID.test(d.id) || !validRev(d.rev))
        return "invalid_fields";
      if (d.op === "memo-remove")
        return {
          op: "memo-remove",
          date: d.date as string,
          phase: d.phase,
          id: d.id,
          rev: d.rev,
        };
      const text = normalizeMultiline(d.text, MEMO_MAX);
      if (text === null) return "text_too_long";
      if (!text) return "invalid_text";
      return {
        op: "memo-edit",
        date: d.date as string,
        phase: d.phase,
        id: d.id,
        rev: d.rev,
        text,
      };
    }
    case "memo-ai": {
      if (!validPhase(d.phase)) return "invalid_phase";
      if (
        !Array.isArray(d.base) ||
        d.base.length > MEMOS_PER_PHASE_MAX ||
        d.base.some(
          (b) =>
            typeof b !== "string" ||
            !MEMO_ID.test(b.split(":")[0]) ||
            !validRev(Number(b.split(":")[1])),
        ) ||
        !Array.isArray(d.texts) ||
        d.texts.length > AI_MEMOS_MAX
      )
        return "invalid_fields";
      const texts: string[] = [];
      for (const raw of d.texts) {
        const line = normalizeLine(raw, MEMO_MAX);
        if (line === null) return "text_too_long";
        if (line && !texts.includes(line)) texts.push(line);
      }
      return {
        op: "memo-ai",
        date: d.date as string,
        phase: d.phase,
        base: d.base as string[],
        texts,
      };
    }
    case "clear":
    case "clear-undo":
      return { op: d.op, date: d.date as string };
    case "duties": {
      if (typeof d.login !== "string" || !LOGIN.test(d.login))
        return "invalid_member";
      if (!validRev(d.rev, 0)) return "invalid_fields";
      if (!Array.isArray(d.duties) || d.duties.length > DUTIES_MAX)
        return "invalid_fields";
      const duties: string[] = [];
      for (const raw of d.duties) {
        if (typeof raw !== "string") return "invalid_fields";
        const line = normalizeLine(raw, DUTY_MAX);
        if (line === null) return "text_too_long";
        if (line) duties.push(line);
      }
      return { op: "duties", login: d.login, rev: d.rev, duties };
    }
    case "later": {
      if (!validDate(d.from) || d.from > (d.date as string))
        return "invalid_date";
      if (typeof d.login !== "string" || !LOGIN.test(d.login))
        return "invalid_member";
      if (typeof d.done !== "boolean") return "invalid_fields";
      // 記入と同じ整え方にする（タブを残す）。印は拾った行と文字どおりに照らし合わせるため。
      const text = normalizeMultiline(d.text, FIELD_MAX);
      if (text === null) return "text_too_long";
      if (!text || text.includes("\n")) return "invalid_fields";
      return {
        op: "later",
        date: d.date as string,
        from: d.from,
        login: d.login,
        text,
        done: d.done,
      };
    }
    case "settings": {
      if (!validRev(d.rev, 0)) return "invalid_fields";
      if (
        !Array.isArray(d.order) ||
        d.order.length > 20 ||
        d.order.some((l) => typeof l !== "string" || !LOGIN.test(l)) ||
        new Set(d.order).size !== d.order.length
      )
        return "invalid_order";
      if (!d.members || typeof d.members !== "object") return "invalid_fields";
      const members: Record<string, DailyMember> = {};
      const entries = Object.entries(d.members as Record<string, unknown>);
      if (entries.length > 20) return "invalid_fields";
      for (const [login, raw] of entries) {
        if (!LOGIN.test(login) || !raw || typeof raw !== "object")
          return "invalid_member";
        const m = raw as Record<string, unknown>;
        const name =
          m.name === undefined ? "" : normalizeLine(m.name, NAME_MAX);
        const aliases =
          m.aliases === undefined ? "" : normalizeLine(m.aliases, ALIASES_MAX);
        if (name === null || aliases === null) return "text_too_long";
        members[login] = {
          ...(name ? { name } : {}),
          ...(aliases ? { aliases } : {}),
        };
      }
      // 用語（#341）。送られなければ（用語を知らない古い画面からの保存）、今の用語を残す。
      let terms: string[] | undefined;
      if (d.terms !== undefined) {
        if (!Array.isArray(d.terms) || d.terms.length > TERMS_MAX)
          return "invalid_fields";
        terms = [];
        for (const raw of d.terms) {
          const term = normalizeLine(raw, TERM_MAX);
          if (term === null) return "text_too_long";
          if (term && !terms.includes(term)) terms.push(term);
        }
      }
      return {
        op: "settings",
        rev: d.rev,
        order: d.order as string[],
        members,
        ...(terms ? { terms } : {}),
      };
    }
  }
  return "invalid_op";
}

/** クリアの後、その日に書き込みが無いか（rev が消した直後のまま・メモも空）。 */
function untouchedSince(backup: ClearBackup, day: DailyDay) {
  return (
    !day.memos.general.length &&
    !day.memos.teacher.length &&
    Object.keys(day.entries).every((l) => day.entries[l].rev === backup.revs[l])
  );
}
/** 前回の講評（#316）: 新しい順の日から、講評のメモがある最初の日の本文を積んだ順で返す。無ければ null。 */
export function lastTeacher(days: DailyDay[]) {
  const day = days.find((d) => d.memos?.teacher?.some((m) => m.text.trim()));
  if (!day) return null;
  return {
    date: day.date,
    memos: day.memos.teacher
      .filter((m) => m.text.trim())
      .map((m) => ({ id: m.id, text: m.text })),
  };
}
/**
 * 前の記録の日に「あとで話す」に拾われ、まだ「話した」の付いていない項目（#340）。新しい順の日を受け、
 * 同じ人の同じ文は最初に言った日（いちばん古い日）にまとめる。並びは古い日から。拾い方は画面と同じ laterItems。
 * 関係する人（with）は呼び名が要るので画面で付ける。
 */
export function laterCarry(days: DailyDay[], roster: string[]) {
  // from: 最初に言った日（「M/D から」の表示用）。last: まだ閉じていない、いちばん新しく言った日（「話した」の印を置く日）。
  // 印はその日以前の同じ項目をまとめて閉じるので、何日も続けて言った項目も 1 回押せば消える。
  const seen = new Map<
    string,
    { from: string; last: string; login: string; text: string; closed: boolean }
  >();
  const members = roster.map((login) => ({ login, names: [] as string[] }));
  for (const day of days) {
    const done = new Set(
      (day.laterDone ?? []).map((l) => l.login + "\n" + l.text),
    );
    for (const item of laterItems(members, day.entries) as {
      login: string;
      text: string;
    }[]) {
      const key = item.login + "\n" + item.text;
      const prior = seen.get(key);
      // 新しい日から見ていき、話し終えた日より古い同じ項目は数えない（その日に話し終えている）。
      if (prior?.closed) continue;
      if (done.has(key)) {
        seen.set(key, {
          login: item.login,
          text: item.text,
          from: prior?.from ?? "",
          last: prior?.last ?? "",
          closed: true,
        });
        continue;
      }
      // 話し終えていない間は、最初に言った日（いちばん古い日）を from に残す。
      seen.set(key, {
        login: item.login,
        text: item.text,
        from: day.date,
        last: prior?.last ?? day.date,
        closed: false,
      });
    }
  }
  return [...seen.values()]
    .filter((c) => c.from)
    .map(({ from, last, login, text }) => ({ from, last, login, text }))
    .sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
}
const emptyDay = (date: string): DailyDay => ({
  date,
  entries: {},
  memos: { general: [], teacher: [] },
});
const emptyEntry = (): DailyEntry => ({
  yesterday: "",
  today: "",
  blockers: "",
  absent: false,
  rev: 0,
  by: "",
  at: 0,
});

/** ロースター（Worker が MEMBER_DIRECTORY から決めて内部ヘッダーで渡す）。並びは設定の順を優先する。 */
export function rosterFrom(header: string | null) {
  return (header ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => LOGIN.test(s))
    .slice(0, 20);
}
export function orderedRoster(roster: string[], order: string[]) {
  const known = new Set(roster);
  const head = order.filter((l) => known.has(l));
  return [...head, ...roster.filter((l) => !head.includes(l))];
}

export class DailyScrumStore {
  private tail: Promise<unknown> = Promise.resolve();
  private waiting = 0;
  constructor(
    private storage: Ledger,
    private newId: () => string = () =>
      "m_" + crypto.randomUUID().replace(/-/g, "").slice(0, 20),
    private now: () => number = Date.now,
    /** 学校のカレンダー（secret SCHOOL_CALENDAR を読んだもの）。無ければ期限の過ぎた日数を暦の日で数える。 */
    private calendar: () => SchoolCalendar | null = () => null,
  ) {}

  fetch(request: Request): Promise<Response> {
    const roster = rosterFrom(request.headers.get("x-daily-roster"));
    if (request.method === "GET" || request.method === "HEAD")
      return this.read(request, roster).catch(() =>
        fail("service_unavailable", 503),
      );
    if (request.method !== "POST")
      return Promise.resolve(fail("method_not_allowed", 405));
    if (this.waiting >= 32)
      return Promise.resolve(fail("daily_queue_full", 429));
    this.waiting++;
    // await をまたいでも 1 件ずつ処理する（DO の単一スレッドだけに頼らない）。
    const result = this.tail.then(() => this.write(request, roster));
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result
      .catch(() => fail("daily_outcome_unresolved", 503, { ambiguous: true }))
      .finally(() => {
        this.waiting--;
      });
  }

  /** AI・音声の 1 日の上限（全体）。amount 分足すと超えるなら false。日付は呼び出し側の JST。 */
  async reserve(kind: DailyQuotaKind, day: string, limit: number, amount = 1) {
    if (
      !QUOTA_KINDS.includes(kind) ||
      !validDate(day) ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      !Number.isSafeInteger(amount) ||
      amount < 1
    )
      return false;
    return this.serialized(async () => {
      const key = `quota:${kind}`;
      const current = (await this.storage.get<{ day: string; used: number }>(
        key,
      )) ?? { day, used: 0 };
      const used = current.day === day ? current.used : 0;
      if (used + amount > limit) return false;
      await this.storage.put(key, { day, used: used + amount });
      return true;
    });
  }

  /** 期限の過ぎたクリアの控えを消す（DO の alarm から）。まだ残す控えがあれば、その期限を返す。 */
  purgeClearBackup(): Promise<number | null> {
    return this.serialized(async () => {
      const b = await this.storage.get<ClearBackup>("clear-backup");
      if (!b) return null;
      const until = b.at + CLEAR_UNDO_MS;
      if (this.now() <= until) return until;
      await this.storage.delete("clear-backup");
      return null;
    });
  }

  private serialized<T>(task: () => Promise<T>): Promise<T> {
    const result = this.tail.then(task);
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async settings(): Promise<DailySettings> {
    return (
      (await this.storage.get<DailySettings>("settings")) ?? {
        rev: 0,
        order: [],
        members: {},
      }
    );
  }
  private async duties(roster: string[]) {
    const out: Record<string, DailyDuties> = {};
    for (const login of roster) {
      const d = await this.storage.get<DailyDuties>("duty:" + login);
      if (d) out[login] = d;
    }
    return out;
  }
  private async dates(): Promise<string[]> {
    return (await this.storage.get<string[]>("dates")) ?? [];
  }
  private async day(date: string): Promise<DailyDay> {
    return (await this.storage.get<DailyDay>("day:" + date)) ?? emptyDay(date);
  }

  private async read(request: Request, roster: string[]) {
    const url = new URL(request.url);
    const keys = [...url.searchParams.keys()];
    const date = url.searchParams.get("date") ?? jstDate(this.now());
    const view = url.searchParams.get("view");
    const from = url.searchParams.get("from");
    // last: スプリントの最終日（#339）。「今日やること」と講評はこの日まで（date はその次の登校日まで「昨日やったこと」を読む）。
    const last = url.searchParams.get("last") ?? date;
    if (
      keys.some(
        (k) =>
          k !== "date" &&
          k !== "view" &&
          !((k === "from" || k === "last") && view === "done"),
      ) ||
      new Set(keys).size !== keys.length ||
      (view !== null && view !== "plans" && view !== "done") ||
      !validDate(date) ||
      (view === "done" &&
        (from === null ||
          !validDate(from) ||
          from >= date ||
          addDays(from, SPRINT_DONE_DAYS) < date ||
          !validDate(last) ||
          last < from ||
          last > date))
    )
      return fail("invalid_query");
    const [settings, dates] = await Promise.all([
      this.settings(),
      this.dates(),
    ]);
    const live = this.liveDates(dates);
    if (view === "plans") return this.plans(date, live, roster, settings);
    if (view === "done")
      return this.done(from as string, date, last, live, roster, settings);
    // 前日のつながり: この日より前で、誰かが「今日やること」を言った最後の日（メモだけ・全員欠席の日は飛ばす）。
    let prev: DailyDay | null = null;
    for (const d of [...live]
      .reverse()
      .filter((d) => d < date)
      .slice(0, 10)) {
      const day = await this.day(d);
      if (Object.values(day.entries).some((e) => !e.absent && e.today)) {
        prev = day;
        break;
      }
    }
    // 保存期間を過ぎた日は、まだ消えていなくても読ませない（消すのは次の書き込みのとき）。
    const expired = date < addDays(jstDate(this.now()), -RETENTION_DAYS);
    const day = expired ? emptyDay(date) : await this.day(date);
    const history = expired
      ? { promises: {}, carry: {}, lastTeacher: null, laterCarry: [] }
      : await this.history(date, day, live, roster);
    return json({
      ok: true,
      today: jstDate(this.now()),
      roster: orderedRoster(roster, settings.order),
      settings,
      duties: await this.duties(roster),
      day,
      promises: history.promises,
      carry: history.carry,
      lastTeacher: history.lastTeacher,
      laterCarry: history.laterCarry,
      previous: prev
        ? {
            date: prev.date,
            plans: Object.fromEntries(
              Object.entries(prev.entries)
                .filter(([, e]) => !e.absent && e.today)
                .map(([login, e]) => [login, e.today]),
            ),
          }
        : null,
      dates: live.slice(-120),
    });
  }

  /**
   * 基準日より前の記録の日を新しい順に、最大 PLANS_LOOKBACK 日読み、3 つを返す（読み取り専用、新しい保存先は作らない）。
   * - promises: ツッコミで出た約束（#285）。期限が基準日以前で、まだ「昨日やったこと」に出てこないもの。
   * - carry: その人の番に出す持ち越し（#288）。基準日より前に最後に言った「今日やること」の各項目が何回続いているかと、
   *   その 1 つ前の記入で言ったのに出てこなくなった項目。みんなのやること（view=plans）と同じ carryover で数える。
   * - lastTeacher: 前回の講評（#316）。基準日より前で講評のメモがある最後の日の、メモの本文（積んだ順）。
   *   持ち越しと同じ日の読みから作り、読み取りは増やさない。
   */
  private async history(
    date: string,
    day: DailyDay,
    live: string[],
    roster: string[],
  ) {
    const before = live
      .filter((d) => d < date)
      .reverse()
      .slice(0, PLANS_LOOKBACK);
    const older = await Promise.all(before.map((d) => this.day(d)));
    return {
      promises: duePromises([day, ...older], roster, date, this.calendar()),
      carry: Object.fromEntries(
        carryover(older, roster)
          .filter((p) => p.date)
          .map(({ login, ...rest }) => [login, rest]),
      ),
      lastTeacher: lastTeacher(older),
      laterCarry: laterCarry(older.slice(0, LATER_CARRY_DAYS), roster),
    };
  }

  /**
   * みんなのやること（#288 の一部、読み取り専用）。基準日以前の記録の日を新しい順に遡り、人ごとの最後の
   * 「今日やること」と続いている回数を返す。読む日は PLANS_LOOKBACK 人分の記入が集まるまでに限り、最大 60 日。
   */
  private async plans(
    date: string,
    live: string[],
    roster: string[],
    settings: DailySettings,
  ) {
    const order = orderedRoster(roster, settings.order);
    const days: DailyDay[] = [];
    const counts = new Map<string, number>();
    for (const d of live
      .filter((d) => d <= date)
      .reverse()
      .slice(0, 60)) {
      const day = await this.day(d);
      days.push(day);
      for (const login of order) {
        const e = day.entries[login];
        if (e && !e.absent && e.today)
          counts.set(login, (counts.get(login) ?? 0) + 1);
      }
      if (order.every((l) => (counts.get(l) ?? 0) >= PLANS_LOOKBACK)) break;
    }
    return json({
      ok: true,
      view: "plans",
      date,
      today: jstDate(this.now()),
      roster: order,
      settings,
      plans: carryover(days, order),
    });
  }

  /**
   * この Sprint でやったこと（#306、読み取り専用）。from の翌日から date までの記録の「昨日やったこと」を人ごとにまとめる。
   * from は Sprint の開始日（その日の「昨日やったこと」は前の Sprint の仕事なので含めない）。期間は SPRINT_DONE_DAYS 日まで。
   */
  private async done(
    from: string,
    date: string,
    last: string,
    live: string[],
    roster: string[],
    settings: DailySettings,
  ) {
    const order = orderedRoster(roster, settings.order);
    const read = live.filter((d) => d >= from && d <= date);
    const all = await Promise.all(read.map((d) => this.day(d)));
    const inRange = read.filter((d) => d > from);
    // スプリントの中の日（初日から最終日まで）: 続いていること・出てこなくなったこと・講評（#339）。
    const within = all.filter((d) => d.date <= last);
    return json({
      ok: true,
      view: "done",
      from,
      date,
      last,
      today: jstDate(this.now()),
      roster: order,
      settings,
      dates: inRange,
      done: sprintDone(
        all.filter((d) => d.date > from),
        order,
      ),
      threads: sprintThreads(within, order),
      teacher: sprintTeacher(within),
    });
  }

  private liveDates(dates: string[]) {
    const oldest = addDays(jstDate(this.now()), -RETENTION_DAYS);
    return dates.filter((d) => d >= oldest);
  }

  private async write(request: Request, roster: string[]): Promise<Response> {
    const user = request.headers.get("x-verified-user-id");
    if (!user) return fail("sign_in_required", 401);
    if (
      !/^application\/json(?:;|$)/i.test(
        request.headers.get("content-type") ?? "",
      )
    )
      return fail("json_required", 415);
    const raw = await request.text();
    if (raw.length > BODY_MAX) return fail("body_too_large", 413);
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(raw);
    } catch {
      return fail("invalid_json");
    }
    if (typeof data?.requestId !== "string" || !REQUEST_ID.test(data.requestId))
      return fail("invalid_request_id");
    const op = parseOp(data);
    if (typeof op === "string") return fail(op);

    const key = "request:" + (await sha(user + ":" + data.requestId));
    const digest = await sha(raw);
    const prior = await this.storage.get<RequestRecord>(key);
    if (prior) {
      if (prior.digest !== digest) return fail("request_id_reused", 409);
      // 同じ要求の再送は前回の結果を返し、二重に適用しない。
      return json(
        { ...(prior.body as object), alreadyProcessed: true },
        prior.status,
      );
    }

    const at = this.now();
    const today = jstDate(at);
    if (op.op !== "settings" && op.op !== "duties") {
      // 保存期間より古い日・明日より先の日は書かない（消える日に書かせない・日付の打ち間違いを残さない）。
      if (
        op.date < addDays(today, -RETENTION_DAYS) ||
        op.date > addDays(today, 1)
      )
        return fail("date_out_of_range");
    }
    let status = 200;
    let body: Record<string, unknown> = { ok: true };
    const puts: [string, unknown][] = [];
    const deletes: string[] = [];
    // クリアの控え（発言を含む）は、元に戻せる間だけ持つ。期限切れなら消す（alarm でも消す）。
    const stored = await this.storage.get<ClearBackup>("clear-backup");
    const backup =
      stored && at - stored.at <= CLEAR_UNDO_MS ? stored : undefined;
    if (stored && !backup) deletes.push("clear-backup");

    if (op.op === "duties") {
      if (!roster.includes(op.login)) return fail("invalid_member");
      const current = (await this.storage.get<DailyDuties>(
        "duty:" + op.login,
      )) ?? { duties: [], rev: 0, by: "", at: 0 };
      if (current.rev !== op.rev) {
        status = 409;
        body = { ok: false, error: "daily_conflict", duties: current };
      } else {
        const next: DailyDuties = {
          duties: op.duties,
          rev: current.rev + 1,
          by: user,
          at,
        };
        puts.push(["duty:" + op.login, next]);
        body = { ok: true, duties: next };
      }
    } else if (op.op === "settings") {
      const settings = await this.settings();
      const known = new Set(roster);
      if (
        op.order.some((l) => !known.has(l)) ||
        Object.keys(op.members).some((l) => !known.has(l))
      )
        return fail("invalid_member");
      if (settings.rev !== op.rev) {
        status = 409;
        body = { ok: false, error: "daily_conflict", settings };
      } else {
        const terms = op.terms ?? settings.terms ?? [];
        const next: DailySettings = {
          rev: settings.rev + 1,
          order: op.order,
          members: op.members,
          ...(terms.length ? { terms } : {}),
        };
        puts.push(["settings", next]);
        body = { ok: true, settings: next };
      }
    } else if (op.op === "clear") {
      // 今日の全員の記入・欠席・メモを消す（過去の日は消さない）。記入は空にして rev を進め、
      // 開いている画面の下書きが新しい rev として取り込み、古い下書きの保存は競合になるようにする。
      if (op.date !== today) return fail("clear_today_only");
      const day = await this.day(op.date);
      const cleared: DailyDay = {
        date: op.date,
        entries: {},
        memos: { general: [], teacher: [] },
      };
      const revs: Record<string, number> = {};
      // 元に戻せる間にもう一度クリアしたら（その間の書き込みなし）、最初の控えを残す（空の日で上書きしない）。
      const keep =
        backup?.date === op.date && untouchedSince(backup, day) ? backup : null;
      for (const [login, e] of Object.entries(day.entries)) {
        cleared.entries[login] = {
          ...emptyEntry(),
          rev: e.rev + 1,
          by: user,
          at,
        };
        revs[login] = e.rev + 1;
      }
      puts.push(["day:" + op.date, cleared]);
      // 古い控えを消す予定は取りやめ、新しい控えで置き換える（transaction は put の後に delete する）。
      if (deletes.includes("clear-backup"))
        deletes.splice(deletes.indexOf("clear-backup"), 1);
      puts.push([
        "clear-backup",
        keep
          ? ({ ...keep, revs } satisfies ClearBackup)
          : ({ date: op.date, day, revs, at } satisfies ClearBackup),
      ]);
      // 結果（要求の記録に残る）に消した内容を入れない。
      body = { ok: true, undoMs: CLEAR_UNDO_MS };
    } else if (op.op === "clear-undo") {
      const current = await this.day(op.date);
      if (
        !backup ||
        backup.date !== op.date ||
        !untouchedSince(backup, current)
      ) {
        status = 409;
        body = { ok: false, error: "clear_undo_unavailable" };
      } else {
        const restored: DailyDay = structuredClone(backup.day);
        for (const [login, e] of Object.entries(restored.entries))
          restored.entries[login] = {
            ...e,
            rev: current.entries[login].rev + 1,
            by: user,
            at,
          };
        puts.push(["day:" + op.date, restored]);
        deletes.push("clear-backup");
      }
    } else if (op.op === "later") {
      // 「話した」の印（#340）は、項目を言った日（from）に置く。持ち越しはその日の印を見て消える。
      if (!roster.includes(op.login)) return fail("invalid_member");
      if (op.from < addDays(today, -RETENTION_DAYS))
        return fail("date_out_of_range");
      if (!(await this.dates()).includes(op.from))
        return fail("later_not_found", 404);
      const day = await this.day(op.from);
      // 印を付けるのは、その日の保存済みの記入から拾った項目だけ（下書きや関係ない文で枠を使わせない）。外すのはいつでも。
      if (
        op.done &&
        !(
          laterItems(
            roster.map((login) => ({ login, names: [] })),
            day.entries,
          ) as { login: string; text: string }[]
        ).some((it) => it.login === op.login && it.text === op.text)
      )
        return fail("later_not_found", 404);
      const rest = (day.laterDone ?? []).filter(
        (l) => !(l.login === op.login && l.text === op.text),
      );
      const next = op.done
        ? [...rest, { login: op.login, text: op.text, by: user, at }]
        : rest;
      if (next.length > LATER_DONE_MAX) {
        status = 409;
        body = { ok: false, error: "later_full" };
      } else {
        if (next.length) day.laterDone = next;
        else delete day.laterDone;
        puts.push(["day:" + op.from, day]);
        body = { ok: true, from: op.from, laterDone: next };
      }
    } else {
      if (op.op === "entry" && !roster.includes(op.login))
        return fail("invalid_member");
      const day = await this.day(op.date);
      if (op.op === "entry") {
        const current = day.entries[op.login] ?? emptyEntry();
        if (current.rev !== op.rev) {
          status = 409;
          body = {
            ok: false,
            error: "daily_conflict",
            entry: day.entries[op.login] ?? null,
          };
        } else {
          const next: DailyEntry = {
            ...current,
            ...op.fields,
            rev: current.rev + 1,
            by: user,
            at,
          };
          day.entries[op.login] = next;
          body = { ok: true, entry: next };
        }
      } else if (op.op === "memo-add") {
        const list = day.memos[op.phase];
        if (list.length >= MEMOS_PER_PHASE_MAX) {
          status = 409;
          body = { ok: false, error: "memos_full" };
        } else {
          const memo: DailyMemo = {
            id: this.newId(),
            text: op.text,
            rev: 1,
            by: user,
            at,
          };
          list.push(memo);
          body = { ok: true, memo };
        }
      } else if (op.op === "memo-ai") {
        const list = day.memos[op.phase];
        const olds = list.filter((m) => m.ai);
        const now = olds.map((m) => `${m.id}:${m.rev}`).sort();
        const humans = list.filter((m) => !m.ai);
        if (now.join() !== [...op.base].sort().join()) {
          status = 409;
          body = { ok: false, error: "daily_conflict", memos: list };
        } else if (humans.length + op.texts.length > MEMOS_PER_PHASE_MAX) {
          status = 409;
          body = { ok: false, error: "memos_full" };
        } else {
          // 同じ本文の項目は id・時刻・rev をそのまま使う（画面の並びと時刻が整えのたびに動かないように）。
          const next = op.texts.map(
            (text): DailyMemo =>
              olds.find((m) => m.text === text) ?? {
                id: this.newId(),
                text,
                rev: 1,
                by: user,
                at,
                ai: true,
              },
          );
          day.memos[op.phase] = [...humans, ...next];
          body = { ok: true, memos: day.memos[op.phase] };
        }
      } else {
        const list = day.memos[op.phase];
        const index = list.findIndex((m) => m.id === op.id);
        const current = list[index];
        if (!current) {
          status = 404;
          body = { ok: false, error: "memo_not_found" };
        } else if (current.rev !== op.rev) {
          status = 409;
          body = { ok: false, error: "daily_conflict", memo: current };
        } else if (op.op === "memo-remove") {
          list.splice(index, 1);
          // AI の項目を人が消したら覚えておき、次の取り出しで同じものを作り直させない。
          if (current.ai) {
            const dropped = (day.dropped ??= {});
            dropped[op.phase] = [
              current.text,
              ...(dropped[op.phase] ?? []).filter((t) => t !== current.text),
            ].slice(0, DROPPED_MAX);
          }
          body = { ok: true, removed: op.id };
        } else {
          // 人が直した AI の項目は人のメモになる（以後 AI は置き換えない）。
          const { ai: _ai, ...rest } = current;
          const memo: DailyMemo = {
            ...rest,
            text: op.text,
            rev: current.rev + 1,
            by: user,
            at,
          };
          list[index] = memo;
          body = { ok: true, memo };
        }
      }
      if (status === 200) {
        puts.push(["day:" + op.date, day]);
        const dates = await this.dates();
        const oldest = addDays(today, -RETENTION_DAYS);
        const kept = [...new Set([...dates, op.date])]
          .sort()
          .filter((d) => d >= oldest);
        for (const d of dates) if (d < oldest) deletes.push("day:" + d);
        puts.push(["dates", kept]);
      }
    }

    // クリアの後にその日へ書き込みが済んだら、もう元に戻せないので控えを消す（失敗した書き込みでは消さない）。
    if (
      status === 200 &&
      backup &&
      !deletes.includes("clear-backup") &&
      (op.op === "entry" ||
        op.op === "memo-add" ||
        op.op === "memo-edit" ||
        op.op === "memo-remove" ||
        op.op === "memo-ai") &&
      op.date === backup.date
    )
      deletes.push("clear-backup");
    const order = (await this.storage.get<string[]>("requests")) ?? [];
    const keep = [key, ...order].slice(0, REQUESTS_KEEP);
    const expired = [key, ...order].slice(REQUESTS_KEEP);
    await this.storage.transaction(async (tx) => {
      for (const [k, v] of puts) await tx.put(k, v);
      for (const k of deletes) await tx.delete(k);
      await tx.put(key, { digest, status, body, at } satisfies RequestRecord);
      await tx.put("requests", keep);
      for (const k of expired) await tx.delete(k);
    });
    return json(body, status);
  }
}
