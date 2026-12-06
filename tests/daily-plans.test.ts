import test from "node:test";
import assert from "node:assert/strict";
import type { Ledger, LedgerValues } from "../worker/coordinator.ts";
import { DailyScrumStore } from "../worker/daily-scrum.ts";
import {
  carryover,
  planLines,
  samePlan,
  touchesPlan,
  planSpoken,
  sameItem,
  PLAN_ITEMS_MAX,
  promiseDue,
  duePromises,
  promiseSettled,
  PROMISE_OVERDUE_DAYS,
  sprintDone,
  SPRINT_DONE_MAX,
  sprintTeacher,
  sprintThreads,
  SPRINT_LONG_COUNT,
  SPRINT_TEACHER_MAX,
} from "../web/daily-plans.js";

// みんなのやること（#288 の一部）: 人ごとの最後の「今日やること」と、続けて言っている回数。
class MemoryLedger implements Ledger {
  rows = new Map<string, unknown>();
  async get<T>(key: string) {
    return structuredClone(this.rows.get(key)) as T | undefined;
  }
  async put<T>(key: string, value: T) {
    this.rows.set(key, structuredClone(value));
  }
  async delete(key: string) {
    return this.rows.delete(key);
  }
  async transaction<T>(f: (tx: LedgerValues) => Promise<T>) {
    return f(this);
  }
}
const NOW = Date.parse("2026-12-03T00:30:00Z"); // JST 9:30
const roster = "alice,bob,carol";
let rid = 0;
const write = (
  s: DailyScrumStore,
  date: string,
  login: string,
  fields: object,
) =>
  s.fetch(
    new Request("https://board.example/api/daily", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-verified-user-id": "member:" + login,
        "x-daily-roster": roster,
      },
      body: JSON.stringify({
        requestId: "req_plans_" + String(++rid).padStart(6, "0"),
        op: "entry",
        date,
        login,
        rev: 0,
        fields,
      }),
    }),
  );
const read = (query: string) =>
  new Request("https://board.example/api/daily" + query, {
    headers: { "x-daily-roster": roster },
  });

test("項目は箇条書きの印を外した行。言い方・#番号が同じなら続きとみなし、途切れたら数えない", () => {
  assert.deepEqual(
    planLines("・#12 ログインを直す\n\n1. 会場を予約する\n- 会場を予約する"),
    ["#12 ログインを直す", "会場を予約する"],
  );
  assert.equal(
    samePlan("#12 ログインを直す", "#12 の続き（レビュー待ち）"),
    true,
  );
  assert.equal(samePlan("#12 ログイン", "#13 ログイン"), false);
  assert.equal(samePlan("会場を予約する。", "会場を予約する"), true);
  assert.equal(samePlan("発表資料を作って共有する", "発表資料を作って"), true);
  // 短い語の包含は続きにしない（「資料」がどの行にも入るため）。
  assert.equal(samePlan("資料", "発表資料を作る"), false);

  const days = [
    {
      date: "2026-12-03",
      entries: { alice: { today: "#12 ログイン\n会場を予約する" } },
    },
    {
      date: "2026-12-02",
      entries: {
        alice: { today: "#12 ログイン" },
        bob: { today: "x", absent: true },
      },
    },
    { date: "2026-12-01", entries: { alice: { today: "会場を予約する" } } },
    {
      date: "2026-11-30",
      entries: {
        alice: { today: "#12 ログイン" },
        bob: { today: "テストを書く" },
      },
    },
  ];
  assert.deepEqual(carryover(days, ["alice", "bob", "carol"]), [
    {
      login: "alice",
      date: "2026-12-03",
      items: [
        // 12/02・12/03 と続き、12/01 に途切れたので 11/30 は数えない。
        { text: "#12 ログイン", refs: [12], count: 2, since: "2026-12-02" },
        { text: "会場を予約する", refs: [], count: 1, since: "2026-12-03" },
      ],
      more: 0,
      dropped: null,
    },
    // 欠席の日は飛ばし、最後に言った日の内容を出す。
    {
      login: "bob",
      date: "2026-11-30",
      items: [
        { text: "テストを書く", refs: [], count: 1, since: "2026-11-30" },
      ],
      more: 0,
      dropped: null,
    },
    { login: "carol", date: null, items: [], more: 0, dropped: null },
  ]);
  const long = carryover(
    [
      {
        date: "2026-12-03",
        entries: {
          alice: {
            today: Array.from(
              { length: PLAN_ITEMS_MAX + 3 },
              (_, i) => "項目 " + i,
            ).join("\n"),
          },
        },
      },
    ],
    ["alice"],
  )[0];
  assert.equal(long.items.length, PLAN_ITEMS_MAX);
  assert.equal(long.more, 3);
});

