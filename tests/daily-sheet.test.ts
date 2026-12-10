// 管理簿へ入れる（ADR 031）。守る契約:
// - 管理簿の書き込み計画: その日の行だけ・同じ日を何度入れても行が増えない・手で書いた欄（空の欄・欠席の人の文・
//   出席（オンライン））を消さない・ほかの日の行の間に差し込まない・見出しが違うタブには書かない。
// - 頼みの受け渡し: requestId の二重を 1 件に・受け取り後に返らなければ送り直さず unknown・合言葉が無ければ口ごと無い・
//   実名は DO に置かず中継へ渡すときに付ける・公開モードや service token からは頼めない。
import test from "node:test";
import assert from "node:assert/strict";
import {
  planWrite,
  verifyWrite,
  serialOf,
  newerTabs,
} from "../scripts/daily-sheet/plan.mjs";
import {
  DailySheetQueue,
  handleSheetRelay,
  parseSheetResult,
  parseSheetRows,
  RELAY_PATH,
  SHEET_LEASE_MS,
  type SheetResult,
} from "../worker/daily-sheet.ts";
import { createWorker } from "../worker/index.ts";
import { sheetLink } from "../web/daily-sheet-link.js";

const TAB = "DS管理簿 #3";
const HEADER = [
  "日付",
  "氏名",
  "DS出欠",
  "昨日したこと",
  "",
  "",
  "今日すること",
  "",
  "",
  "困っていることや、悩み事",
];
const row = (a: unknown, b: string, c: string, d = "", g = "", j = "") => [
  a,
  b,
  c,
  d,
  "",
  "",
  g,
  "",
  "",
  j,
];
// 作り物の 2 日分（氏名は架空）。12/08 が表の最後。
const sheet = () => [
  HEADER,
  row(serialOf("2026-12-07"), "甲", "出席", "a", "b"),
  row("", "乙", "欠席"),
  row(serialOf("2026-12-08"), "甲", "出席（オンライン）", "c", "d"),
  row("", "乙", "欠席", "", "休み"),
];
const input = [
  { name: "甲", absent: false, yesterday: "設計", today: "実装", blockers: "" },
  { name: "乙", absent: true },
];
/** 計画を作り物のシートへ当てる（RAW の文字・日付は数で入る）。 */
function apply(
  values: unknown[][],
  plan: ReturnType<typeof planWrite>,
  date: string,
) {
  if (!plan.ok) throw new Error(plan.error);
  const out = values.map((r) => [...r]);
  for (const c of plan.cells) {
    const i = c.row - 13;
    while (out.length <= i) out.push([]);
    const col = "ABCDEFGHIJKL".indexOf(c.cell[0]);
    out[i][col] = col === 0 ? serialOf(date) : c.value;
  }
  return out;
}

test("管理簿: 新しい日は表の最後の次の行から、日付は 1 行目だけ。もう一度入れても行は増えず、書くものも無い", () => {
  const values = sheet();
  const plan = planWrite({
    tab: TAB,
    values,
    date: "2026-12-09",
    rows: input,
    thisYear: 2026,
  });
  assert.ok(plan.ok);
  assert.equal(plan.firstRow, 18);
  assert.equal(plan.lastRow, 19);
  assert.equal(plan.appended, 2);
  assert.deepEqual(
    plan.cells.map((c) => [c.cell, c.value, c.input]),
    [
      ["A18", "12/9", "USER_ENTERED"],
      ["B18", "甲", "RAW"],
      ["C18", "出席", "RAW"],
      ["D18", "設計", "RAW"],
      ["G18", "実装", "RAW"],
      ["B19", "乙", "RAW"],
      ["C19", "欠席", "RAW"],
    ],
  );
  // 1 行目より上（名簿・出席率の数式）と、ほかの日の行には触らない。
  assert.ok(plan.cells.every((c) => c.row >= 18));
  const after = apply(values, plan, "2026-12-09");
  assert.deepEqual(verifyWrite(plan, after, "2026-12-09"), []);
  const again = planWrite({
    tab: TAB,
    values: after,
    date: "2026-12-09",
    rows: input,
    thisYear: 2026,
  });
  assert.ok(again.ok);
  assert.equal(again.appended, 0);
  assert.deepEqual(again.cells, []);
  assert.equal(again.firstRow, 18);
});

