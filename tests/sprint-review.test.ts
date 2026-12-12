import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BOARD_IMAGE_CELL,
  SAVED_NOTES_LIMIT,
  boardImageSvg,
  coverImageSvg,
  pbiTableImageSvg,
  prSummary,
  goalImageSvg,
  NEXT_IMAGE_ROWS,
  nextCandidates,
  nextCutText,
  nextImageSvg,
  REMAINING_IMAGE_ROWS,
  remainingImageSvg,
  reflectionImageSvg,
  carriedChange,
  demoGoals,
  restoreNotes,
  reviewHtml,
  reviewMarkdown,
  reviewCut,
  reviewModel,
  savedNotesKey,
  storeNotes,
  velocityAverageLine,
  velocityBars,
  velocityImageSvg,
} from "../web/sprint-review.js";

// スプリントレビューで読み上げる数字（ベロシティ・残タスク）の数え方を固定する。
// バーンダウンと同じ完了・取消の定義を使い、取消を完了にも残りにも数えない。
const lane = (id: string, number: number, extra = {}) => ({
  id,
  number,
  type: "PBI",
  title: `PBI ${number}`,
  body: "## ユーザーに提供する体験\n- 一覧で見られる\n\n## 補足\n内部メモ",
  status: "作業中",
  state: "OPEN",
  ...extra,
});
const task = (id: string, lane: string, extra = {}) => ({
  id,
  number: Number(id.replace(/\D/g, "")),
  lane,
  type: "Task",
  title: `タスク ${id}`,
  status: "作業中",
  state: "OPEN",
  assignees: [{ login: "a", name: "担当A" }],
  ...extra,
});
const goal = (body: string) =>
  body.split("## ユーザーに提供する体験\n")[1]?.split("\n\n")[0] ?? "";

test("velocity sums SP of completed PBIs only and never counts unset SP as zero", () => {
  const points: Record<number, number | null> = {
    1: 3,
    2: 0.1,
    3: 2,
    4: null,
    5: 8,
  };
  const m = reviewModel({
    lanes: [
      lane("p1", 1, { status: "完了" }),
      lane("p2", 2, {
        state: "CLOSED",
        stateReason: "COMPLETED",
        status: null,
      }),
      lane("p3", 3),
      lane("p4", 4),
      lane("p5", 5, { status: "見送り" }),
    ],
    tasks: [],
    points: (l: any) => points[l.number],
    goal,
  });
  assert.equal(m.plannedSp, 5.1);
  assert.equal(m.completedSp, 3.1);
  assert.equal(m.donePbis, 2);
  assert.equal(m.unpointed, 1);
  assert.equal(m.unknownSp, 0);
  assert.equal(m.spKnown, true);
  assert.equal(m.pbis[4].done, false);
});