test("前の記入で言った項目のうち、今日やることにも昨日やったことにも出てこないものを dropped に残す", () => {
  const [alice] = carryover(
    [
      {
        date: "2026-12-03",
        entries: {
          alice: {
            // 言い方を変えて続けている項目・終わったと言った項目は外す。
            yesterday: "ログインを直した\n#20 のレビューを返した",
            today: "発表資料を作って共有する",
          },
        },
      },
      {
        date: "2026-12-02",
        entries: {
          alice: {
            today:
              "ログインを直す\n#20 レビュー\n発表資料を作る\n会場を予約する\n#31 を調べる",
          },
        },
      },
      {
        date: "2026-12-01",
        entries: { alice: { today: "古い項目は比べない" } },
      },
    ],
    ["alice"],
  );
  assert.deepEqual(alice.dropped, {
    date: "2026-12-02",
    items: [
      { text: "会場を予約する", refs: [] },
      { text: "#31 を調べる", refs: [31] },
    ],
  });
  assert.equal(touchesPlan("#12 ログイン", "#13 ログインを直した"), false);
  assert.equal(touchesPlan("資料", "資料を読んだ"), false);
  // 前の記入が無い人・全部に触れた人は null。
  assert.equal(
    carryover(
      [{ date: "2026-12-03", entries: { alice: { today: "a" } } }],
      ["alice"],
    )[0].dropped,
    null,
  );
});

test("前日の予定の項目に今の番で触れたか: 今日やることにあれば続ける、昨日やったことだけなら話した、どちらにも無ければまだ触れていない", () => {
  assert.equal(
    planSpoken("LP の文言を直す", "LP の文言を直した", ""),
    "spoken",
  );
  // 昨日少し進めて今日も続ける項目は「続ける」。
  assert.equal(
    planSpoken("台本を書く", "台本を書いた（半分）", "台本を書く（金曜まで）"),
    "continued",
  );
  assert.equal(
    planSpoken("会場を探す", "LP を直した", "台本を書く"),
    "untouched",
  );
  // 整えが後ろに足す括弧の補足で、照合が外れない。
  assert.equal(
    planSpoken(
      "企業に連絡する",
      "企業に連絡した（3 社にメール、1 社から返信）",
      "",
    ),
    "spoken",
  );
  // #番号が両方にあれば番号で決める（括弧を外しても番号は残る）。
  assert.equal(
    planSpoken("#41 レビュー対応", "#41 指摘を直して出した", ""),
    "spoken",
  );
  assert.equal(
    planSpoken("#41 レビュー対応", "#42 レビュー対応", ""),
    "untouched",
  );
});

test("番で付いた印と翌日の持ち越しが食い違わない: まだ触れていない項目だけが翌日「その後出てこない」に出る", () => {
  // 前日の予定と、整えが予定の言い方を頭に置き詳しいことを括弧に足した今日の記入（TIDY_RULES）。
  const plan =
    "企業に連絡する\n台本を書く（金曜まで）\n#41 レビュー対応\n会場を探す";
  const entry = {
    yesterday:
      "企業に連絡した（3 社にメール、1 社から返信）\n#41 指摘を直して出した",
    today: "台本を書く（残り半分）",
  };
  const marks = Object.fromEntries(
    plan
      .split("\n")
      .map((t) => [t, planSpoken(t, entry.yesterday, entry.today)]),
  );
  assert.deepEqual(marks, {
    企業に連絡する: "spoken",
    "台本を書く（金曜まで）": "continued",
    "#41 レビュー対応": "spoken",
    会場を探す: "untouched",
  });
  const [alice] = carryover(
    [
      { date: "2026-12-04", entries: { alice: entry } },
      { date: "2026-12-03", entries: { alice: { today: plan } } },
    ],
    ["alice"],
  );
  assert.deepEqual(
    alice.dropped?.items.map((i) => i.text),
    Object.keys(marks).filter((t) => marks[t] === "untouched"),
  );
  // 括弧の補足が違っても同じ項目として続けて数える。番号が両方にあれば番号で決める。
  assert.deepEqual(
    alice.items.map((i) => [i.text, i.count, i.since]),
    [["台本を書く（残り半分）", 2, "2026-12-03"]],
  );
  assert.equal(sameItem("#12 ログイン（半分）", "#13 ログイン（半分）"), false);
});

