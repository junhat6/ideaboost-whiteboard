import test from "node:test";
import assert from "node:assert/strict";
import {
  columnLogins,
  sheetWeights,
  weightOps,
  formatWeights,
} from "../scripts/scrum-weights-laminar.mjs";

// シートの重みを Laminar へ入れる契約: 名前の列は対応の行で login に直し、Issue 番号か題で当て、当てられない行・
// 合計が 100 でない行は入れず、もう別の重みがある PBI は上書きしない。表に名前・題を出さない。データは作り物。
const logins = columnLogins("- 列：甲=alice-dev・乙=bob-dev・丙=carol-dev。\n");
const values = [
  ["見出しの説明"],
  [],
  [
    "順位",
    "スプリント",
    "PBI（誰が何をできるか）",
    "GitHub",
    "SP",
    "甲",
    "乙",
    "丙",
    "メモ",
  ],
  ["1", "#8（Sprint 14）", "題 A", "#10", "3", "60%", "40%", "0%", "メモ"],
  ["2", "#8（Sprint 14）", "題 B", "未起票", "2", "100%", "0%", "0%"],
  ["3", "#8（Sprint 14）", "題 C", "#12", "1", "50%", "40%", "0%"],
  ["4", "#8（Sprint 14）", "題 D", "#13", "1", "0%", "0%", "100%"],
  ["5", "#8（Sprint 14）", "題 E", "#14", "1", "33.33%", "33.33%", "33.34%"],
  ["6", "#9（Sprint 15）", "題 F", "#15", "2", "100%", "0%", "0%"],
  ["", "", "合計", "", "", "8"],
];

test("Sprint の行の割合を login に直し、Issue 番号か題で当て、合わない行は入れない", () => {
  assert.deepEqual(
    [...logins],
    [
      ["甲", "alice-dev"],
      ["乙", "bob-dev"],
      ["丙", "carol-dev"],
    ],
  );
  const rows = sheetWeights(values, logins, 14);
  assert.equal(rows.length, 5);
  assert.deepEqual(rows[0].weights, [
    { login: "alice-dev", share: 60 },
    { login: "bob-dev", share: 40 },
  ]);
  const lam = [
    { ref: "github:10", title: "x", weights: [] },
    { ref: "ideaboost:2", title: "題 B", weights: [] },
    { ref: "github:12", title: "y", weights: [] },
    {
      ref: "github:13",
      title: "z",
      weights: [{ login: "bob-dev", share: 100 }],
    },
    { ref: "github:14", title: "w", weights: [] },
    { ref: "s14-extra", title: "v", weights: [] },
  ];
  const { ops, counts } = weightOps(rows, lam);
  assert.deepEqual(
    ops.map((o: { ref: string }) => o.ref),
    ["github:10", "ideaboost:2", "github:14"],
  );
  assert.equal(counts.notHundred, 1); // 題 C は 90
  assert.equal(counts.kept, 1); // github:13 は別の重みがあるので上書きしない
  assert.equal(counts.noRow, 1);
  assert.equal(weightOps(rows, lam.slice(1)).counts.unmatched, 1);
  const table = formatWeights({ ...counts, sent: ops.length });
  assert.doesNotMatch(table, /甲|乙|丙|題/);
});