// 読めていない SP（undefined）は未設定（null）と分け、計画とベロシティを数字で断定しない（#68）。
test("unreadable SP is not counted as unset and keeps totals unasserted", () => {
  const points: Record<number, number | null> = { 1: 3, 2: null };
  const m = reviewModel({
    lanes: [lane("p1", 1, { status: "完了" }), lane("p2", 2), lane("p3", 3)],
    tasks: [],
    points: (l: any) => points[l.number],
    goal,
  });
  assert.equal(m.unpointed, 1);
  assert.equal(m.unknownSp, 1);
  assert.equal(m.spKnown, false);
  const md = reviewMarkdown(m);
  assert.match(
    md,
    /- 計画: 確認できません（SP を確認できない PBI 1件・SP 未設定 1件）/,
  );
  assert.match(md, /- 今回のベロシティ（完了した PBI の SP）: 確認できません/);
  assert.match(md, /\| #3 \| PBI 3 \| — \| — \|/);
  assert.match(md, /#### #3 PBI 3（SP 確認できません）/);
  assert.doesNotMatch(reviewHtml(m), /計画: 3 SP/);
});

test("remaining tasks exclude completed and cancelled work under the listed PBIs", () => {
  const m = reviewModel({
    lanes: [lane("p1", 1)],
    tasks: [
      task("t11", "p1"),
      task("t12", "p1", { status: "完了" }),
      task("t13", "p1", { state: "CLOSED", stateReason: "COMPLETED" }),
      task("t14", "p1", { status: "見送り" }),
      task("t15", "p1", { state: "CLOSED", stateReason: "NOT_PLANNED" }),
      task("t16", "p1", { status: "レビュー中", estimateHours: 2 }),
      task("t17", "other"),
    ],
    points: () => undefined,
    goal,
  });
  assert.equal(m.pbis[0].taskTotal, 4);
  assert.equal(m.pbis[0].taskDone, 2);
  assert.deepEqual(
    m.pbis[0].remaining.map((t) => t.id),
    ["t11", "t16"],
  );
  assert.equal(m.remainingTasks, 2);
});

test("markdown carries PBI numbers, SP, demo goals and the reasons people wrote", () => {
  const m = reviewModel({
    lanes: [lane("p1", 12, { title: "検索 | 一覧" })],
    tasks: [task("t30", "p1", { estimateHours: 1 })],
    points: () => 5,
    goal,
    sprint: "Sprint 12",
    period: "11/24–12/2",
  });
  const md = reviewMarkdown(m, {
    previous: "8",
    reasons: new Map([["t30", "レビュー待ち"]]),
  });
  assert.match(md, /^## Sprint 12 レビュー（11\/24–12\/2）/);
  assert.match(md, /前回のベロシティ: 8 SP/);
  assert.match(md, /\| #12 \| 検索 \\\| 一覧 \| — \| 5 \| 作業中 \| 0\/1 \|/);
  assert.match(md, /#### #12 検索 \| 一覧（5 SP）\n\n- 一覧で見られる/);
  assert.doesNotMatch(md, /内部メモ/);
  assert.match(
    md,
    /- #30 タスク t30（作業中・担当 担当A・1h）— 理由: レビュー待ち/,
  );
});

// 反省はスライドの最後の 1 枚。人が書いた 2 欄を Markdown と HTML の末尾に入れ、空なら（記入）と出す。
test("reflection lands at the end of both copies and reads （記入） when empty", () => {
  const m = reviewModel({
    lanes: [lane("p1", 12)],
    tasks: [task("t30", "p1")],
    points: () => 5,
    goal,
    sprint: "Sprint 12",
  });
  const reflection = { good: "毎日デモできた\n<b>早めの共有</b>", change: "" };
  const md = reviewMarkdown(m, { reflection });
  assert.match(
    md,
    /### 反省\n\n#### 良かったこと\n\n毎日デモできた\n<b>早めの共有<\/b>\n\n#### 次に変えること\n\n（記入）\n$/,
  );
  const html = reviewHtml(m, { reflection });
  assert.match(
    html,
    /<h3>反省<\/h3><h4>良かったこと<\/h4><p>毎日デモできた<br>&lt;b&gt;早めの共有&lt;\/b&gt;<\/p><h4>次に変えること<\/h4><p>（記入）<\/p>$/,
  );
  const empty = reviewMarkdown(m);
  assert.match(
    empty,
    /#### 良かったこと\n\n（記入）\n\n#### 次に変えること\n\n（記入）\n$/,
  );
  assert.match(reviewHtml(m), /<h4>良かったこと<\/h4><p>（記入）<\/p>/);
});

// 残りの見積時間はボードの PBI 行・担当者候補の値を写すだけ。見積が使えないときは列も節も出さず
// （0h と断定しない）、確認できない人は値で並べずに「確認できません」と書く。
test("remaining hours per PBI and per person appear only when estimates are available", () => {
  const base = {
    lanes: [lane("p1", 1), lane("p2", 2)],
    tasks: [task("t1", "p1")],
    points: () => 3,
    goal,
  };
  const without = reviewModel(base);
  assert.equal(without.hoursAvailable, false);
  const plain = reviewMarkdown(without);
  assert.match(plain, /\| # \| PBI \| 担当 \| SP \| 状態 \| タスク完了 \|\n/);
  assert.doesNotMatch(plain, /担当者別|残り h/);
  assert.doesNotMatch(reviewHtml(without), /担当者別|残り h/);

  const m = reviewModel({
    ...base,
    hours: {
      lane: (l: any) =>
        l.id === "p1" ? { total: 10.5, remaining: 4, unestimated: 1 } : null,
      people: [
        { login: "c", name: "担当C", value: null },
        {
          login: "a",
          name: "担当A",
          value: { remaining: 2, unestimated: 0, done: 3, tasks: 5 },
        },
        // 完了件数を渡さない呼び出し元では 0/0 と断定せず、件数を出さない。
        {
          login: "b",
          name: "担当B",
          value: { remaining: 6.25, unestimated: 2 },
        },
      ],
    },
  });
  assert.deepEqual(
    m.people.map((p) => p.login),
    ["b", "a", "c"],
  );
  const md = reviewMarkdown(m);
  assert.match(
    md,
    /\| # \| PBI \| 担当 \| SP \| 状態 \| タスク完了 \| 残り h \|/,
  );
  assert.match(
    md,
    /\| #1 \| PBI 1 \| — \| 3 \| 作業中 \| 0\/1 \| 4 \/ 10\.5h（未見積 1件） \|/,
  );
  assert.match(md, /\| #2 \| PBI 2 \| — \| 3 \| 作業中 \| 0\/0 \| — \|/);
  assert.match(
    md,
    /### 担当者別の残り（見積）\n\n- 担当B: 残り 6\.25h（未見積 2件）\n- 担当A: 残り 2h・完了 3\/5件\n- 担当C: 確認できません\n\n（複数担当の作業は各人に全量を数える）\n\n### 反省\n/,
  );
  const html = reviewHtml(m);
  assert.match(html, /<th>残り h<\/th>/);
  assert.match(html, /<td>担当B<\/td><td>残り 6\.25h（未見積 2件）<\/td>/);
  assert.match(html, /<td>担当A<\/td><td>残り 2h・完了 3\/5件<\/td>/);
});

// 人が書く欄の端末内保存: 表示範囲 × Sprint ごとに分け、空にしたら消え、直近だけ残す。
const notes = (extra: any = {}) => ({
  previous: { value: "", edited: false },
  reasons: new Map<string, string>(),
  reflection: { good: "", change: "" },
  ...extra,
});

test("saved review notes are separated by display scope and sprint", () => {
  const a = savedNotesKey("scope-a", "Sprint 9");
  const b = savedNotesKey("scope-b", "Sprint 9");
  const c = savedNotesKey("scope-a", "Sprint 10");
  assert.equal(new Set([a, b, c]).size, 3);
  // Sprint が分からないときは保存しない（来週の Sprint に今週の反省が出ないように）。
  assert.equal(savedNotesKey("scope-a", ""), "");
  assert.deepEqual(
    storeNotes(null, "", notes({ reflection: { good: "x", change: "" } }), 1),
    { entries: [] },
  );
  const saved = storeNotes(
    null,
    a,
    notes({
      previous: { value: "12", edited: true },
      reasons: new Map([["t1", "レビュー待ち"]]),
      reflection: { good: "毎日デモ", change: "" },
    }),
    1,
  );
  const back = restoreNotes(JSON.parse(JSON.stringify(saved)), a);
  assert.deepEqual(back.previous, { value: "12", auto: false, edited: true });
  assert.deepEqual([...back.reasons], [["t1", "レビュー待ち"]]);
  assert.deepEqual(back.reflection, { good: "毎日デモ", change: "" });
  for (const other of [b, c]) {
    const empty = restoreNotes(saved, other);
    assert.equal(empty.previous.value, "");
    assert.equal(empty.reasons.size, 0);
    assert.deepEqual(empty.reflection, { good: "", change: "" });
  }
});

test("saved review notes keep only manual previous velocity, drop emptied fields and old sprints", () => {
  const key = (n: number) => savedNotesKey("scope", `Sprint ${n}`);
  // 自動で入った前回のベロシティは残さない（次に開いたとき読み直す）。
  const auto = storeNotes(
    null,
    key(1),
    notes({ previous: { value: "8", edited: false } }),
    1,
  );
  assert.deepEqual(auto, { entries: [] });
  let saved = storeNotes(
    null,
    key(1),
    notes({ reflection: { good: "a", change: "" } }),
    1,
  );
  saved = storeNotes(saved, key(1), notes(), 2);
  assert.deepEqual(saved, { entries: [] });
  for (let n = 1; n <= SAVED_NOTES_LIMIT + 2; n++)
    saved = storeNotes(
      saved,
      key(n),
      notes({ reasons: new Map([["t", `理由 ${n}`]]) }),
      n,
    );
  assert.equal(saved.entries.length, SAVED_NOTES_LIMIT);
  assert.equal(restoreNotes(saved, key(1)).reasons.size, 0);
  assert.equal(restoreNotes(saved, key(2)).reasons.size, 0);
  assert.equal(
    restoreNotes(saved, key(SAVED_NOTES_LIMIT + 2)).reasons.get("t"),
    `理由 ${SAVED_NOTES_LIMIT + 2}`,
  );
  // 壊れた保存は空として扱う。
  for (const broken of [null, "x", { entries: "x" }, { entries: [null, 1] }])
    assert.equal(restoreNotes(broken, key(1)).reasons.size, 0);
});

// PBI 一覧の担当は PBI 自身の担当者を写すだけ。子 Task から推測せず、読めていない PBI を未割り当てと断定しない（#74）。
test("PBI table carries the PBI's own assignees and never infers them from tasks", () => {
  const m = reviewModel({
    lanes: [
      lane("p1", 1, {
        assignees: [
          { login: "a", name: "担当A" },
          { login: "b|c", name: "" },
        ],
      }),
      lane("p2", 2, { assignees: [] }),
      lane("p3", 3),
    ],
    tasks: [task("t30", "p2"), task("t31", "p3")],
    points: () => 1,
    goal,
  });
  assert.deepEqual(
    m.pbis.map((p) => p.people),
    [["担当A", "b|c"], [], null],
  );
  const md = reviewMarkdown(m);
  assert.match(md, /\| # \| PBI \| 担当 \| SP \| 状態 \| タスク完了 \|/);
  assert.match(md, /\| #1 \| PBI 1 \| 担当A・b\\\|c \| 1 \|/);
  assert.match(md, /\| #2 \| PBI 2 \| 未割り当て \| 1 \|/);
  assert.match(md, /\| #3 \| PBI 3 \| — \| 1 \|/);
  const html = reviewHtml(m);
  assert.match(html, /<th>担当<\/th>/);
  assert.match(html, /<td>PBI 1<\/td><td>担当A・b\|c<\/td><td>1<\/td>/);
  assert.match(html, /<td>PBI 2<\/td><td>未割り当て<\/td>/);
});

// 途中で増えた作業（#82）: 現在 Sprint の開始以降（ちょうどを含む）に起票した PBI・タスクだけを数え、
// 見送り・取消と表示外の PBI の作業は数えない。読めない起票日時は件数を断定しない。開始が分からなければ出さない。
test("scope added during the sprint counts issues created at or after the sprint start", () => {
  const since = "2026-10-27T15:00:00.000Z";
  const input = (
    tasks: any[],
    lanes = [lane("p1", 1, { createdAt: "2026-10-20T00:00:00Z" })],
  ) => ({
    lanes,
    tasks,
    points: () => null,
    goal,
    since,
  });
  const m = reviewModel(
    input(
      [
        task("t11", "p1", { createdAt: "2026-10-27T14:59:59Z" }),
        task("t12", "p1", { createdAt: since }),
        task("t13", "p1", {
          createdAt: "2026-10-30T02:00:00Z",
          status: "完了",
        }),
        task("t14", "p1", {
          createdAt: "2026-10-30T02:00:00Z",
          status: "見送り",
        }),
        task("t15", "p9", { createdAt: "2026-10-30T02:00:00Z" }),
      ],
      [
        lane("p1", 1, { createdAt: "2026-10-20T00:00:00Z" }),
        lane("p2", 2, { createdAt: "2026-10-28T00:00:00Z" }),
      ],
    ),
  );
  assert.deepEqual(
    m.added?.items.map((i) => [i.kind, i.number]),
    [
      ["PBI", 2],
      ["タスク", 12],
      ["タスク", 13],
    ],
  );
  assert.equal(m.added?.unknown, 0);
  const md = reviewMarkdown(m);
  assert.match(
    md,
    /- 途中で増えた作業（Sprint 開始以降に起票）: 3件（PBI 1件・タスク 2件）: #2 #12 #13\n/,
  );
  assert.match(
    reviewHtml(m),
    /<li>途中で増えた作業（Sprint 開始以降に起票）: 3件（PBI 1件・タスク 2件）: #2 #12 #13<\/li>/,
  );

  // 起票日時を読めない作業があれば「以上」と件数を添え、1 件も読めなければ件数を出さない。
  const partial = reviewModel(
    input([
      task("t21", "p1", { createdAt: "2026-10-30T00:00:00Z" }),
      task("t22", "p1"),
    ]),
  );
  assert.match(
    reviewMarkdown(partial),
    /: 1件以上（PBI 0件・タスク 1件・起票日時を確認できない 1件）: #21\n/,
  );
  const none = reviewModel(input([task("t31", "p1")], [lane("p1", 1)]));
  assert.match(
    reviewMarkdown(none),
    /: 確認できません（起票日時を確認できない 2件）\n/,
  );
  const zero = reviewModel(
    input([task("t41", "p1", { createdAt: "2026-10-01T00:00:00Z" })]),
  );
  assert.match(reviewMarkdown(zero), /起票）: 0件\n/);

  // 開始が分からない（過去の Sprint・現在 Sprint なし）ときは節ごと出さない。
  const unknownStart = reviewModel({ ...input([]), since: undefined });
  assert.equal(unknownStart.added, null);
  assert.doesNotMatch(reviewMarkdown(unknownStart), /途中で増えた作業/);
  assert.doesNotMatch(reviewHtml(unknownStart), /途中で増えた作業/);
});

// 途中で Sprint に入れた作業（#85）: 記録（entered）があればタスクは記録で数え、開始前に起票した作業も拾う。
// 記録で確かめたタスクは起票日時を読めなくても「確認できない」にしない。PBI は従来どおり起票日時。
test("scope added during the sprint counts tasks missing from the first-day record", () => {
  const since = "2026-10-27T15:00:00.000Z";
  const base = {
    lanes: [
      lane("p1", 1, { createdAt: "2026-10-20T00:00:00Z" }),
      lane("p2", 2, { createdAt: "2026-10-28T00:00:00Z" }),
    ],
    tasks: [
      // 開始前に起票し、途中で Sprint に入れた。
      task("t11", "p1", { createdAt: "2026-10-01T00:00:00Z" }),
      // 初日のプランニングで起票した（初日の記録にある）。
      task("t12", "p1", { createdAt: "2026-10-28T01:00:00Z" }),
      // 起票日時を読めないが記録にある。
      task("t13", "p1"),
      // 記録に無いが見送り。
      task("t14", "p1", { status: "見送り" }),
    ],
    points: () => null,
    goal,
    since,
  };
  const m = reviewModel({
    ...base,
    entered: {
      ids: ["t11", "t14"],
      planDay: "2026-10-28",
      baselineDay: "2026-10-28",
    },
  });
  assert.deepEqual(
    m.added?.items.map((i) => [i.kind, i.number]),
    [
      ["PBI", 2],
      ["タスク", 11],
    ],
  );
  assert.equal(m.added?.unknown, 0);
  assert.match(
    reviewMarkdown(m),
    /- 途中で増えた作業（PBI は Sprint 開始以降に起票・タスクは初日 10\/28 の記録に無かったもの）: 2件（PBI 1件・タスク 1件）: #2 #11\n/,
  );
  assert.match(
    reviewHtml(m),
    /<li>途中で増えた作業（PBI は Sprint 開始以降に起票・タスクは初日 10\/28 の記録に無かったもの）: 2件/,
  );
  // 初日の記録が無く後の日と比べたときは、その日付を書く。
  const late = reviewModel({
    ...base,
    entered: { ids: [], planDay: "2026-10-28", baselineDay: "2026-10-30" },
  });
  assert.match(
    reviewMarkdown(late),
    /タスクは 10\/30 の記録に無かったもの）: 1件/,
  );
  // 記録が無ければ従来どおり起票日時で数える（t12 は開始後起票、t13 は確認できない）。
  const fallback = reviewModel(base);
  assert.equal(fallback.added?.basis, null);
  assert.deepEqual(
    fallback.added?.items.map((i) => i.number),
    [2, 12],
  );
  assert.equal(fallback.added?.unknown, 1);
});

// 途中で入れた PBI（#176）: 初日の記録で Sprint に作業が無かった PBI の候補のうち、そのとき既にあった作業が
// 今 Sprint にある PBI だけを数える。作業の無い PBI・作業をすべて後から起票した PBI は数えない。
test("PBIs pulled into the sprint count only when a task existed at the first-day record", () => {
  const since = "2026-10-27T15:00:00.000Z";
  const base = {
    lanes: [
      lane("p1", 1, { createdAt: "2026-10-01T00:00:00Z" }), // 前からあり、途中で入れた
      lane("p2", 2, { createdAt: "2026-10-01T00:00:00Z" }), // 計画済みで、作業を後から起票した
      lane("p3", 3, { createdAt: "2026-10-01T00:00:00Z" }), // 作業が無い
      lane("p4", 4), // 起票日時を読めないが、記録で途中で入れたと分かる
      lane("p5", 5, { createdAt: "2026-10-01T00:00:00Z" }), // 作業の起票日時を読めない
    ],
    tasks: [
      task("t11", "p1", { createdAt: "2026-10-02T00:00:00Z" }),
      task("t21", "p2", { createdAt: "2026-10-29T00:00:00Z" }),
      task("t41", "p4", { createdAt: "2026-10-03T00:00:00Z" }),
      task("t51", "p5"),
    ],
    points: () => null,
    goal,
    since,
  };
  const entered = {
    ids: ["t11", "t21", "t41", "t51"],
    planDay: "2026-10-28",
    baselineDay: "2026-10-28",
    baselineAt: "2026-10-28T14:00:00.000Z",
  };
  const m = reviewModel({
    ...base,
    entered: {
      ...entered,
      pbis: [
        { id: "p1", tasks: ["t11"] },
        { id: "p2", tasks: ["t21"] },
        { id: "p4", tasks: ["t41"] },
        { id: "p5", tasks: ["t51"] },
      ],
    },
  });
  assert.deepEqual(
    m.added?.items.filter((i) => i.kind === "PBI").map((i) => i.number),
    [1, 4],
  );
  assert.equal(m.added?.carried, 2);
  assert.equal(m.added?.unknown, 0);
  const md = reviewMarkdown(m);
  assert.match(
    md,
    /- 途中で増えた作業（PBI は Sprint 開始以降に起票か途中で入れたもの・タスクは初日 10\/28 の記録に無かったもの）: 6件（PBI 2件・タスク 4件・うち開始前に起票した PBI 2件）: #1 #4 #11 #21 #41 #51\n/,
  );
  assert.match(reviewHtml(m), /うち開始前に起票した PBI 2件/);
  // 候補が無い（古い観測で紐付けが無い）ときは従来の文言で、PBI は起票日時だけで数える。
  const old = reviewModel({ ...base, entered: { ...entered, pbis: null } });
  assert.deepEqual(
    old.added?.items.filter((i) => i.kind === "PBI").map((i) => i.number),
    [],
  );
  assert.equal(old.added?.unknown, 1);
  assert.match(
    reviewMarkdown(old),
    /- 途中で増えた作業（PBI は Sprint 開始以降に起票・タスクは初日 10\/28 の記録に無かったもの）: 4件以上（PBI 0件・タスク 4件・起票日時を確認できない 1件）/,
  );
});

// 途中で抜けた作業（#91）: 記録があるときだけ、別の Sprint へ・見送り/取消・Sprint 外の順に件数と #番号を出す。
test("scope removed during the sprint lists tasks that left after the first-day record", () => {
  const base = {
    lanes: [lane("p1", 1)],
    tasks: [task("t11", "p1")],
    points: () => null,
    goal,
    since: "2026-10-27T15:00:00.000Z",
  };
  const m = reviewModel({
    ...base,
    left: {
      planDay: "2026-10-28",
      baselineDay: "2026-10-28",
      items: [
        { kind: "out", number: null },
        { kind: "cancelled", number: 12 },
        { kind: "moved", number: 13, to: "Sprint 11" },
        { kind: "bogus", number: 14 } as any,
      ],
    },
  });
  assert.deepEqual(
    m.left?.items.map((i) => [i.kind, i.number]),
    [
      ["moved", 13],
      ["cancelled", 12],
      ["out", null],
    ],
  );
  // 番号から GitHub の Issue の URL を作らない（記録が正本の間、元の Issue は not planned で閉じてある）。
  assert.ok(m.left?.items.every((i) => i.url === ""));
  assert.match(
    reviewMarkdown(m),
    /- 途中で抜けた作業（初日 10\/28 の記録で Sprint にあったタスク）: 3件（別の Sprint へ 1件・見送り・取消 1件・Sprint 外 1件）: #13→Sprint 11 #12\n/,
  );
  assert.match(
    reviewHtml(m),
    /<li>途中で抜けた作業（初日 10\/28 の記録で Sprint にあったタスク）: 3件/,
  );
  // 0 件は記録で確かめたときだけ「0件」と出す。
  const none = reviewModel({
    ...base,
    left: { planDay: "2026-10-28", baselineDay: "2026-10-30", items: [] },
  });
  assert.match(
    reviewMarkdown(none),
    /- 途中で抜けた作業（10\/30 の記録で Sprint にあったタスク）: 0件\n/,
  );
  // 記録が無い・過去の Sprint（since なし）では出さない（0件と断定しない）。
  assert.equal(reviewModel(base).left, null);
  assert.equal(
    reviewModel({ ...base, since: undefined, left: none.left as any }).left,
    null,
  );
  assert.doesNotMatch(reviewMarkdown(reviewModel(base)), /途中で抜けた作業/);
});

// #174: 初日より後に入れて抜いた作業は内訳と「（後）」で分かるようにし、両方のコピーに出す。
test("tasks added after the first day and then removed are marked in the left summary", () => {
  const m = reviewModel({
    lanes: [lane("p1", 1)],
    tasks: [task("t11", "p1")],
    points: () => null,
    goal,
    since: "2026-10-27T15:00:00.000Z",
    left: {
      planDay: "2026-10-28",
      baselineDay: "2026-10-28",
      items: [
        { kind: "moved", number: 13, to: "Sprint 11" },
        { kind: "cancelled", number: 15, transient: true },
        { kind: "out", number: null, transient: "yes" as any },
      ],
    },
  });
  assert.equal(m.left?.transient, 1);
  assert.match(
    reviewMarkdown(m),
    /- 途中で抜けた作業（初日 10\/28 の記録で Sprint にあったか、その後に入れたタスク）: 3件（別の Sprint へ 1件・見送り・取消 1件・Sprint 外 1件・うち初日より後に入れた 1件）: #13→Sprint 11 #15（後）\n/,
  );
  assert.match(reviewHtml(m), /#15（後）/);
});

// Sprint 中の停滞（#151）: 記録から反省の先頭に並べる。表示中の PBI の下のタスクだけで、
// 記録が無い・過去の Sprint では節を出さない（0件と断定しない）。
test("sprint stalls lead the reflection in both copies for listed tasks only", () => {
  const base = {
    lanes: [lane("p1", 1)],
    tasks: [task("t11", "p1"), task("t21", "p2")],
    points: () => null,
    goal,
    since: "2026-10-27T15:00:00.000Z",
  };
  const stall = (id: string, extra = {}) => ({
    id,
    status: "レビュー中",
    days: 2,
    since: "2026-10-28",
    until: "2026-10-30",
    ongoing: false,
    ...extra,
  });
  const m = reviewModel({
    ...base,
    stalls: {
      planDay: "2026-10-28",
      items: [
        stall("t11"),
        stall("t21"),
        stall("gone"),
        stall("t11", { days: "3" }),
      ],
    },
  });
  assert.deepEqual(
    m.stalls?.items.map((i) => i.number),
    [11],
  );
  assert.match(
    reviewMarkdown(m),
    /### 反省\n\n#### Sprint 中の停滞（1件）\n\n- #11 タスク t11 — レビュー中 のまま 2 学校日（10\/28〜10\/30）\n/,
  );
  assert.match(
    reviewHtml(m),
    /<h3>反省<\/h3><h4>Sprint 中の停滞（1件）<\/h4><ul><li>#11 タスク t11 — レビュー中 のまま 2 学校日（10\/28〜10\/30）<\/li><\/ul>/,
  );
  const none = reviewModel({
    ...base,
    stalls: { planDay: "2026-10-28", items: [] },
  });
  assert.match(reviewMarkdown(none), /#### Sprint 中の停滞（0件）\n\nなし\n/);
  assert.equal(reviewModel(base).stalls, null);
  assert.equal(
    reviewModel({ ...base, since: undefined, stalls: none.stalls as any })
      .stalls,
    null,
  );
  assert.doesNotMatch(reviewMarkdown(reviewModel(base)), /停滞/);
});

// レトロで前回の Try を見返す（#115）。前回の Sprint は前回のベロシティと同じ選び方で決め、
// 同じ表示範囲の保存だけを読む。前回が分からない・記入が無いときは出さない（推測しない）。
test("carried change reads the previous sprint's next change on the same board only", () => {
  let saved: unknown = null;
  const write = (scope: string, sprint: string, change: string) => {
    saved = storeNotes(
      saved,
      savedNotesKey(scope, sprint),
      notes({ reflection: { good: "", change } }),
      Date.now(),
    );
  };
  // 表示範囲の最後の要素は Milestone の選択。Sprint ごとに変わるので比べない。
  const scope = (board: string, milestone: string) =>
    JSON.stringify(["github", "org", board, 3, 16, milestone]);
  write(scope("repo", "8"), "Sprint 8", "前々回の Try");
  write(scope("repo", "9"), "Sprint 9", "  見積を先に書く\n");
  write(scope("other", "9"), "Sprint 9", "別のボードの Try");
  const now = scope("repo", "10");
  const velocity = {
    state: "ok",
    sprints: [{ title: "Sprint 9" }, { title: "Sprint 8" }],
  };
  assert.deepEqual(
    carriedChange(saved, now, { reviewing: "Sprint 10", velocity }),
    { sprint: "Sprint 9", text: "見積を先に書く" },
  );
  // 終わった Sprint 9 を選んで開いたときは、Sprint 9 自身ではなく Sprint 8 を前回にする。
  assert.deepEqual(
    carriedChange(saved, now, { reviewing: "Sprint 9", velocity }),
    { sprint: "Sprint 8", text: "前々回の Try" },
  );
  assert.equal(
    carriedChange(saved, now, { reviewing: "Sprint 8", velocity }),
    null,
  );
  assert.equal(
    carriedChange(saved, scope("none", "10"), {
      reviewing: "Sprint 10",
      velocity,
    }),
    null,
  );
  for (const unknown of [
    { state: "unavailable", sprints: [] },
    { state: "loading", sprints: [] },
    { state: "ok", sprints: [] },
  ])
    assert.equal(
      carriedChange(saved, now, {
        reviewing: "Sprint 10",
        velocity: unknown,
      }),
      null,
    );
  const m = reviewModel({
    lanes: [lane("p1", 1)],
    tasks: [],
    points: () => 3,
    goal,
    sprint: "Sprint 10",
  });
  const carried = {
    sprint: "Sprint 9",
    text: "見積を先に書く\n毎朝 Wait を見る",
  };
  assert.match(
    reviewMarkdown(m, { carried }),
    /### 反省\n\n#### 前回（Sprint 9）に決めた「次に変えること」\n\n見積を先に書く\n毎朝 Wait を見る\n\n#### 良かったこと/,
  );
  assert.match(
    reviewHtml(m, { carried }),
    /<h3>反省<\/h3><h4>前回（Sprint 9）に決めた「次に変えること」<\/h4><p>見積を先に書く<br>毎朝 Wait を見る<\/p><h4>良かったこと/,
  );
  assert.doesNotMatch(reviewMarkdown(m), /前回（/);
});

// Sprint の目標（#122）: レビューで目標と成果を見比べるため、PBI 一覧の前に milestone の説明を写す。
// 未記入は未記入と書き、現在 Sprint が分からないときは節ごと出さない（推測しない）。
test("sprint goal sits before the PBI list in both copies and is omitted when unknown", () => {
  const base = {
    lanes: [lane("p1", 1)],
    tasks: [],
    points: () => 3,
    goal,
    sprint: "Sprint 10",
  };
  const m = reviewModel({
    ...base,
    sprintGoal: "予約を 3 クリックで終える\n- デモ: 空き枠から予約",
  });
  assert.match(
    reviewMarkdown(m),
    /\n\n### Sprint の目標\n\n予約を 3 クリックで終える\n- デモ: 空き枠から予約\n\n### PBI 一覧/,
  );
  assert.match(
    reviewHtml(m),
    /<\/ul><h3>Sprint の目標<\/h3><p>予約を 3 クリックで終える<br>- デモ: 空き枠から予約<\/p><h3>PBI 一覧/,
  );
  assert.match(
    reviewHtml(reviewModel({ ...base, sprintGoal: "<b>&</b>" })),
    /<p>&lt;b&gt;&amp;&lt;\/b&gt;<\/p>/,
  );
  const unset = reviewModel({ ...base, sprintGoal: null });
  assert.match(
    reviewMarkdown(unset),
    /### Sprint の目標\n\n（この Sprint の milestone に目標が書かれていません）\n/,
  );
  assert.match(
    reviewHtml(unset),
    /<h3>Sprint の目標<\/h3><p>（この Sprint の milestone に目標が書かれていません）<\/p>/,
  );
  const unknown = reviewModel(base);
  assert.doesNotMatch(reviewMarkdown(unknown), /Sprint の目標/);
  assert.doesNotMatch(reviewHtml(unknown), /Sprint の目標/);
});

// ボードの画像（#118）: まとめと同じ PBI の行 × ボードの 4 列を 1 枚に描き、4 枚を超えるセルは
// 先頭 3 件と「ほか N件」にして、何件省いたかを読めるようにする。見送りの作業は列に無いので描かない。
test("board image draws every PBI row and column and counts omitted cards", () => {
  const columns = ["ToDo", "Doing", "Wait", "Done"];
  const column = (s: string) =>
    ({ 未整理: "ToDo", 作業中: "Doing", レビュー中: "Wait", 完了: "Done" })[
      s
    ] ?? null;
  const lanes = Array.from({ length: 6 }, (_, i) => lane(`p${i}`, i + 1));
  const tasks = [
    ...Array.from({ length: 6 }, (_, k) =>
      task(`t${10 + k}`, "p0", { status: "作業中", title: `<作業> ${k}` }),
    ),
    task("t20", "p0", { status: "見送り" }),
    task("t21", "p5", { status: "完了", type: "競合調査" }),
    task("t22", "other", { status: "作業中" }),
  ];
  const m = reviewModel({ lanes, tasks, points: () => 3, goal });
  const { markup, width, height } = boardImageSvg(m, tasks, {
    columns,
    column,
  });
  assert.equal(width, 1440);
  assert.ok(height > 6 * 100 && height < 1080, `height ${height}`);
  assert.match(markup, new RegExp(`viewBox="0 0 ${width} ${height}"`));
  assert.equal(markup.match(/data-board-pbi=/g)?.length, 6);
  assert.equal(markup.match(/data-board-cell=/g)?.length, 6 * 4);
  // 6 件のセルは先頭 3 件と「ほか 3件（計 6件）」。4 件以下のセルには出さない。
  assert.equal(BOARD_IMAGE_CELL, 4);
  assert.match(markup, /data-board-cell="Doing" data-count="6"/);
  assert.match(markup, /ほか 3件（計 6件）/);
  assert.equal(markup.match(/data-board-more=/g)?.length, 1);
  assert.match(markup, />#12 &lt;作業&gt; 2</);
  assert.doesNotMatch(markup, /#13 /);
  // 見送り・表示外の PBI の作業は描かない。列見出しの件数も同じ集合。
  assert.doesNotMatch(markup, /#20 |#22 /);
  assert.match(markup, />Doing {2}6</);
  assert.match(markup, />Done {2}1</);
  assert.match(markup, /fill="#9eccfa"/);
});

// ベロシティの推移の画像（#125）: 前回のベロシティと同じく、レビュー中の Sprint より前の終わった
// Sprint を古い順に並べ、最後に今回（まとめの「今回のベロシティ」と同じ値）を置く。
// 取得できない Sprint は棒を描かず、SP 未設定は件数で添え、0 や推測の値で埋めない。
test("velocity image orders earlier sprints oldest first and never draws unreadable values as zero", () => {
  const lanes = [
    lane("p0", 1, { status: "完了" }),
    lane("p1", 2, { status: "完了" }),
    lane("p2", 3),
  ];
  const points = (l: any) => ({ p0: 5, p1: null, p2: 3 })[l.id as string];
  const m = reviewModel({
    lanes,
    tasks: [],
    points,
    goal,
    sprint: "Sprint 10",
  });
  const sprint = (n: number, velocity: number | null, unpointed = 0) => ({
    number: n,
    title: `Sprint ${n}`,
    velocity,
    pbis: 3,
    unpointed,
  });
  const notes = {
    reviewing: "Sprint 10",
    velocity: {
      state: "ok",
      // サーバーは新しい順。レビュー中の Sprint 10 自身（期日当日）は前回に含めない。
      sprints: [
        sprint(10, 99),
        sprint(9, 12, 1),
        sprint(8, null),
        sprint(7, 10),
      ],
    },
  };
  assert.deepEqual(velocityBars(m, notes), [
    { title: "Sprint 7", value: 10, unpointed: 0, current: false },
    { title: "Sprint 8", value: null, unpointed: 0, current: false },
    { title: "Sprint 9", value: 12, unpointed: 1, current: false },
    { title: "Sprint 10", value: 5, unpointed: 1, current: true },
  ]);
  const { markup, width, height } = velocityImageSvg(m, notes);
  assert.equal(width, 960);
  assert.equal(height, 540);
  assert.equal(markup.match(/data-velocity-bar=/g)?.length, 4);
  assert.equal(markup.match(/<rect x=/g)?.length, 3);
  assert.match(markup, />10 SP</);
  assert.match(markup, />12 SP</);
  assert.match(markup, />5 SP</);
  assert.doesNotMatch(markup, />99 SP</);
  assert.doesNotMatch(markup, />0 SP</);
  assert.match(markup, />取得できません</);
  assert.match(markup, />SP 未設定 1件</);
  assert.match(markup, />今回・SP 未設定 1件</);
  assert.match(markup, /data-current="true"/);
  // 取得できない Sprint があるので平均は断定せず、線も差も出さない（#227）。
  assert.equal(velocityAverageLine(m, notes), null);
  assert.doesNotMatch(markup, /data-velocity-average|平均/);

  // 読めないときは終わった Sprint を描かず、SP を確認できない今回も 0 にしない。
  const unknown = reviewModel({
    lanes,
    tasks: [],
    points: () => undefined,
    goal,
  });
  assert.deepEqual(
    velocityBars(unknown, { velocity: { state: "unavailable" } }),
    [{ title: "今回", value: null, unpointed: 0, current: true }],
  );
  assert.match(
    velocityImageSvg(unknown, { velocity: { state: "unavailable" } }).markup,
    />確認できません</,
  );
});

// ベロシティ画像の平均の線（#227）: レビュー中の Sprint より前に終わった Sprint の平均（最大 3 件）に点線を引き、
// 凡例と今回との差を添える。SP 未設定の完了 PBI を含む・1 つしか無いときは断定せず、今回が部分和なら差を出さない。
test("velocity image draws the recent average line and the difference only when both are certain", () => {
  const lanes = [lane("p0", 1, { status: "完了" }), lane("p1", 2)];
  const sprint = (n: number, velocity: number | null, unpointed = 0) => ({
    number: n,
    title: `Sprint ${n}`,
    velocity,
    pbis: 3,
    unpointed,
  });
  const model = (points: Record<string, number | null>) =>
    reviewModel({
      lanes,
      tasks: [],
      points: (l: any) => points[l.id as string],
      goal,
      sprint: "Sprint 10",
    });
  const notes = (sprints: any[]) => ({
    reviewing: "Sprint 10",
    velocity: { state: "ok", sprints },
  });
  const ended = notes([
    sprint(10, 99),
    sprint(9, 12),
    sprint(8, 9),
    sprint(7, 10),
    sprint(6, 40),
  ]);
  // 平均は Sprint 9・8・7 の (12+9+10)/3 = 10.3。レビュー中の Sprint 10 と 4 つ目の Sprint 6 は含めない。
  assert.deepEqual(velocityAverageLine(model({ p0: 13, p1: 2 }), ended), {
    value: 10.3,
    count: 3,
    diff: 2.7,
  });
  const { markup } = velocityImageSvg(model({ p0: 13, p1: 2 }), ended);
  assert.match(markup, /data-velocity-average="10.3"/);
  assert.match(markup, />直近 3 Sprint の平均 10.3 SP</);
  assert.match(markup, />今回・平均より \+2.7 SP</);
  assert.match(
    velocityImageSvg(model({ p0: 8, p1: 2 }), ended).markup,
    />今回・平均より −2.3 SP</,
  );

  // 今回に SP 未設定の完了 PBI があれば線は引くが差は出さない（部分和と比べない）。
  const partial = velocityImageSvg(model({ p0: null, p1: 2 }), ended).markup;
  assert.match(partial, /data-velocity-average="10.3"/);
  assert.doesNotMatch(partial, /平均より/);

  // 平均を断定できないときは線も凡例も出さない。
  for (const sprints of [
    [sprint(10, 99), sprint(9, 12)],
    [sprint(9, 12, 1), sprint(8, 9)],
    [sprint(9, 12), sprint(8, null)],
  ]) {
    assert.equal(velocityAverageLine(model({ p0: 13 }), notes(sprints)), null);
    assert.doesNotMatch(
      velocityImageSvg(model({ p0: 13 }), notes(sprints)).markup,
      /data-velocity-average|平均/,
    );
  }
  assert.equal(
    velocityAverageLine(model({ p0: 13 }), {
      velocity: { state: "unavailable" },
    }),
    null,
  );
});

// PBI 一覧の表画像（#137）: Markdown の PBI 一覧と同じ PBI・同じ SP を同じ順に描き、完了した SP の合計を添える。
// SP 未設定は「未設定」と出して合計に数えず、長い題は「…」で切って表の幅に収める。
test("PBI table image lists the same PBIs and SP as the Markdown table and sums only set SP", () => {
  const long = "とても長い題".repeat(30);
  const lanes = [
    lane("p0", 1, { status: "完了" }),
    lane("p1", 2, { status: "完了" }),
    lane("p2", 3, { title: long }),
    lane("p3", 4, { status: "見送り" }),
    lane("p4", 5, { title: "<A&B>" }),
  ];
  const points = (l: any) =>
    ({ p0: 5, p1: null, p2: 3, p3: 2, p4: 1 })[l.id as string];
  const m = reviewModel({
    lanes,
    tasks: [],
    points,
    goal,
    sprint: "Sprint 10",
  });
  const { markup, width, height } = pbiTableImageSvg(m);
  assert.equal(width, 1200);
  assert.match(markup, new RegExp(`viewBox="0 0 ${width} ${height}"`));
  const rows = [
    ...markup.matchAll(
      /data-pbi-row="\d+" data-number="(\d*)" data-sp="([^"]*)" data-state="([^"]*)"/g,
    ),
  ].map(([, n, sp, state]) => ({ n, sp, state }));
  // Markdown の表の行（# と SP の列）と同じ集合・同じ順。
  const md = reviewMarkdown(m)
    .split("### PBI 一覧")[1]
    .split("###")[0]
    .split("\n")
    .filter((l) => /^\| #\d/.test(l))
    .map((l) => l.split(" | "))
    .map((c) => ({ n: c[0].replace("| #", ""), sp: c[3] }));
  assert.deepEqual(
    rows.map(({ n, sp }) => ({ n, sp })),
    md,
  );
  assert.deepEqual(rows, [
    { n: "1", sp: "5", state: "完了" },
    { n: "2", sp: "未設定", state: "完了" },
    { n: "3", sp: "3", state: "未完" },
    { n: "4", sp: "2", state: "見送り" },
    { n: "5", sp: "1", state: "未完" },
  ]);
  // 完了した SP の合計は SP のある完了 PBI だけ（未設定・見送りを数えない）。
  assert.match(
    markup,
    /data-pbi-total="">完了した SP の合計: 5 SP（計画 9 SP）</,
  );
  assert.match(markup, />SP 未設定 1件は合計に数えない</);
  assert.match(markup, />&lt;A&amp;B&gt;</);
  // 長い題は「…」で切り、題の欄（幅 1200 − 余白と他の列）を超えない。
  const title = [...markup.matchAll(/data-pbi-title="">([^<]*)</g)][2][1];
  assert.ok(title.endsWith("…"), title);
  assert.ok([...title].length * 18 <= 1200 - 64 - 100 - 130 - 130, title);

  // SP を確認できない PBI があれば合計を数字で断定しない。
  const unknown = pbiTableImageSvg(
    reviewModel({ lanes, tasks: [], points: () => undefined, goal }),
  ).markup;
  assert.match(
    unknown,
    /data-pbi-total="">完了した SP の合計: 確認できません</,
  );
  assert.match(unknown, />SP を確認できない PBI 4件は合計に数えない</);
});

// デモゴールの画像（#154）: Markdown の「デモゴールと受け入れ基準」と同じ PBI・同じ順・同じ体験を 16:9 の 1 枚に描く。
// 6 件で 1600×900 に収まり、体験の無い PBI は Markdown と同じ文言、長い体験は「…」で切って切ったことを画像に書く。
test("goal image fits six PBIs on one 16:9 slide, marks missing goals and cuts long ones visibly", () => {
  const long = Array.from(
    { length: 20 },
    (_, i) => `- 受け入れ基準その${i + 1}をデモで見せられる`,
  ).join("\n");
  const lanes = [
    lane("p1", 1),
    lane("p2", 2, { body: "本文だけ" }),
    lane("p3", 3, { body: `## ユーザーに提供する体験\n${long}` }),
    lane("p4", 4, { title: "<A&B>" }),
    lane("p5", 5),
    lane("p6", 6),
  ];
  const full = (body: string) =>
    body.split("## ユーザーに提供する体験\n")[1] ?? "";
  const m = reviewModel({
    lanes,
    tasks: [],
    points: () => 3,
    goal: full,
    sprint: "Sprint 10",
  });
  const { markup, width, height } = goalImageSvg(m);
  assert.equal(width, 1600);
  assert.equal(height, 900);
  assert.match(markup, /viewBox="0 0 1600 900"/);
  const cards = [
    ...markup.matchAll(
      /data-goal-card="\d+" data-number="(\d+)" data-goal="(\w+)" data-cut="(\w+)"/g,
    ),
  ].map(([, n, g, cut]) => `#${n} ${g} ${cut}`);
  assert.deepEqual(cards, [
    "#1 set false",
    "#2 none false",
    "#3 set true",
    "#4 set false",
    "#5 set false",
    "#6 set false",
  ]);
  // Markdown と同じ順の見出し・同じ「体験がありません」の文言。
  const md = reviewMarkdown(m);
  assert.ok(
    md.includes("（PBI 本文に「ユーザーに提供する体験」がありません）"),
  );
  assert.match(
    markup,
    />（PBI 本文に「ユーザーに提供する体験」がありません）</,
  );
  assert.match(markup, />#4 &lt;A&amp;B&gt;（3 SP）</);
  assert.match(markup, />・一覧で見られる</);
  // 長い体験は最後の行を「…」で切り、どの PBI を切ったかを画像の下に書く。
  const card3 = markup.split('data-goal-card="2"')[1].split("</g>")[0];
  const lines3 = [...card3.matchAll(/data-goal-line="">([^<]*)</g)].map(
    (x) => x[1],
  );
  assert.ok(lines3.length < 20, String(lines3.length));
  assert.ok(lines3.at(-1)!.endsWith("…"), lines3.at(-1));
  assert.match(
    markup,
    /data-goal-cut="">「…」で切った PBI（#3）は、本文に続きがあります</,
  );
  // 文字はカードの幅（2 列）を超えない。
  const textWidth = (1600 - 64 - 16) / 2 - 36;
  for (const l of lines3)
    assert.ok(
      [...l].reduce(
        (w, ch) => w + (ch.codePointAt(0)! <= 0xff ? 18 * 0.6 : 18),
        0,
      ) <= textWidth,
      l,
    );
  // 行はカードの下端を超えない（6 件 = 3 段）。
  const ys = [...card3.matchAll(/<text x="[\d.]+" y="([\d.]+)"/g)].map((x) =>
    Number(x[1]),
  );
  const rect = card3.match(
    /<rect x="[\d.]+" y="([\d.]+)" width="[\d.]+" height="([\d.]+)"/,
  )!;
  assert.ok(Math.max(...ys) + 6 <= Number(rect[1]) + Number(rect[2]));

  // 切らずに収まるときは注記を出さない。
  const short = goalImageSvg(
    reviewModel({
      lanes: lanes.slice(0, 2),
      tasks: [],
      points: () => 3,
      goal: full,
    }),
  ).markup;
  assert.doesNotMatch(short, /data-goal-cut/);
});

// デモゴールに受け入れ条件も並べる（#185）: 体験と受け入れ条件の両方があれば小見出し付きで両方、
// 片方だけ（または片方が空）なら今までどおり 1 つだけ。チェックは ✓ / □ で Markdown・HTML・画像にそろえる。
// goalSections の代わりに「## 見出し」で区切るだけの架空の読み手を渡す（本文の読み方は browser 試験で見る）。
const sectionsOf = (body: string) =>
  body
    .split(/^## /m)
    .slice(1)
    .map((chunk) => {
      const [name, ...rest] = chunk.split("\n");
      return { name: name.trim(), text: rest.join("\n").trim() };
    });
const firstSection = (body: string) => sectionsOf(body)[0]?.text ?? "";

test("demo goals list experience and acceptance criteria together with check marks in every copy", () => {
  const lanes = [
    lane("p1", 1, {
      body: "## ユーザーに提供する体験\n- 一覧で見られる\n\n## 受け入れ条件\n- [x] 絞り込める\n- [ ] 並べ替えられる\n  - [X] 入れ子も読める",
    }),
    lane("p2", 2, { body: "## 受け入れ条件\n- [ ] 保存できる" }),
    lane("p3", 3, { body: "## ユーザーに提供する体験\n- 体験だけ" }),
    lane("p4", 4, { body: "## デモゴール\n見せる\n## 受け入れ条件\n" }),
    lane("p5", 5, { body: "本文だけ" }),
  ];
  const m = reviewModel({
    lanes,
    tasks: [],
    points: () => 3,
    goal: firstSection,
    goalSections: sectionsOf,
  });
  assert.deepEqual(
    m.pbis.map((p) => p.goals.map((g) => g.heading)),
    [["ユーザーに提供する体験", "受け入れ条件"], [""], [""], [""], []],
  );
  // 節を渡さない呼び出し（従来）は goal の 1 つだけ。
  assert.deepEqual(demoGoals("体験", undefined), [
    { heading: "", text: "体験" },
  ]);
  assert.deepEqual(demoGoals("", undefined), []);

  const md = reviewMarkdown(m);
  assert.ok(
    md.includes(
      "#### #1 PBI 1（3 SP）\n\n##### ユーザーに提供する体験\n\n- 一覧で見られる\n\n##### 受け入れ条件\n\n- ✓ 絞り込める\n- □ 並べ替えられる\n  - ✓ 入れ子も読める\n\n",
    ),
    md,
  );
  // 片方だけなら小見出しを足さない（チェックの記号だけそろえる）。
  assert.ok(md.includes("#### #2 PBI 2（3 SP）\n\n- □ 保存できる\n\n"), md);
  assert.ok(md.includes("#### #3 PBI 3（3 SP）\n\n- 体験だけ\n\n"), md);
  assert.ok(md.includes("#### #4 PBI 4（3 SP）\n\n見せる\n\n"), md);
  assert.equal(md.match(/^##### /gm)?.length, 2);

  const html = reviewHtml(m);
  assert.ok(
    html.includes(
      "<h5>ユーザーに提供する体験</h5><p>- 一覧で見られる</p><h5>受け入れ条件</h5><p>✓ 絞り込める<br>□ 並べ替えられる<br>  ✓ 入れ子も読める</p>",
    ),
    html,
  );
  assert.ok(html.includes("<p>□ 保存できる</p>"), html);

  const { markup } = goalImageSvg(m);
  const card = (i: number) =>
    markup.split(`data-goal-card="${i}"`)[1].split("</g>")[0];
  const read = (c: string) =>
    [...c.matchAll(/data-goal-(subheading|line)="">([^<]*)</g)].map(
      ([, kind, t]) => `${kind === "subheading" ? "H" : "-"} ${t}`,
    );
  assert.deepEqual(read(card(0)), [
    "H 【ユーザーに提供する体験】",
    "- ・一覧で見られる",
    "H 【受け入れ条件】",
    "- ✓ 絞り込める",
    "- □ 並べ替えられる",
    "- ✓ 入れ子も読める",
  ]);
  assert.match(card(0), /font-weight="700"[^>]*data-goal-subheading/);
  assert.deepEqual(read(card(1)), ["- □ 保存できる"]);
  assert.match(card(4), /data-goal="none"/);
});

test("goal image keeps six PBIs with both sections in 1600x900 and never ends a cut card on a subheading", () => {
  // 6 PBI（3 段）のカードは 6 行。体験 4 行 + 見出し 2 行で、6 行目が受け入れ条件の見出しになる。
  const experience = Array.from(
    { length: 4 },
    (_, i) => `- 体験その${i + 1}`,
  ).join("\n");
  const body = `## ユーザーに提供する体験\n${experience}\n## 受け入れ条件\n- [ ] 条件1\n- [x] 条件2`;
  const lanes = Array.from({ length: 6 }, (_, i) =>
    lane(`p${i + 1}`, i + 1, i === 2 ? { body } : {}),
  );
  const m = reviewModel({
    lanes,
    tasks: [],
    points: () => 3,
    goal: firstSection,
    goalSections: sectionsOf,
  });
  const { markup, width, height } = goalImageSvg(m);
  assert.equal(width, 1600);
  assert.equal(height, 900);
  const card3 = markup.split('data-goal-card="2"')[1].split("</g>")[0];
  assert.match(card3, /data-cut="true"/);
  const lines = [
    ...card3.matchAll(/data-goal-(?:subheading|line)="">([^<]*)</g),
  ].map((x) => x[1]);
  assert.equal(lines.length, 6);
  assert.equal(lines.at(-1), "…");
  assert.doesNotMatch(card3, /【受け入れ条件】/);
  assert.match(
    markup,
    /data-goal-cut="">「…」で切った PBI（#3）は、本文に続きがあります</,
  );
});

test("remaining-task image uses the written reasons, reads （記入） when empty, says なし for zero and counts cut rows", () => {
  const lanes = [
    lane("p1", 1),
    lane("p2", 2, { title: "<A&B>" }),
    lane("p3", 3),
  ];
  const tasks = [
    task("t11", "p1", { estimateHours: 2.5 }),
    task("t12", "p1", { status: null }),
    task("t13", "p1", { status: "完了" }),
    task("t21", "p2"),
  ];
  const m = reviewModel({
    lanes,
    tasks,
    points: () => 3,
    goal,
    sprint: "Sprint 10",
  });
  const reasons = new Map([["t11", "  レビュー待ち  "]]);
  const { markup, width, height } = remainingImageSvg(m, reasons);
  assert.equal(width, 1600);
  assert.equal(height, 900);
  // Markdown と同じ PBI・同じ順・同じ理由（未記入は「（記入）」）。完了したタスクと残りの無い PBI は描かない。
  const rows = [
    ...markup.matchAll(
      /data-remaining-(pbi|task)="(\d*)"(?: data-reason="(\w+)")?/g,
    ),
  ].map(([, k, n, r]) => `${k} #${n}${r ? ` ${r}` : ""}`);
  assert.deepEqual(rows, [
    "pbi #1",
    "task #11 set",
    "task #12 unset",
    "pbi #2",
    "task #21 unset",
  ]);
  const md = reviewMarkdown(m, { reasons });
  assert.ok(
    md.includes(
      "#11 タスク t11（作業中・担当 担当A・2.5h）— 理由: レビュー待ち",
    ),
  );
  assert.ok(
    md.includes("#12 タスク t12（未設定・担当 担当A）— 理由: （記入）"),
  );
  assert.match(markup, /data-remaining-reason="">レビュー待ち</);
  assert.match(markup, /data-remaining-reason="">（記入）</);
  assert.match(markup, />作業中・2.5h</);
  assert.match(markup, />未設定・未見積</);
  assert.match(markup, />#2 &lt;A&amp;B&gt;（残り 1件）</);
  assert.doesNotMatch(markup, /data-remaining-hidden|data-remaining-none/);

  // 0 件は「なし」の 1 枚。
  const none = remainingImageSvg(
    reviewModel({
      lanes,
      tasks: [task("t13", "p1", { status: "完了" })],
      points: () => 3,
      goal,
    }),
  );
  assert.equal(none.height, 900);
  assert.match(none.markup, /data-remaining-none="">なし</);
  assert.doesNotMatch(none.markup, /data-remaining-task/);

  // 行が多いときは 1 枚に収まる行数で切り、入らなかった件数を画像の中に出す。見出しだけの行を最後に残さない。
  const many = reviewModel({
    lanes,
    tasks: [
      ...Array.from({ length: 12 }, (_, i) => task(`t1${i + 10}`, "p1")),
      ...Array.from({ length: 6 }, (_, i) => task(`t2${i + 10}`, "p2")),
      task("t31", "p3"),
    ],
    points: () => 3,
    goal,
  });
  const cut = remainingImageSvg(many).markup;
  const drawnTasks = [...cut.matchAll(/data-remaining-task=/g)].length;
  const drawnPbis = [...cut.matchAll(/data-remaining-pbi=/g)].length;
  assert.equal(drawnTasks + drawnPbis, REMAINING_IMAGE_ROWS);
  assert.equal(drawnPbis, 2);
  assert.match(
    cut,
    new RegExp(`data-remaining-hidden="">ほか ${19 - drawnTasks}件`),
  );
  const ys = [...cut.matchAll(/<text x="[\d.]+" y="([\d.]+)"/g)].map((x) =>
    Number(x[1]),
  );
  assert.ok(Math.max(...ys) <= 900 - 16, String(Math.max(...ys)));
});

// 反省の画像（#160）: 人が書いた 2 欄を左右のカードに、記録の節はあるものだけ下の帯に描く。
// 未記入は「（記入）」、入りきらない本文は「…」で切って欄の名前を画像に書き、記録の多い節は「ほか N件」。
test("reflection image draws both written fields, only the recorded sections and says what was cut", () => {
  const base = {
    lanes: [lane("p1", 1)],
    tasks: [task("t11", "p1", { title: "<A&B>" })],
    points: () => 3,
    goal,
    sprint: "Sprint 10",
  };
  const plain = reflectionImageSvg(reviewModel(base), {
    reflection: { good: "  - 毎日デモできた\n早めに共有した ", change: "" },
  });
  assert.equal(plain.width, 1600);
  assert.equal(plain.height, 900);
  assert.match(plain.markup, />Sprint 10 反省</);
  assert.match(
    plain.markup,
    /data-reflection-card="good" data-reflection="set" data-cut="false"/,
  );
  assert.match(
    plain.markup,
    /data-reflection-card="change" data-reflection="unset"/,
  );
  // 箇条書きの記号は「・」にそろえ、段落はそのまま。未記入は Markdown と同じ「（記入）」。
  assert.match(plain.markup, /data-reflection-line="">・毎日デモできた</);
  assert.match(plain.markup, /data-reflection-line="">早めに共有した</);
  assert.match(plain.markup, /data-reflection-line="">（記入）</);
  // 記録が無い Sprint は帯を描かない（0 件と断定しない）。切っていなければ注記も無い。
  assert.doesNotMatch(
    plain.markup,
    /data-reflection-record|data-reflection-cut/,
  );

  const recorded = reviewModel({
    ...base,
    since: "2026-10-27T15:00:00.000Z",
    stalls: {
      planDay: "2026-10-28",
      items: [
        {
          id: "t11",
          status: "レビュー中",
          days: 2,
          since: "2026-10-28",
          until: "2026-10-30",
          ongoing: false,
        },
      ],
    },
    dailies: {
      limitMs: 15 * 60000,
      items: Array.from({ length: 12 }, (_, i) => ({
        day: `2026-10-${String(28 + (i % 4)).padStart(2, "0")}`,
        durationMs: (10 + i) * 60000,
        done: 3,
        total: 4,
      })),
    },
  });
  const long = "長い反省の文".repeat(400);
  const full = reflectionImageSvg(recorded, {
    reflection: { good: long, change: "見積を先に書く" },
    carried: { sprint: "Sprint 9", text: "Wait を毎朝見る" },
  }).markup;
  const records = [...full.matchAll(/data-reflection-record="(\w+)"/g)].map(
    ([, k]) => k,
  );
  assert.deepEqual(records, ["stalls", "dailies", "carried"]);
  assert.match(full, />Sprint 中の停滞（1件）</);
  assert.match(full, />#11 &lt;A&amp;B&gt; — レビュー中 のまま 2 学校日/);
  assert.match(full, />デイリーの時間（記録）（12回・15分超過 /);
  assert.match(full, /data-reflection-record-line="">ほか \d+件</);
  assert.match(full, />前回（Sprint 9）に決めた「次に変えること」</);
  assert.match(full, />Wait を毎朝見る</);
  assert.match(
    full,
    /data-reflection-card="good" data-reflection="set" data-cut="true"/,
  );
  assert.match(
    full,
    /data-reflection-cut="">「…」で切った欄（良かったこと）は、まとめに全文があります</,
  );
  // 停滞が 0 件の Sprint は「なし」と描く（記録はあるので節は残す）。
  const none = reflectionImageSvg(
    reviewModel({
      ...base,
      since: "2026-10-27T15:00:00.000Z",
      stalls: { planDay: "2026-10-28", items: [] },
    }),
  ).markup;
  assert.match(none, /data-reflection-record="stalls"/);
  assert.match(none, /data-reflection-record-line="">なし</);
});

// 平均に収まる線（#221）: ボードの線（#219）と同じ数え方で PBI 一覧の上から足し、線より上の完了件数を添える。
// 目安はレビュー中の Sprint より前の Sprint だけで出し、断定できないときは線も文も出さない。
test("review cut marks the last PBI within the average of earlier sprints and counts what finished above it", () => {
  const sprint = (n: number, velocity: number, unpointed = 0) => ({
    number: n,
    title: `Sprint ${n}`,
    velocity,
    pbis: 3,
    unpointed,
  });
  const lanes = [
    lane("p0", 1, { status: "完了" }),
    lane("p1", 2, { status: "完了" }),
    lane("p2", 3, { status: "見送り" }),
    lane("p3", 4),
    lane("p4", 5, { status: "完了", state: "CLOSED" }),
    lane("p5", 6),
    lane("p6", 7),
  ];
  const sp: Record<string, number | null> = {
    p0: 3,
    p1: 5,
    p2: 8,
    p3: 2,
    p4: 1,
    p5: 8,
    p6: 2,
  };
  const model = (values = sp) =>
    reviewModel({
      lanes,
      tasks: [],
      points: (l: any) => values[l.id],
      goal,
      sprint: "Sprint 10",
    });
  const m = model();
  // Sprint 10（レビュー中・終わった扱い）の 40 SP は目安に入れない: (12 + 13 + 15) / 3 = 13.3。
  const notes = {
    reviewing: "Sprint 10",
    velocity: {
      state: "ok",
      sprints: [sprint(10, 40), sprint(9, 12), sprint(8, 13), sprint(7, 15)],
    },
  };
  // 見送りは足さない: 3 + 5 + 2 + 1 = 11 ≤ 13.3、次の 8 で超える → #5 の下。Close 済みも足す。
  const cut = reviewCut(m, notes);
  assert.deepEqual(
    cut && {
      id: cut.id,
      number: cut.number,
      index: cut.index,
      total: cut.total,
      count: cut.count,
      done: cut.done,
    },
    { id: "p4", number: 5, index: 4, total: 11, count: 4, done: 3 },
  );
  const line =
    "平均に収まる線: 直近 3 Sprint の平均 13.3 SP に収まるのは #5 まで（計 11 SP）・そのうち完了 3/4件（今の並び順と SP で数えた位置）";
  assert.ok(reviewMarkdown(m, { cut }).includes(`- ${line}\n`));
  assert.ok(reviewHtml(m, { cut }).includes(`<li>${line}</li>`));
  assert.ok(!reviewMarkdown(m).includes("平均に収まる線"));
  const image = pbiTableImageSvg(m, cut);
  assert.match(image.markup, /data-pbi-cut="4"/);
  assert.match(
    image.markup,
    /data-pbi-cut-text="">平均に収まる線: 直近 3 Sprint/,
  );
  assert.equal(image.height, pbiTableImageSvg(m).height + 34);

  // 平均の Sprint に SP 未設定がある → 前回（9 SP）を目安にする: 3 + 5 = 8 ≤ 9。
  const fallback = reviewCut(m, {
    reviewing: "Sprint 10",
    velocity: { state: "ok", sprints: [sprint(9, 9), sprint(8, 13, 1)] },
  });
  assert.equal(fallback?.id, "p1");
  assert.equal(fallback?.target.label, "前回のベロシティ");

  // 断定できないときは出さない。
  const none = (values: Record<string, number | null>, v = notes) =>
    reviewCut(model(values), v);
  assert.equal(none({ ...sp, p1: null }), null, "途中の SP 未設定");
  const { p1: _p1, ...unknown } = sp;
  assert.equal(none(unknown), null, "途中の SP を確かめられない");
  assert.equal(none({ ...sp, p0: 20 }), null, "最初の 1 件で超える");
  assert.equal(
    none(sp, {
      reviewing: "",
      velocity: { state: "ok", sprints: [sprint(9, 40), sprint(8, 40)] },
    }),
    null,
    "全部が収まる",
  );
  assert.equal(
    none(sp, {
      reviewing: "",
      velocity: { state: "ok", sprints: [sprint(9, 12, 1)] },
    }),
    null,
    "目安を断定できない",
  );
  assert.equal(
    none(sp, { reviewing: "", velocity: { state: "loading", sprints: [] } }),
    null,
    "読み込み中",
  );
  // Task 行は足さない（SP を持たないので、足すと途中で止まってしまう）。
  const withTask = reviewModel({
    lanes: [
      lane("p0", 1),
      lane("t9", 9, { type: "Task" }),
      lane("p1", 2),
      lane("p2", 3),
    ],
    tasks: [],
    points: (l: any) => ({ p0: 3, p1: 5, p2: 8 })[l.id as string],
    goal,
  });
  assert.equal(reviewCut(withTask, notes)?.id, "p1");
});

// 表紙（#235）: スライドの 1 枚目に Sprint 名・目標・到達を描く。目標は原文・未記入・読めないを見分け
// （読めないときは欄ごと描かない）、SP を確かめられない間は合計を数字で出さず件数を添え、長い目標は切ったと書く。
test("cover image shows the sprint, its goal state and reached SP without asserting unreadable values", () => {
  const points: Record<number, number | null> = { 1: 3, 2: 5, 3: null };
  const base = {
    lanes: [lane("p1", 1, { status: "完了" }), lane("p2", 2), lane("p3", 3)],
    tasks: [task("t11", "p2"), task("t12", "p2", { status: "完了" })],
    points: (l: any) => points[l.number],
    goal,
    sprint: "Sprint 10",
    period: "10/28〜11/6",
  };
  const set = coverImageSvg(
    reviewModel({ ...base, sprintGoal: "予約を <3> クリックで終える" }),
  );
  assert.equal(set.width, 1600);
  assert.equal(set.height, 900);
  assert.match(set.markup, />Sprint 10 スプリントレビュー</);
  assert.match(set.markup, /data-cover-period="">10\/28〜11\/6</);
  assert.match(set.markup, /data-cover-goal="set" data-cut="false"/);
  assert.match(set.markup, />予約を &lt;3&gt; クリックで終える</);
  assert.match(set.markup, /data-cover-tile="sp"[^]*?>3 \/ 8 SP</);
  assert.match(set.markup, /data-cover-note="">SP 未設定 1件</);
  assert.match(set.markup, /data-cover-tile="pbis"[^]*?>1 \/ 3件</);
  assert.match(set.markup, /data-cover-tile="remaining"[^]*?>1件</);
  assert.doesNotMatch(set.markup, /data-cover-cut/);

  const unset = coverImageSvg(reviewModel({ ...base, sprintGoal: null }));
  assert.match(unset.markup, /data-cover-goal="unset"/);
  assert.match(
    unset.markup,
    />この Sprint の milestone に目標が書かれていません</,
  );
  // 過去の Sprint・サンプル表示では目標を読めないので、未記入とも描かない。
  const unknown = coverImageSvg(reviewModel(base));
  assert.doesNotMatch(unknown.markup, /data-cover-goal|Sprint の目標/);

  // 読めない SP を 0 として足さない。
  const unreadable = coverImageSvg(
    reviewModel({
      ...base,
      points: (l: any) => (l.number === 2 ? undefined : points[l.number]),
    }),
  );
  assert.match(unreadable.markup, /data-cover-tile="sp"[^]*?>確認できません</);
  assert.match(unreadable.markup, />SP を確認できない PBI 1件・SP 未設定 1件</);
  assert.doesNotMatch(unreadable.markup, /SP<\/text>/);

  // 入りきらない目標は最後の行を「…」で切り、切ったことを画像に書く。
  const long = coverImageSvg(
    reviewModel({
      ...base,
      sprintGoal: Array.from(
        { length: 30 },
        (_, i) => `- 目標の行 ${i + 1}`,
      ).join("\n"),
    }),
  );
  assert.match(long.markup, /data-cover-goal="set" data-cut="true"/);
  assert.match(long.markup, /…<\/text>/);
  assert.match(
    long.markup,
    /data-cover-cut="">「…」で切った Sprint の目標は、まとめに全文があります</,
  );
  assert.doesNotMatch(long.markup, /目標の行 30/);
});

// 次の Sprint の候補（#312）: 今の Sprint に入っていない Open の PBI を共有手動順のまま並べ、プランニングと同じ
// 平均（#209、終わった Sprint すべてから。レビュー中の Sprint が終わっていれば含む）に収まる位置で線を引く。
// SP 未設定を 0 として足さず、平均が出せないときは線を引かずに理由を出す。入りきらない件数は画像に出す。
test("next sprint candidates keep shared order, skip the reviewed sprint and cut at the planning average", () => {
  const m = reviewModel({
    lanes: [lane("p1", 1, { milestone: { number: 10 } })],
    tasks: [],
    points: () => 3,
    goal,
    sprint: "Sprint 10",
  });
  const lanes = [
    lane("p1", 1, { milestone: { number: 10 } }), // まとめの PBI
    lane("p2", 2, { milestone: { number: 10 } }), // 同じ Sprint（ボードに出していない）
    lane("p3", 3),
    lane("p4", 4, { state: "CLOSED", stateReason: "COMPLETED" }),
    lane("p5", 5, { status: "見送り" }),
    { ...lane("t6", 6), type: "Task" },
    lane("p7", 7, { milestone: { number: 11 } }),
    lane("p8", 8),
    lane("p9", 9),
  ];
  const sp: Record<string, number | null | undefined> = {
    p3: 5,
    p7: 8,
    p8: 3,
    p9: null,
  };
  const source = { lanes, points: (l: any) => sp[l.id], milestone: 10 };
  const sprint = (n: number, velocity: number) => ({
    number: n,
    title: `Sprint ${n}`,
    velocity,
    pbis: 3,
    unpointed: 0,
  });
  const ok = {
    velocity: {
      state: "ok",
      sprints: [sprint(10, 15), sprint(9, 12), sprint(8, 12)],
    },
  };
  const next = nextCandidates(m, source, ok);
  assert.deepEqual(
    next.items.map((p) => [p.number, p.sp]),
    [
      [3, 5],
      [7, 8],
      [8, 3],
      [9, null],
    ],
  );
  // (15 + 12 + 12) / 3 = 13: 5 + 8 = 13 は収まり、次の 3 で超える → 2 件目の下。
  assert.equal(next.target?.value, 13);
  assert.deepEqual(next.cut, { state: "ok", count: 2, total: 13, over: "p8" });
  assert.equal(
    nextCutText(next),
    "直近 3 Sprint の平均 13 SP に収まるのは上から 2件（#7 まで）・線より上の計 13 SP",
  );
  const image = nextImageSvg(m, next);
  assert.equal(image.width * 9, image.height * 16);
  assert.match(image.markup, /data-next-cut="1"/);
  assert.match(image.markup, /data-number="9" data-sp="未設定"/);
  assert.doesNotMatch(image.markup, /data-next-hidden/);

  // SP 未設定に当たったら、そこから先の位置を断定しない（0 として足さない）。
  const unset = nextCandidates(
    m,
    { ...source, points: (l: any) => ({ ...sp, p7: null })[l.id] },
    ok,
  );
  assert.equal(unset.cut?.state, "unset");
  assert.equal(
    nextCutText(unset),
    "#7 の SP が未設定のため、直近 3 Sprint の平均 13 SP に収まる位置を出せません（上から 1件で計 5 SP）",
  );
  assert.doesNotMatch(nextImageSvg(m, unset).markup, /data-next-cut=/);

  // 平均が出せないときは線を引かず、その旨を出す（前回のベロシティへ落とさない）。
  for (const [velocity, reason] of [
    [{ state: "ok", sprints: [sprint(9, 12)] }, "2 つ未満"],
    [
      {
        state: "ok",
        sprints: [sprint(9, 12), { title: "Sprint 8", velocity: null }],
      },
      "取得できない Sprint",
    ],
    [
      {
        state: "ok",
        sprints: [sprint(9, 12), { ...sprint(8, 10), unpointed: 1 }],
      },
      "SP 未設定の完了 PBI 1件",
    ],
    [{ state: "unavailable", sprints: [] }, "読めない"],
  ] as const) {
    const none = nextCandidates(m, source, { velocity });
    assert.equal(none.target, null);
    assert.equal(none.cut, null);
    assert.ok(nextCutText(none).includes(reason), nextCutText(none));
    const markup = nextImageSvg(m, none).markup;
    assert.doesNotMatch(markup, /data-next-cut=/);
    assert.match(markup, new RegExp(reason));
  }

  // 入りきらない候補は「ほか N件」を画像の中に出す。
  const many = Array.from({ length: NEXT_IMAGE_ROWS + 3 }, (_, i) =>
    lane(`q${i}`, 100 + i),
  );
  const long = nextImageSvg(
    m,
    nextCandidates(m, { lanes: many, points: () => 1, milestone: 10 }, ok),
  ).markup;
  assert.equal(long.match(/data-next-row=/g)?.length, NEXT_IMAGE_ROWS);
  assert.match(long, />ほか 3件（共有手動順でこの下に続きます）</);
  // 13 件目の下の線は画像に入らないので、文で言う。
  assert.match(long, /線は画像に入らない行の下/);
});

// PBI と子タスクを閉じる PR（#326）: マージ済みは「#番号 題」、オープン / ドラフトは件数だけ。
// 読めなかった PBI を 0 件にせず、PR の無い PBI は何も出さず、表画像の幅を変えない。
test("review PR list shows merged PRs per PBI, counts open/draft, keeps read failures apart from zero", () => {
  const pr = (number: number, state = "MERGED", isDraft = false) => ({
    number,
    title: `変更 [${number}]`,
    url: `https://github.com/engineer-first/idea-boost/pull/${number}`,
    state,
    isDraft,
  });
  const m = reviewModel({
    lanes: [lane("p1", 1), lane("p2", 2), lane("p3", 3), lane("p4", 4)],
    tasks: [
      task("t11", "p1"),
      task("t12", "p1", { status: "見送り" }),
      task("t21", "p2"),
    ],
    points: () => 3,
    goal,
  });
  // 見送りの子も PR を読む Issue に入れる（付いていれば閉じた事実なので）。
  assert.deepEqual(m.pbis[0].prIssues, [1, 11, 12]);
  m.pbis[0].prs = prSummary([
    [pr(40), pr(41, "OPEN", true)],
    // 同じ PR は 1 回。未マージで閉じた PR と、固定 repo 以外の URL は数えない。
    [pr(40), pr(42, "CLOSED"), { ...pr(43), url: "javascript:alert(1)" }],
    [pr(44, "OPEN")],
  ]);
  m.pbis[1].prs = { error: true };
  m.pbis[2].prs = prSummary([[], []]);
  assert.deepEqual(m.pbis[0].prs, {
    merged: [
      {
        number: 40,
        title: "変更 [40]",
        url: "https://github.com/engineer-first/idea-boost/pull/40",
      },
    ],
    open: 1,
    draft: 1,
  });
  const md = reviewMarkdown(m);
  assert.match(
    md,
    /#### マージした PR\n\n- #1 PBI 1: \[#40 変更 \\\[40\\\]\]\(https:\/\/github\.com\/engineer-first\/idea-boost\/pull\/40\)（オープン 1件・ドラフト 1件）\n- #2 PBI 2: PR を読めませんでした\n/,
  );
  assert.doesNotMatch(md, /#3 PBI 3:/);
  // 読み込み中の PBI は、含めていないことを件数で明示する。
  assert.match(md, /（PR を読み込み中の PBI 1件は含めていません）/);
  const html = reviewHtml(m);
  assert.match(
    html,
    /<h4>マージした PR<\/h4><ul><li>#1 PBI 1: <a href="https:\/\/github.com\/engineer-first\/idea-boost\/pull\/40">#40 変更 \[40\]<\/a>/,
  );
  assert.match(html, /<li>#2 PBI 2: PR を読めませんでした<\/li>/);
  const before = pbiTableImageSvg(
    reviewModel({
      lanes: [lane("p1", 1), lane("p2", 2), lane("p3", 3), lane("p4", 4)],
      tasks: [],
      points: () => 3,
      goal,
    }),
  );
  const image = pbiTableImageSvg(m);
  assert.equal(image.width, before.width);
  assert.equal(image.height, before.height);
  assert.match(image.markup, /data-pbi-prs="PR 1件"/);
  assert.match(image.markup, /data-pbi-prs="PR 不明"/);
  assert.equal([...image.markup.matchAll(/data-pbi-prs=/g)].length, 2);
  // 読まない構成（公開モード・サンプル表示）では節ごと出さない（0 件と断定しない）。
  m.prsSkip = "公開モードでは PR を読みません";
  assert.doesNotMatch(reviewMarkdown(m), /マージした PR/);
  assert.doesNotMatch(reviewHtml(m), /マージした PR/);
});
