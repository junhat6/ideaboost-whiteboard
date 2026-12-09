// 題の主題（ADR 033）。「主題：説明」の主題を強く出すための分け方。読み元に依らず題の文字列だけで決まる。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("../web/app.js", import.meta.url), "utf8");
const begin = source.indexOf("function titleParts(");
const end = source.indexOf("const OPEN_IN_DONE_TEXT =", begin);
const context = vm.createContext({
  esc: (s: unknown) =>
    String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`),
});
vm.runInContext(source.slice(begin, end), context);
const parts = (title: string) =>
  JSON.parse(JSON.stringify(context.titleParts(title) ?? null));

test("題を最初の「：」で主題と説明に分け、分けられない題はそのまま", () => {
  assert.deepEqual(
    parts(
      "スマホ操作：iPhone の実機で出た指摘が直り、主な操作をスマホだけでできる",
    ),
    {
      topic: "スマホ操作",
      rest: "iPhone の実機で出た指摘が直り、主な操作をスマホだけでできる",
    },
  );
  // 説明の中の「：」は説明に残す。半角は「: 」だけ（時刻 10:30 などは分けない）。
  assert.deepEqual(parts("外部レビュー：社外：続き"), {
    topic: "外部レビュー",
    rest: "社外：続き",
  });
  assert.deepEqual(parts("API: 認証を直す"), {
    topic: "API",
    rest: "認証を直す",
  });
  for (const title of [
    "ハッカソンの審査基準を決める",
    "10:30 に集合する",
    "主題だけ：",
    "：説明だけ",
    "あいうえおかきくけこさしすせそたちつてとなにぬねのは：長すぎる主題",
  ])
    assert.equal(parts(title), null, title);
});

test("主題は強く、説明は別の要素にし、題は必ずエスケープする", () => {
  const html = context.titleMarkup("X発信：<b>毎日</b>続く", "pbi-title-text");
  assert.match(html, /^<span class="pbi-title-text" data-topic="true">/);
  assert.match(html, /<span class="title-topic">X発信<\/span>/);
  assert.match(html, /<span class="title-rest">/);
  assert.doesNotMatch(html, /<b>/);
  assert.equal(
    context.titleMarkup("<i>そのまま</i>", "task-title-text"),
    '<span class="task-title-text">&#60;i&#62;そのまま&#60;/i&#62;</span>',
  );
});