test("view=plans は開いている日以前の記録だけを読み、並び順で返す。ほかの query は断る", async () => {
  const s = new DailyScrumStore(
    new MemoryLedger(),
    () => "m_test00000001",
    () => NOW,
  );
  await write(s, "2026-12-01", "bob", { today: "資料を作る" });
  await write(s, "2026-12-02", "bob", { today: "資料を作る" });
  await write(s, "2026-12-03", "bob", { today: "資料を作る\n発表の練習" });
  await s.fetch(
    new Request("https://board.example/api/daily", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-verified-user-id": "member:alice",
        "x-daily-roster": roster,
      },
      body: JSON.stringify({
        requestId: "req_plans_order01",
        op: "settings",
        rev: 0,
        order: ["bob"],
        members: {},
      }),
    }),
  );
  const r = await s.fetch(read("?view=plans&date=2026-12-02"));
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.equal(body.view, "plans");
  assert.deepEqual(body.roster, ["bob", "alice", "carol"]);
  // 12/03 の記入は基準日より後なので含めない。
  assert.deepEqual(body.plans[0], {
    login: "bob",
    date: "2026-12-02",
    items: [{ text: "資料を作る", refs: [], count: 2, since: "2026-12-01" }],
    more: 0,
    dropped: null,
  });
  const todayView = await (await s.fetch(read("?view=plans"))).json();
  assert.equal(todayView.plans[0].items[0].count, 3);
  assert.equal(todayView.plans[0].items[1].count, 1);
  for (const q of [
    "?view=other",
    "?view=plans&x=1",
    "?view=plans&view=plans",
    "?date=2026-12-02&date=2026-12-03",
  ])
    assert.equal((await s.fetch(read(q))).status, 400, q);
});

// ツッコミで出た約束（#285）: 「（明後日まで）」のような期限を言った日から日付に直し、期限の日の番に出す。
test("期限の言い方を、言った日を基準に日付へ直す。「まで / 中」の無い日付は期限にしない", () => {
  const due = (line: string, said = "2026-12-02") =>
    promiseDue(line, said)?.due ?? null; // 12/2 は水曜
  assert.equal(due("SEO 対策の Issue（明後日まで）"), "2026-12-04");
  assert.equal(due("ログインを直す（明日まで）"), "2026-12-03");
  assert.equal(due("今日中に PR を出す"), "2026-12-02");
  assert.equal(due("資料（金曜まで）"), "2026-12-04");
  assert.equal(due("資料（水曜日まで）"), "2026-12-09"); // 同じ曜日は次の週
  assert.equal(due("今週中にレビュー"), "2026-12-04");
  assert.equal(due("今週末までに仕上げる"), "2026-12-04");
  assert.equal(due("来週までに"), "2026-12-11");
  assert.equal(due("来週の月曜まで"), "2026-12-07");
  assert.equal(due("発表（12/5 まで）"), "2026-12-05");
  assert.equal(due("発表（１２月１０日まで）"), "2026-12-10");
  assert.equal(due("申請（1/8 まで）", "2026-12-20"), "2027-01-08"); // 年をまたぐ
  assert.equal(due("申請（5日まで）", "2026-12-20"), "2027-01-05"); // 月をまたぐ
  assert.equal(due("提出（2/30 まで）"), null); // 無い日付
  assert.equal(due("12/5 の発表の準備"), null);
  assert.equal(due("会場を予約する"), null);
  assert.equal(promiseDue("x（明日まで）", "")?.due ?? null, null);
});

