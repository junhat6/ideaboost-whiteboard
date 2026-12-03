import test from "node:test";
import assert from "node:assert/strict";
import { MeetingsBudgetStore } from "../worker/meetings-budget.ts";

function memory() {
  const map = new Map<string, unknown>();
  return {
    map,
    get: async <T>(key: string) => map.get(key) as T | undefined,
    put: async <T>(key: string, value: T) => void map.set(key, structuredClone(value)),
  };
}

test("会議まとめの予算: 1 日の上限を超える予約はせず、日が変われば 0 から数える", async () => {
  const storage = memory();
  const budget = new MeetingsBudgetStore(storage, 1000);
  assert.deepEqual(await budget.reserve("2026-12-03", 600), { ok: true, used: 600 });
  // 超える予約は断り、数えない。
  assert.deepEqual(await budget.reserve("2026-12-03", 500), { ok: false, used: 600 });
  // 実際は少なかった → 精算で空きが戻る。
  await budget.settle("2026-12-03", 600, 100);
  assert.deepEqual(await budget.reserve("2026-12-03", 500), { ok: true, used: 600 });
  assert.deepEqual(await budget.reserve("2026-12-04", 900), { ok: true, used: 900 });
  // 前の日の精算は、新しい日に持ち込まない。
  await budget.settle("2026-12-03", 500, 0);
  assert.deepEqual(storage.map.get("usage"), { day: "2026-12-04", used: 900 });
});

test("会議まとめの予算: 形の崩れた値は予約も精算もしない", async () => {
  const budget = new MeetingsBudgetStore(memory(), 1000);
  for (const [day, n] of [
    ["2026/12/03", 1],
    ["2026-12-03", -1],
    ["2026-12-03", Number.NaN],
    ["2026-12-03", Number.POSITIVE_INFINITY],
  ] as const)
    assert.equal((await budget.reserve(day, n)).ok, false, `${day} ${n}`);
  await budget.reserve("2026-12-03", 10);
  await budget.settle("2026-12-03", 10, Number.NaN);
  assert.deepEqual(await budget.reserve("2026-12-03", 990), { ok: true, used: 1000 });
});
