// PBI の優先順の並べ替え（ADR 023）。GitHub の Project 順を偽物で持ち、送る移動・競合・結果不明・
// 書き込み停止・公開範囲・DO の経由を確かめる。
import test from "node:test";
import assert from "node:assert/strict";
import { createHandler } from "../server/github.mjs";
import {
  planLaneMove,
  validateLaneMove,
  laneMoveApplied,
} from "../server/lane-order.mjs";
import {
  MutationCoordinator,
  type Ledger,
  type LedgerValues,
} from "../worker/coordinator.ts";
import { createWorker } from "../worker/index.ts";
import { env, req } from "./github-fixture.mjs";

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
type Item = { id: string; content: string; number: number; type: string };
const item = (n: number, type = "PBI"): Item => ({
  id: "PVTI_" + n,
  content: "I" + n,
  number: n,
  type,
});
/** Project 3 の偽物。order は Project 全体（タスクを含む）の POSITION ASC。 */
function project(
  order: Item[],
  {
    moveFails = null as null | "network" | "rejected",
    applyOnFailure = false,
    afterMove = null as null | ((o: Item[]) => Item[]),
    isPrivate = false,
    readbackFails = false,
  } = {},
) {
  const calls: any[] = [];
  let current = [...order];
  const apply = (input: any) => {
    const moving = current.find((i) => i.id === input.itemId)!;
    current = current.filter((i) => i !== moving);
    const at = input.afterId
      ? current.findIndex((i) => i.id === input.afterId) + 1
      : 0;
    current.splice(at, 0, moving);
    if (afterMove) current = afterMove(current);
  };
  const fetch = async (url: string, opt: any) => {
    const body = opt.body ? JSON.parse(opt.body) : null;
    calls.push({ url, method: opt.method, body });
    if (url.includes("/access_tokens"))
      return Response.json({ token: "T", expires_at: "2099-01-01T00:00:00Z" });
    if (body?.query?.startsWith("mutation MoveLane")) {
      if (moveFails === "network") {
        if (applyOnFailure) apply(body.variables.input);
        throw new Error("network");
      }
      if (moveFails === "rejected")
        return Response.json({ message: "bad" }, { status: 422 });
      apply(body.variables.input);
      return Response.json({
        data: { updateProjectV2ItemPosition: { clientMutationId: null } },
      });
    }
    if (
      body?.query?.includes("query LaneOrder") &&
      readbackFails &&
      calls.some((c) => c.body?.query?.startsWith("mutation"))
    )
      return Response.json({ message: "unavailable" }, { status: 503 });
    if (body?.query?.includes("query LaneOrder")) {
      // 2 件ずつのページで、ページをまたいでも順を保つことも確かめる。
      const start = body.variables.after ? Number(body.variables.after) : 0;
      const page = current.slice(start, start + 2);
      return Response.json({
        data: {
          repository: { isPrivate },
          organization: {
            projectV2: {
              id: "PROJ",
              public: true,
              items: {
                nodes: page.map((i) => ({
                  id: i.id,
                  isArchived: false,
                  content: {
                    id: i.content,
                    number: i.number,
                    issueType: { name: i.type },
                    repository: { nameWithOwner: "engineer-first/idea-boost" },
                  },
                })),
                pageInfo: {
                  hasNextPage: start + 2 < current.length,
                  endCursor: String(start + 2),
                },
              },
            },
          },
        },
      });
    }
    throw new Error("unexpected " + url + " " + body?.query);
  };
  const handler = createHandler({ fetch: fetch as any });
  return {
    calls,
    handler,
    moves: () =>
      calls
        .filter((c) => c.body?.query?.startsWith("mutation"))
        .map((c) => c.body.variables.input),
    order: () => current.map((i) => i.number),
  };
}
const move = (
  n: number,
  direction: string,
  expectedOrder: string[],
  requestId = "lane_move_0123456789",
) => req(`/api/issues/${n}/position`, { direction, expectedOrder, requestId });
// Project の順: PBI 1, Task 10, PBI 2, Task 20, PBI 3（タスクは PBI の間に挟まっている）。
const base = () => [
  item(1),
  item(10, "Task"),
  item(2),
  item(20, "Task"),
  item(3),
];

