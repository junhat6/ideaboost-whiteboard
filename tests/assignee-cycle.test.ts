import assert from "node:assert/strict";
import { test } from "node:test";
import { cycleAssignee } from "../web/assignee-cycle.js";

// 選択肢の並び。b は表示中の PBI に作業が無い候補者。
const order = ["a", "b", "c", "d"];
const present = ["d", "a", "c"];
const walk = (start: string, direction: 1 | -1, steps: number) => {
  const seen: string[] = [];
  let current = start;
  for (let i = 0; i < steps; i++) {
    current = cycleAssignee(order, present, current, direction)!.value;
    seen.push(current);
  }
  return seen;
};

test("A は選択肢の並びで作業のある人だけを送り、最後の次は全員に戻る", () => {
  assert.deepEqual(walk("", 1, 5), ["a", "c", "d", "", "a"]);
  assert.deepEqual(cycleAssignee(order, present, "c", 1), {
    value: "d",
    index: 3,
    total: 3,
  });
  assert.deepEqual(cycleAssignee(order, present, "d", 1), {
    value: "",
    index: 0,
    total: 3,
  });
});

test("Shift+A は逆順に送り、全員の前は最後の人", () => {
  assert.deepEqual(walk("", -1, 5), ["d", "c", "a", "", "d"]);
});

test("作業の無い人を選んでいるときは、並びで次・前の対象者へ進む", () => {
  assert.equal(cycleAssignee(order, present, "b", 1)!.value, "c");
  assert.equal(cycleAssignee(order, present, "b", -1)!.value, "a");
  // 並びの末尾より後ろに対象者が居なければ全員へ。
  assert.equal(cycleAssignee(["a", "z"], ["a"], "z", 1)!.value, "");
  assert.equal(cycleAssignee(["z", "a"], ["a"], "z", -1)!.value, "");
  // 選択肢に無い値（候補外）は端から始める。
  assert.equal(cycleAssignee(order, present, "ghost", 1)!.value, "a");
  assert.equal(cycleAssignee(order, present, "ghost", -1)!.value, "d");
});

test("作業のある人が居なければ送らない", () => {
  assert.equal(cycleAssignee(order, [], "", 1), null);
  assert.equal(cycleAssignee(order, ["x"], "a", 1), null);
});
