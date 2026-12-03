import test from "node:test";
import assert from "node:assert/strict";
import type { Ledger, LedgerValues } from "../worker/coordinator.ts";
import { DailyScrumStore } from "../worker/daily-scrum.ts";
import {
  carryover,
  planLines,
  samePlan,
  touchesPlan,
  PLAN_ITEMS_MAX,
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
