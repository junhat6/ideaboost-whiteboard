import assert from "node:assert/strict";
import { test } from "node:test";
import {
  parseEstimateInput,
  STORY_POINT_SCALE,
} from "../web/estimate-input.js";

// 契約: ボード上の数値入力は、サーバーの validateMutation が受け取る範囲だけを送る（#64）。
test("Story points accepts only the server scale; blank clears", () => {
  for (const value of STORY_POINT_SCALE)
    assert.deepEqual(parseEstimateInput(String(value), "storyPoints"), {
      ok: true,
      value,
    });
  assert.deepEqual(parseEstimateInput("  ", "storyPoints"), {
    ok: true,
    value: null,
  });
  assert.deepEqual(parseEstimateInput("５", "storyPoints"), {
    ok: true,
    value: 5,
  });
  for (const raw of ["4", "0", "21", "-1", "abc", "1e1", "0x5", "3h", "1,5"])
    assert.equal(parseEstimateInput(raw, "storyPoints").ok, false, raw);
});

test("Estimate hours accepts finite 0..1000 without rounding", () => {
  const ok = (raw: string, value: number | null) =>
    assert.deepEqual(parseEstimateInput(raw, "estimateHours"), {
      ok: true,
      value,
    });
  ok("0", 0);
  ok("1.25", 1.25);
  ok(".5", 0.5);
  ok("3h", 3);
  ok("２．５ 時間", 2.5);
  ok("1000", 1000);
  ok("", null);
  for (const raw of ["-0.5", "1001", "abc", "1e2", "Infinity", "2-3"])
    assert.equal(parseEstimateInput(raw, "estimateHours").ok, false, raw);
  assert.match(
    (parseEstimateInput("-1", "estimateHours") as { message: string }).message,
    /負の数/,
  );
});

test("unknown fields are never writable", () => {
  assert.equal(parseEstimateInput("1", "title").ok, false);
});
