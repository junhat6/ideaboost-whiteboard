import test from "node:test";
import assert from "node:assert/strict";
import type { Ledger, LedgerValues } from "../worker/coordinator.ts";
import {
  DailyScrumStore,
  FIELD_MAX,
  LATER_DONE_MAX,
  MEMOS_PER_PHASE_MAX,
  RETENTION_DAYS,
  laterCarry,
} from "../worker/daily-scrum.ts";
import { createWorker, dailyRoster } from "../worker/index.ts";
import {
  callNames,
  sheetRows,
  sheetOrder,
  toTsv,
  toSheetHtml,
  sheetShortOk,
  stepPhase,
  isLaterLine,
  laterItems,
  mentioned,
  voiceCue,
} from "../web/daily-phrases.js";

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
    const before = new Map(this.rows);
    try {
      return await f(this);
    } catch (e) {
      this.rows = before;
      throw e;
    }
  }
}
const NOW = Date.parse("2026-12-03T00:30:00Z"); // JST 9:30
let seq = 0;
const store = (ledger = new MemoryLedger(), now = () => NOW) =>
  new DailyScrumStore(
    ledger,
    () => "m_test" + String(++seq).padStart(8, "0"),
    now,
  );
const roster = "alice,bob";
const post = (body: object, user = "member:alice") =>
  new Request("https://board.example/api/daily", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-verified-user-id": user,
      "x-daily-roster": roster,
    },
    body: JSON.stringify(body),
  });
const get = (date?: string) =>
  new Request(
    "https://board.example/api/daily" + (date ? "?date=" + date : ""),
    { headers: { "x-daily-roster": roster } },
  );
let rid = 0;
const id = () => "req_" + String(++rid).padStart(12, "0");

test("記入は rev で競合を検出し、同じ requestId は二重に適用しない", async () => {
  const s = store();
  const first = {
    requestId: id(),
    op: "entry",
    date: "2026-12-03",
    login: "alice",
    rev: 0,
    fields: { today: "資料を作る" },
  };
  const a = await s.fetch(post(first));
  assert.equal(a.status, 200);
  const entry = (await a.json()).entry;
  assert.equal(entry.rev, 1);
  assert.equal(entry.today, "資料を作る");
  // 同じ要求の再送は前回の結果（二重に rev を進めない）。
  const again = await (await s.fetch(post(first))).json();
  assert.equal(again.alreadyProcessed, true);
  assert.equal(again.entry.rev, 1);
  // 同じ requestId で中身が違えば拒否。
  assert.equal(
    (await s.fetch(post({ ...first, fields: { today: "別" } }))).status,
    409,
  );
  // 古い rev は競合。今の内容を返す。
  const stale = await s.fetch(
    post({ ...first, requestId: id(), fields: { today: "上書き" } }),
  );
  assert.equal(stale.status, 409);
  const body = await stale.json();
  assert.equal(body.error, "daily_conflict");
  assert.equal(body.entry.today, "資料を作る");
  // 欠席は他の欄を残したまま付く。
  const absent = await (
    await s.fetch(
      post({
        requestId: id(),
        op: "entry",
        date: "2026-12-03",
        login: "alice",
        rev: 1,
        fields: { absent: true },
      }),
    )
  ).json();
  assert.deepEqual(
    [absent.entry.absent, absent.entry.today, absent.entry.rev],
    [true, "資料を作る", 2],
  );
});

test("今日の分のクリアは今日だけ。記入は空にして rev を進め、メモを消す。書き込みが無い 10 分の間だけ元に戻せる", async () => {
  let now = NOW;
  const ledger = new MemoryLedger();
  const s = store(ledger, () => now);
  const write = async (body: object) => {
    const r = await s.fetch(post({ requestId: id(), ...body }));
    return { status: r.status, body: await r.json() };
  };
  await write({
    op: "entry",
    date: "2026-12-03",
    login: "alice",
    rev: 0,
    fields: { today: "資料を作る", absent: false },
  });
  await write({
    op: "entry",
    date: "2026-12-03",
    login: "bob",
    rev: 0,
    fields: { absent: true },
  });
  await write({
    op: "memo-add",
    date: "2026-12-03",
    phase: "general",
    text: "金曜は発表会",
  });
  await write({
    op: "entry",
    date: "2026-12-02",
    login: "alice",
    rev: 0,
    fields: { today: "前日" },
  });

  assert.equal(
    (await write({ op: "clear", date: "2026-12-02" })).body.error,
    "clear_today_only",
  );
  const cleared = await write({ op: "clear", date: "2026-12-03" });
  assert.equal(cleared.status, 200);
  assert.ok(
    !JSON.stringify(cleared.body).includes("資料を作る"),
    "結果に消した内容を入れない",
  );
  const day = (await (await s.fetch(get("2026-12-03"))).json()).day;
  assert.deepEqual(
    { ...day.entries.alice, by: "", at: 0 },
    {
      yesterday: "",
      today: "",
      blockers: "",
      absent: false,
      rev: 2,
      by: "",
      at: 0,
    },
  );
  assert.equal(day.entries.bob.absent, false);
  assert.deepEqual(day.memos, { general: [], teacher: [] });
  const past = (await (await s.fetch(get("2026-12-02"))).json()).day;
  assert.equal(past.entries.alice.today, "前日", "過去の日は消さない");

  // 元に戻せる間にもう一度クリアしても、最初の控えを空の日で上書きしない。
  assert.equal((await write({ op: "clear", date: "2026-12-03" })).status, 200);
  // 古い rev の保存（競合）や無いメモの編集は、元に戻せなくしない。
  assert.equal(
    (
      await write({
        op: "entry",
        date: "2026-12-03",
        login: "alice",
        rev: 1,
        fields: { today: "古い下書き" },
      })
    ).status,
    409,
  );
  assert.equal(ledger.rows.has("clear-backup"), true);
  // 元に戻すと消す前の内容が新しい rev で戻り、控えは消える。
  const undo = await write({ op: "clear-undo", date: "2026-12-03" });
  assert.equal(undo.status, 200);
  const back = (await (await s.fetch(get("2026-12-03"))).json()).day;
  assert.equal(back.entries.alice.today, "資料を作る");
  assert.equal(back.entries.alice.rev, 4);
  assert.equal(back.entries.bob.absent, true);
  assert.equal(back.memos.general[0].text, "金曜は発表会");
  assert.equal(ledger.rows.has("clear-backup"), false);
  assert.equal(
    (await write({ op: "clear-undo", date: "2026-12-03" })).status,
    409,
  );

  // クリアの後に書き込みがあれば元に戻せず、控えも残さない。
  await write({ op: "clear", date: "2026-12-03" });
  await write({
    op: "entry",
    date: "2026-12-03",
    login: "alice",
    rev: 5,
    fields: { today: "新しい" },
  });
  assert.equal(ledger.rows.has("clear-backup"), false);
  assert.equal(
    (await write({ op: "clear-undo", date: "2026-12-03" })).body.error,
    "clear_undo_unavailable",
  );
  // 10 分を過ぎたら元に戻せない。書き込みが無くても、alarm で控えを消す。
  await write({ op: "clear", date: "2026-12-03" });
  assert.equal(await s.purgeClearBackup(), now + 10 * 60_000);
  now += 10 * 60_000 + 1;
  assert.equal(await s.purgeClearBackup(), null);
  assert.equal(ledger.rows.has("clear-backup"), false);
  assert.equal(
    (await write({ op: "clear-undo", date: "2026-12-03" })).status,
    409,
  );
});