test("期限が来て「昨日やったこと」に出てこない約束だけを、期限を過ぎた順に返す", () => {
  const days = [
    // 基準日 12/4（金）。保存済みの「昨日やったこと」で済んだ約束は外す。
    {
      date: "2026-12-04",
      entries: {
        alice: { today: "x", yesterday: "SEO 対策の Issue を終えた" },
      },
    },
    {
      date: "2026-12-03",
      entries: {
        alice: { today: "LP の文言（明日まで）" },
        // 言い直して期限を延ばした項目は、新しい期限（12/8）で見るので出さない。
        bob: { today: "テストを書く（来週の火曜まで）" },
      },
    },
    {
      date: "2026-12-02",
      entries: {
        alice: {
          today: "SEO 対策の Issue（明後日まで）\n会場の予約（明日まで）",
        },
        bob: { today: "テストを書く（明後日まで）" },
        carol: { today: "資料（来週まで）", absent: true },
      },
    },
    {
      // 期限を PROMISE_OVERDUE_DAYS 日より前に過ぎた約束は出さない。
      date: "2026-11-20",
      entries: { carol: { today: "古い約束（明日まで）" } },
    },
  ];
  const got = duePromises(days, ["alice", "bob", "carol"], "2026-12-04");
  assert.deepEqual(got, {
    alice: [
      {
        text: "会場の予約（明日まで）",
        said: "2026-12-02",
        due: "2026-12-03",
        phrase: "明日まで",
        late: 1,
      },
      {
        text: "LP の文言（明日まで）",
        said: "2026-12-03",
        due: "2026-12-04",
        phrase: "明日まで",
        late: 0,
      },
    ],
  });
  // 基準日に言った期限（今日中など）は、その日の番には出さない。
  assert.deepEqual(
    duePromises(
      [{ date: "2026-12-04", entries: { alice: { today: "PR（今日中）" } } }],
      ["alice"],
      "2026-12-04",
    ),
    {},
  );
  assert.ok(PROMISE_OVERDUE_DAYS >= 5);
  // 画面は書いている途中の「昨日やったこと」でも消す。期限の括弧に引きずられず本体で照らし合わせる。
  assert.equal(
    promiseSettled("会場の予約（明日まで）", "・会場の予約をした"),
    true,
  );
  assert.equal(promiseSettled("会場の予約（明日まで）", "LP を直した"), false);
});

test("/api/daily は開いている日に期限が来た約束を promises で返す", async () => {
  const s = new DailyScrumStore(
    new MemoryLedger(),
    () => "m_test00000001",
    () => NOW,
  );
  await write(s, "2026-12-01", "bob", { today: "資料を作る（明後日まで）" });
  await write(s, "2026-12-02", "bob", { today: "資料を作る" });
  const body = await (await s.fetch(read("?date=2026-12-03"))).json();
  assert.deepEqual(body.promises, {
    bob: [
      {
        text: "資料を作る（明後日まで）",
        said: "2026-12-01",
        due: "2026-12-03",
        phrase: "明後日まで",
        late: 0,
      },
    ],
  });
  // 期限より前の日には出さない。
  const before = await (await s.fetch(read("?date=2026-12-02"))).json();
  assert.deepEqual(before.promises, {});
});

test("/api/daily は開いている日より前の持ち越しを carry で返す（その人の番の前日の予定に回数と、出てこない項目を出す）", async () => {
  const s = new DailyScrumStore(
    new MemoryLedger(),
    () => "m_test00000001",
    () => NOW,
  );
  await write(s, "2026-11-30", "alice", { today: "LP を作る\n会場を探す" });
  await write(s, "2026-12-01", "alice", { today: "LP を作る" });
  await write(s, "2026-12-02", "alice", { today: "LP を作る\n資料を読む" });
  // 開いている日の記入は数えない（発表の前に、前回までの持ち越しを見せるため）。
  await write(s, "2026-12-03", "alice", { today: "LP を作る" });
  await write(s, "2026-12-01", "bob", { today: "#12 を直す" });
  const body = await (await s.fetch(read("?date=2026-12-03"))).json();
  assert.deepEqual(body.carry.alice, {
    date: "2026-12-02",
    items: [
      { text: "LP を作る", refs: [], count: 3, since: "2026-11-30" },
      { text: "資料を読む", refs: [], count: 1, since: "2026-12-02" },
    ],
    more: 0,
    dropped: null,
  });
  // 前日（12/2）に言っていない人も、前回言った日の分を返す。
  assert.equal(body.carry.bob.date, "2026-12-01");
  // 12/1 に言って、12/2 の今日にも昨日にも出てこない項目。
  const next = await (await s.fetch(read("?date=2026-12-02"))).json();
  assert.deepEqual(next.carry.alice.dropped, {
    date: "2026-11-30",
    items: [{ text: "会場を探す", refs: [] }],
  });
  // 記録の無い人は入れない。
  const first = await (await s.fetch(read("?date=2026-11-30"))).json();
  assert.deepEqual(first.carry, {});
});

