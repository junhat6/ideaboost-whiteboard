// ボードの表示（どの PBI を出すか）をチームで共有する保存（2026-12-09、ADR 033）。
// PBI は 120 件まで（DO の POST 本文 4KB に収まる数。Sprint の PBI は 20 件前後）。
// 観測履歴と同じ HistoryCoordinator（Project 全体で 1 つの DO）に 1 件だけ置く。GitHub へは書かない。
// 保存するのは「どの Sprint のときに」「どの PBI を（Issue の node ID）」選んだかだけで、題や人は持たない。
// 選んだ Sprint が今の Sprint と違えば画面は使わず、今の Sprint の PBI 全件に戻す（人に選び直させない）。
// revision で競合を検出し、同じ requestId は同じ結果を返す。結果不明の自動再送はしない（画面が読み直す）。

export type BoardDisplay = {
  mode: "manual" | "top";
  ids: string[];
  topN: number;
  sprint: number;
  revision: string;
  at: number;
};
export type BoardDisplayWrite = {
  mode: "manual" | "top";
  ids: string[];
  topN: number;
  sprint: number;
  expectedRevision: string;
  requestId: string;
};
export type BoardDisplayReceipt = {
  id: string;
  input: string;
  revision: string;
};

export const BOARD_DISPLAY_KEY = "board-display",
  BOARD_DISPLAY_RECEIPTS_KEY = "board-display-receipts",
  BOARD_DISPLAY_IDS_MAX = 120,
  BOARD_DISPLAY_RECEIPTS_MAX = 32;

const ID = /^[A-Za-z0-9_=-]{1,100}$/;
const UUID = /^[a-f0-9-]{36}$/;
const validIds = (ids: unknown): ids is string[] =>
  Array.isArray(ids) &&
  ids.length <= BOARD_DISPLAY_IDS_MAX &&
  ids.every((id) => typeof id === "string" && ID.test(id)) &&
  new Set(ids).size === ids.length;
const validTop = (n: unknown): n is number =>
  Number.isSafeInteger(n) && (n as number) >= 1 && (n as number) <= 300;
const validSprint = (n: unknown): n is number =>
  Number.isSafeInteger(n) && (n as number) >= 1 && (n as number) < 1e9;

/** POST の本文を検証する。形が違えば null（DO を触らずに 400）。 */
export function parseBoardDisplayWrite(
  body: string | null,
): BoardDisplayWrite | null {
  let v: unknown;
  try {
    v = body === null ? null : JSON.parse(body);
  } catch {
    return null;
  }
  const keys = [
    "mode",
    "ids",
    "topN",
    "sprint",
    "expectedRevision",
    "requestId",
  ];
  if (
    !v ||
    typeof v !== "object" ||
    Array.isArray(v) ||
    Object.keys(v).length !== keys.length ||
    Object.keys(v).some((k) => !keys.includes(k))
  )
    return null;
  const w = v as Record<string, unknown>;
  if (
    !["manual", "top"].includes(w.mode as string) ||
    !validIds(w.ids) ||
    !validTop(w.topN) ||
    !validSprint(w.sprint) ||
    typeof w.expectedRevision !== "string" ||
    !(w.expectedRevision === "0" || UUID.test(w.expectedRevision)) ||
    typeof w.requestId !== "string" ||
    !UUID.test(w.requestId)
  )
    return null;
  return w as BoardDisplayWrite;
}

/** 保存済みの値を読む。壊れていれば null（無いのと同じ。画面は今の Sprint の全件を出す）。 */
export function storedBoardDisplay(stored: unknown): BoardDisplay | null {
  if (!stored || typeof stored !== "object" || Array.isArray(stored))
    return null;
  const v = stored as Record<string, unknown>;
  return ["manual", "top"].includes(v.mode as string) &&
    validIds(v.ids) &&
    validTop(v.topN) &&
    validSprint(v.sprint) &&
    typeof v.revision === "string" &&
    UUID.test(v.revision) &&
    Number.isFinite(v.at)
    ? (v as BoardDisplay)
    : null;
}

/** 画面へ返す形（保存時刻は返さない）。 */
export const publicBoardDisplay = (d: BoardDisplay | null) =>
  d
    ? {
        mode: d.mode,
        ids: d.ids,
        topN: d.topN,
        sprint: d.sprint,
        revision: d.revision,
      }
    : null;

/** 期待 revision が今と違えば上書きしない（競合）。 */
export function applyBoardDisplayWrite(
  current: BoardDisplay | null,
  write: BoardDisplayWrite,
  revision: string,
  now: number,
):
  | { ok: true; next: BoardDisplay }
  | { ok: false; status: 409; error: "display_conflict" } {
  if ((current?.revision ?? "0") !== write.expectedRevision)
    return { ok: false, status: 409, error: "display_conflict" };
  return {
    ok: true,
    next: {
      mode: write.mode,
      ids: [...write.ids],
      topN: write.topN,
      sprint: write.sprint,
      revision,
      at: now,
    },
  };
}

/** 控えに残す入力の要約（同じ requestId で違う中身を送ったら断るため）。 */
export async function boardDisplayInput(write: BoardDisplayWrite) {
  const bytes = new TextEncoder().encode(
    JSON.stringify([
      write.mode,
      write.ids,
      write.topN,
      write.sprint,
      write.expectedRevision,
    ]),
  );
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(hash)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