test("上へは隣の PBI の直前の項目の後ろへ、下へは隣の PBI の後ろへ、先頭は afterId なしで送る", async () => {
  const up = project(base());
  let r = await up.handler(move(3, "up", ["I1", "I2", "I3"]), env);
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true, lanes: ["I1", "I3", "I2"] });
  assert.deepEqual(up.moves(), [
    { projectId: "PROJ", itemId: "PVTI_3", afterId: "PVTI_10" },
  ]);
  assert.deepEqual(up.order(), [1, 10, 3, 2, 20]);

  const top = project(base());
  r = await top.handler(move(2, "up", ["I1", "I2", "I3"]), env);
  assert.equal(r.status, 200);
  assert.deepEqual(top.moves(), [{ projectId: "PROJ", itemId: "PVTI_2" }]);
  assert.deepEqual(top.order(), [2, 1, 10, 20, 3]);

  const down = project(base());
  r = await down.handler(move(1, "down", ["I1", "I2", "I3"]), env);
  assert.equal(r.status, 200);
  assert.deepEqual(down.moves(), [
    { projectId: "PROJ", itemId: "PVTI_1", afterId: "PVTI_2" },
  ]);
  // 表示していない PBI（マイルストーン外など）を挟んでも、見えている隣と入れ替わる。
  const hidden = project(base());
  r = await hidden.handler(move(3, "up", ["I1", "I3"]), env);
  assert.equal(r.status, 200);
  assert.deepEqual(hidden.order(), [3, 1, 10, 2, 20]);
});

test("先頭へ（top）は表示中の先頭の PBI の直前へ送り、残りの PBI の相対順を保つ（#189）", async () => {
  // 先頭の PBI が Project の先頭なら afterId なし。
  const first = project(base());
  let r = await first.handler(move(3, "top", ["I1", "I2", "I3"]), env);
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true, lanes: ["I3", "I1", "I2"] });
  assert.deepEqual(first.moves(), [{ projectId: "PROJ", itemId: "PVTI_3" }]);
  assert.deepEqual(first.order(), [3, 1, 10, 2, 20]);
  // 表示していない PBI・タスクが先頭の前にあれば、それを追い越さない。
  const hidden = project(base());
  r = await hidden.handler(move(3, "top", ["I2", "I3"]), env);
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true, lanes: ["I3", "I2"] });
  assert.deepEqual(hidden.moves(), [
    { projectId: "PROJ", itemId: "PVTI_3", afterId: "PVTI_10" },
  ]);
  assert.deepEqual(hidden.order(), [1, 10, 3, 2, 20]);
  // 先頭の PBI はそれ以上動かせない。前提が違えば競合で、送らない。
  for (const [n, order, status, code] of [
    [1, ["I1", "I2", "I3"], 400, "lane_at_edge"],
    [3, ["I2", "I1", "I3"], 409, "conflict"],
  ] as const) {
    const p = project(base());
    r = await p.handler(move(n, "top", [...order]), env);
    assert.equal(r.status, status);
    assert.equal(((await r.json()) as any).error, code);
    assert.deepEqual(p.moves(), []);
  }
  // 送った後に別の並べ替えが重なれば、確定した結果として再取得を求める。
  const raced = project(base(), {
    afterMove: (o) => [
      ...o.filter((i) => i.number !== 1),
      o.find((i) => i.number === 1)!,
    ],
  });
  r = await raced.handler(move(2, "top", ["I1", "I2", "I3"]), env);
  assert.equal(r.status, 409);
  assert.equal(((await r.json()) as any).error, "lane_order_changed");
  // 結果不明は読み直して、未反映なら ambiguous のまま再送しない。
  const unknown = project(base(), { moveFails: "network" });
  r = await unknown.handler(move(3, "top", ["I1", "I2", "I3"]), env);
  assert.equal(r.status, 502);
  assert.equal(((await r.json()) as any).ambiguous, true);
  assert.equal(unknown.moves().length, 1);
});

test("表示中の順が Project と違えば（先に誰かが動かした）動かさずに競合を返す", async () => {
  const p = project(base());
  const r = await p.handler(move(3, "up", ["I2", "I1", "I3"]), env);
  assert.equal(r.status, 409);
  assert.equal(((await r.json()) as any).error, "conflict");
  assert.deepEqual(p.moves(), []);
  // Project に無くなった PBI を前提にしても同じ。
  const gone = project(base().filter((i) => i.number !== 2));
  assert.equal(
    (await gone.handler(move(3, "up", ["I1", "I2", "I3"]), env)).status,
    409,
  );
  assert.deepEqual(gone.moves(), []);
});