test("管理簿: その日の行があれば氏名で探し、違うセルだけ直す。手で書いた出欠・空の欄・欠席の人の文は消さない", () => {
  const values = sheet();
  const plan = planWrite({
    tab: TAB,
    values,
    date: "2026-12-08",
    rows: [
      { name: "乙", absent: true },
      {
        name: "甲",
        absent: false,
        yesterday: "c",
        today: "新しい予定",
        blockers: "",
      },
    ],
    thisYear: 2026,
  });
  assert.ok(plan.ok);
  // 出席（オンライン）は出席のまま・昨日は同じ・困りごとは空なので書かない。乙の「休み」は残す。
  assert.deepEqual(
    plan.cells.map((c) => [c.cell, c.value]),
    [["G16", "新しい予定"]],
  );
  assert.equal(plan.firstRow, 16);
  assert.equal(plan.lastRow, 17);
});

test("管理簿: 数式に見える文も文字のまま（RAW）で書く", () => {
  const plan = planWrite({
    tab: TAB,
    values: sheet(),
    date: "2026-12-09",
    rows: [
      {
        name: "甲",
        absent: false,
        yesterday: "=IMPORTRANGE(1)",
        today: "",
        blockers: "",
      },
    ],
    thisYear: 2026,
  });
  assert.ok(plan.ok);
  assert.equal(plan.cells.find((c) => c.cell === "D18")?.input, "RAW");
});

test("管理簿: ほかの日の行を動かす・どこに入れるか決められないときは書かずに止める", () => {
  const values = sheet();
  // 12/07 の行に丙の行が無く、後ろに 12/08 がある → 差し込まない。
  const missing = planWrite({
    tab: TAB,
    values,
    date: "2026-12-07",
    rows: [{ name: "丙", absent: false, yesterday: "x" }],
    thisYear: 2026,
  });
  assert.equal(missing.ok, false);
  assert.equal(missing.ok === false && missing.error, "rows_missing");
  // 12/08 より前で行の無い日は、表の途中に入れられない。
  const earlier = planWrite({
    tab: TAB,
    values,
    date: "2026-12-05",
    rows: input,
    thisYear: 2026,
  });
  assert.equal(earlier.ok === false && earlier.error, "later_day_exists");
  // 同じ日付が 2 か所。
  const dup = planWrite({
    tab: TAB,
    values: [...values, row(serialOf("2026-12-08"), "甲", "出席")],
    date: "2026-12-08",
    rows: input,
    thisYear: 2026,
  });
  assert.equal(dup.ok === false && dup.error, "duplicate_date");
  // 見出しの並びが違うタブ（列が変わった期）には書かない。
  const other = planWrite({
    tab: TAB,
    values: [["No.", "1", "2"], ...values.slice(1)],
    date: "2026-12-09",
    rows: input,
    thisYear: 2026,
  });
  assert.equal(other.ok === false && other.error, "header_mismatch");
  // 最後の日の行に人が足りないときは、その日の行の後ろに足す（日付は書かない）。
  const tail = planWrite({
    tab: TAB,
    values,
    date: "2026-12-08",
    rows: [{ name: "丙", absent: false, yesterday: "y" }],
    thisYear: 2026,
  });
  assert.ok(tail.ok);
  assert.deepEqual(
    tail.cells.map((c) => c.cell),
    ["B18", "C18", "D18"],
  );
  // 年をまたいで遅れて入れるときは年つきの日付。
  const jan = planWrite({
    tab: TAB,
    values,
    date: "2026-12-09",
    rows: input,
    thisYear: 2027,
  });
  assert.ok(jan.ok);
  assert.equal(jan.cells[0].value, "2026/12/9");
  assert.deepEqual(
    newerTabs(["DS管理簿 #2", "DS管理簿 #3", "DS管理簿 #4"], TAB),
    ["DS管理簿 #4"],
  );
});

function memory() {
  const map = new Map<string, unknown>();
  return {
    map,
    get: async <T>(key: string) => map.get(key) as T | undefined,
    put: async <T>(key: string, value: T) =>
      void map.set(key, structuredClone(value)),
    delete: async (key: string) => map.delete(key),
  };
}
const ROWS = [
  { login: "alice", absent: false, yesterday: "a", today: "b", blockers: "" },
];

