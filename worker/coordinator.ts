import { validateComment, validateCommentEdit } from "../server/comments.mjs";
import { validateMutation } from "../server/github.mjs";
import {
  validateNoteIssue,
  validatePbiCreate,
  validatePbiTask,
} from "../server/note-issue.mjs";
import { validateLaneMove } from "../server/lane-order.mjs";
/** 付箋の Issue 化（ADR 019）。この DO は付箋ごとに 1 つ（名前に付箋 ID を含む）。 */
const NOTE_ISSUE_PATH = /^\/api\/team-notes\/(n_[a-z0-9]{8,32})\/issue$/;
/** PBI からの子タスク作成（ADR 025）。この DO は PBI ごとに 1 つ。1 つの PBI から何件でも作れる。 */
const PBI_TASK_PATH = /^\/api\/issues\/([1-9]\d{0,8})\/tasks$/;
/** ツールバーからの PBI 作成（#225、ADR 027）。この DO は画面の下書きごとに 1 つ。1 つの下書きから 1 件だけ。 */
const PBI_CREATE_PATH = /^\/api\/pbi-drafts\/(d_[a-z0-9]{16,32})\/issue$/;
/** 自分のコメントの編集（#184）。この DO は Issue ごとに 1 つ。 */
const COMMENT_EDIT_PATH =
  /^\/api\/issues\/[1-9]\d{0,8}\/comments\/([1-9]\d{0,14})$/;
/** この Issue でボードから投稿したコメント id を、投稿者ごとに覚える上限（古いものから外す）。 */
const OWNED_COMMENTS_MAX = 200;
/** 匿名（public-temporary）は全員が同じ主体なので、投稿者として扱わない。 */
const ANONYMOUS = "public-anonymous";
const ownedKey = async (user: string) => "comments-by:" + (await digest(user));
interface IssueReceipt {
  number: number;
  url: string;
}
/** Persist only request digests and outcomes, never GitHub Issue content or credentials. */
interface RecordEntry {
  digest: string;
  phase: "pending" | "completed";
  status?: number;
  startedAt: number;
  commentReceipt?: { id: number; url: string };
  issueReceipt?: IssueReceipt;
  /** 部分保存だったときの理由と、済んでいない段（Issue の内容は含まない）。 */
  issueOutcome?: { error: string; failed: string[] };
}
export interface LedgerValues {
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
  delete(key: string): Promise<boolean>;
}
export interface Ledger extends LedgerValues {
  transaction<T>(callback: (tx: LedgerValues) => Promise<T>): Promise<T>;
}
const json = (error: string, status = 409, ambiguous = false) =>
  Response.json({ ok: false, error, ambiguous }, { status });