test("PBI 以外・端・前提に無い PBI は送らずに断る", async () => {
  for (const [n, dir, order, code] of [
    [10, "up", ["I1", "I10"], "lane_move_pbi_only"],
    [1, "up", ["I1", "I2"], "lane_at_edge"],
    [3, "down", ["I1", "I2", "I3"], "lane_at_edge"],
    [3, "up", ["I1", "I2"], "lane_not_expected"],
    [99, "up", ["I1", "I2"], "issue_not_in_project"],
  ] as const) {
    const p = project(base());
    const r = await p.handler(move(n, dir, [...order]), env);
    assert.equal(((await r.json()) as any).error, code, `${n} ${dir}`);
    assert.deepEqual(p.moves(), []);
  }
});

test("送った結果が不明なときは読み直し、反映済みなら成功・未反映なら結果不明として返す", async () => {
  const landed = project(base(), {
    moveFails: "network",
    applyOnFailure: true,
  });
  let r = await landed.handler(move(3, "up", ["I1", "I2", "I3"]), env);
  assert.equal(r.status, 200);

  const unknown = project(base(), { moveFails: "network" });
  r = await unknown.handler(move(3, "up", ["I1", "I2", "I3"]), env);
  const data = (await r.json()) as any;
  assert.equal(r.status, 502);
  assert.equal(data.ambiguous, true);
  assert.equal(unknown.moves().length, 1, "自動で再送しない");

  // GitHub が 4xx で断ったものは未反映が確定している。
  const rejected = project(base(), { moveFails: "rejected" });
  r = await rejected.handler(move(3, "up", ["I1", "I2", "I3"]), env);
  assert.equal(r.status, 502);
  assert.equal(((await r.json()) as any).ambiguous, false);
});

test("送った後に別の並べ替えが重なり順が違えば、確定した結果として再取得を求める", async () => {
  const p = project(base(), {
    // 同じ間に別の人が PBI 1 を末尾へ動かした。
    afterMove: (o) => [
      ...o.filter((i) => i.number !== 1),
      o.find((i) => i.number === 1)!,
    ],
  });
  const r = await p.handler(move(3, "up", ["I1", "I2", "I3"]), env);
  const data = (await r.json()) as any;
  assert.equal(r.status, 409);
  assert.equal(data.error, "lane_order_changed");
  assert.equal(data.ambiguous, false);
});

test("書き込み停止中と公開でない範囲では GitHub へ移動を送らない", async () => {
  const disabled = project(base());
  const r = await disabled.handler(move(3, "up", ["I1", "I2", "I3"]), {
    ...env,
    GITHUB_WRITES: "disabled",
  });
  assert.equal(r.status, 403);
  assert.deepEqual(disabled.calls, []);
  const hidden = project(base(), { isPrivate: true });
  const p = await hidden.handler(move(3, "up", ["I1", "I2", "I3"]), {
    ...env,
    AUTH_MODE: "public-temporary",
  });
  assert.equal(p.status, 403);
  assert.deepEqual(hidden.moves(), []);
});

test("入力の検査: 向き・前提の順・requestId・余計な項目を断る", () => {
  const ok = {
    direction: "up",
    expectedOrder: ["I1", "I2"],
    requestId: "lane_move_0123456789",
  };
  assert.equal(validateLaneMove(ok), ok);
  assert.equal(validateLaneMove({ ...ok, direction: "top" }).direction, "top");
  for (const bad of [
    { ...ok, direction: "left" },
    { ...ok, direction: "bottom" },
    { ...ok, expectedOrder: ["I1"] },
    { ...ok, expectedOrder: ["I1", "I1"] },
    { ...ok, expectedOrder: ["I1", "bad id"] },
    { ...ok, expectedOrder: Array.from({ length: 201 }, (_, i) => "I" + i) },
    { ...ok, requestId: "short" },
    { ...ok, afterId: "PVTI_1" },
  ])
    assert.throws(
      () => validateLaneMove(bad),
      JSON.stringify(bad).slice(0, 60),
    );
  const items = base().map((i) => ({
    itemId: i.id,
    contentId: i.content,
    archived: false,
    pbi: i.type === "PBI",
  }));
  assert.deepEqual(planLaneMove(items, ["I1", "I2"], "I2", "up"), {
    itemId: "PVTI_2",
    afterId: null,
  });
  assert.equal(laneMoveApplied(items, ["I1", "I2"], "I2", "up"), false);
});