test("頼み: 同じ requestId は 1 件、受け取り前の同じ日は新しい方へ。受け取り後に返らなければ送り直さず unknown", async () => {
  let now = Date.parse("2026-12-09T01:00:00Z");
  let n = 0;
  const q = new DailySheetQueue(
    memory(),
    () => now,
    () => `00000000-0000-4000-8000-00000000000${n++}`,
  );
  const a = await q.enqueue("req-aaaaaaaa", "2026-12-09", ROWS, "u1");
  const a2 = await q.enqueue("req-aaaaaaaa", "2026-12-09", ROWS, "u1");
  assert.ok("job" in a && "job" in a2);
  assert.equal(a2.job.id, a.job.id);
  const b = await q.enqueue("req-bbbbbbbb", "2026-12-09", ROWS, "u1");
  assert.ok("job" in b);
  assert.equal((await q.status({ id: a.job.id })).job?.state, "superseded");
  // 中継は新しい方だけを受け取る。
  const claimed = await q.claim();
  assert.equal(claimed?.id, b.job.id);
  assert.equal(await q.claim(), null);
  assert.equal((await q.status({ date: "2026-12-09" })).relay.alive, true);
  const ok: SheetResult = {
    ok: true,
    tab: TAB,
    firstRow: 18,
    lastRow: 19,
    cells: ["D18"],
  };
  assert.equal(await q.finish(b.job.id, ok), true);
  assert.equal((await q.status({ date: "2026-12-09" })).job?.state, "done");
  // 受け取ったまま返らない → 期限で unknown。後から結果が届いても上書きしない。
  const c = await q.enqueue("req-cccccccc", "2026-12-09", ROWS, "u1");
  assert.ok("job" in c);
  await q.claim();
  now += SHEET_LEASE_MS + 1;
  assert.equal((await q.status({ id: c.job.id })).job?.state, "unknown");
  assert.equal(await q.finish(c.job.id, ok), false);
  assert.equal((await q.status({ id: c.job.id })).relay.alive, false);
  // unknown になった頼みは中継へ二度と渡さない。
  assert.equal(await q.claim(), null);
});

test("頼みの行: 管理簿の氏名が無い人は落とし、形の違う行・長すぎる文は断る", () => {
  const named = new Set(["alice"]);
  const r = parseSheetRows(
    [
      {
        login: "alice",
        absent: false,
        yesterday: "・設計\n・レビュー",
        today: "",
        blockers: "",
      },
      { login: "bob", absent: true },
    ],
    named,
  );
  assert.deepEqual(r, {
    rows: [
      {
        login: "alice",
        absent: false,
        yesterday: "設計、レビュー",
        today: "",
        blockers: "",
      },
    ],
    skipped: 1,
  });
  assert.deepEqual(
    parseSheetRows([{ login: "alice", absent: false, name: "x" }], named),
    { error: "sheet_rows_invalid" },
  );
  // 長すぎる欄は誰の欄かを返す（画面がその人の名前で知らせる）。欠席の人の文は入れないので問わない。
  assert.deepEqual(
    parseSheetRows(
      [{ login: "alice", absent: false, today: "あ".repeat(1001) }],
      named,
    ),
    { error: "sheet_cell_too_long", login: "alice" },
  );
  assert.equal(
    "rows" in
      parseSheetRows(
        [{ login: "alice", absent: true, today: "あ".repeat(1001) }],
        named,
      ),
    true,
  );
  assert.deepEqual(parseSheetRows([], named), { error: "sheet_rows_invalid" });
});

const SECRET = "r".repeat(40);
const relayPost = (body: unknown, auth = `Bearer ${SECRET}`) =>
  new Request(`https://w.example${RELAY_PATH}`, {
    method: "POST",
    headers: { authorization: auth, "content-type": "application/json" },
    body: JSON.stringify(body),
  });

