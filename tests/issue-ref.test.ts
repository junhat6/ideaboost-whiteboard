import assert from "node:assert/strict";
import { test } from "node:test";
import { issueRefCandidates, issueRefQuery } from "../web/issue-ref.js";

// コメント入力の # 補完（#210）。出す場面・出さない場面と、候補の絞り込みの順を守る。
const at = (text: string) => issueRefQuery(text, text.length);

test("# に続く語を caret の直前から取り、# の位置を返す", () => {
  assert.deepEqual(at("#12"), { start: 0, query: "12" });
  assert.deepEqual(at("同じ件は #12"), { start: 5, query: "12" });
  assert.deepEqual(at("同じ件は#共有"), { start: 4, query: "共有" });
  assert.deepEqual(at("(#4"), { start: 1, query: "4" });
  assert.deepEqual(at("一行目\n#7"), { start: 4, query: "7" });
  // caret が語の途中なら、caret までを問い合わせにする。
  assert.deepEqual(issueRefQuery("#123 後ろ", 3), { start: 0, query: "12" });
});

test("見出し・URL・実体参照・英数字の直後・# だけでは出さない", () => {
  assert.equal(at("# 見出し"), null);
  assert.equal(at("## 見出し"), null);
  assert.equal(at("##12"), null);
  assert.equal(at("#"), null);
  assert.equal(at("#12 "), null);
  assert.equal(at("https://example.com/page#top"), null);
  assert.equal(at("&#123"), null);
  assert.equal(at("abc#1"), null);
});

test("コードフェンスの中と行内コードの中では出さない。閉じた後は出す", () => {
  assert.equal(at("```\n#12"), null);
  assert.equal(at("~~~sh\necho\n#12"), null);
  assert.equal(at("````\n```\n#12"), null);
  assert.deepEqual(at("```\nx\n```\n#12"), { start: 10, query: "12" });
  assert.equal(at("`#12"), null);
  assert.equal(at("`a` `#12"), null);
  assert.deepEqual(at("`a` #12"), { start: 4, query: "12" });
});

const items = [
  { number: 120, title: "アイデアを共有する", kind: "PBI" },
  { number: 12, title: "画面を作る", kind: "Task" },
  { number: 1205, title: "共有の通知を送る", kind: "Task" },
  { number: 31, title: "Share ボタン", kind: "Task" },
  { number: 12, title: "重複", kind: "Task" },
  { title: "番号なし 共有", kind: "Task" },
] as { number: number; title: string; kind: string }[];

test("数字は番号の前方一致で、完全一致を先頭にして番号の小さい順に並べる", () => {
  assert.deepEqual(
    issueRefCandidates(items, "12").map((i) => i.number),
    [12, 120, 1205],
  );
  assert.deepEqual(
    issueRefCandidates(items, "120").map((i) => i.number),
    [120, 1205],
  );
  assert.deepEqual(
    issueRefCandidates(items, "12", 2).map((i) => i.number),
    [12, 120],
  );
});

test("文字は題名の部分一致（大文字小文字を区別しない）で、番号の無い項目は出さない", () => {
  assert.deepEqual(
    issueRefCandidates(items, "共有").map((i) => i.number),
    [120, 1205],
  );
  assert.deepEqual(
    issueRefCandidates(items, "share").map((i) => i.number),
    [31],
  );
  assert.deepEqual(issueRefCandidates(items, "無い"), []);
});