test("Worker は並べ替えを Project 全体で 1 つの DO に送り、同じ requestId を再送しない", async () => {
  const p = project(base()),
    storage = new MemoryLedger(),
    coordinator = new MutationCoordinator(storage, (r) => p.handler(r, env));
  const names: string[] = [];
  const worker = createWorker(
    async () => ({ id: "owner", email: "member@example.com" }),
    () => {
      throw Error("DO bypass");
    },
  );
  const bindings = {
    ...env,
    APP_ORIGIN: "https://board.example",
    MUTATIONS: {
      getByName: (name: string) => {
        names.push(name);
        return coordinator;
      },
    },
    ASSETS: {},
  } as any;
  const request = () => move(3, "up", ["I1", "I2", "I3"]);
  assert.equal((await worker.fetch(request(), bindings)).status, 200);
  const again = await worker.fetch(request(), bindings);
  assert.equal(again.status, 409);
  assert.equal(
    ((await again.json()) as any).error,
    "request_already_processed",
  );
  assert.deepEqual(names, [
    "engineer-first/idea-boost:project-order",
    "engineer-first/idea-boost:project-order",
  ]);
  assert.equal(p.moves().length, 1);
  // 別の origin からは DO にも届かない。
  const evil = await worker.fetch(
    req(
      "/api/issues/3/position",
      {
        direction: "up",
        expectedOrder: ["I1", "I3"],
        requestId: "lane_move_evil_000001",
      },
      { origin: "https://evil.example" },
    ),
    bindings,
  );
  assert.equal(evil.status, 403);
  assert.equal(names.length, 2);
  // 形の誤りは DO の記録にも入れない。
  const invalid = await coordinator.fetch(
    req("/api/issues/3/position", { direction: "up", requestId: "x" }),
  );
  assert.equal(invalid.status, 400);
});

test("アーカイブ済みの PBI が表示に混ざっても比較から外し、afterId にも使わない", async () => {
  // Project: PBI 1, (アーカイブ済み) Task 10, PBI 2(アーカイブ済み), PBI 3
  const items = [
    { itemId: "A1", contentId: "I1", archived: false, pbi: true },
    { itemId: "A10", contentId: "I10", archived: true, pbi: false },
    { itemId: "A2", contentId: "I2", archived: true, pbi: true },
    { itemId: "A3", contentId: "I3", archived: false, pbi: true },
    { itemId: "A4", contentId: "I4", archived: false, pbi: true },
  ];
  // 画面は I2 を「Project 外の親」として前提に含めて送る。
  assert.deepEqual(planLaneMove(items, ["I1", "I2", "I3", "I4"], "I4", "up"), {
    itemId: "A4",
    afterId: "A1",
  });
  assert.throws(
    () => planLaneMove(items, ["I1", "I2", "I3"], "I3", "up"),
    /lane_archived/,
  );
  // 先頭へは、アーカイブ済みの行が先頭にあっても止めず、アーカイブされていない先頭の直前へ。
  assert.deepEqual(planLaneMove(items, ["I2", "I1", "I4"], "I4", "top"), {
    itemId: "A4",
    afterId: null,
  });
  assert.throws(
    () => planLaneMove(items, ["I1", "I2"], "I2", "top"),
    /lane_archived/,
  );
  assert.equal(laneMoveApplied(items, ["I2", "I1", "I3"], "I3", "top"), false);
  // 画面の先頭がアーカイブ済みなら、2 行目はサーバーでは先頭なので送らずに断る（書き込みなし）。
  assert.throws(
    () => planLaneMove(items, ["I2", "I3", "I4"], "I3", "top"),
    /lane_at_edge/,
  );
  // 送った後の読み直しまでに、上の表示中 PBI がすべてアーカイブされたら判定できない。
  // 例外を外へ出さず未反映として扱い、確定した失敗（400）に見せない。
  assert.equal(laneMoveApplied(items, ["I2", "I4"], "I4", "top"), false);
  // 読み直しで動かした PBI が先頭に来ていれば反映済み。
  assert.equal(laneMoveApplied(items, ["I3", "I1"], "I1", "top"), true);
  // 上へ動かす隣の直前がアーカイブ済みなら、さらに前の項目の後ろへ。無ければ先頭へ。
  assert.deepEqual(planLaneMove(items, ["I3", "I4"], "I4", "up"), {
    itemId: "A4",
    afterId: "A1",
  });
});

test("書き込みの後の読み直しに失敗したら、結果不明として返し再送しない", async () => {
  const p = project(base(), { readbackFails: true });
  const r = await p.handler(move(3, "up", ["I1", "I2", "I3"]), env);
  assert.equal(r.status, 502);
  const data = (await r.json()) as any;
  assert.equal(data.error, "readback_failed");
  assert.equal(data.ambiguous, true);
  assert.equal(p.moves().length, 1);
});