test("中継の口: 合言葉が無ければ口ごと無く、違えば 401。受け取った頼みには氏名を付け、氏名の無い人は渡さない", async () => {
  const q = new DailySheetQueue(memory());
  await q.enqueue(
    "req-aaaaaaaa",
    "2026-12-09",
    [...ROWS, { ...ROWS[0], login: "gone" }],
    "u1",
  );
  const api = () => ({
    sheetClaim: () => q.claim(),
    sheetFinish: (id: string, r: SheetResult) => q.finish(id, r),
  });
  const names = new Map([["alice", "甲"]]);
  assert.equal(
    (await handleSheetRelay(relayPost({ op: "claim" }), {}, names, api)).status,
    404,
  );
  assert.equal(
    (
      await handleSheetRelay(
        relayPost({ op: "claim" }, "Bearer x"),
        { DAILY_SHEET_RELAY_SECRET: SECRET },
        names,
        api,
      )
    ).status,
    401,
  );
  const env = { DAILY_SHEET_RELAY_SECRET: SECRET };
  const res = await handleSheetRelay(
    relayPost({ op: "claim" }),
    env,
    names,
    api,
  );
  const body = (await res.json()) as {
    job: { id: string; rows: { name: string }[] };
  };
  assert.deepEqual(
    body.job.rows.map((r) => r.name),
    ["甲"],
  );
  assert.equal(JSON.stringify(body).includes("alice"), false);
  // 結果の形が違えば受け付けない。
  assert.equal(
    (
      await handleSheetRelay(
        relayPost({ op: "finish", id: body.job.id, result: { ok: "yes" } }),
        env,
        names,
        api,
      )
    ).status,
    400,
  );
  const done = await handleSheetRelay(
    relayPost({
      op: "finish",
      id: body.job.id,
      result: { ok: true, cells: ["D18", "=bad"], tab: TAB },
    }),
    env,
    names,
    api,
  );
  assert.deepEqual(await done.json(), { ok: true, accepted: true });
  assert.deepEqual((await q.status({ id: body.job.id })).job?.result?.cells, [
    "D18",
  ]);
});

test("中継の口と頼みの経路: 認証の前は中継の口だけ。公開モード・service token からは頼めない", async () => {
  const calls: string[] = [];
  const stub = {
    sheetClaim: async () => (calls.push("claim"), null),
    sheetFinish: async () => false,
    sheetEnqueue: async () => (calls.push("enqueue"), { error: "x" }),
    sheetStatus: async () => ({
      job: null,
      relay: { alive: false, seenAt: null },
    }),
  };
  const env = {
    APP_ORIGIN: "https://board.example",
    DAILY_SHEET_RELAY_SECRET: SECRET,
    DAILY_SHEET_MEMBERS: JSON.stringify([{ login: "alice", name: "甲" }]),
    MEMBER_DIRECTORY: JSON.stringify({ alice: "1" }),
    DAILY: { getByName: () => stub },
  } as never;
  const w = createWorker(async () => {
    calls.push("auth");
    throw new Error("denied");
  });
  // workers.dev のホストからの中継は、認証を呼ばずに受け取れる。
  assert.equal((await w.fetch(relayPost({ op: "claim" }), env)).status, 200);
  assert.deepEqual(calls, ["claim"]);
  // 公開モードでは中継の口は無い（ほかの経路と同じ扱いで、頼みも作らない）。
  const pub = await w.fetch(relayPost({ op: "claim" }), {
    ...(env as object),
    AUTH_MODE: "public-temporary",
  } as never);
  assert.notEqual(pub.status, 200);
  // CI の service token は頼みを作れない。
  const svc = createWorker(
    async () => ({ id: "svc", email: "", service: true }) as never,
  );
  const r = await svc.fetch(
    new Request("https://board.example/api/daily/sheet", {
      method: "POST",
      headers: {
        Origin: "https://board.example",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        requestId: "req-aaaaaaaa",
        date: "2026-12-09",
        rows: ROWS,
      }),
    }),
    env,
  );
  assert.equal(r.status, 403);
  assert.deepEqual(calls, ["claim"]);
});

