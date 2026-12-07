import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DAILY_LIMIT_MS,
  clockText,
  parseTimer,
  roundView,
  spokeMarks,
  timerView,
  withSpeaker,
} from "../web/daily-timer.js";

// デイリーの経過時間（#142）。共有画面に出す文言と、再読み込みで続きから計る条件を守る。
const start = Date.UTC(2026, 11, 1, 0, 0, 0);
const min = 60 * 1000;

test("経過は m:ss で、15 分を超えたら超過と超過分を読み上げ名に入れる", () => {
  assert.equal(clockText(0), "0:00");
  assert.equal(clockText(65_400), "1:05");
  assert.equal(clockText(-5), "0:00");
  const timer = { start, speaker: "", speakerStart: start, spoken: {} };
  const before = timerView(timer, start + DAILY_LIMIT_MS - 1000);
  assert.deepEqual(
    [before.total, before.over, before.lap],
    ["14:59", false, null],
  );
  assert.equal(before.label, "デイリーの経過 14:59（枠 15分）");
  const after = timerView(timer, start + 16 * min + 30_000);
  assert.equal(after.over, true);
  assert.equal(after.label, "デイリーの経過 16:30（15分を 1:30 超過）");
});

test("話している人が変わったら 0:00 から数え直し、同じ人なら状態を変えない", () => {
  const timer = { start, speaker: "", speakerStart: start, spoken: {} };
  assert.equal(withSpeaker(timer, "", start + min), timer);
  const alice = withSpeaker(timer, "alice", start + 3 * min);
  assert.deepEqual(alice, {
    start,
    speaker: "alice",
    speakerStart: start + 3 * min,
    spoken: {},
  });
  assert.equal(withSpeaker(alice, "alice", start + 4 * min), alice);
  const view = timerView(alice, start + 4 * min + 5000, "アリス");
  assert.equal(view.lap, "1:05");
  assert.equal(view.label, "デイリーの経過 4:05（枠 15分）、アリス 1:05");
  // 「全員」に戻したら話者の時間は出さない。
  assert.equal(
    timerView(withSpeaker(alice, "", start + 5 * min), start + 5 * min).lap,
    null,
  );
});

test("保存値が壊れている・未来・12 時間より前なら続きとして読まない", () => {
  const now = start + 5 * min;
  assert.equal(parseTimer(null, now), null);
  assert.equal(parseTimer("x", now), null);
  assert.equal(parseTimer({ start: "1", speaker: "" }, now), null);
  assert.equal(parseTimer({ start, speaker: 1 }, now), null);
  assert.equal(parseTimer({ start: now + 60_000, speaker: "" }, now), null);
  assert.equal(
    parseTimer({ start: now - 13 * 3600 * 1000, speaker: "" }, now),
    null,
  );
  assert.deepEqual(
    parseTimer({ start, speaker: "bob", speakerStart: 0 }, now),
    {
      start,
      speaker: "bob",
      speakerStart: start,
      spoken: {},
    },
  );
  assert.deepEqual(
    parseTimer({ start, speaker: "bob", speakerStart: start + min }, now),
    { start, speaker: "bob", speakerStart: start + min, spoken: {} },
  );
});

test("送られる前の人の時間を足し上げ、10 秒以上話した人だけ「話した」に数える（#145）", () => {
  const people = [
    { value: "alice", name: "アリス" },
    { value: "bob", name: "ボブ" },
    { value: "carol", name: "キャロル" },
  ];
  let timer = { start, speaker: "", speakerStart: start, spoken: {} };
  assert.equal(
    roundView(timer, people).text,
    "話した 0/3 · まだ アリス・ボブ・キャロル",
  );
  assert.equal(roundView(timer, []).text, "");
  timer = withSpeaker(timer, "alice", start);
  // 今話している人は「まだ」に入れない。
  assert.equal(
    roundView(timer, people).text,
    "話した 0/3 · まだ ボブ・キャロル",
  );
  timer = withSpeaker(timer, "bob", start + min);
  // ボブは 9 秒で通り過ぎただけなので、まだ話していない。
  timer = withSpeaker(timer, "carol", start + min + 9000);
  assert.deepEqual(timer.spoken, { alice: min, bob: 9000 });
  assert.equal(roundView(timer, people).text, "話した 1/3 · まだ ボブ");
  // 戻ってきたら合計で数える。
  timer = withSpeaker(timer, "bob", start + 2 * min);
  timer = withSpeaker(timer, "", start + 2 * min + 1000);
  const all = roundView(timer, people);
  assert.equal(all.text, "全員話しました 3/3");
  assert.deepEqual([all.done, all.total], [3, 3]);
});

test("話した記録は壊れた値・経過より長い値だけ捨て、再読み込みで続く", () => {
  const now = start + 5 * min;
  assert.deepEqual(
    parseTimer(
      {
        start,
        speaker: "",
        speakerStart: start,
        spoken: { alice: 60_000, bob: "x", carol: -1, dave: 6 * min, "": 1 },
      },
      now,
    )?.spoken,
    { alice: 60_000 },
  );
  assert.deepEqual(parseTimer({ start, speaker: "" }, now)?.spoken, {});
  assert.deepEqual(
    parseTimer({ start, speaker: "", spoken: [1] }, now)?.spoken,
    {},
  );
});

test("1 人の番が目安の 2 分を超えたら long にし、話し終えた人だけに「話した」の印を付ける（#337）", () => {
  let timer = withSpeaker(
    { start, speaker: "", speakerStart: start, spoken: {} },
    "alice",
    start,
  );
  assert.equal(timerView(timer, start + 2 * min - 1000).long, false);
  const long = timerView(timer, start + 2 * min, "アリス");
  assert.equal(long.long, true);
  assert.match(long.label, /アリス 2:00（目安の 2分を超えました）$/);
  // 全体の連絡（番の人なし）では目安を当てない。
  assert.equal(
    timerView(withSpeaker(timer, "", start + 3 * min), start + 9 * min).long,
    false,
  );
  timer = withSpeaker(timer, "bob", start + 102_000);
  timer = withSpeaker(timer, "carol", start + 102_000 + 9000);
  const marks = spokeMarks(timer, ["alice", "bob", "carol"]);
  // bob は 9 秒で通り過ぎただけ、carol は今話している。
  assert.deepEqual([...marks], [["alice", "✓ 話した 1:42"]]);
  // 押し間違いで alice の番へ戻っても、alice の話した印と時間は消さない（戻った後の分は離れたときに足す）。
  timer = withSpeaker(timer, "alice", start + 200_000);
  assert.deepEqual(
    [...spokeMarks(timer, ["alice", "bob", "carol"])],
    [
      ["alice", "✓ 話した 1:42"],
      ["carol", "✓ 話した 1:29"],
    ],
  );
  timer = withSpeaker(timer, "carol", start + 230_000);
  assert.equal(
    spokeMarks(timer, ["alice", "bob", "carol"]).get("alice"),
    "✓ 話した 2:12",
  );
});