test("名簿にいない人・範囲外の日付・長すぎる文・不正な形は書かない", async () => {
  const s = store();
  const base = {
    op: "entry",
    date: "2026-12-03",
    login: "alice",
    rev: 0,
    fields: { today: "x" },
  };
  const status = async (b: object) =>
    (await s.fetch(post({ requestId: id(), ...base, ...b }))).json();
  assert.equal((await status({ login: "mallory" })).error, "invalid_member");
  assert.equal(
    (await status({ date: "2026-12-05" })).error,
    "date_out_of_range",
  );
  assert.equal((await status({ date: "2026-02-30" })).error, "invalid_date");
  assert.equal(
    (await status({ fields: { today: "あ".repeat(FIELD_MAX + 1) } })).error,
    "text_too_long",
  );
  assert.equal(
    (await status({ fields: { other: "x" } })).error,
    "invalid_fields",
  );
  assert.equal(
    (await status({ requestId: "short" })).error,
    "invalid_request_id",
  );
  const noUser = await s.fetch(
    new Request("https://board.example/api/daily", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    }),
  );
  assert.equal(noUser.status, 401);
});

test("読むと前日の『今日やること』と記録のある日を返し、保存期間を過ぎた日は消える", async () => {
  const ledger = new MemoryLedger();
  let now = NOW;
  const s = store(ledger, () => now);
  await s.fetch(
    post({
      requestId: id(),
      op: "entry",
      date: "2026-12-02",
      login: "alice",
      rev: 0,
      fields: { today: "#12 を直す" },
    }),
  );
  await s.fetch(
    post({
      requestId: id(),
      op: "entry",
      date: "2026-12-02",
      login: "bob",
      rev: 0,
      fields: { today: "休む", absent: true },
    }),
  );
  const r = await (await s.fetch(get("2026-12-03"))).json();
  assert.deepEqual(r.previous, {
    date: "2026-12-02",
    plans: { alice: "#12 を直す" },
  });
  assert.deepEqual(r.dates, ["2026-12-02"]);
  assert.deepEqual(r.roster, ["alice", "bob"]);
  assert.equal((await s.fetch(get("2026-13-01"))).status, 400);
  // RETENTION_DAYS 日を過ぎた後の書き込みで、古い日を消す。
  now = NOW + (RETENTION_DAYS + 2) * 86400_000;
  const later = new Date(now + 9 * 3600_000).toISOString().slice(0, 10);
  await s.fetch(
    post({
      requestId: id(),
      op: "entry",
      date: later,
      login: "alice",
      rev: 0,
      fields: { today: "x" },
    }),
  );
  assert.equal(ledger.rows.has("day:2026-12-02"), false);
  assert.deepEqual((await (await s.fetch(get(later))).json()).dates, [later]);
});

test("全体連絡・講評のメモは積み重ね、rev で直す・消す。上限を超えない", async () => {
  const s = store();
  const add = async (text: string) =>
    (
      await s.fetch(
        post({
          requestId: id(),
          op: "memo-add",
          date: "2026-12-03",
          phase: "general",
          text,
        }),
      )
    ).json();
  const m = (await add("休講")).memo;
  assert.equal(m.rev, 1);
  const edited = await (
    await s.fetch(
      post({
        requestId: id(),
        op: "memo-edit",
        date: "2026-12-03",
        phase: "general",
        id: m.id,
        rev: 1,
        text: "12/10 休講",
      }),
    )
  ).json();
  assert.equal(edited.memo.rev, 2);
  assert.equal(
    (
      await s.fetch(
        post({
          requestId: id(),
          op: "memo-remove",
          date: "2026-12-03",
          phase: "general",
          id: m.id,
          rev: 1,
        }),
      )
    ).status,
    409,
  );
  assert.equal(
    (
      await s.fetch(
        post({
          requestId: id(),
          op: "memo-remove",
          date: "2026-12-03",
          phase: "general",
          id: m.id,
          rev: 2,
        }),
      )
    ).status,
    200,
  );
  for (let i = 0; i < MEMOS_PER_PHASE_MAX; i++) await add("m" + i);
  assert.equal((await add("over")).error, "memos_full");
  assert.equal(
    (
      await (
        await s.fetch(
          post({
            requestId: id(),
            op: "memo-add",
            date: "2026-12-03",
            phase: "other",
            text: "x",
          }),
        )
      ).json()
    ).error,
    "invalid_phase",
  );
});

test("AI の項目（memo-ai）は印の付いたメモだけを置き換え、人のメモ・人が直した項目は残し、人が消した項目を覚える", async () => {
  const s = store();
  const send = async (body: object) => {
    const r = await s.fetch(
      post({ requestId: id(), date: "2026-12-03", phase: "teacher", ...body }),
    );
    return { status: r.status, body: await r.json() };
  };
  const human = (await send({ op: "memo-add", text: "手で書いた講評" })).body
    .memo;
  const first = await send({
    op: "memo-ai",
    base: [],
    texts: ["発表は 3 分に収める", "図を 1 枚に減らす"],
  });
  assert.equal(first.status, 200);
  const [a, b] = first.body.memos.slice(1);
  assert.deepEqual(
    first.body.memos.map((m: { text: string; ai?: boolean }) => [
      m.text,
      !!m.ai,
    ]),
    [
      ["手で書いた講評", false],
      ["発表は 3 分に収める", true],
      ["図を 1 枚に減らす", true],
    ],
  );
  // 置き換えは base（今の AI の項目の id:rev）が合うときだけ。同じ本文の項目は id をそのまま使う。
  const second = await send({
    op: "memo-ai",
    base: [`${a.id}:${a.rev}`, `${b.id}:${b.rev}`],
    texts: ["発表は 3 分に収める", "次回までにデモを録画する"],
  });
  assert.equal(second.status, 200);
  assert.equal(second.body.memos[0].id, human.id);
  assert.equal(second.body.memos[1].id, a.id);
  assert.notEqual(second.body.memos[2].id, b.id);
  // 古い base（人が直した・別の置き換えの後）は競合。人のメモは消えない。
  const stale = await send({
    op: "memo-ai",
    base: [`${a.id}:${a.rev}`, `${b.id}:${b.rev}`],
    texts: [],
  });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error, "daily_conflict");
  // 人が直した AI の項目は人のメモになり、次の置き換えの対象から外れる。
  const c = second.body.memos[2];
  const edited = await send({
    op: "memo-edit",
    id: a.id,
    rev: a.rev,
    text: "発表は 3 分以内",
  });
  assert.equal(edited.body.memo.ai, undefined);
  // 人が消した AI の項目は、その日の dropped に残る（次の取り出しで作り直させない）。
  await send({ op: "memo-remove", id: c.id, rev: c.rev });
  const day = (await (await s.fetch(get("2026-12-03"))).json()).day;
  assert.deepEqual(day.dropped, { teacher: ["次回までにデモを録画する"] });
  assert.deepEqual(
    day.memos.teacher.map((m: { text: string }) => m.text),
    ["手で書いた講評", "発表は 3 分以内"],
  );
  const after = await send({ op: "memo-ai", base: [], texts: ["新しい指摘"] });
  assert.equal(after.status, 200);
  assert.equal(after.body.memos.length, 3);
  // 形の誤り: 項目が多すぎる・base が壊れている。
  assert.equal(
    (await send({ op: "memo-ai", base: [], texts: Array(21).fill("x") }))
      .status,
    400,
  );
  assert.equal(
    (await send({ op: "memo-ai", base: ["bad"], texts: [] })).status,
    400,
  );
});

