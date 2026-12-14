/**
 * Laminar での書き方の型（Laminar の SCRUM の Wiki「Issue の書き方」）を、毎朝の同期で保つ。
 *
 * - PBI: 題は短い名前（上の Epic の言葉を繰り返さない）。本文の先頭にユーザーストーリー 1 文
 *   「〇〇として、△△したい。なぜなら、◇◇からだ。」（材料が足りなければ簡易版「〇〇は△△できる」）、
 *   その下に「## デモ手順」1〜3 行（「〇〇画面で△△すると□□となる」）。ほかの見出しは置かない。
 * - Task: 題は「〇〇を△△する」。本文は「## 完了条件」1〜2 行だけ。
 *
 * 型に直した題・本文は Laminar の style（POST /bot/scrum の style op、GET /bot/scrum/styles）に置き、
 * 同期は今のボードの題・本文の代わりにそれを送る（照らし合わせも型の方で比べる）。style の source は
 * 今のボードの題・本文の要約（sha256）で、ボードの側が変わったら書き直す。今のボードは読むだけ。
 *
 * 新しい項目・変わった項目は、mini の Claude Code（`claude -p`、定額のログイン）で書く。従量課金の
 * API キーを使わないよう ANTHROPIC_API_KEY は渡さない。書けなければ（claude が無い・失敗）同期は止めず、
 * 前の style があればそれ、無ければ今のボードのままで送り、件数を出す（次の朝にまた書く）。
 */
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { requestId } from "./laminar-school.mjs";

export const GENRES = ["ハッカソン", "アプリ", "発信", "その他"];

/** 今のボードの題・本文の要約。style がどの版から書かれたかを表す。 */
export function sourceOf(issue) {
  return createHash("sha256")
    .update(JSON.stringify([issue.type, issue.title, issue.body ?? ""]))
    .digest("hex")
    .slice(0, 32);
}

// 学校の文: 〇〇として、△△したい。なぜなら、◇◇。（Laminar の apps/web/src/school/issues/story.ts と同じ読み）
const FULL =
  /^([^\n。]{1,80}?として)[、,]?\s*([^\n]{1,200}?たい)([。、,]\s*)((?:なぜなら)?[^\n]{1,300})$/;

/** 本文の最初の段落がユーザーストーリーなら、その 1 文（「ユーザーストーリー」の見出しの下でもよい）。 */
export function storyIn(body) {
  const text = String(body ?? "")
    .replace(/^\s+/, "")
    .replace(/^#{1,6}\s*ユーザーストーリー\s*\n+/, "");
  const lead = text.split(/\n\s*\n/)[0].trim();
  return lead && !lead.includes("\n") && FULL.test(lead) ? lead : null;
}

const bullets = (lines) =>
  lines
    .map((l) =>
      String(l)
        .trim()
        .replace(/^[-*・]\s*/, ""),
    )
    .filter(Boolean)
    .map((l) => `- ${l}`)
    .join("\n");

/** 型の部品から本文を組む。 */
export function bodyOf(type, { story = "", demo = [], done = [] }) {
  if (type === "story") {
    const parts = [];
    if (story.trim()) parts.push(story.trim());
    if (demo.some((l) => String(l).trim()))
      parts.push(`## デモ手順\n\n${bullets(demo.slice(0, 3))}`);
    return parts.join("\n\n");
  }
  return done.some((l) => String(l).trim())
    ? `## 完了条件\n\n${bullets(done.slice(0, 2))}`
    : "";
}

/** Laminar の style を読む。読み口が無い（入れる前の Laminar）なら null。 */
export async function readStyles(api) {
  try {
    const r = await api.get("/bot/scrum/styles");
    return new Map((r.styles ?? []).map((s) => [s.ref, s]));
  } catch (e) {
    if (e.status === 404) return null;
    throw e;
  }
}

/**
 * 書き出しに style を当てる。今のボードの題・本文から書かれた style（source が同じ）はそのまま、
 * ボードの側が変わった style も、書き直すまでは前の型で出す（毎朝の題が揺れないように）。
 * ジャンルの無い PBI は style のジャンルを使う（今のボードにジャンルがあればそちらが勝つ）。
 * 返り値: 当てた doc と、書く（書き直す）項目。
 */
export function applyStyles(doc, styles) {
  const todo = [];
  let fresh = 0;
  let stale = 0;
  const issues = doc.issues.map((i) => {
    const s = styles.get(i.externalRef);
    const source = sourceOf(i);
    if (!s || s.source !== source) todo.push(i);
    if (!s) return i;
    if (s.source === source) fresh++;
    else stale++;
    const labels =
      i.type === "story" && !i.labels.some((l) => GENRES.includes(l)) && s.genre
        ? [...i.labels, s.genre]
        : i.labels;
    return { ...i, title: s.title, body: s.body, labels };
  });
  return { doc: { ...doc, issues }, todo, fresh, stale };
}

const SCHEMA = {
  type: "object",
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        properties: {
          ref: { type: "string" },
          title: { type: "string" },
          story: { type: "string" },
          demo: { type: "array", items: { type: "string" } },
          done: { type: "array", items: { type: "string" } },
          genre: { type: "string", enum: [...GENRES, ""] },
        },
        required: ["ref", "title"],
      },
    },
  },
  required: ["items"],
};

