import test from "node:test";
import assert from "node:assert/strict";
import {
  applyStyles,
  bodyOf,
  formatStyle,
  materials,
  sourceOf,
  pbiName,
  storyIn,
  styleDoc,
  styleOps,
} from "../scripts/laminar-style.mjs";

// 書き方の型を毎朝の同期で保つ契約: style が今のボードの版と同じなら当て、ボードの側が変わったら書き直すまで
// 前の型で出し、新しい物だけを AI に書かせる。数字（Status・Sprint・親）は変えない。データは作り物。
type Issue = Record<string, unknown> & {
  externalRef: string;
  type: string;
  title: string;
  labels: string[];
};
const pbi = (ref: string, over: Partial<Issue> = {}): Issue => ({
  externalRef: ref,
  type: "story",
  title: `架空の PBI ${ref}：説明`,
  body: "",
  labels: [],
  parentId: null,
  sprintId: "sprint:1",
  ...over,
});
const task = (
  ref: string,
  parent: string,
  over: Partial<Issue> = {},
): Issue => ({
  externalRef: ref,
  type: "task",
  title: `未決：架空の${ref}｜呼び名｜1/10 まで`,
  body: "",
  labels: [],
  parentId: parent,
  sprintId: "sprint:1",
  ...over,
});
const doc = (issues: Issue[]) => ({ issues, sprints: [], extras: {} });

test("storyIn は本文の先頭のユーザーストーリーだけを拾う", () => {
  assert.equal(
    storyIn(
      "架空の利用者として、試したい。なぜなら、要るからだ。\n\n## Why\n\n架空",
    ),
    "架空の利用者として、試したい。なぜなら、要るからだ。",
  );
  assert.equal(storyIn("## 誰の・何の困りごと\n\n架空"), null);
  assert.equal(
    storyIn(
      "### ユーザーストーリー\n\n架空として、試したい。なぜなら、要るからだ。\n\n### Why",
    ),
    "架空として、試したい。なぜなら、要るからだ。",
  );
  assert.equal(storyIn(""), null);
});

test("bodyOf: PBI は文とデモ手順、Task は完了条件だけ", () => {
  assert.equal(
    bodyOf("story", {
      story: "架空として、試したい。なぜなら、要るからだ。",
      demo: ["架空の画面で押すと出る", "", "- 2 行目"],
    }),
    "架空として、試したい。なぜなら、要るからだ。\n\n## デモ手順\n\n- 架空の画面で押すと出る\n- 2 行目",
  );
  assert.equal(bodyOf("story", { story: "", demo: [] }), "");
  assert.equal(
    bodyOf("task", { done: ["架空が出ている", "b", "c"] }),
    "## 完了条件\n\n- 架空が出ている\n- b",
  );
  assert.equal(bodyOf("task", { done: [] }), "");
});

test("applyStyles: 同じ版は当て、変わった版も書き直すまで前の型、無い物は書く側へ", () => {
  const a = pbi("a");
  const b = pbi("b", { labels: ["アプリ"] });
  const c = pbi("c");
  const styles = new Map([
    [
      "a",
      {
        ref: "a",
        source: sourceOf(a),
        title: "架空A",
        body: "本文A",
        genre: "発信",
      },
    ],
    [
      "b",
      { ref: "b", source: "old", title: "架空B", body: "本文B", genre: "発信" },
    ],
  ]);
  const r = applyStyles(doc([a, b, c]), styles);
  const [ra, rb, rc] = r.doc.issues;
  assert.deepEqual(
    [ra.title, ra.body, ra.labels],
    ["架空A", "本文A", ["発信"]],
  );
  // 今のボードにジャンルがあればそちらが勝つ
  assert.deepEqual([rb.title, rb.labels], ["架空B", ["アプリ"]]);
  assert.equal(rc.title, c.title);
  assert.deepEqual(
    r.todo.map((i: Issue) => i.externalRef),
    ["b", "c"],
  );
  assert.equal(r.fresh, 1);
  assert.equal(r.stale, 1);
  // 数字に関わる値は触らない
  assert.equal(ra.sprintId, "sprint:1");
});

test("sourceOf は題・本文が変わると変わる", () => {
  assert.notEqual(sourceOf(pbi("a")), sourceOf(pbi("a", { body: "x" })));
  assert.equal(sourceOf(pbi("a")), sourceOf(pbi("a")));
});