// この Sprint でやったこと（#306）: 期間の「昨日やったこと」を人ごとに同じ項目でまとめる。
test("期間の「昨日やったこと」を同じ項目でまとめ、最後の言い方・言った日・回数を残す。「なし」と欠席は数えない", () => {
  const days = [
    {
      date: "2026-12-03",
      entries: {
        alice: { yesterday: "・#12 ログインの不具合を直した\n会場の予約" },
        bob: { yesterday: "なし" },
      },
    },
    {
      date: "2026-12-01",
      entries: {
        alice: { yesterday: "#12 ログインを調べた\nスライドの下書き" },
        bob: { yesterday: "テストを書いた", absent: true },
      },
    },
    {
      date: "2026-12-02",
      entries: {
        alice: { yesterday: "#12 ログインを直し始めた\n#12 の原因を探した" },
      },
    },
  ];
  const [alice, bob, carol] = sprintDone(days, ["alice", "bob", "carol"]);
  assert.deepEqual(alice, {
    login: "alice",
    days: 3,
    items: [
      {
        text: "#12 ログインの不具合を直した",
        refs: [12],
        first: "2026-12-01",
        last: "2026-12-03",
        times: 3,
      },
      {
        text: "スライドの下書き",
        refs: [],
        first: "2026-12-01",
        last: "2026-12-01",
        times: 1,
      },
      {
        text: "会場の予約",
        refs: [],
        first: "2026-12-03",
        last: "2026-12-03",
        times: 1,
      },
    ],
    more: 0,
  });
  assert.deepEqual(bob, { login: "bob", days: 0, items: [], more: 0 });
  assert.equal(carol.days, 0);
  const many = sprintDone(
    [
      {
        date: "2026-12-01",
        entries: {
          alice: {
            yesterday: Array.from(
              { length: SPRINT_DONE_MAX + 2 },
              (_, i) => `仕事${i}番`,
            ).join("\n"),
          },
        },
      },
    ],
    ["alice"],
  )[0];
  assert.equal(many.items.length, SPRINT_DONE_MAX);
  assert.equal(many.more, 2);
});

test("view=done は Sprint の開始日の翌日から基準日までの記録だけを読む。範囲の誤り・31 日超・from の無い query は断る", async () => {
  const s = new DailyScrumStore(
    new MemoryLedger(),
    () => "m_test00000001",
    () => NOW,
  );
  await write(s, "2026-11-27", "bob", { yesterday: "前の Sprint の仕事" });
  await write(s, "2026-11-30", "bob", {
    yesterday: "開始日に言った前の Sprint の仕事",
  });
  await write(s, "2026-12-01", "bob", { yesterday: "資料を作った" });
  await write(s, "2026-12-02", "bob", {
    yesterday: "資料を直した\n#40 をレビューした",
  });
  await write(s, "2026-12-03", "bob", { yesterday: "基準日より後" });
  const r = await s.fetch(read("?view=done&from=2026-11-30&date=2026-12-02"));
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.equal(body.view, "done");
  assert.deepEqual(body.dates, ["2026-12-01", "2026-12-02"]);
  const bob = body.done.find((p: { login: string }) => p.login === "bob");
  assert.deepEqual(
    bob.items.map((i: { text: string }) => i.text),
    ["資料を作った", "資料を直した", "#40 をレビューした"],
  );
  assert.equal(bob.days, 2);
  for (const q of [
    "?view=done&date=2026-12-02",
    "?view=done&from=2026-12-02&date=2026-12-02",
    "?view=done&from=2026-10-01&date=2026-12-02",
    "?view=done&from=2026-11-31&date=2026-12-02",
    "?view=plans&from=2026-11-30",
    "?from=2026-11-30",
    "?view=done&from=2026-11-30&from=2026-11-29&date=2026-12-02",
  ])
    assert.equal((await s.fetch(read(q))).status, 400, q);
});