const RULES = `あなたは学校のスクラムの記録を、決まった書き方の型に直す。意味を変えず、作り話をしない。
型:
- PBI（type story）: title は短い名詞（10 文字前後）。上の段（ジャンルの Epic）の言葉を繰り返さない（例: ジャンル「発信」の下なら「X発信」でなく「X」）。「PBI-」などの番号、「：」の後ろの説明は付けない。
  story はユーザーストーリー 1 文「〇〇として、△△したい。なぜなら、◇◇からだ。」。本文の先頭にこの形の文があれば、一字も変えずにそのまま使う。
  無ければ本文・Task から書く。理由まで書ける材料が無ければ、簡易版「〇〇は△△できる。」にする。それも書けなければ空。
  demo は「〇〇画面で△△すると□□となる」形の 1〜3 行（材料が無ければ空の配列）。
  genre: 今のジャンルが空の PBI だけ、ハッカソン・アプリ・発信・その他から 1 つ選ぶ（分からなければ その他）。ジャンルがある PBI は空文字。
- Task（type task）: title は「〇〇を△△する」の形（開発者目線、短く）。上の PBI の言葉を繰り返さない。
  「決定：X（日付）」は「Xに決める」、「未決：X｜人｜期日」は「Xを決める」のように言い直す（人の呼び名は書かない）。
  done は完了条件 1〜2 行（本人以外が確かめられる形。「〇〇が△△になっている」）。期日があれば入れてよい。
- 実名・メールアドレスは書かない（本文にあっても写さない）。説明や前置きは書かない。
入力の items の ref ごとに 1 つ返す。`;

/** claude -p（定額のログイン）で、items を型に直す。失敗したら throw。 */
export function claudeWriter({
  command = "claude",
  model = "sonnet",
  timeoutMs = 600_000,
} = {}) {
  return (items) =>
    new Promise((resolve, reject) => {
      const env = { ...process.env };
      delete env.ANTHROPIC_API_KEY; // 従量課金の API に流さない（定額のログインだけを使う）
      const child = spawn(
        command,
        [
          "-p",
          "--model",
          model,
          "--output-format",
          "json",
          "--json-schema",
          JSON.stringify(SCHEMA),
          "--tools",
          "",
          "--no-session-persistence",
          "--strict-mcp-config",
          "--setting-sources",
          "",
        ],
        { env, stdio: ["pipe", "pipe", "pipe"] },
      );
      let out = "";
      const timer = setTimeout(() => child.kill("SIGTERM"), timeoutMs);
      child.stdout.on("data", (d) => (out += d));
      child.on("error", (e) => {
        clearTimeout(timer);
        reject(e);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        try {
          const j = JSON.parse(out);
          if (code !== 0 || j.is_error || !j.structured_output)
            throw new Error(`claude が終了コード ${code} で終わりました`);
          resolve(j.structured_output.items ?? []);
        } catch (e) {
          reject(e);
        }
      });
      child.stdin.end(
        `${RULES}\n\n入力（JSON）:\n${JSON.stringify({ items }, null, 1)}`,
      );
    });
}

/** 書く材料（題・本文・上の段・Task の題）。 */
export function materials(doc, todo) {
  const byRef = new Map(doc.issues.map((i) => [i.externalRef, i]));
  return todo.map((i) => {
    const parent = i.parentId ? byRef.get(i.parentId) : null;
    const genre = i.labels.find((l) => GENRES.includes(l)) ?? "";
    return {
      ref: i.externalRef,
      type: i.type,
      title: i.title,
      body: (i.body ?? "").slice(0, 4000),
      ...(i.type === "story"
        ? {
            genre,
            tasks: doc.issues
              .filter((t) => t.parentId === i.externalRef)
              .map((t) => t.title),
          }
        : { pbi: parent?.title ?? "" }),
    };
  });
}