test("並び・呼び名は名簿の人だけ、rev で競合を検出する", async () => {
  const s = store();
  const ok = await (
    await s.fetch(
      post({
        requestId: id(),
        op: "settings",
        rev: 0,
        order: ["bob", "alice"],
        members: { bob: { name: "ボブ", aliases: "ぼぶ" } },
      }),
    )
  ).json();
  assert.equal(ok.settings.rev, 1);
  assert.deepEqual((await (await s.fetch(get())).json()).roster, [
    "bob",
    "alice",
  ]);
  assert.equal(
    (
      await s.fetch(
        post({
          requestId: id(),
          op: "settings",
          rev: 0,
          order: ["alice"],
          members: {},
        }),
      )
    ).status,
    409,
  );
  assert.equal(
    (
      await (
        await s.fetch(
          post({
            requestId: id(),
            op: "settings",
            rev: 1,
            order: ["mallory"],
            members: {},
          }),
        )
      ).json()
    ).error,
    "invalid_member",
  );
});

test("聞き取りの用語（#341）は並び・呼び名と一緒に保存し、送られなければ残し、上限と長さを守る", async () => {
  const s = store();
  const save = async (rev: number, extra: Record<string, unknown>) =>
    s.fetch(
      post({
        requestId: id(),
        op: "settings",
        rev,
        order: ["alice"],
        members: {},
        ...extra,
      }),
    );
  const ok = await (
    await save(0, { terms: [" テックユニット ", "テックユニット", "", "LP"] })
  ).json();
  // 前後の空白を落とし、同じ語と空の行は 1 つにまとめる。
  assert.deepEqual(ok.settings.terms, ["テックユニット", "LP"]);
  // 用語を知らない古い画面からの保存（terms なし）では消さない。
  const kept = await (await save(1, {})).json();
  assert.deepEqual(kept.settings.terms, ["テックユニット", "LP"]);
  assert.deepEqual((await (await s.fetch(get())).json()).settings.terms, [
    "テックユニット",
    "LP",
  ]);
  // 空の配列で消せる（消した後は terms を持たない）。
  const cleared = await (await save(2, { terms: [] })).json();
  assert.equal(cleared.settings.terms, undefined);
  const many = Array.from({ length: 25 }, (_, i) => `語${i}`);
  assert.equal(
    (await (await save(3, { terms: many })).json()).error,
    "invalid_fields",
  );
  assert.equal(
    (await (await save(3, { terms: ["あ".repeat(21)] })).json()).error,
    "text_too_long",
  );
  assert.equal(
    (await (await save(3, { terms: "LP" })).json()).error,
    "invalid_fields",
  );
});

test("AI・音声の 1 日の回数の上限は日ごとに数え直す", async () => {
  const s = store();
  assert.equal(await s.reserve("ai", "2026-12-03", 2), true);
  assert.equal(await s.reserve("ai", "2026-12-03", 2), true);
  assert.equal(await s.reserve("ai", "2026-12-03", 2), false);
  assert.equal(await s.reserve("voice", "2026-12-03", 2), true);
  assert.equal(await s.reserve("ai", "2026-12-04", 2), true);
  assert.equal(await s.reserve("ai", "bad", 2), false);
  // neurons の見積りは量で数え、足して超えるなら断る（足した分も数えない）。
  assert.equal(await s.reserve("ai-neurons", "2026-12-03", 100, 60), true);
  assert.equal(await s.reserve("ai-neurons", "2026-12-03", 100, 60), false);
  assert.equal(await s.reserve("ai-neurons", "2026-12-03", 100, 40), true);
  assert.equal(await s.reserve("ai-neurons", "2026-12-03", 100, 0), false);
  assert.equal(await s.reserve("other" as any, "2026-12-03", 100), false);
});

// ---- Worker の経路 ----
const teamEnv = (extra: object = {}) =>
  ({
    APP_ORIGIN: "https://board.example",
    ASSETS: {
      fetch: async (r: Request) => new Response(new URL(r.url).pathname),
    },
    MEMBER_DIRECTORY: JSON.stringify({
      bob: ["b@example.com"],
      alice: ["a@example.com"],
    }),
    DAILY_DEFAULT_ORDER: "alice,bob,zed",
    ...extra,
  }) as any;
const team = (
  daily = async (_r: Request, _e: unknown, _d: unknown) =>
    null as Response | null,
) =>
  createWorker(
    async () => ({ id: "member:alice", email: "a@example.com" }),
    async () => null,
    async () => null,
    daily as any,
  );

test("名簿は MEMBER_DIRECTORY のメンバーだけで、既定の並びを先にする", () => {
  assert.deepEqual(dailyRoster(teamEnv()), ["alice", "bob"]);
  assert.deepEqual(dailyRoster(teamEnv({ MEMBER_DIRECTORY: undefined })), [
    "alice",
    "bob",
    "zed",
  ]);
});

test("公開モードではデイリーの画面も API も 404（存在を見せない）", async () => {
  const path = "/b/" + "a".repeat(48);
  const env = {
    AUTH_MODE: "public-temporary",
    APP_ORIGIN: "https://board.example",
    PUBLIC_PATH: path,
    ASSETS: { fetch: async () => new Response("page") },
    PUBLIC_LIMITER: { limit: async () => ({ success: true }) },
  } as any;
  const w = createWorker(
    async () => {
      throw Error("no auth in public");
    },
    async () => null,
    async () => null,
    async () => {
      throw Error("must not reach");
    },
  );
  for (const p of [
    "/daily",
    "/daily.html",
    "/daily.js",
    "/daily-pcm-worklet.js",
    "/daily/",
    "/api/daily",
    "/api/daily/activity?login=alice",
    "/api/daily/voice-token",
    "/api/daily/calendar",
    "/daily-school-days.js",
  ])
    assert.equal(
      (await w.fetch(new Request("https://board.example" + path + p), env))
        .status,
      404,
      p,
    );
});