async function digest(value: string) {
  return [
    ...new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
    ),
  ]
    .map((n) => n.toString(16).padStart(2, "0"))
    .join("");
}
async function boundedBody(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 70000) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.length;
  }
  return new TextDecoder().decode(all);
}
export class MutationCoordinator {
  private tail: Promise<unknown> = Promise.resolve();
  private waiting = 0;
  constructor(
    private storage: Ledger,
    private api: (request: Request) => Promise<Response | null>,
  ) {}
  /** この付箋から作った Issue の受領（ADR 019）。付箋へ結び付ける前に Worker が照合する。 */
  async issued(): Promise<IssueReceipt | null> {
    return (await this.storage.get<IssueReceipt>("issued")) ?? null;
  }
  /**
   * この利用者がボードからこの Issue へ投稿したコメント id（#184）。GitHub 上の投稿者は GitHub App なので、
   * 「自分のコメント」は投稿時に DO が残した記録だけで決める。匿名には返さない。
   */
  async ownedComments(user: string): Promise<number[]> {
    if (!user || user === ANONYMOUS) return [];
    return (await this.storage.get<number[]>(await ownedKey(user))) ?? [];
  }
  fetch(request: Request): Promise<Response> {
    if (this.waiting >= 32)
      return Promise.resolve(json("mutation_queue_full", 429));
    this.waiting++;
    // Explicit serialization spans all awaited GitHub work. DO single-threaded alone is insufficient.
    const result = this.tail.then(() => this.execute(request));
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result
      .catch(() => json("mutation_outcome_unresolved", 503, true))
      .finally(() => {
        this.waiting--;
      });
  }
  private async execute(request: Request): Promise<Response> {
    const user = request.headers.get("x-verified-user-id");
    if (!user) return json("sign_in_required", 401);
    const path = new URL(request.url).pathname;
    const noteIssue = NOTE_ISSUE_PATH.exec(path);
    const pbiTask = PBI_TASK_PATH.exec(path);
    const pbiCreate = PBI_CREATE_PATH.exec(path);
    // 作った Issue を「この DO の 1 件」として持つ経路（付箋 1 枚・下書き 1 つから 1 件だけ）。
    const once = !!(noteIssue || pbiCreate);
    const commentEdit = COMMENT_EDIT_PATH.exec(path);
    // 作成の受領（番号・URL）を requestId ごとに残す経路。
    const creates = !!(noteIssue || pbiTask || pbiCreate);
    if (
      new URL(request.url).search ||
      request.method !== "POST" ||
      (!creates &&
        !commentEdit &&
        !/^\/api\/issues\/[1-9]\d{0,8}(?:\/comments|\/position)?$/.test(path))
    )
      return json("not_found", 404);
    if (request.headers.get("origin") !== new URL(request.url).origin)
      return json("origin_mismatch", 403);
    if (
      !/^application\/json(?:;|$)/i.test(
        request.headers.get("content-type") ?? "",
      )
    )
      return json("json_required", 415);
    if (Number(request.headers.get("content-length")) > 70000)
      return json("body_too_large", 413);
    const body = await boundedBody(request);
    if (body === null) return json("body_too_large", 413);
    let data;
    try {
      data = JSON.parse(body);
    } catch {
      return json("invalid_json", 400);
    }
    try {
      if (noteIssue) {
        if (validateNoteIssue(data).noteId !== noteIssue[1])
          throw new Error("invalid_note");
      } else if (pbiTask) validatePbiTask(data, Number(pbiTask[1]));
      else if (pbiCreate) validatePbiCreate(data, pbiCreate[1]);
      else if (commentEdit) validateCommentEdit(data);
      else if (path.endsWith("/comments")) validateComment(data);
      else if (path.endsWith("/position")) validateLaneMove(data);
      else validateMutation(data);
    } catch (error) {
      return json(
        error instanceof Error ? error.message : "invalid_fields",
        400,
      );
    }
    // 自分がボードから投稿したコメントだけ直せる。記録が無ければ GitHub を呼ばずに止める。
    if (commentEdit) {
      if (user === ANONYMOUS) return json("sign_in_required", 401);
      if (!(await this.ownedComments(user)).includes(Number(commentEdit[1])))
        return json("comment_not_owned", 403);
    }
    const key = "request:" + (await digest(user + ":" + data.requestId));
    const hash = await digest(new URL(request.url).pathname + ":" + body);
    const prior = await this.storage.get<RecordEntry>(key);
    if (prior) {
      if (prior.digest !== hash) return json("request_id_reused");
      if (prior.phase === "completed" && prior.commentReceipt) {
        // Receipt still needs current scope/visibility, but never another POST.
        const allowed = await this.api(
          new Request(request.url, { method: "GET", headers: request.headers }),
        );
        if (!allowed?.ok) return allowed ?? json("scope_unavailable", 503);
        return Response.json({
          ok: true,
          alreadyProcessed: true,
          commentReceipt: prior.commentReceipt,
        });
      }
      if (prior.phase === "completed" && prior.issueReceipt) {
        // 部分保存だった要求の再送は、部分保存だったことを落とさずに返す（未完了の段は GitHub で確かめる）。
        const partial = prior.status !== 200;
        return Response.json(
          {
            ok: !partial,
            alreadyProcessed: true,
            issue: prior.issueReceipt,
            ...(partial
              ? {
                  error: prior.issueOutcome?.error ?? "partial_issue",
                  failed: prior.issueOutcome?.failed ?? [],
                  partial: true,
                  ambiguous: false,
                }
              : {}),
          },
          { status: prior.status ?? 200 },
        );
      }
      return json(
        prior.phase === "pending"
          ? "mutation_outcome_unresolved"
          : "request_already_processed",
        409,
        prior.phase === "pending",
      );
    }
    // A crash after writing intent cannot be distinguished from a successful remote write.
    // Fence subsequent mutations until an operator reconciles it; never expire/replay it automatically.
    // 1 枚の付箋から Issue は 1 件だけ。別の requestId で押し直しても二重に作らず、前の Issue を返す。
    // ツールバーの下書きも同じ（「作成」の押し直しで 2 件目を作らない）。
    if (once) {
      const issued = await this.storage.get<IssueReceipt>("issued");
      if (issued)
        return Response.json(
          {
            ok: false,
            error: noteIssue ? "note_already_issued" : "draft_already_issued",
            issue: issued,
          },
          { status: 409 },
        );
    }
    if (await this.storage.get<string>("active"))
      return json("mutation_outcome_unresolved", 409, true);
    const count = (await this.storage.get<number>("count")) ?? 0;
    if (count >= 10000) return json("mutation_ledger_capacity", 503);
    const record: RecordEntry = {
      digest: hash,
      phase: "pending",
      startedAt: Date.now(),
    };
    await this.storage.transaction(async (tx) => {
      await tx.put(key, record);
      await tx.put("active", key);
      await tx.put("count", count + 1);
    });
    const response = await this.api(new Request(request, { body }));
    if (!response) throw new Error("missing mutation response");
    const outcome = (await response.clone().json()) as {
      ambiguous?: boolean;
      comment?: { id: number; url: string };
      issue?: IssueReceipt;
      error?: string;
      failed?: unknown;
    };
    // An upstream timeout can still complete after our readback. Keep the fence on uncertainty.
    if (outcome.ambiguous) return response;
    const issued =
      creates &&
      Number.isSafeInteger(outcome.issue?.number) &&
      typeof outcome.issue?.url === "string"
        ? // Issue の内容（タイトルなど）は残さない。番号と URL だけ。
          { number: outcome.issue!.number, url: outcome.issue!.url }
        : null;
    await this.storage.transaction(async (tx) => {
      await tx.put(key, {
        ...record,
        phase: "completed",
        status: response.status,
        // 編集の受領は残さない（受領の再確認は一覧の GET で行うため、投稿だけに限る）。
        ...(response.ok && outcome.comment && !commentEdit
          ? {
              commentReceipt: {
                id: outcome.comment.id,
                url: outcome.comment.url,
              },
            }
          : {}),
        ...(creates && issued ? { issueReceipt: issued } : {}),
        ...(creates && issued && !response.ok
          ? {
              issueOutcome: {
                error: String(outcome.error ?? "partial_issue").slice(0, 64),
                failed: Array.isArray(outcome.failed)
                  ? outcome.failed
                      .filter((x): x is string => typeof x === "string")
                      .slice(0, 8)
                  : [],
              },
            }
          : {}),
      });
      // 部分保存（Project への追加の失敗など）でも Issue はできているので、受領を残す。
      // 「この付箋の Issue」は付箋だけ。PBI からは何件でも作るので requestId ごとの受領だけ残す。
      if (once && issued) await tx.put("issued", issued);
      // 投稿したコメントを投稿者の記録に足す（編集の可否はこの記録だけで決める、#184）。
      if (
        response.ok &&
        !commentEdit &&
        path.endsWith("/comments") &&
        user !== ANONYMOUS &&
        Number.isSafeInteger(outcome.comment?.id)
      ) {
        const owned = await tx.get<number[]>(await ownedKey(user));
        await tx.put(
          await ownedKey(user),
          [
            ...(owned ?? []).filter((id) => id !== outcome.comment!.id),
            outcome.comment!.id,
          ].slice(-OWNED_COMMENTS_MAX),
        );
      }
      await tx.delete("active");
    });
    return response;
  }
}
