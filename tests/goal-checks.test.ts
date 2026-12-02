import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import {
  GOAL_HEADINGS,
  goalCheckItems,
  toggleGoalCheck,
} from "../web/goal-checks.js";

// 詳細で受け入れ条件のチェックを付け外しするとき（#195）、本文のどの 1 文字を書き換えるかを固定する。
// 押した項目以外・原文の書式を変えると、レビュー中の 1 クリックで本文を壊すため。
const HEADINGS = ["ユーザーに提供する体験", "受け入れ条件"];

test("同じ文言の項目が 2 つあっても、押した方の 1 行だけを書き換える", () => {
  const body = [
    "## 受け入れ条件",
    "- [ ] 画面が開く",
    "- [ ] 画面が開く",
    "",
  ].join("\n");
  const items = goalCheckItems(body, HEADINGS);
  assert.deepEqual(
    items.map((i) => [i.index, i.checked, i.text]),
    [
      [0, false, "画面が開く"],
      [1, false, "画面が開く"],
    ],
  );
  assert.equal(
    toggleGoalCheck(body, HEADINGS, 1, items[1]),
    ["## 受け入れ条件", "- [ ] 画面が開く", "- [x] 画面が開く", ""].join("\n"),
  );
});

test("コードブロック・HTML コメント・節の外の `- [ ]` は数えず、書き換えない", () => {
  const body = [
    "- [ ] 節の外",
    "## 受け入れ条件",
    "```md",
    "- [ ] コードの中",
    "```",
    "<!-- - [ ] コメントの中 -->",
    "- [x] 本物",
    "## 補足",
    "- [ ] 別の節",
  ].join("\n");
  const items = goalCheckItems(body, HEADINGS);
  assert.deepEqual(
    items.map((i) => i.text),
    ["本物"],
  );
  const next = toggleGoalCheck(body, HEADINGS, 0, items[0]);
  assert.equal(next, body.replace("- [x] 本物", "- [ ] 本物"));
});

test("改行コード・字下げ・箇条の記号・大文字の X を保ち、印の 1 文字だけ変える", () => {
  const body =
    "### 受け入れ条件\r\n  * [X] 一つ目\r\n+ [ ] 二つ目 <!-- 注 -->\r\n";
  const items = goalCheckItems(body, HEADINGS);
  assert.deepEqual(
    items.map((i) => [i.checked, i.line]),
    [
      [true, "  * [X] 一つ目"],
      [false, "+ [ ] 二つ目 "],
    ],
  );
  assert.equal(
    toggleGoalCheck(body, HEADINGS, 0, items[0]),
    "### 受け入れ条件\r\n  * [ ] 一つ目\r\n+ [ ] 二つ目 <!-- 注 -->\r\n",
  );
  assert.equal(
    toggleGoalCheck(body, HEADINGS, 1, items[1]),
    "### 受け入れ条件\r\n  * [X] 一つ目\r\n+ [x] 二つ目 <!-- 注 -->\r\n",
  );
});

test("行の前のコメントを飛ばしても、原文の正しい位置を書き換える", () => {
  const body = "## 受け入れ条件\n<!-- 複数行\nの注 -->- [ ] 後ろ\n";
  const items = goalCheckItems(body, HEADINGS);
  assert.equal(items.length, 1);
  assert.equal(
    toggleGoalCheck(body, HEADINGS, 0, items[0]),
    "## 受け入れ条件\n<!-- 複数行\nの注 -->- [x] 後ろ\n",
  );
});

test("画面で見ていた項目と本文が食い違えば書き換えない（先に変わった本文を上書きしない）", () => {
  const body = "## 受け入れ条件\n- [ ] A\n- [ ] B\n";
  const [, b] = goalCheckItems(body, HEADINGS);
  const changed = "## 受け入れ条件\n- [x] B\n";
  assert.equal(toggleGoalCheck(changed, HEADINGS, 1, b), null);
  assert.equal(
    toggleGoalCheck(body.replace("- [ ] B", "- [x] B"), HEADINGS, 1, b),
    null,
  );
  assert.equal(toggleGoalCheck(body, HEADINGS, 5, b), null);
});

test("文の無い項目は、節の途中でも末尾でもボードと同じく数えない", () => {
  const body =
    "# Demo goal\r\n- [ ] \r\n- [ ] 本物\r\n- [ ]\r\n### 受け入れ条件\n";
  assert.deepEqual(
    goalCheckItems(body, ["Demo goal", "受け入れ条件"]).map((i) => i.text),
    ["本物"],
  );
});

// ボードの済み数（app.js）とリモート MCP の受け入れ条件（#203）が同じ見出しで数える。
// app.js は classic script で import できず同じ一覧を持つので、食い違えば AI と画面で件数がずれる。
test("app.js の GOAL_HEADINGS は goal-checks.js の一覧と同じ", () => {
  const source = readFileSync(
    new URL("../web/app.js", import.meta.url),
    "utf8",
  );
  const block = source.match(/const GOAL_HEADINGS = \[([\s\S]*?)\];/);
  assert.ok(block);
  const names = [...block[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(names, GOAL_HEADINGS);
});
