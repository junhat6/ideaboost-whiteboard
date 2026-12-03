import test from "node:test";
import assert from "node:assert/strict";
import type { Ledger, LedgerValues } from "../worker/coordinator.ts";
import {
  DailyScrumStore,
  FIELD_MAX,
  MEMOS_PER_PHASE_MAX,
  RETENTION_DAYS,
} from "../worker/daily-scrum.ts";
import { createWorker, dailyRoster } from "../worker/index.ts";
import {
  callNames,
  detectPhase,
  sheetRows,
  toTsv,
  stepPhase,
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
  assert.deepEqual(off.features, { ai: false, voice: false, github: false });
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
test("音声で『〇〇が話します』と言ったフェーズを選ぶ。呼ばれていなければ切り替えない", () => {
  const phases = [
    { key: "general", names: [] },
    {
      key: "junhat6",
      names: callNames({
        name: "服部 潤一",
        aliases: "純一、じゅんいち",
        login: "junhat6",
      }),
    },
    {
      key: "mame77",
      names: callNames({
        name: "豆",
        aliases: "まめ、こうた",
        login: "mame77",
      }),
    },
    { key: "teacher", names: [] },
  ];
  assert.equal(detectPhase("では純一が話します", phases), "junhat6");
  assert.equal(detectPhase("潤一さんお願いします", phases), "junhat6");
  assert.equal(
    detectPhase("ありがとうございます。次はこうた", phases),
    "mame77",
  );
  assert.equal(
    detectPhase("純一さんありがとう。次はまめさんお願いします", phases),
    "mame77",
  );
  assert.equal(
    detectPhase("では先生から講評をお願いします", phases),
    "teacher",
  );
  assert.equal(detectPhase("まず全体の連絡からです", phases), "general");
  assert.equal(
    detectPhase("昨日は純一とログイン画面を直しました", phases),
    null,
  );
  // 1 文字の呼び名（豆）は誤反応が多いので使わない。
  assert.equal(callNames({ name: "豆" }).includes("豆"), false);
});

test("管理簿の形: 日付・氏名・出欠・昨日・今日・困りごと。欠席は中身を空にし、改行は引用する", () => {
  const rows = sheetRows(
    "2026-12-03",
    [
      { login: "a", name: "A" },
      { login: "b", name: "B" },
      { login: "c", name: "C" },
    ],
    {
      a: { yesterday: "x", today: "y\nz", blockers: "", absent: false },
      b: { yesterday: "x", today: "y", blockers: "", absent: true },
    },
  );
  assert.equal(
    toTsv(rows),
    '2026/12/03\tA\t出席\tx\t"y\nz"\t\n2026/12/03\tB\t欠席\t\t\t\n2026/12/03\tC\t出席\t\t\t',
  );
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

test("音声の進行: 名前の読みを login から作り、読点・ひらがなでも呼べ、名前の無い「じゃあ次」で進む", async () => {
  const { callNames, detectPhase, detectNext, romajiKana, stripFillers } =
    await import("../web/daily-phrases.js");
  assert.equal(romajiKana("rion"), "リオン");
  assert.equal(romajiKana("okamoto"), "オカモト");
  // 読めない綴りは推測しない。
  assert.equal(romajiKana("noodle"), null);
  assert.equal(romajiKana("x"), null);
  assert.ok(callNames({ login: "rion0918" }).includes("リオン"));
  const phases = [
    { key: "rion0918", names: callNames({ login: "rion0918" }) },
    { key: "mame77", names: callNames({ login: "mame77" }) },
  ];
  assert.equal(
    detectPhase("で、次は、リオン。リオン選んで", phases),
    "rion0918",
  );
  assert.equal(detectPhase("つぎはりおんさん", phases), "rion0918");
  assert.equal(detectPhase("マメさんお願いします", phases), "mame77");
  assert.equal(detectPhase("次は台本を作ります", phases), null);
  assert.deepEqual(detectNext("えーっと、ないです。はい。じゃあ次。"), {
    next: true,
    before: "えーっと、ないです。はい。",
  });
  assert.deepEqual(detectNext("じゃあ、次の人お願いします"), {
    next: true,
    before: "",
  });
  // 発表の中の「次は〜」や、途中にある「次」では進まない。
  assert.equal(detectNext("次は台本を作ります。"), null);
  assert.equal(detectNext("じゃあ次。今日やることは発表です。"), null);
  // 発表の途中の「えーと、次に」「次。」「はい、次です」では進まない。
  for (const t of ["えーと、次に", "まあ次に。", "次。", "はい、次です。"])
    assert.equal(detectNext(t), null, t);
  assert.deepEqual(detectNext("じゃあ次いきます"), { next: true, before: "" });
  assert.deepEqual(detectNext("はい。次。"), { next: true, before: "" });
  // 前置きの無い「次いきます」は話題を次へ移す意味にもなるので進まない。
  assert.equal(detectNext("えーと、次いきます"), null);
  const rion = [
    {
      key: "rion0918",
      names: callNames({ login: "rion0918", aliases: "りおん、リオン" }),
    },
  ];
  for (const t of [
    "次、リオン",
    "じゃあ次、リオンさん",
    "次はリオンさんで",
    "次はりおんかな",
  ])
    assert.equal(detectPhase(t, rion), "rion0918", t);
  // 「次は」の後は名前で言い切ったときだけ（「次はこの機能」で kono さんに移らない）。
  const kono = [{ key: "kono", names: callNames({ login: "kono" }) }];
  assert.equal(detectPhase("次はこの機能を作ります", kono), null);
  assert.equal(detectPhase("次は、この。", kono), "kono");
  // 予備の言いよどみ消しは語の一部を消さない。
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