// 2026-12-09 の本番の失敗（invalid_request）の再現。ログイン済みのメンバーの POST が、記録の DO の手前で本文を
// 読めずに断られていた。12/9 と同じ形（6 人・全員記入済み・1 人は長い記入）の頼みが、Worker を通って DO に届くこと。
test("頼みの経路: ログイン済みのメンバーが押した 6 人分の頼みは、Worker を通って DO に置かれる", async () => {
  const members = ["m1", "m2", "m3", "m4", "m5", "m6"];
  const q = new DailySheetQueue(memory());
  const stub = {
    sheetEnqueue: (r: string, d: string, rows: never, by: string) =>
      q.enqueue(r, d, rows, by),
    sheetStatus: (s: { id?: string; date?: string }) => q.status(s),
  };
  const env = {
    APP_ORIGIN: "https://board.example",
    DAILY_SHEET_RELAY_SECRET: SECRET,
    // 架空の氏名。
    DAILY_SHEET_MEMBERS: JSON.stringify(
      members.map((login, i) => ({ login, name: `試験${i + 1}` })),
    ),
    MEMBER_DIRECTORY: JSON.stringify(
      Object.fromEntries(members.map((l) => [l, "1"])),
    ),
    DAILY_DEFAULT_ORDER: members.join(","),
    DAILY: { getByName: () => stub },
  } as never;
  const w = createWorker(async () => ({ id: "m1", email: "" }) as never);
  const today = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
  const rows = members.map((login, i) => ({
    login,
    absent: false,
    yesterday: "・架空の作業\n・架空のレビュー",
    today: i === 5 ? "架空の長い予定、".repeat(20) : "架空の予定",
    blockers: i === 2 ? "架空の困りごと" : "",
  }));
  const res = await w.fetch(
    new Request("https://board.example/api/daily/sheet", {
      method: "POST",
      headers: {
        Origin: "https://board.example",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        requestId: "r" + "a".repeat(40),
        date: today,
        rows,
      }),
    }),
    env,
  );
  const body = (await res.json()) as { ok: boolean; job?: { state: string } };
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(body.job?.state, "pending");
  const claimed = await q.claim();
  assert.equal(claimed?.rows.length, 6);
  assert.equal(claimed?.rows[0].yesterday, "架空の作業、架空のレビュー");
});

// 2026-12-09: 常駐（launchd）だけ gog の鍵ファイルを開けずに落ちた。失敗の種類を標準エラーから取り出し
// （中身は返さない）、書く前か途中かで人がすることを分けて知らせる。
test("中継の失敗の知らせ: gog の失敗の種類と、書く前か途中かで次にすることを分ける", async () => {
  const { gogFailure, failureMessage } =
    await import("../scripts/daily-sheet/relay.mjs");
  assert.equal(
    gogFailure(
      "read encoded file keyring item: no TTY available for keyring file backend password prompt",
    ),
    "gog_keyring",
  );
  assert.equal(gogFailure("oauth2: invalid_grant"), "gog_auth_expired");
  assert.equal(gogFailure("something else"), "gog_failed");
  assert.match(failureMessage("gog_keyring", false), /何も書いていません/);
  assert.match(failureMessage("gog_network", true), /途中で止まった/);
});

// 入ったら管理簿の書いた行を開く（ADR 031 追記）。ID は中継の設定から来る。形の違う値ではリンクを作らない。
test("書いた行を開くリンク: 先頭の行へ飛ぶ URL を作り、ID・gid・行が無い・形が違えば作らない", () => {
  const id = "a".repeat(20) + "_-B9";
  assert.equal(
    sheetLink({
      spreadsheetId: id,
      gid: 1958945895,
      firstRow: 20,
      lastRow: 22,
    }),
    `https://docs.google.com/spreadsheets/d/${id}/edit?gid=1958945895#gid=1958945895&range=A20`,
  );
  assert.equal(
    sheetLink({ spreadsheetId: id, gid: 0, firstRow: 14, lastRow: 14 }),
    `https://docs.google.com/spreadsheets/d/${id}/edit?gid=0#gid=0&range=A14`,
  );
  for (const bad of [
    undefined,
    { gid: 1, firstRow: 20 },
    { spreadsheetId: id, firstRow: 20 },
    { spreadsheetId: id, gid: 1 },
    { spreadsheetId: "short", gid: 1, firstRow: 20 },
    { spreadsheetId: id + "/../x", gid: 1, firstRow: 20 },
    { spreadsheetId: id, gid: "1", firstRow: 20 },
    { spreadsheetId: id, gid: 1, firstRow: 0 },
  ])
    assert.equal(sheetLink(bad), null, JSON.stringify(bad));
  // 中継の結果から ID と gid を通し、形の違う値は落とす。
  const ok = parseSheetResult({
    ok: true,
    firstRow: 20,
    spreadsheetId: id,
    gid: 7,
  });
  assert.equal(ok?.spreadsheetId, id);
  assert.equal(ok?.gid, 7);
  const bad = parseSheetResult({ ok: true, spreadsheetId: "x?y", gid: -1 });
  assert.equal(bad?.spreadsheetId, undefined);
  assert.equal(bad?.gid, undefined);
});
