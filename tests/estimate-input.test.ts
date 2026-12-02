import assert from "node:assert/strict";
import { test } from "node:test";
import {
  averageVelocity,
  velocityCut,
  parseEstimateInput,
  pointExamples,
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

// 契約（#167）: SP の見本は終わった Sprint の新しい順に SP ごと最大 2 件。開いている PBI 自身・
// 形の崩れた行は出さず、読めなかった Sprint があれば partial で知らせる（見本が揃っていると断定しない）。
test("point examples group by SP, newest sprint first, without the edited PBI", () => {
  const ex = (
    number: number,
    points: unknown,
    title: unknown = `PBI ${number}`,
  ) => ({
    number,
    title,
    points,
  });
  assert.deepEqual(
    pointExamples(
      [
        { title: "Sprint 9", examples: [ex(1, 3), ex(2, 3), ex(9, 1)] },
        { title: "Sprint 8", velocity: null },
        {
          title: "Sprint 7",
          examples: [ex(3, 3), ex(4, 0.1), ex(5, "8"), ex(6, 5, ""), ex(2, 5)],
        },
      ],
      9,
    ),
    {
      groups: [
        {
          points: 0.1,
          items: [{ number: 4, title: "PBI 4", sprint: "Sprint 7" }],
        },
        {
          points: 3,
          items: [
            { number: 1, title: "PBI 1", sprint: "Sprint 9" },
            { number: 2, title: "PBI 2", sprint: "Sprint 9" },
          ],
        },
      ],
      partial: true,
    },
  );
  assert.deepEqual(pointExamples([], 1), { groups: [], partial: false });
  assert.deepEqual(pointExamples(null, 1), { groups: [], partial: false });
});

// 契約: プランニングの平均ベロシティ（#209）は、終わった Sprint が 2 つ以上あるときだけ出し、
// 読めない Sprint があれば平均を断定せず、SP 未設定の件数を落とさない。
test("averageVelocity averages up to 3 ended sprints and never asserts unreadable ones", () => {
  const s = (velocity: number | null, unpointed = 0) => ({
    title: "S",
    velocity,
    unpointed,
  });
  assert.equal(averageVelocity([]), null);
  assert.equal(averageVelocity(undefined), null);
  // 1 つだけなら前回と同じ値なので平均と呼ばない。
  assert.equal(averageVelocity([s(12)]), null);
  assert.deepEqual(averageVelocity([s(12), s(8)]), {
    state: "ok",
    count: 2,
    average: 10,
    unpointed: 0,
  });
  // 3 で割り切れない値は小数 1 桁。4 件目以降（サーバーは最大 3 件）は使わない。
  assert.deepEqual(averageVelocity([s(12), s(13), s(15), s(100)]), {
    state: "ok",
    count: 3,
    average: 13.3,
    unpointed: 0,
  });
  // 読めない Sprint が 1 つでもあれば、残りだけで割らない。
  assert.deepEqual(averageVelocity([s(12), s(null), s(15)]), {
    state: "unavailable",
    count: 3,
  });
  assert.deepEqual(averageVelocity([s(12), { title: "S" }]), {
    state: "unavailable",
    count: 2,
  });
  // SP 未設定の完了 PBI は件数を合わせて返す（画面は差を出さず件数を添える）。
  assert.deepEqual(averageVelocity([s(12, 1), s(9), s(6, 2)]), {
    state: "ok",
    count: 3,
    average: 9,
    unpointed: 3,
  });
});

// 契約: プランニングの線引き（#216）は、上から足して目安に収まる最後の PBI までを、
// 数えない PBI も含めた並びの位置で返し、SP 未設定・確かめられない PBI より先を断定しない。
test("velocityCut counts from the top until the target and never asserts past unset points", () => {
  const lanes = (...ids: string[]) =>
    ids.map((id) => ({ id, skip: id.startsWith("x") }));
  const pts = (o: Record<string, number | null>) => new Map(Object.entries(o));
  // 3 + 5 + 2 = 10 ≤ 12、次の 8 で超える。ちょうど目安と同じ合計は収まる。
  assert.deepEqual(
    velocityCut(lanes("a", "b", "c", "d"), pts({ a: 3, b: 5, c: 2, d: 8 }), 12),
    { state: "ok", count: 3, total: 10, over: "d" },
  );
  assert.deepEqual(
    velocityCut(lanes("a", "b", "c"), pts({ a: 4, b: 6, c: 1 }), 10),
    { state: "ok", count: 2, total: 10, over: "c" },
  );
  // 数えない PBI（Close 済み・見送り）は足さず、間にあれば位置には含める。超える直前の数えない PBI は含めない。
  assert.deepEqual(
    velocityCut(
      lanes("a", "x1", "b", "x2", "c"),
      pts({ a: 3, b: 5, c: 8 }),
      12,
    ),
    { state: "ok", count: 3, total: 8, over: "c" },
  );
  // 最初の PBI だけで超える。
  assert.deepEqual(velocityCut(lanes("a", "b"), pts({ a: 13, b: 1 }), 12), {
    state: "ok",
    count: 0,
    total: 0,
    over: "a",
  });
  // 全部足しても届かない。
  assert.deepEqual(velocityCut(lanes("a", "x1"), pts({ a: 3 }), 12), {
    state: "short",
    count: 2,
    total: 3,
  });
  // 途中の未設定・確かめられない PBI から先は断定しない（0 として足さない）。
  assert.deepEqual(
    velocityCut(lanes("a", "b", "c"), pts({ a: 3, b: null, c: 1 }), 12),
    { state: "unset", count: 1, total: 3, at: "b" },
  );
  assert.deepEqual(velocityCut(lanes("a", "b"), pts({ b: 1 }), 12), {
    state: "unknown",
    count: 0,
    total: 0,
    at: "a",
  });
  // 目安が無い・0 以下なら線を引かない。
  assert.equal(velocityCut(lanes("a"), pts({ a: 1 }), 0), null);
  assert.equal(velocityCut(lanes("a"), pts({ a: 1 }), Number.NaN), null);
});