/**
 * PBI の名前。今のボードの題が「名前：説明」なら、チームが付けたその名前を使い、上の段（ジャンル）の言葉を除く
 * （「X発信」→「X」、「ハッカソン協賛」→「協賛」）。名前に人の名前（〜さん）が入る・「：」が無いときは AI の名前。
 */
export function pbiName(title, genre, written) {
  const m = /^(.{1,24}?)(?:：|: )/.exec(title ?? "");
  const subject = m?.[1].trim();
  if (!subject || /さん/.test(subject)) return written;
  const short = genre ? subject.replace(genre, "").trim() : subject;
  return short || subject;
}

/** 書いた物を style op にする。PBI の本文にユーザーストーリーがあれば、それをそのまま使う。 */
export function styleOps(todo, written) {
  const got = new Map(written.map((w) => [w.ref, w]));
  const ops = [];
  for (const i of todo) {
    const w = got.get(i.externalRef);
    if (!w || !String(w.title ?? "").trim()) continue;
    const story = i.type === "story" ? (storyIn(i.body) ?? w.story ?? "") : "";
    const boardGenre = i.labels.find((l) => GENRES.includes(l)) ?? null;
    const genre =
      i.type === "story" && !boardGenre && GENRES.includes(w.genre)
        ? w.genre
        : null;
    const title = (
      i.type === "story"
        ? pbiName(i.title, boardGenre ?? genre, String(w.title).trim())
        : String(w.title).trim()
    ).slice(0, 200);
    ops.push({
      op: "style",
      ref: i.externalRef,
      source: sourceOf(i),
      title,
      body: bodyOf(i.type, {
        story,
        demo: w.demo ?? [],
        done: w.done ?? [],
      }),
      ...(genre ? { genre } : {}),
    });
  }
  return ops;
}

/**
 * 同期の 1 段: style を読み、足りない・古い物を書いて送り、当てた doc を返す。
 * dryRun なら書かずに件数だけ。Laminar に読み口が無ければ何もしない（doc はそのまま）。
 */
export async function styleDoc(
  doc,
  api,
  {
    dryRun = false,
    write = claudeWriter(),
    batch = 20,
    log = console.log,
  } = {},
) {
  let styles = await readStyles(api);
  if (!styles) {
    log("Laminar に style の読み口がありません（型に直さず送る）");
    return { doc, written: 0, failed: 0, fresh: 0, stale: 0, unstyled: 0 };
  }
  let applied = applyStyles(doc, styles);
  const base = applied.doc; // 上の段の題は型に直した方で渡す
  let written = 0;
  let failed = 0;
  if (!dryRun && applied.todo.length) {
    for (let k = 0; k < applied.todo.length; k += batch) {
      const chunk = applied.todo.slice(k, k + batch);
      try {
        const ops = styleOps(chunk, await write(materials(base, chunk)));
        if (ops.length)
          await api.post("/bot/scrum", {
            requestId: requestId("style", ops),
            ops,
          });
        written += ops.length;
        failed += chunk.length - ops.length;
      } catch (e) {
        failed += chunk.length;
        log(`型に直す AI が使えませんでした（${e.code ?? e.message}）`);
      }
    }
    styles = await readStyles(api);
    applied = applyStyles(doc, styles);
  }
  const unstyled = doc.issues.filter((i) => !styles.has(i.externalRef)).length;
  return {
    doc: applied.doc,
    written,
    failed,
    fresh: applied.fresh,
    stale: applied.stale,
    unstyled,
    todo: applied.todo.length,
  };
}

export function formatStyle(r) {
  return [
    "| 型 | 件数 |",
    "|---|---|",
    `| 型のまま（今のボードと同じ版） | ${r.fresh} |`,
    `| 前の型のまま（今のボードが変わった・書き直し待ち） | ${r.stale} |`,
    `| 型が無い（今のボードのまま） | ${r.unstyled} |`,
    `| 今回書いた | ${r.written} |`,
    `| 書けなかった | ${r.failed} |`,
  ].join("\n");
}
