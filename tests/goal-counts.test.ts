import test from "node:test";
import assert from "node:assert/strict";
import {
  GoalCountStore,
  goalKind,
  handleGoalIngest,
  INGEST_PATH,
} from "../worker/goal-counts.ts";
import { createWorker } from "../worker/index.ts";

function memory() {
  const map = new Map<string, unknown>();
  return {
    map,
    get: async <T>(key: string) => map.get(key) as T | undefined,
    put: async <T>(key: string, value: T) =>
      void map.set(key, structuredClone(value)),
    delete: async (key: string) => map.delete(key),
    list: async <T>({ prefix }: { prefix: string }) =>
      new Map([...map].filter(([k]) => k.startsWith(prefix)) as [string, T][]),
  };
}
const NOW = Date.parse("2026-12-08T03:00:00Z"); // JST 12:00
const uuid = (n: number) =>
  `01934f3a-0000-7000-8000-${String(n).padStart(12, "0")}`;
const SECRET = "s".repeat(40);
function api(store: GoalCountStore) {
  return () => ({
    recordGoal: (u: string, k: never, at: number) => store.record(u, k, at),
    backfillGoals: (d: never, b: string) => store.backfill(d, b),
  });
}
const post = (body: unknown, auth = `Bearer ${SECRET}`) =>
  new Request(`https://w.example${INGEST_PATH}`, {
    method: "POST",
    headers: { authorization: auth, "content-type": "application/json" },
    body: JSON.stringify(body),
  });

test("利用の数: 作成・招待・完了の画面だけを JST の日ごとに数え、同じイベントの送り直しは 1 回", async () => {
  assert.equal(goalKind("/rooms/:id/start"), "start");
  assert.equal(goalKind("/invite/:code"), "join");
  assert.equal(goalKind("/completed-rooms/:id"), "done");
  assert.equal(goalKind("/rooms/:id"), null);
  assert.equal(goalKind("/completed-rooms"), null);
  const storage = memory();
  const store = new GoalCountStore(storage, () => NOW);
  const env = { POSTHOG_INGEST_SECRET: SECRET };
  const send = async (body: unknown) =>
    (await handleGoalIngest(post(body), env, api(store))).json();
  // JST 0:30 は 12/08 の分（UTC では 12/07）。
  assert.equal(
    (
      await send({
        uuid: uuid(1),
        timestamp: "2026-12-07T15:30:00Z",
        path: "/rooms/:id/start",
      })
    ).result,
    "counted",
  );
  assert.equal(
    (
      await send({
        uuid: uuid(1),
        timestamp: "2026-12-07T15:30:00Z",
        path: "/rooms/:id/start",
      })
    ).result,
    "duplicate",
  );
  await send({
    uuid: uuid(2),
    timestamp: "2026-12-08T01:00:00Z",
    path: "/completed-rooms/:id",
  });
  assert.equal(
    (
      await send({
        uuid: uuid(3),
        timestamp: "2026-12-08T01:00:00Z",
        path: "/home",
      })
    ).result,
    "ignored",
  );
  // 3 日前のイベント・未来のイベントは数えない（埋め戻しで扱う）。
  assert.equal(
    (
      await send({
        uuid: uuid(4),
        timestamp: "2026-12-05T01:00:00Z",
        path: "/invite/:code",
      })
    ).result,
    "out_of_range",
  );
  // 人を特定できる値など、決めた形の外の項目は受け取らない。
  const extra = await handleGoalIngest(
    post({
      uuid: uuid(5),
      timestamp: "2026-12-08T01:00:00Z",
      path: "/invite/:code",
      distinct_id: "x",
    }),
    env,
    api(store),
  );
  assert.equal(extra.status, 400);
  const days = await store.recent(3);
  assert.deepEqual(days.at(-1), {
    day: "2026-12-08",
    start: 1,
    join: 0,
    done: 1,
  });
  assert.deepEqual(days[0], { day: "2026-12-06", start: 0, join: 0, done: 0 });
  // 保存されているのは数と uuid の控えだけ。
  assert.doesNotMatch(JSON.stringify([...storage.map]), /distinct|\/rooms/);
});

test("利用の数: 合言葉が無い・違う・未設定なら何も数えず閉じる。埋め戻しは開始前の日だけ", async () => {
  const store = new GoalCountStore(memory(), () => NOW);
  const body = {
    uuid: uuid(1),
    timestamp: "2026-12-08T01:00:00Z",
    path: "/rooms/:id/start",
  };
  assert.equal(
    (await handleGoalIngest(post(body), {}, api(store))).status,
    404,
  );
  assert.equal(
    (
      await handleGoalIngest(
        post(body),
        { POSTHOG_INGEST_SECRET: "short" },
        api(store),
      )
    ).status,
    404,
  );
  assert.equal(
    (
      await handleGoalIngest(
        post(body, "Bearer " + "t".repeat(40)),
        { POSTHOG_INGEST_SECRET: SECRET },
        api(store),
      )
    ).status,
    401,
  );
  assert.equal(
    (
      await handleGoalIngest(
        post(body, ""),
        { POSTHOG_INGEST_SECRET: SECRET },
        api(store),
      )
    ).status,
    401,
  );
  assert.equal((await store.recent(1))[0].start, 0);
  const r = await handleGoalIngest(
    post({
      before: "2026-12-08",
      backfill: [
        { day: "2026-12-07", start: 2, join: 3, done: 1 },
        { day: "2026-12-08", start: 9, join: 9, done: 9 },
      ],
    }),
    { POSTHOG_INGEST_SECRET: SECRET },
    api(store),
  );
  assert.deepEqual(await r.json(), { ok: true, days: 1 });
  const days = await store.recent(2);
  assert.deepEqual(days, [
    { day: "2026-12-07", start: 2, join: 3, done: 1 },
    { day: "2026-12-08", start: 0, join: 0, done: 0 },
  ]);
});

test("受け口は認証の前に 1 つの path の POST だけを扱い、ほかの経路は今までどおり認証を通る", async () => {
  const calls: string[] = [];
  const stub = {
    recordGoal: async () => (calls.push("record"), "counted"),
    backfillGoals: async () => 0,
  };
  const env = {
    APP_ORIGIN: "https://board.example",
    POSTHOG_INGEST_SECRET: SECRET,
    WORK_TRACE: { getByName: () => stub },
  } as never;
  const w = createWorker(async () => {
    calls.push("auth");
    throw Object.assign(new Error("denied"), {});
  });
  const ok = await w.fetch(
    post({
      uuid: uuid(1),
      timestamp: "2026-12-08T01:00:00Z",
      path: "/rooms/:id/start",
    }),
    env,
  );
  assert.equal(ok.status, 200);
  assert.deepEqual(calls, ["record"]);
  // 合言葉が違えば数えない。認証も呼ばない（ほかの経路へ進まない）。
  const bad = await w.fetch(post({}, "Bearer nope"), env);
  assert.equal(bad.status, 401);
  // ほかの path は、別ホストなら今までどおり hostname_not_allowed（認証もしない）。
  const other = await w.fetch(
    new Request("https://w.example/api/goal-counts"),
    env,
  );
  assert.equal(other.status, 403);
  assert.deepEqual(calls, ["record"]);
});
