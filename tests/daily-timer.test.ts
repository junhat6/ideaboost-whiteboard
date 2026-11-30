import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DAILY_LIMIT_MS,
  clockText,
  parseTimer,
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
  const timer = { start, speaker: "", speakerStart: start };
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
  const timer = { start, speaker: "", speakerStart: start };
  assert.equal(withSpeaker(timer, "", start + min), timer);
  const alice = withSpeaker(timer, "alice", start + 3 * min);
  assert.deepEqual(alice, {
    start,
    speaker: "alice",
    speakerStart: start + 3 * min,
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
    },
  );
  assert.deepEqual(
    parseTimer({ start, speaker: "bob", speakerStart: start + min }, now),
    { start, speaker: "bob", speakerStart: start + min },
  );
});
