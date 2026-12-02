// スプリントレビュー用まとめの「残った理由」と「反省」をチームで共有する保存（#224）。
// 観測履歴と同じ HistoryCoordinator（Project 全体で 1 つの DO）に、Sprint（milestone 番号）ごとに置く。
// GitHub へは書かない。欄ごとの狭い変更を revision で競合検出し、同じ requestId は同じ結果を返す。
// 書き手の名前・login は受け取らず残さない。ここは値の検証と組み立てだけで、保存と公開確認は BurnHistory が行う。

export type ReviewNote = { text: string; revision: string };
export type ReviewSprintNotes = {
  at: number;
  fields: Record<string, ReviewNote>;
};
export type ReviewWrite = {
  milestone: number;
  field: string;
  text: string;
  expectedRevision: string;
  requestId: string;
};
export type ReviewReceipt = {
  id: string;
  input: string;
  milestone: number;
  field: string;
  revision: string;
};

// 上限（保存期間・件数）。Sprint は 1 週強なので、直近 12 Sprint・最後の書き込みから 400 日で落とす。
export const REVIEW_SPRINTS_MAX = 12,
  REVIEW_RETENTION_MS = 400 * 86400000,
  // 1 Sprint の欄の数（反省 2 欄＋タスクごとの理由）。6 PBI × 十数タスクに余裕を持たせる。
  REVIEW_FIELDS_MAX = 150,
  // 本文は 4KB の POST に収まる長さ。
  REVIEW_REASON_MAX = 200,
  REVIEW_REFLECTION_MAX = 1000,
  REVIEW_RECEIPTS_MAX = 64;

export const reviewNotesKey = (milestone: number) =>
  `review-notes:${milestone}`;

const FIELD = /^(?:good|change|reason:[A-Za-z0-9_=-]{1,100})$/;
export function validReviewField(field: unknown): field is string {
  return typeof field === "string" && FIELD.test(field);
}
const textLimit = (field: string) =>
  field.startsWith("reason:") ? REVIEW_REASON_MAX : REVIEW_REFLECTION_MAX;

/** POST の本文を検証する。形が違えば null（DO も GitHub も触らずに 400）。 */
export function parseReviewWrite(body: string | null): ReviewWrite | null {
  let v: unknown;
  try {
    v = body === null ? null : JSON.parse(body);
  } catch {
    return null;
  }
  const keys = ["milestone", "field", "text", "expectedRevision", "requestId"];
  if (
    !v ||
    typeof v !== "object" ||
    Array.isArray(v) ||
    Object.keys(v).some((k) => !keys.includes(k))
  )
    return null;
  const w = v as Record<string, unknown>;
  if (
    !Number.isSafeInteger(w.milestone) ||
    (w.milestone as number) < 1 ||
    !validReviewField(w.field) ||
    typeof w.text !== "string" ||
    [...w.text].length > textLimit(w.field) ||
    typeof w.expectedRevision !== "string" ||
    !/^(?:0|[a-f0-9-]{36})$/.test(w.expectedRevision) ||
    typeof w.requestId !== "string" ||
    !/^[a-f0-9-]{36}$/.test(w.requestId)
  )
    return null;
  return w as ReviewWrite;
}

/** 保存済みの値を読む。壊れた欄は捨てる（全体は捨てない）。 */
export function storedReviewNotes(stored: unknown): ReviewSprintNotes | null {
  if (!stored || typeof stored !== "object") return null;
  const s = stored as { at?: unknown; fields?: unknown };
  if (!Number.isFinite(s.at) || !s.fields || typeof s.fields !== "object")
    return null;
  const fields: Record<string, ReviewNote> = {};
  for (const [key, note] of Object.entries(s.fields as object)) {
    const n = note as Partial<ReviewNote> | null;
    if (
      validReviewField(key) &&
      typeof n?.text === "string" &&
      n.text !== "" &&
      typeof n.revision === "string"
    )
      fields[key] = { text: n.text, revision: n.revision };
  }
  return { at: s.at as number, fields };
}

export type ReviewApply =
  | { ok: true; next: ReviewSprintNotes | null; note: ReviewNote }
  | { ok: false; status: number; error: string; note?: ReviewNote };

/**
 * 1 欄の書き込みを当てた次の値。revision が違えば競合（今の値を返し、上書きしない）。
 * 空の本文はその欄を消す（revision は "0" に戻る）。全部空になればその Sprint の保存ごと消す（null）。
 */
export function applyReviewWrite(
  current: ReviewSprintNotes | null,
  write: ReviewWrite,
  revision: string,
  now: number,
): ReviewApply {
  const fields = { ...(current?.fields ?? {}) };
  const existing = fields[write.field];
  if ((existing?.revision ?? "0") !== write.expectedRevision)
    return {
      ok: false,
      status: 409,
      error: "review_note_conflict",
      note: existing ?? { text: "", revision: "0" },
    };
  if (write.text === "") {
    delete fields[write.field];
    const note = { text: "", revision: "0" };
    return Object.keys(fields).length
      ? { ok: true, next: { at: now, fields }, note }
      : { ok: true, next: null, note };
  }
  if (!existing && Object.keys(fields).length >= REVIEW_FIELDS_MAX)
    return { ok: false, status: 409, error: "review_notes_full" };
  const note = { text: write.text, revision };
  fields[write.field] = note;
  return { ok: true, next: { at: now, fields }, note };
}

/**
 * 残す Sprint を決める。最後の書き込みが新しい順に REVIEW_SPRINTS_MAX 件、かつ保存期間の内側だけ。
 * 返すのは消す key。
 */
export function expiredReviewKeys(
  entries: Map<string, unknown>,
  now: number,
): string[] {
  const live = [...entries]
    .map(([key, value]) => ({ key, notes: storedReviewNotes(value) }))
    .sort((a, b) => (b.notes?.at ?? -1) - (a.notes?.at ?? -1));
  return live
    .filter(
      (e, i) =>
        !e.notes ||
        i >= REVIEW_SPRINTS_MAX ||
        now - e.notes.at > REVIEW_RETENTION_MS,
    )
    .map((e) => e.key);
}

// 同じ requestId の送り直しを見分けるための入力の hash（本文そのものは控えに残さない）。
export async function reviewWriteInput(w: ReviewWrite) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(
      JSON.stringify([w.milestone, w.field, w.expectedRevision, w.text]),
    ),
  );
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}