test("チームモード: 記録は DO へ名簿を添えて渡し、使える補助を秘密の有無で示す", async () => {
  const seen: Request[] = [];
  const DAILY = {
    getByName: () => ({
      fetch: async (r: Request) => {
        seen.push(r);
        return Response.json({ ok: true, day: {} });
      },
      reserve: async () => true,
    }),
  };
  const w = team();
  const off = await (
    await w.fetch(
      new Request("https://board.example/api/daily?date=2026-12-03"),
      teamEnv({ DAILY }),
    )
  ).json();
  assert.deepEqual(off.features, {
    ai: false,
    voice: false,
    github: false,
    sheet: false,
  });
  assert.equal(seen[0].headers.get("x-daily-roster"), "alice,bob");
  assert.equal(seen[0].headers.get("x-verified-user-id"), "member:alice");
  const on = await (
    await w.fetch(
      new Request("https://board.example/api/daily"),
      teamEnv({
        DAILY,
        GEMINI_API_KEY: "k".repeat(39),
        ELEVENLABS_API_KEY: "x",
      }),
    )
  ).json();
  assert.equal(on.features.ai && on.features.voice, true);
  // DO が無ければ閉じる。POST に query は付けさせない。他サイトからの POST は 403。
  assert.equal(
    (await w.fetch(new Request("https://board.example/api/daily"), teamEnv()))
      .status,
    503,
  );
  const postReq = (url: string, origin = "https://board.example") =>
    new Request(url, {
      method: "POST",
      headers: { Origin: origin, "content-type": "application/json" },
      body: "{}",
    });
  assert.equal(
    (
      await w.fetch(
        postReq("https://board.example/api/daily?x=1"),
        teamEnv({ DAILY }),
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await w.fetch(
        postReq("https://board.example/api/daily", "https://evil.example"),
        teamEnv({ DAILY }),
      )
    ).status,
    403,
  );
});

test("チームモード: 転送が失敗した書き込みは結果不明として返し、再送を促さない", async () => {
  const DAILY = {
    getByName: () => ({
      fetch: async () => {
        throw Error("lost");
      },
    }),
  };
  const r = await team().fetch(
    new Request("https://board.example/api/daily", {
      method: "POST",
      headers: {
        Origin: "https://board.example",
        "content-type": "application/json",
      },
      body: "{}",
    }),
    teamEnv({ DAILY }),
  );
  assert.equal(r.status, 503);
  assert.deepEqual(await r.json(), {
    ok: false,
    error: "daily_outcome_unresolved",
    ambiguous: true,
  });
});

test("デイリーの画面だけマイクと音声認識への接続を許し、ボードは今までどおり閉じる", async () => {
  const w = team();
  const page = await w.fetch(
    new Request("https://board.example/daily"),
    teamEnv(),
  );
  assert.equal(
    page.headers.get("Permissions-Policy"),
    "camera=(), microphone=(self), geolocation=()",
  );
  assert.match(
    page.headers.get("Content-Security-Policy")!,
    /connect-src 'self' wss:\/\/api\.elevenlabs\.io;/,
  );
  const board = await w.fetch(new Request("https://board.example/"), teamEnv());
  assert.equal(
    board.headers.get("Permissions-Policy"),
    "camera=(), microphone=(), geolocation=()",
  );
  assert.match(
    board.headers.get("Content-Security-Policy")!,
    /connect-src 'self';/,
  );
});

test("補助の経路は名簿と、上限の確かめ（失敗なら閉じる）を渡す", async () => {
  let deps: any;
  const DAILY = {
    getByName: () => ({
      reserve: async () => {
        throw Error("down");
      },
    }),
  };
  const w = team(async (_r, _e, d) => {
    deps = d;
    return Response.json({ ok: true });
  });
  await w.fetch(
    new Request(
      "https://board.example/api/daily/activity?login=alice&date=2026-12-03",
    ),
    teamEnv({ DAILY }),
  );
  assert.deepEqual(deps.roster, ["alice", "bob"]);
  assert.equal(await deps.reserve("ai", 10), false);
});

// ---- 画面の決まり ----
test("管理簿の形: A 日付（1 行目だけ・12/03）・B 氏名・C 出欠・D 昨日・G 今日・J 困りごと。欠席は氏名と出欠だけ、セルは 1 行", () => {
  const rows = sheetRows(
    "2026-12-03",
    [
      { login: "a", name: "A" },
      { login: "b", name: "B" },
      { login: "c", name: "C" },
    ],
    {
      a: {
        yesterday: "・x。\n\n- w",
        today: "y\nz\t2",
        blockers: "q",
        absent: false,
      },
      b: { yesterday: "x", today: "y", blockers: "", absent: true },
    },
  );
  assert.equal(
    toTsv(rows),
    "12/03\tA\t出席\tx、w\t\t\ty、z 2\t\t\tq\n\tB\t欠席\t\t\t\t\t\t\t\n\tC\t出席\t\t\t\t\t\t\t",
  );
});

test("管理簿に貼る HTML: 昨日・今日・困りごとは colspan=3（管理簿の D:F・G:I・J:L の結合を外さない）、書式は管理簿と同じ罫線・Arial だけ", () => {
  const rows = sheetRows("2026-12-03", [{ login: "a", name: "A<b>" }], {
    a: { yesterday: "x & y", today: "t", blockers: "", absent: false },
  });
  const html = toSheetHtml(rows);
  const cells = [...html.matchAll(/<td([^>]*)>(.*?)<\/td>/g)];
  assert.deepEqual(
    cells.map((m) => m[2]),
    ["12/03", "A&lt;b&gt;", "出席", "x &amp; y", "t", ""],
  );
  assert.deepEqual(
    cells.map((m) => /colspan="3"/.test(m[1])),
    [false, false, false, true, true, true],
  );
  // 貼り先の書式を HTML の書式で置き換えるので、管理簿の罫線・フォントを書き、色・背景・太字は書かない。
  for (const [, attrs] of cells) {
    assert.match(
      attrs,
      /border:1px solid #000000;font-family:Arial;vertical-align:bottom/,
    );
    assert.doesNotMatch(attrs, /color|background|font-weight|font-size/);
  }
});

test("管理簿用の短い文（#324）: 元に無い数字・英字の語が出たもの、長すぎるもの、空は使わない", () => {
  const src =
    "PR #312 のレビュー対応、Cloudflare の設定を確認、図を 3 枚作る、台本の見直し";
  assert.equal(sheetShortOk("PR #312 のレビュー対応、図 3 枚", src), true);
  assert.equal(sheetShortOk("レビュー対応と図作り", src), true); // 省くのはよい
  assert.equal(sheetShortOk("PR #321 のレビュー対応", src), false); // 数字が変わった
  assert.equal(sheetShortOk("AWS の設定を確認", src), false); // 固有名詞が変わった
  assert.equal(sheetShortOk("ｃｌｏｕｄｆｌａｒｅ の設定", src), true); // 全角・大小は同じ語
  assert.equal(sheetShortOk("", src), false);
  assert.equal(sheetShortOk("あ".repeat(41), src), false);
});

test("管理簿の順: secret の並び（名簿の人だけ）を先に、残りの名簿の人を呼び名で後ろに付ける", () => {
  assert.deepEqual(
    sheetOrder(
      ["a", "b", "c"],
      [
        { login: "c", name: "C 氏名" },
        { login: "x", name: "名簿に無い" },
        { login: "a", name: "A 氏名" },
      ],
      (l) => l + "さん",
    ),
    [
      { login: "c", name: "C 氏名", full: true },
      { login: "a", name: "A 氏名", full: true },
      { login: "b", name: "bさん", full: false },
    ],
  );
});

test("管理簿の順と氏名（secret）は日の記録を読むときだけ sheetMembers として名簿の人の分を返す", async () => {
  const DAILY = {
    getByName: () => ({
      fetch: async () =>
        Response.json({
          ok: true,
          day: {},
          settings: { rev: 1, order: [], members: {} },
        }),
      reserve: async () => true,
    }),
  };
  const read = async (value?: string, query = "") =>
    await (
      await team().fetch(
        new Request("https://board.example/api/daily" + query),
        teamEnv({ DAILY, DAILY_SHEET_MEMBERS: value }),
      )
    ).json();
  const value = JSON.stringify([
    { login: "Bob", name: " ボブ 氏名 " },
    { login: "mallory", name: "名簿に無い" },
    { login: "bob", name: "重複" },
    { login: "alice", name: "x".repeat(41) },
    { login: "alice", name: "アリス 氏名" },
  ]);
  assert.deepEqual((await read(value)).sheetMembers, [
    { login: "bob", name: "ボブ 氏名" },
    { login: "alice", name: "アリス 氏名" },
  ]);
  assert.equal((await read(value, "?view=plans")).sheetMembers, undefined);
  for (const bad of [undefined, "[", "{}", JSON.stringify([1, { login: 1 }])])
    assert.deepEqual((await read(bad)).sheetMembers, []);
});

test("あとで話す: 今日やること・困りごとの「あとで共有・相談したい」行だけを拾い、名前の出た人を添える。欠席は除く", () => {
  const members = [
    { login: "a", names: ["じゅん"] },
    { login: "b", names: ["りおん", "rion0918"] },
    { login: "c", names: ["まめ"] },
  ];
  const items = laterItems(members, {
    a: {
      yesterday: "あとで共有したいと言っていた件を共有した",
      today:
        "LP の文言を直す（あとで りおん と相談したい）\nあとで実装する\n#12 のレビュー",
      blockers: "デザインの方向をみんなに聞きたい",
      absent: false,
    },
    b: { today: "・デイリーの後で共有します", absent: false },
    c: { today: "あとで相談したい", absent: true },
  });
  assert.deepEqual(items, [
    {
      login: "a",
      field: "today",
      text: "LP の文言を直す（あとで りおん と相談したい）",
      with: ["b"],
    },
    {
      login: "a",
      field: "blockers",
      text: "デザインの方向をみんなに聞きたい",
      with: [],
    },
    { login: "b", field: "today", text: "デイリーの後で共有します", with: [] },
  ]);
});

test("あとで話す: 「あとで」と言わない頼み方（実際の発表の言い方）も拾い、ただの作業の行は拾わない", () => {
  for (const line of [
    "12 時 40 分のリリースの確認（みんなにレビューしてほしい）",
    "DDG のコンパスメールの件を福浦さんと話しておいてほしい",
    "LP の文言を見てほしい",
  ])
    assert.equal(isLaterLine(line), true, line);
  for (const line of [
    "あとで実装する",
    "共有ドキュメントを作る",
    "動画を見て構成を考える",
  ])
    assert.equal(isLaterLine(line), false, line);
});

test("あとで話す（#340）: 「話した」は言った日に印を置き、付け外しは同じ要求をくり返しても同じ。印の無い項目は次の日に持ち越す", async () => {
  const s = store();
  const say = (date: string, login: string, today: string) =>
    s.fetch(
      post({
        requestId: id(),
        op: "entry",
        date,
        login,
        rev: 0,
        fields: { today },
      }),
    );
  await say("2026-12-01", "alice", "LP を直す\nデザインをあとで相談したい");
  await say("2026-12-01", "bob", "API の件をあとで共有します");
  const mark = (body: object) =>
    s.fetch(
      post({
        op: "later",
        date: "2026-12-03",
        from: "2026-12-01",
        login: "alice",
        text: "デザインをあとで相談したい",
        done: true,
        ...body,
      }),
    );
  // 次の登校日に 2 件とも持ち越す（古い順）。
  const before = await (await s.fetch(get("2026-12-03"))).json();
  assert.deepEqual(before.laterCarry, [
    {
      from: "2026-12-01",
      last: "2026-12-01",
      login: "alice",
      text: "デザインをあとで相談したい",
    },
    {
      from: "2026-12-01",
      last: "2026-12-01",
      login: "bob",
      text: "API の件をあとで共有します",
    },
  ]);
  // 「話した」: 言った日の記録に印を置き、持ち越しから消える。同じ requestId は二重に適用しない。
  const requestId = id();
  const r1 = await (await mark({ requestId })).json();
  assert.equal(r1.ok, true);
  assert.equal(r1.from, "2026-12-01");
  assert.deepEqual(
    r1.laterDone.map((l: { login: string; text: string; by: string }) => [
      l.login,
      l.text,
      l.by,
    ]),
    [["alice", "デザインをあとで相談したい", "member:alice"]],
  );
  assert.deepEqual(await (await mark({ requestId })).json(), {
    ...r1,
    alreadyProcessed: true,
  });
  // 別の要求で同じ印を付けても 1 つのまま（集合の操作）。
  const r2 = await (await mark({ requestId: id() })).json();
  assert.equal(r2.laterDone.length, 1);
  const after = await (await s.fetch(get("2026-12-03"))).json();
  assert.deepEqual(
    after.laterCarry.map((c: { login: string }) => c.login),
    ["bob"],
  );
  // 押し間違いは外せる。外すと持ち越しに戻る。
  const r3 = await (await mark({ requestId: id(), done: false })).json();
  assert.deepEqual(r3.laterDone, []);
  assert.equal(
    (await (await s.fetch(get("2026-12-03"))).json()).laterCarry.length,
    2,
  );
  // 記録の無い日・名簿にいない人・開いている日より後の日・空の文は書かない。
  const err = async (body: object) =>
    (await (await mark({ requestId: id(), ...body })).json()).error;
  assert.equal(await err({ from: "2026-11-30" }), "later_not_found");
  // その日の保存済みの記入から拾った項目でなければ印を付けない（下書き・関係ない文）。外すのはいつでもできる。
  assert.equal(await err({ text: "記入に無い文" }), "later_not_found");
  assert.equal(
    (
      await (
        await mark({ requestId: id(), text: "記入に無い文", done: false })
      ).json()
    ).ok,
    true,
  );
  assert.equal(await err({ text: "あとで\n相談" }), "invalid_fields");
  assert.equal(await err({ login: "carol" }), "invalid_member");
  assert.equal(await err({ from: "2026-12-04" }), "invalid_date");
  assert.equal(await err({ text: "  " }), "invalid_fields");
  assert.equal(await err({ done: "yes" }), "invalid_fields");
  assert.equal(
    await err({ text: "あ".repeat(FIELD_MAX + 1) }),
    "text_too_long",
  );
});

test("あとで話す（#340）: 1 日の印は LATER_DONE_MAX まで", async () => {
  const s = store();
  await s.fetch(
    post({
      requestId: id(),
      op: "entry",
      date: "2026-12-03",
      login: "alice",
      rev: 0,
      fields: {
        today: Array.from(
          { length: LATER_DONE_MAX + 1 },
          (_, n) => `項目 ${n} をあとで相談したい`,
        ).join("\n"),
      },
    }),
  );
  const mark = (n: number) =>
    s.fetch(
      post({
        requestId: id(),
        op: "later",
        date: "2026-12-03",
        from: "2026-12-03",
        login: "alice",
        text: `項目 ${n} をあとで相談したい`,
        done: true,
      }),
    );
  for (let n = 0; n < LATER_DONE_MAX; n++)
    assert.equal((await mark(n)).status, 200);
  const full = await mark(LATER_DONE_MAX);
  assert.equal(full.status, 409);
  assert.equal((await full.json()).error, "later_full");
});

test("あとで話す（#340）: 持ち越しは最初に言った日から数え、話した日より前の同じ項目は数えない。欠席・名簿外は除く", () => {
  const day = (
    date: string,
    entries: Record<string, { today?: string; absent?: boolean }>,
    laterDone: { login: string; text: string }[] = [],
  ) => ({
    date,
    entries: Object.fromEntries(
      Object.entries(entries).map(([login, e]) => [
        login,
        { rev: 1, today: e.today ?? "", absent: !!e.absent },
      ]),
    ),
    memos: {},
    laterDone: laterDone.map((l) => ({ ...l, by: "member:x", at: "t" })),
  });
  const A = "デザインをあとで相談したい";
  const B = "API の件をあとで共有します";
  const days = [
    // 新しい順
    day("2026-12-04", { alice: { today: A }, bob: { today: B } }),
    day("2026-12-03", { alice: { today: A } }, [{ login: "alice", text: A }]),
    day("2026-12-02", { alice: { today: A }, bob: { today: B } }),
    day("2026-12-01", {
      bob: { today: B },
      carol: { today: "あとで相談したい" },
    }),
    day("2026-11-30", { bob: { today: "あとで相談したい", absent: true } }),
  ];
  assert.deepEqual(laterCarry(days as never, ["alice", "bob"]), [
    // bob の B は一度も話していないので最初の日から。
    // 印は一番新しく言った日（last）に置く。
    { from: "2026-12-01", last: "2026-12-04", login: "bob", text: B },
    // alice の A は 12/03 に話した。その後また言った 12/04 から数え直す。
    { from: "2026-12-04", last: "2026-12-04", login: "alice", text: A },
  ]);
});

test("あとで話す（#340）: 何日も続けて言った項目も、持ち越しの「話した」を 1 回押せば消える。タブを含む行も照らし合わせられる", async () => {
  const s = store();
  const A = "デザインを\tあとで相談したい";
  for (const date of ["2026-12-01", "2026-12-02"])
    await s.fetch(
      post({
        requestId: id(),
        op: "entry",
        date,
        login: "alice",
        rev: 0,
        fields: { blockers: A },
      }),
    );
  const carry = async () =>
    (await (await s.fetch(get("2026-12-03"))).json()).laterCarry;
  const [c] = await carry();
  assert.deepEqual(c, {
    from: "2026-12-01",
    last: "2026-12-02",
    login: "alice",
    text: A,
  });
  const r = await (
    await s.fetch(
      post({
        requestId: id(),
        op: "later",
        date: "2026-12-03",
        from: c.last,
        login: c.login,
        text: c.text,
        done: true,
      }),
    )
  ).json();
  assert.equal(r.ok, true);
  assert.deepEqual(await carry(), []);
});

test("次へは欠席の人を飛ばし、端で止まる", () => {
  const keys = ["general", "a", "b", "c", "teacher"];
  assert.equal(stepPhase(keys, "a", 1, new Set(["b"])), "c");
  assert.equal(stepPhase(keys, "teacher", 1, new Set()), "teacher");
  assert.equal(stepPhase(keys, "c", -1, new Set(["b", "a"])), "general");
});

test("service token は記録を読めず書けない。ブラウザが名乗った名簿と主体は Worker が上書きする", async () => {
  const seen: Request[] = [];
  const DAILY = {
    getByName: () => ({
      fetch: async (r: Request) => {
        seen.push(r);
        return Response.json({ ok: true });
      },
      reserve: async () => true,
    }),
  };
  const service = createWorker(
    async () => ({ id: "service:ci-smoke", email: "", service: true as const }),
    async () => null,
    async () => null,
    async () => Response.json({ ok: true }),
  );
  for (const path of [
    "/api/daily",
    "/api/daily/activity?login=alice&date=2026-12-03",
  ])
    assert.equal(
      (
        await service.fetch(
          new Request("https://board.example" + path),
          teamEnv({ DAILY }),
        )
      ).status,
      403,
      path,
    );
  await team().fetch(
    new Request("https://board.example/api/daily", {
      headers: {
        "x-daily-roster": "mallory",
        "x-verified-user-id": "member:mallory",
      },
    }),
    teamEnv({ DAILY }),
  );
  assert.equal(seen[0].headers.get("x-daily-roster"), "alice,bob");
  assert.equal(seen[0].headers.get("x-verified-user-id"), "member:alice");
});

test("本番確認の secret がある間だけ、service token は補助の表示・音声の一時トークン・AI・履歴を使え、記録は読めない", async () => {
  const seen: Request[] = [];
  const DAILY = {
    getByName: () => ({
      fetch: async (r: Request) => {
        seen.push(r);
        return Response.json({ ok: true });
      },
      reserve: async () => true,
    }),
  };
  const service = createWorker(
    async () => ({ id: "service:ci-smoke", email: "", service: true as const }),
    async () => null,
    async () => null,
    async () => Response.json({ ok: true }),
  );
  const tidy = JSON.stringify({ mode: "tidy", transcript: "作り物の発言" });
  const call = (
    env: object,
    path: string,
    method = "GET",
    body = path === "/api/daily/ai" ? tidy : undefined,
  ) =>
    service.fetch(
      new Request("https://board.example" + path, {
        method,
        headers: { Origin: "https://board.example" },
        body: method === "POST" ? body : undefined,
      }),
      teamEnv({ DAILY, ELEVENLABS_API_KEY: "x", ...env }),
    );
  const allowed: [string, string][] = [
    ["/api/daily/features", "GET"],
    ["/api/daily/voice-token", "POST"],
    ["/api/daily/ai", "POST"],
    ["/api/daily/activity?login=alice&date=2026-12-03", "GET"],
  ];
  for (const flag of [undefined, "TRUE", "1"])
    for (const [path, method] of allowed)
      assert.equal(
        (await call({ DAILY_SERVICE_SMOKE: flag }, path, method)).status,
        403,
        `${flag} ${method} ${path}`,
      );
  const smoke = { DAILY_SERVICE_SMOKE: "true" };
  for (const [path, method] of [
    ["/api/daily", "GET"],
    ["/api/daily", "POST"],
    ["/api/daily/voice-token", "GET"],
    ["/api/meetings/digest", "POST"],
  ])
    assert.equal(
      (await call(smoke, path, method)).status,
      403,
      `${method} ${path}`,
    );
  // AI は整えと温めだけで、本文は短いものだけ（汎用の AI の中継にさせない）。
  for (const body of [
    JSON.stringify({ mode: "sort", transcript: "x" }),
    JSON.stringify({ mode: "suggest" }),
    JSON.stringify({ mode: "tidy", transcript: "あ".repeat(4001) }),
    "{",
  ])
    assert.equal(
      (await call(smoke, "/api/daily/ai", "POST", body)).status,
      403,
      body.slice(0, 30),
    );
  assert.equal(
    (
      await call(
        smoke,
        "/api/daily/ai",
        "POST",
        JSON.stringify({ mode: "warm" }),
      )
    ).status,
    200,
  );
  assert.equal(seen.length, 0);
  for (const [path, method] of allowed)
    assert.equal((await call(smoke, path, method)).status, 200, path);
  const features = await (await call(smoke, "/api/daily/features")).json();
  assert.deepEqual(Object.keys(features).sort(), ["features", "ok"]);
  assert.equal(features.features.voice, true);
});

test("保存期間を過ぎた日は消える前でも読ませず、前日の予定はメモだけ・全員欠席の日を飛ばす", async () => {
  const ledger = new MemoryLedger();
  let now = NOW;
  const s = store(ledger, () => now);
  await s.fetch(
    post({
      requestId: id(),
      op: "entry",
      date: "2026-12-01",
      login: "alice",
      rev: 0,
      fields: { today: "図を描く" },
    }),
  );
  await s.fetch(
    post({
      requestId: id(),
      op: "memo-add",
      date: "2026-12-02",
      phase: "general",
      text: "連絡だけ",
    }),
  );
  await s.fetch(
    post({
      requestId: id(),
      op: "entry",
      date: "2026-12-02",
      login: "bob",
      rev: 0,
      fields: { absent: true },
    }),
  );
  const r = await (await s.fetch(get("2026-12-03"))).json();
  assert.equal(r.previous.date, "2026-12-01");
  now = NOW + (RETENTION_DAYS + 5) * 86400_000;
  const old = await (await s.fetch(get("2026-12-01"))).json();
  assert.deepEqual(old.day.entries, {});
  assert.equal(ledger.rows.has("day:2026-12-01"), true);
});

test("前回の講評: 基準日より前で講評のメモがある最後の日を返し、空の本文は除く。無ければ null", async () => {
  const s = store();
  const memo = (date: string, phase: string, text: string) =>
    s.fetch(post({ requestId: id(), op: "memo-add", date, phase, text }));
  assert.equal(
    (await (await s.fetch(get("2026-12-03"))).json()).lastTeacher,
    null,
  );
  await memo("2026-11-30", "teacher", "古い講評");
  await memo("2026-12-01", "teacher", "alice は資料を今週中に");
  await memo("2026-12-01", "teacher", "全体: 発表を短く");
  // 講評の無い日（連絡だけ）は飛ばし、基準日の当日の講評は「前回」に含めない。
  await memo("2026-12-02", "general", "連絡だけ");
  await memo("2026-12-03", "teacher", "今日の講評");
  const r = await (await s.fetch(get("2026-12-03"))).json();
  assert.equal(r.lastTeacher.date, "2026-12-01");
  assert.deepEqual(
    r.lastTeacher.memos.map((m: { text: string }) => m.text),
    ["alice は資料を今週中に", "全体: 発表を短く"],
  );
  const members = [
    { login: "alice", names: callNames({ name: "山田 花子", login: "alice" }) },
    { login: "bob", names: callNames({ name: "佐藤", login: "bob" }) },
  ];
  assert.deepEqual(mentioned("花子さんは資料を今週中に", members), ["alice"]);
  assert.deepEqual(mentioned("佐藤さんと山田さんで相談", members), [
    "alice",
    "bob",
  ]);
  assert.deepEqual(mentioned("全体: 発表を短く", members), []);
});

test("第一責任は人ごとに 3 つまで、日をまたいで残り、rev で競合を検出する", async () => {
  const s = store();
  const put = (body: object) =>
    s.fetch(post({ requestId: id(), op: "duties", login: "alice", ...body }));
  const ok = await (
    await put({
      rev: 0,
      duties: ["IdeaBoost をより良く", " ", "企業コンタクト"],
    })
  ).json();
  assert.deepEqual(ok.duties.duties, [
    "IdeaBoost をより良く",
    "企業コンタクト",
  ]);
  assert.equal((await put({ rev: 0, duties: ["x"] })).status, 409);
  assert.equal(
    (await (await put({ rev: 1, duties: ["a", "b", "c", "d"] })).json()).error,
    "invalid_fields",
  );
  assert.equal(
    (await (await put({ rev: 1, duties: ["あ".repeat(61)] })).json()).error,
    "text_too_long",
  );
  assert.equal(
    (await (await put({ rev: 1, duties: [42] })).json()).error,
    "invalid_fields",
  );
  assert.equal(
    (
      await (
        await s.fetch(
          post({
            requestId: id(),
            op: "duties",
            login: "mallory",
            rev: 0,
            duties: [],
          }),
        )
      ).json()
    ).error,
    "invalid_member",
  );
  // どの日を開いても同じ第一責任。
  for (const date of ["2026-12-01", "2026-12-03"])
    assert.deepEqual(
      (await (await s.fetch(get(date))).json()).duties.alice.duties,
      ["IdeaBoost をより良く", "企業コンタクト"],
    );
});

test("音声の前置きで欄を分け、前置きの無い続きは直前の欄へ、どれでもなければ振り分けない", async () => {
  const { routeSegments } = await import("../web/daily-phrases.js");
  assert.deepEqual(
    routeSegments(
      "昨日やったことはログインを直しました。今日やることは資料を作ります、困っていることは特にないです",
    ),
    [
      { field: "yesterday", text: "ログインを直しました。" },
      { field: "today", text: "資料を作ります" },
      { field: "blockers", text: "特にないです" },
    ],
  );
  assert.deepEqual(routeSegments("終わっていることはレビューです"), [
    { field: "yesterday", text: "レビューです" },
  ]);
  assert.deepEqual(routeSegments("あと図も", "today"), [
    { field: "today", text: "あと図も" },
  ]);
  assert.deepEqual(routeSegments("よろしくお願いします"), [
    { field: null, text: "よろしくお願いします" },
  ]);
});

test("音声認識の語彙: 名前の読みを login から作り、読めない綴りは推測しない。予備の言いよどみ消しは語を壊さない", async () => {
  const { callNames, romajiKana, stripFillers } =
    await import("../web/daily-phrases.js");
  assert.equal(romajiKana("rion"), "リオン");
  assert.equal(romajiKana("okamoto"), "オカモト");
  assert.equal(romajiKana("noodle"), null);
  assert.equal(romajiKana("x"), null);
  assert.ok(callNames({ login: "rion0918" }).includes("リオン"));
  assert.ok(
    callNames({
      name: "服部 潤一",
      aliases: "純一、じゅん",
      login: "junhat6",
    }).includes("潤一"),
  );
  // 1 文字の呼び名（豆）は誤反応が多いので使わない。
  assert.equal(callNames({ name: "豆" }).includes("豆"), false);
  assert.equal(stripFillers("まあまあ進みました"), "まあまあ進みました");
  assert.equal(stripFillers("あーるを直した"), "あーるを直した");
  assert.equal(
    stripFillers("えーっと、昨日はログインを直しました"),
    "昨日はログインを直しました",
  );
});

test("既定の別名（secret）は settings に混ぜず defaultAliases として名簿の人の分だけ返す（保存しない）", async () => {
  const DAILY = {
    getByName: () => ({
      fetch: async () =>
        Response.json({
          ok: true,
          day: {},
          settings: {
            rev: 1,
            order: [],
            members: { bob: { name: "Bob", aliases: "ぼぶ" } },
          },
        }),
      reserve: async () => true,
    }),
  };
  const read = async (aliases?: string) =>
    await (
      await team().fetch(
        new Request("https://board.example/api/daily"),
        teamEnv({ DAILY, DAILY_MEMBER_ALIASES: aliases }),
      )
    ).json();
  const data = await read(
    JSON.stringify({ alice: "ありす、アリス", bob: "ボブ", mallory: "x" }),
  );
  assert.deepEqual(data.defaultAliases, {
    alice: "ありす、アリス",
    bob: "ボブ",
  });
  // 保存した設定はそのまま（既定の別名を混ぜないので、並べ替えの保存で DO に書かれない）。
  assert.deepEqual(data.settings.members, {
    bob: { name: "Bob", aliases: "ぼぶ" },
  });
  // 読めない値は無視する（閉じずに、login の読みで呼べるまま）。
  for (const bad of [undefined, "{", "[]", JSON.stringify({ alice: 1 })])
    assert.deepEqual((await read(bad)).defaultAliases, {});
});

test("番を替えた時点での区切りの切り分けは、確定で句読点や空白が入っても同じ位置で分ける", async () => {
  const { spokenLength, afterSpoken } =
    await import("../web/daily-recognizer.js");
  const before = "今日やることは発表資料です";
  const n = spokenLength(before);
  assert.equal(
    afterSpoken("今日やることは発表資料です 昨日は企画書", n),
    "昨日は企画書",
  );
  assert.equal(
    afterSpoken("今日やることは、発表資料です。昨日は企画書を直しました。", n),
    "昨日は企画書を直しました。",
  );
  // 確定が前の分より短い（言い直された）ときは、続きを作らない。
  assert.equal(afterSpoken("今日は発表", n), "");
  assert.equal(afterSpoken("、はい", 0), "はい");
});

test("チームモード: 呼び名とアイコンは学校のスクラムの記録から名簿の人だけを渡し、アイコンは印が合えば長くキャッシュさせる", async () => {
  // 2026-12-10。値は作り物。Discord の CDN を画面から読まず、Worker が控えを配る。
  const img = new Uint8Array([1, 2, 3]);
  const SCRUM = {
    getByName: () => ({
      members: async () => [
        { login: "alice", callNames: ["ありす"], discord: "1", avatar: "abc" },
        { login: "zed", callNames: ["ぜっど"], discord: "2", avatar: "def" },
      ],
      avatar: async (login: string, size: number) =>
        login === "alice" && size === 192 ? { hash: "abc", data: img } : null,
    }),
  };
  const DAILY = {
    getByName: () => ({
      fetch: async () => Response.json({ ok: true, day: {} }),
    }),
  };
  const w = team();
  const env = teamEnv({ DAILY, SCRUM });
  const data = await (
    await w.fetch(new Request("https://board.example/api/daily"), env)
  ).json();
  assert.deepEqual(data.people, {
    alice: {
      callNames: ["ありす"],
      avatar: "api/daily/avatar/alice/96?v=abc",
    },
  });
  const hit = await w.fetch(
    new Request("https://board.example/api/daily/avatar/alice/192?v=abc"),
    env,
  );
  assert.equal(hit.status, 200);
  assert.equal(hit.headers.get("content-type"), "image/webp");
  assert.equal(
    hit.headers.get("cache-control"),
    "private, max-age=31536000, immutable",
  );
  assert.deepEqual(new Uint8Array(await hit.arrayBuffer()), img);
  // 古い印では長くキャッシュさせない。名簿に無い人・無い大きさは 404。
  const stale = await w.fetch(
    new Request("https://board.example/api/daily/avatar/alice/192?v=old"),
    env,
  );
  assert.equal(stale.headers.get("cache-control"), "private, no-store");
  for (const p of ["zed/192", "alice/96", "alice/64"])
    assert.equal(
      (
        await w.fetch(
          new Request("https://board.example/api/daily/avatar/" + p),
          env,
        )
      ).status,
      404,
      p,
    );
});

test("声の切り替え: 文が決まった型で始まったときだけ、移る先と前後の言葉を返す（確定前は意味が変わりうる弱い型を待つ）", async () => {
  const { afterSpoken } = await import("../web/daily-recognizer.js");
  // 2026-12-10・12-11。呼び名は作り物。名前が文の途中に出てくるだけでは移らない（誤って移らないことを優先する）。
  const m = [
    { login: "alice", names: ["ありす", "アリス"] },
    { login: "bob", names: ["ボブ", "ぼぶ太"] },
    { login: "ryu", names: ["りゅうじ"] },
  ];
  const pick = (c: ReturnType<typeof voiceCue>) =>
    c && {
      to: c.advance ? "(next)" : c.login,
      weak: c.weak,
      before: c.before,
      rest: c.rest,
    };
  type Want = null | { to: string; weak: boolean; before: string; rest: string };
  const cue = (to: string, rest = "", before = "", weak = false): Want => ({
    to,
    weak,
    before,
    rest,
  });
  const cases: [string, boolean, Want][] = [
    // 強い型（自己紹介）。
    [
      "アリスが話します。昨日は API を作りました",
      true,
      cue("alice", "昨日は API を作りました"),
    ],
    ["はい、ぼぶです。", true, cue("bob")],
    ["ボブです、昨日は発表の準備", true, cue("bob", "昨日は発表の準備")],
    [
      "ありがとうございました。次はボブさんが話します",
      true,
      cue("bob", "", "ありがとうございました。"),
    ],
    ["ありすから発表します", true, cue("alice")],
    ["ぼぶ太です", true, cue("bob")], // 長い呼び名を先に見る
    // 長音のゆれ・カタカナとひらがなは同じに見る。
    ["リュージです", true, cue("ryu")],
    ["りゅじが話します", true, cue("ryu")],
    // 呼ぶ型。
    ["じゃあ次、ボブさんお願いします", true, cue("bob")],
    ["それでは次りゅうじさんどうぞ", false, cue("ryu")],
    // 弱い型（呼び名だけの文・「以上です」）。
    ["次、アリス。", false, cue("alice", "", "", true)],
    ["アリス", true, cue("alice", "", "", true)],
    [
      "今日は以上。以上です。",
      true,
      cue("(next)", "", "今日は以上。以上です。", true),
    ],
    [
      "以上です。ボブです、昨日は",
      false,
      cue("bob", "昨日は", "以上です。"),
    ],
    // 確定前は、続きで意味が変わりうる弱い型を待つ。
    ["アリス", false, null],
    ["以上です", false, null],
    ["次はアリスと一緒に", false, null],
    ["アリスが話し", false, null],
    // 文の途中・問いかけ・文の一部の「です」では移らない。
    ["担当はアリスです", true, null],
    ["アリスさんに聞いてください", true, null],
    ["ボブですが、それは違います", true, null],
    ["アリスですか", false, null],
    ["アリスですよね?", true, null],
    ["アリス?", true, null],
    ["3つ以上です", true, null],
    ["", true, null],
  ];
  for (const [text, final, want] of cases)
    assert.deepEqual(pick(voiceCue(text, m, { final })), want, text);
  // 確定前の文字の切り分け: 合図の終わりまでの文字数（句読点・空白を除く）。
  const said = "えー、はい、ボブです昨日は";
  const { upto } = voiceCue(said, m, { final: false })!;
  assert.equal(upto, 8);
  assert.equal(afterSpoken(said, upto), "昨日は");
  // 2 文字未満の呼び名は使わない。
  assert.equal(voiceCue("Aです", [{ login: "a", names: ["A"] }]), null);
});