// スプリントのまとめ（#339）: AI を使わずに出す材料。
test("Sprint の続いていること: 最後の記入の予定のうち SPRINT_LONG_COUNT 回以上続けて言ったもの。出てこなくなったこと: 後の記入のどこにも無い予定", () => {
  const e = (today: string, yesterday = "", absent = false) => ({
    today,
    yesterday,
    absent,
  });
  const days = [
    {
      date: "2026-12-01",
      entries: {
        alice: e("#12 ログインを直す\n会場を探す\n資料を作る"),
        bob: e("API の設計"),
      },
    },
    {
      date: "2026-12-02",
      entries: {
        alice: e("#12 ログインを直す（残り半分）\n資料を作る"),
        bob: e("", "", true),
      },
    },
    // 記録の日の順は問わない。
    {
      date: "2026-12-04",
      entries: { alice: e("#12 ログインを直す", "資料を作った") },
    },
    { date: "2026-12-03", entries: { alice: e("#12 のテストを書く") } },
  ];
  const [alice, bob] = sprintThreads(days, ["alice", "bob"]);
  assert.equal(SPRINT_LONG_COUNT, 3);
  // #12 は 12/1〜12/4 の 4 回（言い方の違い・括弧の補足は同じ項目）。
  assert.deepEqual(alice.continuing, [
    { text: "#12 ログインを直す", refs: [12], count: 4, since: "2026-12-01" },
  ]);
  // 「会場を探す」は 12/1 に言った後どこにも出てこない。「資料を作る」は 12/4 の昨日やったことに出てくる。
  assert.deepEqual(
    alice.dropped.map((d: { text: string; date: string }) => [d.text, d.date]),
    [["会場を探す", "2026-12-01"]],
  );
  // bob は 12/1 の後に記入が無い（欠席）ので、出てこなくなったとは言わない。
  assert.deepEqual(bob, { login: "bob", continuing: [], dropped: [], more: 0 });
});

test("Sprint の講評: 講評のメモを日の順に、空を除き SPRINT_TEACHER_MAX 件まで", () => {
  const memo = (text: string) => ({ id: "m", text, rev: 1, by: "x", at: 1 });
  const got = sprintTeacher([
    {
      date: "2026-12-02",
      memos: { teacher: [memo("見積もりを先に"), memo("  ")] },
    },
    {
      date: "2026-12-01",
      memos: { teacher: [memo("PR を小さく")], general: [memo("連絡")] },
    },
    { date: "2026-12-03", memos: {} },
  ]);
  assert.deepEqual(got, [
    { date: "2026-12-01", items: ["PR を小さく"] },
    { date: "2026-12-02", items: ["見積もりを先に"] },
  ]);
  const many = sprintTeacher([
    {
      date: "2026-12-01",
      memos: {
        teacher: Array.from({ length: 40 }, (_, i) => memo("講評 " + i)),
      },
    },
  ]);
  assert.equal(many[0].items.length, SPRINT_TEACHER_MAX);
});

test("view=done は Sprint の最終日（last）までの今日やること・講評から threads と teacher を返す。last の誤りは断る", async () => {
  const s = new DailyScrumStore(
    new MemoryLedger(),
    () => "m_test00000001",
    () => NOW,
  );
  await write(s, "2026-11-30", "bob", { today: "会場を探す" });
  await write(s, "2026-12-01", "bob", {
    today: "資料を作る",
    yesterday: "会議の準備",
  });
  // 最終日の次の登校日: 「昨日やったこと」だけを読み、「今日やること」は次の Sprint の分。
  await write(s, "2026-12-02", "bob", {
    today: "次の Sprint の予定",
    yesterday: "資料を作った",
  });
  const body = await (
    await s.fetch(
      read("?view=done&from=2026-11-30&date=2026-12-02&last=2026-12-01"),
    )
  ).json();
  assert.equal(body.last, "2026-12-01");
  assert.deepEqual(body.dates, ["2026-12-01", "2026-12-02"]);
  const bob = body.threads.find((t: { login: string }) => t.login === "bob");
  // 会場を探す は 12/1 の記入のどこにも無い。資料を作る は最終日の予定（後の記入が Sprint の中に無い）なので出さない。
  assert.deepEqual(
    bob.dropped.map((d: { text: string }) => d.text),
    ["会場を探す"],
  );
  assert.equal(
    JSON.stringify(body.threads).includes("次の Sprint の予定"),
    false,
  );
  assert.deepEqual(body.teacher, []);
  for (const q of [
    "?view=done&from=2026-11-30&date=2026-12-02&last=2026-11-29",
    "?view=done&from=2026-11-30&date=2026-12-02&last=2026-12-03",
    "?view=done&from=2026-11-30&date=2026-12-02&last=x",
    "?view=plans&last=2026-12-01",
  ])
    assert.equal((await s.fetch(read(q))).status, 400, q);
});