test("styleOps: 本文のユーザーストーリーはそのまま使い、ジャンルは無い PBI にだけ付ける", () => {
  const a = pbi("a", {
    body: "架空の利用者として、試したい。なぜなら、要るからだ。\n\n## Why\n\n架空",
  });
  const b = pbi("b", { labels: ["アプリ"] });
  const t = task("t", "a");
  const ops = styleOps(
    [a, b, t],
    [
      {
        ref: "a",
        title: "架空",
        story: "AI が言い換えた文",
        demo: ["架空の画面で押すと出る"],
        genre: "発信",
      },
      { ref: "b", title: "別", story: "架空は試せる。", genre: "発信" },
      { ref: "t", title: "架空を決める", done: ["1/10 までに決まっている"] },
    ],
  );
  assert.deepEqual(ops[0], {
    op: "style",
    ref: "a",
    source: sourceOf(a),
    title: "架空の PBI a",
    body: "架空の利用者として、試したい。なぜなら、要るからだ。\n\n## デモ手順\n\n- 架空の画面で押すと出る",
    genre: "発信",
  });
  assert.equal(ops[1].genre, undefined);
  assert.equal(ops[1].body, "架空は試せる。");
  assert.equal(ops[2].body, "## 完了条件\n\n- 1/10 までに決まっている");
});

test("materials: PBI には Task の題、Task には上の PBI の題を渡す", () => {
  const d = doc([pbi("a"), task("t", "a")]);
  const m = materials(d, d.issues);
  assert.deepEqual(m[0].tasks, [d.issues[1].title]);
  assert.equal(m[1].pbi, d.issues[0].title);
});

function fakeApi(styles: Record<string, unknown>[] | null) {
  const posts: unknown[] = [];
  let current = styles;
  return {
    posts,
    get: async () => {
      if (!current) throw Object.assign(new Error("404"), { status: 404 });
      return { styles: current };
    },
    post: async (_p: string, body: { ops: Record<string, unknown>[] }) => {
      posts.push(body);
      current = [...(current ?? []), ...body.ops];
      return { ok: true };
    },
  };
}

test("styleDoc: 足りない物だけ書いて送り、当てた doc を返す", async () => {
  const a = pbi("a");
  const t = task("t", "a");
  const api = fakeApi([
    {
      ref: "a",
      source: sourceOf(a),
      title: "架空",
      body: "架空は試せる。",
      genre: null,
    },
  ]);
  const asked: unknown[] = [];
  const r = await styleDoc(doc([a, t]), api, {
    log: () => {},
    write: async (items: Record<string, unknown>[]) => {
      asked.push(...items);
      return [{ ref: "t", title: "架空を決める", done: ["決まっている"] }];
    },
  });
  assert.deepEqual(
    asked.map((x) => (x as Issue).externalRef ?? (x as { ref: string }).ref),
    ["t"],
  );
  assert.equal((asked[0] as { pbi: string }).pbi, "架空");
  assert.deepEqual(
    r.doc.issues.map((i: Issue) => i.title),
    ["架空", "架空を決める"],
  );
  assert.equal(r.written, 1);
  assert.equal(r.unstyled, 0);
  assert.match(formatStyle(r), /今回書いた \| 1/);
});

test("styleDoc: AI が使えなくても止めず、今のボードのまま返す。--dry-run では書かない", async () => {
  const a = pbi("a");
  const api = fakeApi([]);
  const r = await styleDoc(doc([a]), api, {
    log: () => {},
    write: async () => {
      throw Object.assign(new Error("spawn claude ENOENT"), { code: "ENOENT" });
    },
  });
  assert.equal(r.doc.issues[0].title, a.title);
  assert.equal(r.failed, 1);
  assert.equal(r.unstyled, 1);
  let called = false;
  await styleDoc(doc([a]), fakeApi([]), {
    dryRun: true,
    log: () => {},
    write: async () => {
      called = true;
      return [];
    },
  });
  assert.equal(called, false);
});

test("styleDoc: Laminar に読み口が無ければ何もしない", async () => {
  const a = pbi("a");
  const r = await styleDoc(doc([a]), fakeApi(null), { log: () => {} });
  assert.equal(r.doc.issues[0], a);
});

test("pbiName: ボードの「名前：説明」の名前から上の段の言葉を除く。人の名前・「：」無しは AI の名前", () => {
  assert.equal(pbiName("架空発信：説明", "発信", "AI"), "架空");
  assert.equal(pbiName("ハッカソン協賛：説明", "ハッカソン", "AI"), "協賛");
  assert.equal(pbiName("発信：説明", "発信", "AI"), "発信");
  assert.equal(pbiName("外部レビュー（架空さん）：説明", "その他", "AI"), "AI");
  assert.equal(pbiName("PBI-X-1 架空の説明", "アプリ", "AI"), "AI");
});
