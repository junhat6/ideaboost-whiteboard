export function validateComment(v) {
  if (
    !v ||
    typeof v !== "object" ||
    Array.isArray(v) ||
    Object.keys(v).some((k) => !["body", "requestId"].includes(k)) ||
    typeof v.body !== "string" ||
    !v.body.trim() ||
    new TextEncoder().encode(v.body).length > 60000 ||
    typeof v.requestId !== "string" ||
    !/^[A-Za-z0-9_-]{16,100}$/.test(v.requestId)
  )
    throw new Error("invalid_comment");
}
// コメントの編集（#184）。本文・requestId に加え、開いたときの updated_at を前提として送る。
export function validateCommentEdit(v) {
  if (
    !v ||
    typeof v !== "object" ||
    Array.isArray(v) ||
    Object.keys(v).some(
      (k) => !["body", "requestId", "updatedAt"].includes(k),
    ) ||
    typeof v.updatedAt !== "string" ||
    v.updatedAt.length > 40 ||
    !Number.isFinite(Date.parse(v.updatedAt))
  )
    throw new Error("invalid_comment");
  validateComment({ body: v.body, requestId: v.requestId });
}
// GitHub のリアクション 8 種（REST の reactions 集計のキー）。この順で表示する（#231）。
export const REACTION_KEYS = [
  "+1",
  "-1",
  "laugh",
  "hooray",
  "confused",
  "heart",
  "rocket",
  "eyes",
];

/** reactions 集計から 1 以上の数だけを残す。想定外の形・値は捨てる（数を作らない）。 */
export function normalizeReactions(v) {
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  const out = {};
  for (const key of REACTION_KEYS) {
    const n = v[key];
    if (Number.isSafeInteger(n) && n > 0) out[key] = n;
  }
  return out;
}

export function normalizeComment(v) {
  if (
    !Number.isSafeInteger(v?.id) ||
    v.id < 1 ||
    typeof v.body !== "string" ||
    (v.user !== null && typeof v.user?.login !== "string") ||
    !Number.isFinite(Date.parse(v.created_at))
  )
    throw new Error("invalid_comment_response");
  return {
    id: v.id,
    body: v.body,
    url: v.html_url,
    createdAt: v.created_at,
    updatedAt: v.updated_at,
    author: {
      login: v.user?.login || "削除されたユーザー",
      avatarUrl: v.user?.avatar_url || null,
      url: v.user?.html_url || null,
      type: v.user?.type || "User",
    },
    reactions: normalizeReactions(v.reactions),
  };
}
/** All writes run behind the durable Issue coordinator; never retry a POST here. */
export function createComments({ scope, read, write, visibility }) {
  return async (request, number, data) => {
    const url = new URL(request.url);
    if (request.method === "GET") {
      const page = url.searchParams.get("page") ?? "1";
      if (
        [...url.searchParams.keys()].some((k) => k !== "page") ||
        url.searchParams.getAll("page").length > 1 ||
        !/^[1-9]\d{0,2}$/.test(page)
      )
        return Response.json({ error: "invalid_query" }, { status: 400 });
      const timings = [];
      const timed = async (name, fn) => {
        const start = performance.now();
        try {
          return await fn();
        } finally {
          timings.push(`${name};dur=${(performance.now() - start).toFixed(1)}`);
        }
      };
      await timed("scope", () => scope(number));
      const values = await timed("comments", () => read(number, Number(page)));
      if (!Array.isArray(values) || values.length > 50)
        throw new Error("invalid_comment_response");
      const comments = values.map(normalizeComment);
      await timed("visibility", () => visibility());
      return Response.json(
        {
          comments,
          nextPage: values.length === 50 ? Number(page) + 1 : null,
          fetchedAt: new Date().toISOString(),
        },
        {
          headers: {
            "server-timing": timings.join(", "),
            "cache-control": "no-store",
          },
        },
      );
    }
    validateComment(data);
    await scope(number);
    await visibility();
    let created;
    try {
      created = normalizeComment(await write(number, data.body));
      await visibility();
    } catch (error) {
      // Successful POST followed by invalid response/visibility failure is also uncertain to this caller.
      const ambiguous = !!created || error.extra?.uncertain !== false;
      return Response.json(
        {
          ok: false,
          error:
            error.code === "scope_not_public"
              ? "scope_not_public"
              : "comment_post_failed",
          ambiguous,
        },
        { status: 502 },
      );
    }
    return Response.json({ ok: true, comment: created }, { status: 201 });
  };
}
/**
 * コメントの編集（#184）。書き込みは Issue の DO（投稿者の照合・永続 request 記録）を通った後だけ届く。
 * 対象の Issue に属するコメントだけを直し、開いたときの updated_at と違えば 409 で止めて最新を返す。
 * GitHub のコメント PATCH には条件付き更新が無いため、読み直しから PATCH までの間に GitHub 上で
 * 直された分は検出できない（ボードからの編集は DO で直列化されるので重ならない）。PATCH は再送しない。
 */
export function createCommentEdit({ scope, visibility, readOne, update }) {
  return async (number, id, data) => {
    validateCommentEdit(data);
    await scope(number);
    await visibility();
    let current;
    try {
      current = await readOne(id);
    } catch (error) {
      // 他リポジトリ・存在しないコメント id は GitHub が 404 を返す。
      if (error.extra?.upstreamStatus === 404)
        return Response.json(
          { ok: false, error: "comment_out_of_scope", ambiguous: false },
          { status: 400 },
        );
      throw error;
    }
    if (
      typeof current?.issue_url !== "string" ||
      !current.issue_url.endsWith(`/issues/${number}`)
    )
      return Response.json(
        { ok: false, error: "comment_out_of_scope", ambiguous: false },
        { status: 400 },
      );
    const latest = normalizeComment(current);
    if (latest.updatedAt !== data.updatedAt)
      return Response.json(
        {
          ok: false,
          error: "comment_conflict",
          ambiguous: false,
          comment: latest,
        },
        { status: 409 },
      );
    let updated;
    try {
      updated = normalizeComment(await update(id, data.body));
      if (updated.id !== id) throw new Error("invalid_comment_response");
      await visibility();
    } catch (error) {
      const ambiguous = !!updated || error.extra?.uncertain !== false;
      return Response.json(
        {
          ok: false,
          error:
            error.code === "scope_not_public"
              ? "scope_not_public"
              : "comment_edit_failed",
          ambiguous,
        },
        { status: 502 },
      );
    }
    return Response.json({ ok: true, comment: updated }, { status: 200 });
  };
}
