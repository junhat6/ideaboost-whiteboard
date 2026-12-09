import test from "node:test";
import assert from "node:assert/strict";
import {
  BurnHistory,
  rebaseBurn,
  summarizeBurn,
  validateBurnSource,
  jstDay,
  nextJstDay,
  validSchoolDays,
  completedBurnTask,
  previousSchoolDay,
  dailyComments,
  dailyCommentSince,
  dailyStale,
  sprintStalls,
  sprintLeaves,
  sprintEnteredPbis,
} from "../worker/burndown.ts";
function fixture(sourceOverride?: () => Promise<Response>) {
  let now = Date.parse("2026-10-27T14:00:00Z"),
    status = 200;
  const data: any = {
    ok: true,
    scope: "view16",
    observedAt: new Date(now).toISOString(),
    milestones: [
      { number: 9, title: "Sprint 9", dueOn: "2026-10-28T00:00:00Z" },
    ],
    tasks: [
      {
        id: "a",
        parent: "p",
        estimate: 2,
        status: "作業中",
        complete: false,
        milestone: 9,
      },
      {
        id: "b",
        parent: "p",
        estimate: null,
        status: "未整理",
        complete: false,
        milestone: 9,
      },
    ],
  };
  const map = new Map<string, any>();
  let alarm = 0,
    reads = 0;
  const options: unknown[] = [];
  const storage: any = {
    get: async (k: string | string[]) =>
      Array.isArray(k)
        ? new Map(
            k
              .filter((key) => map.has(key))
              .map((key) => [key, structuredClone(map.get(key))]),
          )
        : map.get(k),
    put: async (k: string | Record<string, unknown>, v?: any) => {
      if (typeof k === "string") map.set(k, structuredClone(v));
      else
        for (const [key, value] of Object.entries(k))
          map.set(key, structuredClone(value));
    },
    delete: async (k: string | string[]) => {
      for (const key of Array.isArray(k) ? k : [k]) map.delete(key);
    },
    list: async ({ prefix }: any) =>
      new Map([...map].filter(([k]) => k.startsWith(prefix)).sort()),
    setAlarm: async (t: number) => {
      alarm = t;
    },
    getAlarm: async () => alarm || null,
    transaction: async (run: (tx: any) => Promise<unknown>) => {
      const before = structuredClone(map),
        previousAlarm = alarm;
      try {
        return await run(storage);
      } catch (error) {
        map.clear();
        for (const [key, value] of before) map.set(key, value);
        alarm = previousAlarm;
        throw error;
      }
    },
  };
  const history = new BurnHistory(
    storage,
    async (option) => {
      reads++;
      options.push(option);
      return sourceOverride
        ? sourceOverride()
        : Response.json(data, { status });
    },
    () => now,
  );
  return {
    history,
    data,
    map,
    get alarm() {
      return alarm;
    },
    get reads() {
      return reads;
    },
    options,
    set status(v: number) {
      status = v;
    },
    advance(ms: number) {
      now += ms;
      data.observedAt = new Date(now).toISOString();
    },
    consumeAlarm() {
      alarm = 0;
    },
    read: () =>
      history.fetch(new Request("https://test/api/burndown?milestone=9")),
  };
}
test("未設定を0見積と混同せず取消を成果から分ける", () => {
  const f = fixture();
  f.data.tasks.push({
    id: "c",
    parent: "p",
    estimate: 3,
    status: "見送り",
    complete: false,
    milestone: 9,
  });
  assert.deepEqual(summarizeBurn(f.data.tasks), {
    excludedChildren: 0,
    remainingHours: 2,
    estimatedHours: 2,
    unestimated: 1,
    estimated: 1,
    total: 2,
    cancelled: 1,
    // 見送りは取消として残り・全体から外したまま、別に数える（画面は残りに足す、2026-12-07）。
    deferred: 1,
    deferredHours: 3,
    // 見積の無い未完了（2026-12-09）。完了した未見積・見積のある作業は数えない。
    openUnestimated: 1,
  });
  // 見積の無い作業が完了すると数えず、見積の無い見送りは終わっていないので数える。
  const done = f.data.tasks.find((t: any) => t.estimate === null);
  assert.equal(
    summarizeBurn(
      f.data.tasks.map((t: any) =>
        t === done ? { ...t, status: "完了", complete: true } : t,
      ),
    ).openUnestimated,
    0,
  );
  assert.equal(
    summarizeBurn([
      ...f.data.tasks,
      {
        id: "d",
        parent: "p",
        estimate: null,
        status: "見送り",
        complete: false,
        milestone: 9,
      },
    ]).openUnestimated,
    2,
  );
  assert.equal(validateBurnSource(f.data), true);
  f.data.tasks[0].estimate = "2";
  assert.equal(validateBurnSource(f.data), false);
});
test("観測以後の追加・再見積・完了・reopenだけ履歴へ、過去点不変", async () => {
  const f = fixture();
  await f.read();
  f.advance(60000);
  f.data.tasks[0].estimate = 5;
  await f.read();
  f.advance(60000);
  f.data.tasks[0].status = "完了";
  f.data.tasks[0].complete = true;
  await f.read();
  f.advance(60000);
  f.data.tasks[0].status = "作業中";
  f.data.tasks[0].complete = false;
  const result: any = await (await f.read()).json();
  assert.deepEqual(
    [...f.map.entries()]
      .filter(([k]) => k.startsWith("observation:"))
      .map(([, v]) => v.summaries[9].remainingHours),
    [2, 5, 0, 5],
  );
  assert.deepEqual(result.schedule.schoolDays, [
    "2026-10-21",
    "2026-10-22",
    "2026-10-23",
    "2026-10-26",
    "2026-10-27",
    "2026-10-28",
  ]);
});
test("JST日次alarm、同日同内容は冪等、日跨ぎは新観測", async () => {
  const f = fixture();
  await f.read();
  await f.read();
  assert.equal(
    [...f.map.keys()].filter((k) => k.startsWith("observation:")).length,
    1,
  );
  assert.equal(jstDay(Date.parse("2026-10-27T15:00:00Z")), "2026-10-28");
  assert.equal(f.alarm, nextJstDay(Date.parse("2026-10-27T14:00:00Z")));
  f.advance(2 * 3600000);
  // A fired Durable Object alarm has already consumed its previous reservation.
  f.consumeAlarm();
  await f.history.alarm();
  assert.equal(
    [...f.map.keys()].filter((k) => k.startsWith("observation:")).length,
    2,
  );
});
test("取得失敗・不完全応答は偽ゼロを記録せず、失効時も履歴を保持して公開を遮断", async () => {
  const f = fixture();
  await f.read();
  f.status = 503;
  assert.equal((await f.read()).status, 503);
  assert.equal(
    [...f.map.keys()].filter((k) => k.startsWith("observation:")).length,
    1,
  );
  f.status = 200;
  f.data.tasks[0].estimate = undefined;
  assert.equal((await f.read()).status, 503);
  f.status = 403;
  assert.equal((await f.read()).status, 403);
  const stored = [...f.map].filter(([k]) => k.startsWith("observation:"));
  assert.equal(stored.length, 1);
  f.status = 200;
  f.data.tasks[0].estimate = 2;
  const recovered: any = await (await f.read()).json();
  assert.equal(recovered.observations.length, 1);
  assert.equal(recovered.observations[0].remainingHours, 2);
});
test("同時閲覧の公開確認と観測はsingleflight、日次上限は明示", async () => {
  const f = fixture();
  await Promise.all([f.read(), f.read(), f.read()]);
  assert.equal(f.reads, 1);
  for (let i = 0; i < 97; i++) {
    f.advance(1000);
    f.data.tasks[0].estimate = i;
    await f.read();
  }
  const result: any = await (await f.read()).json();
  assert.equal(result.recordingLimited, true);
  assert.equal(result.observations.length, 1);
  assert.equal(
    [...f.map.keys()].filter((k) => k.startsWith("observation:")).length,
    96,
  );
  assert.equal(result.current.remainingHours, 96);
});
test("存在しないスプリントを作業ゼロの正常結果にしない", async () => {
  const f = fixture();
  const r = await f.history.fetch(
    new Request("https://test/api/burndown?milestone=999"),
  );
  assert.equal(r.status, 404);
  assert.equal((await r.json()).error, "sprint_unavailable");
});
test("実handlerのoptional query失敗/不完全ページは既存履歴を消さず、復旧で再利用", async () => {
  const {
    fixture: githubFixture,
    env,
    req,
  } = await import("./github-fixture.mjs");
  const { createHandler } = await import("../server/github.mjs");
  const { webcrypto } = await import("node:crypto");
  const github = githubFixture({
    viewFilter: "type:PBI",
    parentInProject: true,
  });
  let mode = "ok";
  const config = {
    ...env,
    AUTH_MODE: "public-temporary",
    ESTIMATE_HOURS_READ_ENABLED: "true",
    ESTIMATE_HOURS_FIELD_ID: "123",
    ESTIMATE_HOURS_NODE_ID: "IFN_test",
    ESTIMATE_HOURS_PROJECT_FIELD_ID: "PVTF_test",
  };
  const field = {
    __typename: "ProjectV2Field",
    id: "PVTF_test",
    name: "Estimate Hours",
    dataType: "NUMBER",
    isIssueField: true,
    issueField: {
      __typename: "IssueFieldNumber",
      id: "IFN_test",
      fullDatabaseId: "123",
      name: "Estimate Hours",
      dataType: "NUMBER",
      visibility: "ALL",
    },
  };
  const handler = createHandler({
    crypto: webcrypto,
    fetch: async (url: any, opt: any) => {
      const q = opt.body ? JSON.parse(opt.body).query : "";
      if (mode === "optional-error" && q?.includes("hoursField:"))
        return Response.json({
          errors: [{ message: "temporarily unavailable" }],
        });
      const response = await github.fetch(url, opt),
        data = await response.json(),
        project = data.data?.organization?.projectV2;
      if (project && q?.includes("hoursField:"))
        project.hoursField = {
          ...field,
          issueField: {
            ...field.issueField,
            visibility: mode === "private" ? "ORG_ONLY" : "ALL",
          },
        };
      if (project && q?.includes("hoursValue:"))
        for (const item of project.items.nodes) item.hoursValue = null;
      if (project && q?.includes("BoardRowsFull") && mode === "bad-page")
        project.items = { nodes: [], pageInfo: {} };
      return Response.json(data, { status: response.status });
    },
  });
  const f = fixture(() => handler(req("/api/burndown"), config));
  assert.equal((await f.read()).status, 404); // Fixture milestone is 1; the observation is still recorded.
  const original = structuredClone([...f.map]);
  for (const failure of ["optional-error", "bad-page", "private"]) {
    mode = failure;
    const response = await f.history.fetch(
      new Request("https://test/api/burndown?milestone=1"),
    );
    assert.equal(response.status, failure === "private" ? 403 : 503);
    assert.deepEqual([...f.map], original);
  }
  mode = "ok";
  const recovered: any = await (
    await f.history.fetch(new Request("https://test/api/burndown?milestone=1"))
  ).json();
  assert.equal(recovered.observations.length, 1);
  assert.equal(recovered.current.unestimated, 1);
});
test("JST00:05の失敗した閲覧でも当日00:10のalarmを翌日に延期しない", async () => {
  const f = fixture();
  f.advance(65 * 60000);
  f.status = 503;
  assert.equal((await f.read()).status, 503);
  assert.equal(f.alarm, Date.parse("2026-10-27T15:10:00Z"));
  assert.equal(
    nextJstDay(Date.parse("2026-10-27T15:10:00Z")),
    Date.parse("2026-10-28T15:10:00Z"),
  );
});

const settingsRequest = (
  schoolDays: string[],
  expectedRevision = "0",
  requestId = crypto.randomUUID(),
  milestone = 9,
) =>
  new Request(`https://test/api/burndown/schedule?milestone=${milestone}`, {
    method: "POST",
    headers: { Origin: "https://test" },
    body: JSON.stringify({ schoolDays, expectedRevision, requestId }),
  });
test("学校日程は限定設定として永続保存、競合・同request・公開失効と既存履歴を保護", async () => {
  const f = fixture();
  const first: any = await (await f.read()).json();
  assert.equal(first.schedule.schoolDays.length, 6);
  const before = structuredClone(
    [...f.map].filter(([k]) => k.startsWith("observation:")),
  );
  const id = crypto.randomUUID(),
    days = ["2026-10-22", "2026-10-28"];
  const response = await f.history.fetch(settingsRequest(days, "0", id));
  assert.equal(response.status, 200);
  const saved: any = await response.json();
  assert.deepEqual((await (await f.read()).json()).schedule, saved.schedule);
  assert.deepEqual(
    await (await f.history.fetch(settingsRequest(days, "0", id))).json(),
    saved,
  );
  assert.equal(
    (await f.history.fetch(settingsRequest([], "0", id))).status,
    409,
  );
  assert.equal((await f.history.fetch(settingsRequest([], "0"))).status, 409);
  assert.deepEqual(
    [...f.map].filter(([k]) => k.startsWith("observation:")),
    before,
  );
  assert.equal(
    (await f.history.fetch(settingsRequest([], "0", crypto.randomUUID(), 999)))
      .status,
    404,
  );
  f.status = 403;
  assert.equal(
    (await f.history.fetch(settingsRequest([], saved.schedule.revision)))
      .status,
    403,
  );
  assert.deepEqual(f.map.get("school-days:9"), saved.schedule);
  f.status = 200;
  assert.equal(
    (await f.history.fetch(settingsRequest([], saved.schedule.revision)))
      .status,
    200,
  );
  assert.deepEqual((await (await f.read()).json()).schedule.schoolDays, []);
});
test("日程validationは実在日付/順序/重複/長さ/Originを限定する", async () => {
  for (const dates of [
    ["2026-02-30"],
    ["2026-10-21", "2026-10-21"],
    ["2026-10-22", "2026-10-21"],
    ["2026-01-01", "2026-12-31"],
    Array(61).fill("2026-10-21"),
  ])
    assert.equal(validSchoolDays(dates), false);
  assert.equal(validSchoolDays([]), true);
  assert.equal(validSchoolDays(["2026-10-21"]), true);
  const f = fixture();
  assert.equal(
    (await f.history.fetch(settingsRequest(["2026-02-30"]))).status,
    400,
  );
  assert.equal(
    (
      await f.history.fetch(
        new Request("https://test/api/burndown/schedule?milestone=9", {
          method: "POST",
          headers: { Origin: "https://evil.test" },
          body: "{}",
        }),
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await f.history.fetch(
        new Request("https://test/api/burndown/schedule?milestone=9", {
          method: "POST",
          headers: { Origin: "https://test" },
          body: "x".repeat(4097),
        }),
      )
    ).status,
    400,
  );
  assert.equal(f.reads, 0);
});
test("Status完了またはclosed-completedは残りから除き、not_planned/duplicate/見送りは成果にしない", () => {
  const f = fixture();
  const base = f.data.tasks[0];
  const cases = [
    { status: "完了", state: "OPEN", stateReason: null, complete: true },
    {
      status: "作業中",
      state: "CLOSED",
      stateReason: "COMPLETED",
      complete: true,
    },
    {
      status: "作業中",
      state: "OPEN",
      stateReason: "REOPENED",
      complete: false,
    },
    {
      status: "完了",
      state: "CLOSED",
      stateReason: "NOT_PLANNED",
      complete: false,
    },
    {
      status: "完了",
      state: "CLOSED",
      stateReason: "DUPLICATE",
      complete: false,
    },
    {
      status: "見送り",
      state: "CLOSED",
      stateReason: "COMPLETED",
      complete: false,
    },
  ];
  f.data.tasks = cases.map((v, i) => ({ ...base, ...v, id: String(i) }));
  assert.equal(validateBurnSource(f.data), true);
  for (const task of f.data.tasks)
    assert.equal(completedBurnTask(task), task.complete);
  const sum = summarizeBurn(f.data.tasks);
  assert.equal(sum.estimatedHours, 6);
  assert.equal(sum.remainingHours, 2);
  assert.equal(sum.cancelled, 3);
  f.data.tasks[1].complete = false;
  assert.equal(validateBurnSource(f.data), false);
});

test("重複closeは見送り同様に見積対象から除外し、過去の観測を書き換えない", async () => {
  const f = fixture();
  assert.equal((await f.read()).status, 200);
  f.advance(3600001);
  Object.assign(f.data.tasks[0], {
    state: "CLOSED",
    stateReason: "DUPLICATE",
  });
  const response = await f.read();
  assert.equal(response.status, 200);
  const result: any = await response.json();
  assert.equal(validateBurnSource(f.data), true);
  assert.equal(completedBurnTask(f.data.tasks[0]), false);
  assert.equal(result.current.remainingHours, 0);
  assert.equal(result.current.estimatedHours, 0);
  assert.equal(result.current.unestimated, 1);
  assert.equal(result.current.total, 1);
  assert.equal(result.current.cancelled, 1);
  assert.equal(result.observations.at(-1).remainingHours, 0);
  assert.equal(result.observations[0].remainingHours, 2);
  assert.equal(result.observations[0].day, "2026-10-27");
  assert.equal(
    (await f.history.fetch(settingsRequest(["2026-10-27", "2026-10-28"])))
      .status,
    200,
  );
  f.data.tasks[0].complete = true;
  assert.equal(validateBurnSource(f.data), false);
  f.data.tasks[0].status = "完了";
  assert.equal(validateBurnSource(f.data), false);
  f.data.tasks[0].complete = false;
  assert.equal(validateBurnSource(f.data), true);
  assert.equal(completedBurnTask(f.data.tasks[0]), false);
  f.data.tasks[0].stateReason = "UNKNOWN";
  assert.equal(validateBurnSource(f.data), false);
});

// 最新scope/weightと観測時の状態を混ぜて誤った成果を出さない契約を最小の純粋層で守る。
test("過去の完了を現在見積で控除し、reopen・scope離脱・取消・別milestoneを区別する", () => {
  const task = fixture().data.tasks[0];
  const basis = [
    { ...task, id: "a", estimate: 8 },
    { ...task, id: "b", estimate: 5 },
    {
      ...task,
      id: "cancel",
      estimate: 99,
      state: "CLOSED",
      stateReason: "DUPLICATE",
    },
    { ...task, id: "null", estimate: null },
    { ...task, id: "zero", estimate: 0 },
  ];
  const past = [
    {
      ...task,
      id: "a",
      estimate: 2,
      milestone: 8,
      status: "完了",
      complete: true,
    },
    { ...task, id: "b", estimate: 1 },
    { ...task, id: "removed", estimate: 40, status: "完了", complete: true },
  ];
  assert.equal(rebaseBurn(basis, past).remainingHours, 5);
  past[0] = { ...past[0], status: "作業中", complete: false };
  assert.equal(rebaseBurn(basis, past).remainingHours, 13);
});
test("欠落・破損snapshotを0や当時の残量で補完しない", () => {
  const basis = fixture().data.tasks;
  for (const snapshot of [
    undefined,
    null,
    {},
    [null],
    [{ id: "a", complete: true }],
  ])
    assert.equal(rebaseBurn(basis, snapshot).reason, "snapshot_unavailable");
  assert.equal(rebaseBurn(null, basis).reason, "basis_unavailable");
});
test("GETの再計算は保存済みsnapshotと日次summaryを変更せず、欠落snapshotはnull", async () => {
  const f = fixture();
  await f.read();
  const before = new Map(
    [...f.map].filter(
      ([k]) => k.startsWith("tasks:") || k.startsWith("observation:"),
    ),
  );
  f.advance(86400000);
  f.data.tasks[0].estimate = 9;
  f.data.tasks[0].status = "完了";
  f.data.tasks[0].complete = true;
  const response = (await (await f.read()).json()) as any;
  assert.deepEqual(
    response.rebase.observations.map((p: any) => p.remainingHours),
    [9, 0],
  );
  assert.deepEqual(
    response.observations.map((p: any) => p.remainingHours),
    [2, 0],
  );
  for (const [key, value] of before) assert.deepEqual(f.map.get(key), value);
  const snapshotKey = [...before.keys()].find((key) =>
    key.startsWith("tasks:"),
  )!;
  f.map.set(snapshotKey, []);
  const truncated = (await (await f.read()).json()) as any;
  assert.equal(
    truncated.rebase.observations[0].remainingHours,
    null,
    "shape-validでも保存summaryと不一致なら欠測",
  );
  f.map.delete(snapshotKey);
  const missing = (await (await f.read()).json()) as any;
  assert.equal(missing.rebase.observations[0].remainingHours, null);
  assert.equal(missing.rebase.observations[0].reason, "snapshot_unavailable");
  assert.equal(missing.observations[0].remainingHours, 2);
});

// 当時不在の対象を置く投影と、記録全体の欠測を混同すると偽の成果が生じる。
test("有効snapshotに不在の現在Issueは未完了として加算するが、snapshot欠測は空白", () => {
  const task = fixture().data.tasks[0];
  const basis = [
    { ...task, id: "known", pbi: "P1", estimate: 5 },
    { ...task, id: "added", pbi: "P2", estimate: 8 },
  ];
  const past = [
    { ...task, id: "known", estimate: 1, status: "完了", complete: true },
  ];
  assert.deepEqual(rebaseBurn(basis, past), {
    remainingHours: 8,
    deferredHours: 0,
    unknownTasks: 0,
    assumedIncompleteTasks: 1,
    reason: null,
    byPbi: {
      P1: { remainingHours: 0, assumedIncompleteTasks: 0, deferredHours: 0 },
      P2: { remainingHours: 8, assumedIncompleteTasks: 1, deferredHours: 0 },
    },
  });
  // 見送りの見積は観測の時点によらず deferredHours として返し、PBI 別にも分ける。
  const deferredBasis = [
    ...basis,
    { ...task, id: "dropped", pbi: "P2", estimate: 3, status: "見送り" },
  ];
  const deferred = rebaseBurn(deferredBasis, past);
  assert.equal(deferred.remainingHours, 8);
  assert.equal(deferred.deferredHours, 3);
  assert.equal(deferred.byPbi!.P2.deferredHours, 3);
  assert.equal(
    rebaseBurn([{ ...basis[0], pbi: undefined }], past).byPbi,
    null,
    "PBIを持たない記録はPBI別に推測で割り当てない",
  );
  assert.equal(
    rebaseBurn(basis, []).remainingHours,
    13,
    "有効な空snapshotも全体欠測と区別",
  );
  assert.equal(rebaseBurn(basis, undefined).remainingHours, null);
  assert.equal(
    rebaseBurn(basis, [{ ...past[0], complete: false }]).remainingHours,
    null,
    "矛盾した不完全snapshotを不在扱いしない",
  );
});

test("デイリー差分は前の学校日の最終観測と比べ、観測が無い日は断定しない", async () => {
  const f = fixture();
  // JST 10/27 の観測。前の学校日 10/26 は未観測なので changes は null。
  let result: any = await (await f.read()).json();
  assert.deepEqual(result.daily, {
    day: "2026-10-26",
    basis: "school-days",
    observedAt: null,
    changes: null,
  });
  // 同じ日のうちに動いた分も「前日の最終観測」に含める（10/27 の最終は完了前の a）。
  f.advance(60000);
  f.data.tasks[1].status = "作業中";
  await f.read();
  const lastOfDay = f.data.observedAt;
  // JST 10/28 へ。a は完了、b はそのまま、c は追加、見送りの d は印を付けない。
  f.advance(86400000);
  f.data.tasks[0].status = "完了";
  f.data.tasks[0].complete = true;
  f.data.tasks.push(
    {
      id: "c",
      parent: "p",
      estimate: 1,
      status: "未整理",
      complete: false,
      milestone: 9,
    },
    {
      id: "d",
      parent: "p",
      estimate: 1,
      status: "見送り",
      complete: false,
      milestone: 9,
    },
  );
  result = await (await f.read()).json();
  assert.equal(result.daily.day, "2026-10-27");
  assert.equal(result.daily.observedAt, lastOfDay);
  assert.deepEqual(result.daily.changes, {
    a: { kind: "completed", from: "作業中" },
    c: { kind: "added", from: null },
  });
  // Status だけの移動。
  f.advance(86400000);
  f.data.tasks[1].status = "レビュー中";
  result = await (await f.read()).json();
  assert.equal(result.daily.day, "2026-10-28");
  assert.deepEqual(result.daily.changes, {
    b: { kind: "moved", from: "作業中" },
  });
  // 保存 summary と合わない snapshot（切り詰め）は使わない。
  const key = [...f.map.keys()].find((k) =>
    k.startsWith("tasks:observation:2026-10-28:"),
  )!;
  f.map.set(key, f.map.get(key).slice(1));
  f.advance(60000);
  result = await (await f.read()).json();
  assert.equal(result.daily.changes, null);
  assert.equal(result.daily.observedAt, null);
});

test("学校日程が無いときは今日より前で最後に観測した日を前日とする", () => {
  assert.deepEqual(
    previousSchoolDay("2026-11-30", [], ["2026-11-26", "2026-11-27"]),
    {
      day: "2026-11-27",
      basis: "observed",
    },
  );
  assert.deepEqual(
    previousSchoolDay(
      "2026-11-30",
      ["2026-11-25", "2026-11-30"],
      ["2026-11-27"],
    ),
    {
      day: "2026-11-25",
      basis: "school-days",
    },
  );
  assert.deepEqual(previousSchoolDay("2026-11-30", [], []), {
    day: null,
    basis: "observed",
  });
});

test("途中で Sprint に入った作業は初日の記録と比べ、記録が無い・壊れたときは断定しない", async () => {
  const f = fixture();
  // 正式な割当期間が無い Sprint では基準を決められない。
  let result: any = await (await f.read()).json();
  assert.equal(result.entered, null);
  // JST 10/27 00:00 開始。初日の記録が基準。初日のうちに入れた c はプランニング分として計画に含む。
  f.data.milestones[0].assignmentWindow = {
    policy: "sprint-v2-exclusive-jst",
    startAt: "2026-10-26T15:00:00.000Z",
    endAt: "2026-11-02T15:00:00.000Z",
  };
  f.advance(60000);
  f.data.tasks.push({
    id: "c",
    parent: "p",
    estimate: 1,
    status: "未整理",
    complete: false,
    milestone: 9,
  });
  result = await (await f.read()).json();
  assert.deepEqual(result.entered, {
    planDay: "2026-10-27",
    baselineDay: "2026-10-27",
    baselineAt: f.data.observedAt,
    ids: [],
    // 観測に PBI の紐付けが無いので、途中で入れた PBI の候補は推測しない（#176）。
    pbis: null,
  });
  const baselineAt = f.data.observedAt;
  // 翌日: 既存 Issue を Sprint に入れた e と、見送りの d。d は数えない。
  f.advance(86400000);
  f.data.tasks.push(
    {
      id: "e",
      parent: "p",
      estimate: 1,
      status: "未整理",
      complete: false,
      milestone: 9,
    },
    {
      id: "d",
      parent: "p",
      estimate: 1,
      status: "見送り",
      complete: false,
      milestone: 9,
    },
  );
  result = await (await f.read()).json();
  assert.equal(result.entered.baselineAt, baselineAt);
  assert.deepEqual(result.entered.ids, ["e"]);
  // 基準の snapshot が保存 summary と合わなければ null（全件を「途中で入った」にしない）。
  const key = f.map.get("day:2026-10-27").snapshotKey;
  const saved = f.map.get(key);
  f.map.set(key, saved.slice(1));
  result = await (await f.read()).json();
  assert.equal(result.entered, null);
  f.map.set(key, saved);
  // 開始 10/25 の後の最初の学校日 10/26 が初日。その日の記録が無ければ、基準の日付を分けて返す。
  f.data.milestones[0].assignmentWindow.startAt = "2026-10-24T15:00:00.000Z";
  result = await (await f.read()).json();
  assert.equal(result.entered.planDay, "2026-10-26");
  assert.equal(result.entered.baselineDay, "2026-10-27");
});

test("新しいコメントは前の学校日の最終観測より後の最終コメントだけ、読めなければ断定しない", () => {
  const tasks: any[] = [
    { id: "a", status: "作業中" },
    { id: "b", status: "作業中" },
    { id: "c", status: "作業中" },
    { id: "x", status: "見送り" },
  ];
  const since = "2026-10-27T09:00:00Z";
  assert.deepEqual(
    dailyComments(
      tasks,
      {
        a: "2026-10-27T09:00:01Z",
        b: "2026-10-27T09:00:00Z",
        c: null,
        x: "2026-10-28T00:00:00Z",
      },
      since,
    ),
    ["a"],
  );
  // 1 件でも時刻が無い・観測が無い・読めないときは 0 件と断定しない。
  assert.equal(dailyComments(tasks, { a: null, b: null }, since), null);
  assert.equal(dailyComments(tasks, { a: null, b: null, c: null }, null), null);
  assert.equal(dailyComments(tasks, null, since), null);
  // 基準は前の学校日の JST の終わり。観測が無ければ基準を返さない（新着と断定しない）。
  assert.equal(
    dailyCommentSince("2026-10-27", true),
    "2026-10-27T15:00:00.000Z",
  );
  assert.equal(dailyCommentSince("2026-10-27", false), null);
});

test("comments=1 の GET だけ最終コメントを頼み、コメント時刻は観測の記録を増やさない", async () => {
  const f = fixture();
  await f.read();
  f.advance(86400000);
  f.data.commentActivity = { a: f.data.observedAt, b: null };
  let result: any = await (await f.read()).json();
  assert.equal(Object.hasOwn(result.daily, "comments"), false);
  assert.equal(Object.hasOwn(result.daily, "commentsSince"), false);
  assert.deepEqual(f.options, [undefined, undefined]);
  const recorded = () =>
    [...f.map.keys()].filter((k) => k.startsWith("observation:")).length;
  const before = recorded();
  f.advance(60000);
  f.data.commentActivity = { a: f.data.observedAt, b: null };
  result = await (
    await f.history.fetch(
      new Request("https://test/api/burndown?milestone=9&comments=1"),
    )
  ).json();
  assert.deepEqual(f.options.at(-1), { comments: true });
  assert.deepEqual(result.daily.comments, ["a"]);
  // 詳細の「新着」（#171）は付箋の強調と同じ基準（前の学校日の JST の終わり）を受け取る。
  assert.equal(
    Date.parse(result.daily.commentsSince),
    Date.parse(`${result.daily.day}T00:00:00+09:00`) + 86400000,
  );
  // 署名にコメント時刻を入れないので、Status が同じなら観測は増えない。
  assert.equal(recorded(), before);
  // 形が壊れていれば null（「読めない」）。観測そのものは失敗させない。
  f.advance(60000);
  f.data.commentActivity = { a: "not-a-date", b: null };
  const response = await f.history.fetch(
    new Request("https://test/api/burndown?milestone=9&comments=1"),
  );
  assert.equal(response.status, 200);
  assert.equal((await response.json()).daily.comments, null);
});

test("停滞は前の学校日から遡って同じ Status が続いた学校日だけ数え、観測の欠けた日より前を推測しない", () => {
  const task = (id: string, status: string, complete = false): any => ({
    id,
    parent: "p",
    estimate: 1,
    status,
    complete,
    milestone: 9,
  });
  const now = [
    task("a", "作業中"),
    task("b", "作業中"),
    task("c", "レビュー中"),
    task("d", "見送り"),
    task("e", "完了", true),
    task("f", "作業中"),
  ];
  const day = (d: string, tasks: any[] | null) => ({ day: d, tasks });
  const history = [
    day("2026-10-27", [
      task("a", "作業中"),
      task("b", "壁打ち中"),
      task("c", "レビュー中"),
      task("d", "見送り"),
      task("e", "完了", true),
      task("f", "作業中"),
    ]),
    day("2026-10-26", [
      task("a", "作業中"),
      task("b", "作業中"),
      task("c", "レビュー中"),
      task("d", "見送り"),
      task("e", "完了", true),
    ]),
    day("2026-10-23", null),
    day("2026-10-22", [task("a", "作業中"), task("c", "レビュー中")]),
  ];
  // a・c は 10/26 まで同じ（10/23 は観測が無いのでそこで止める）。b は前日に動いた、
  // f は 10/26 に無かったので 1 日。見送り・完了は数えない。
  assert.deepEqual(dailyStale(now, history), {
    a: { days: 2, since: "2026-10-26" },
    c: { days: 2, since: "2026-10-26" },
  });
  // 前の学校日の観測が無ければ断定しない。遡る日が無ければ空。
  assert.equal(dailyStale(now, [day("2026-10-27", null)]), null);
  assert.equal(dailyStale(now, []), null);
});

test("comments=1 の GET は前の学校日から遡った観測で停滞を返し、通常の GET には足さない", async () => {
  const f = fixture();
  const daily = async () =>
    (
      await (
        await f.history.fetch(
          new Request("https://test/api/burndown?milestone=9&comments=1"),
        )
      ).json()
    ).daily;
  // JST 10/27 だけ観測済み: 前の学校日 10/26 は未観測なので null。
  assert.equal((await daily()).stale, null);
  // 10/28: 前の学校日 10/27 の 1 日だけでは停滞にしない。
  f.advance(86400000);
  assert.deepEqual((await daily()).stale, {});
  // 10/29: a は 10/27・10/28 と作業中のまま（2 学校日）。b は 10/29 に動いたので外す。
  f.advance(86400000);
  f.data.tasks[1].status = "作業中";
  assert.deepEqual((await daily()).stale, {
    a: { days: 2, since: "2026-10-27" },
  });
  const plain: any = await (await f.read()).json();
  assert.equal(Object.hasOwn(plain.daily, "stale"), false);
});

test("途中で Sprint から抜けた作業は基準の記録と今の観測の差で分け、#番号は保存しない", async () => {
  const f = fixture();
  f.data.milestones[0].assignmentWindow = {
    policy: "sprint-v2-exclusive-jst",
    startAt: "2026-10-26T15:00:00.000Z",
    endAt: "2026-11-02T15:00:00.000Z",
  };
  f.data.milestones.push({ number: 10, title: "Sprint 10", dueOn: null });
  f.data.tasks.push(
    {
      id: "c",
      parent: "p",
      estimate: 1,
      status: "未整理",
      complete: false,
      milestone: 9,
    },
    {
      id: "x",
      parent: "p",
      estimate: 1,
      status: "見送り",
      complete: false,
      milestone: 9,
    },
  );
  f.data.refs = { a: 11, b: 12, c: 13, x: 14 };
  let result: any = await (await f.read()).json();
  assert.deepEqual(result.left.items, []);
  // 翌日: a は次の Sprint へ、b は見送り、c は観測から消えた。基準で見送りの x は数えない。
  f.advance(86400000);
  f.data.tasks = [
    { ...f.data.tasks[0], milestone: 10 },
    { ...f.data.tasks[1], status: "見送り" },
    f.data.tasks[3],
  ];
  f.data.refs = { a: 11, b: 12, x: 14 };
  result = await (await f.read()).json();
  assert.equal(result.left.planDay, "2026-10-27");
  assert.equal(result.left.baselineDay, "2026-10-27");
  assert.deepEqual(result.left.items, [
    { id: "a", kind: "moved", number: 11, milestone: 10 },
    { id: "b", kind: "cancelled", number: 12 },
    { id: "c", kind: "out", number: null },
  ]);
  // #番号は応答の表示にだけ使い、snapshot には入れない。
  for (const value of f.map.values())
    assert.ok(!JSON.stringify(value).includes('"refs"'));
  // 壊れた refs は番号を出さないだけで、観測は失敗にしない。
  f.data.refs = { a: "11", b: -1 };
  result = await (await f.read()).json();
  assert.deepEqual(
    result.left.items.map((i: any) => i.number),
    [null, null, null],
  );
  // 割当期間の無い Sprint では基準を決められない。
  delete f.data.milestones[0].assignmentWindow;
  result = await (await f.read()).json();
  assert.equal(result.left, null);
});

// #174: 初日の記録に無く、その後の日別の記録で Sprint に入り、今は抜けた作業を transient で返す。
test("初日より後に入れて抜いた作業は日別の記録から transient で返し、今も Sprint にある作業や見送りは数えない", () => {
  const task = (id: string, milestone = 9, status = "未整理"): any => ({
    id,
    parent: "p",
    estimate: 1,
    status,
    complete: false,
    milestone,
  });
  const refs = new Map([
    ["d", 41],
    ["e", 42],
  ]);
  const items = sprintLeaves(
    9,
    // 今: d は Sprint 10 へ、e は見送り、f は観測に無い、g は今も Sprint 9、a は基準からある。
    [task("a"), task("d", 10), task("e", 9, "見送り"), task("g")],
    [task("a")],
    refs,
    [
      [task("a"), task("d"), task("g"), task("h", 9, "見送り")],
      null, // 記録の無い日は読まない
      [task("a"), task("e"), task("f"), task("k", 10)],
    ],
  );
  assert.deepEqual(items, [
    { id: "d", kind: "moved", number: 41, milestone: 10, transient: true },
    { id: "e", kind: "cancelled", number: 42, transient: true },
    { id: "f", kind: "out", number: null, transient: true },
  ]);
  // 日別の記録を渡さなければ従来どおり（基準からの差だけ）。
  assert.deepEqual(sprintLeaves(9, [task("a", 10)], [task("a")], refs), [
    { id: "a", kind: "moved", number: null, milestone: 10 },
  ]);
});

test("応答の left は基準より後の日別の記録で入って抜けた作業も返す", async () => {
  const f = fixture();
  f.data.milestones[0].dueOn = "2026-11-03T00:00:00Z";
  f.data.milestones[0].assignmentWindow = {
    policy: "sprint-v2-exclusive-jst",
    startAt: "2026-10-26T15:00:00.000Z",
    endAt: "2026-11-02T15:00:00.000Z",
  };
  f.data.milestones.push({ number: 10, title: "Sprint 10", dueOn: null });
  let result: any = await (await f.read()).json();
  assert.deepEqual(result.left.items, []);
  // 10/28: d を Sprint 9 へ入れる（初日の記録には無い）。
  f.advance(86400000);
  f.data.tasks.push({
    id: "d",
    parent: "p",
    estimate: 1,
    status: "未整理",
    complete: false,
    milestone: 9,
  });
  f.data.refs = { d: 21 };
  result = await (await f.read()).json();
  assert.deepEqual(result.left.items, []);
  assert.deepEqual(result.entered.ids, ["d"]);
  // 10/29: d を Sprint 10 へ移した。今の観測とだけ比べると見えないが、10/28 の記録から拾う。
  f.advance(86400000);
  f.data.tasks[2] = { ...f.data.tasks[2], milestone: 10 };
  result = await (await f.read()).json();
  assert.deepEqual(result.left.items, [
    { id: "d", kind: "moved", number: 21, milestone: 10, transient: true },
  ]);
  assert.deepEqual(result.entered.ids, []);
});

test("Sprint 中の停滞は Doing・Wait の同じ Status が続いた最長の区間を返し、観測の欠けた日をまたがない", () => {
  const task = (id: string, status: string, complete = false): any => ({
    id,
    parent: "p",
    estimate: 1,
    status,
    complete,
    milestone: 9,
  });
  const day = (d: string, tasks: any[] | null) => ({ day: d, tasks });
  const stalls = sprintStalls([
    day("2026-10-26", [
      task("a", "作業中"),
      task("b", "レビュー中"),
      task("c", "未整理"),
      task("d", "作業中"),
      task("e", "見送り"),
    ]),
    day("2026-10-27", [
      task("a", "作業中"),
      task("b", "レビュー中"),
      task("c", "未整理"),
      task("d", "作業中"),
      task("e", "見送り"),
    ]),
    day("2026-10-28", [
      task("a", "作業中"),
      task("b", "レビュー中"),
      task("c", "未整理"),
      task("d", "作業中"),
      task("e", "見送り"),
    ]),
    // 観測の無い日はそこで数えるのをやめる（d は 10/26〜10/28 の 2 日で数える）。
    day("2026-10-29", null),
    day("2026-10-30", [
      task("a", "完了", true),
      task("b", "レビュー中"),
      task("c", "未整理"),
      task("d", "作業中"),
      task("e", "見送り"),
    ]),
    day("2026-11-02", [
      task("b", "レビュー中"),
      task("c", "未整理"),
      task("d", "作業中"),
      task("e", "見送り"),
    ]),
  ]);
  // a は 10/28 まで 2 日で完了。b はレビュー中のまま 10/28 まで 2 日、欠けた日の後に 1 日（短い方は捨てる）。
  // 未整理（ToDo）と見送りは停滞に数えない。
  assert.deepEqual(stalls, [
    {
      id: "a",
      status: "作業中",
      days: 2,
      since: "2026-10-26",
      until: "2026-10-28",
      ongoing: false,
    },
    {
      id: "b",
      status: "レビュー中",
      days: 2,
      since: "2026-10-26",
      until: "2026-10-28",
      ongoing: false,
    },
    {
      id: "d",
      status: "作業中",
      days: 2,
      since: "2026-10-26",
      until: "2026-10-28",
      ongoing: false,
    },
  ]);
  // Status が変われば数え直し、今も続いていれば ongoing。1 日だけ同じなら停滞にしない。
  assert.deepEqual(
    sprintStalls([
      day("2026-10-26", [task("a", "作業中"), task("b", "作業中")]),
      day("2026-10-27", [task("a", "レビュー中"), task("b", "作業中")]),
      day("2026-10-28", [task("a", "レビュー中"), task("b", "レビュー中")]),
      day("2026-10-29", [task("a", "レビュー中"), task("b", "レビュー中")]),
    ]),
    [
      {
        id: "a",
        status: "レビュー中",
        days: 2,
        since: "2026-10-27",
        until: "2026-10-29",
        ongoing: true,
      },
    ],
  );
  assert.deepEqual(sprintStalls([]), []);
});

test("GET は初日以降の記録と今の観測から Sprint 中の停滞を返し、基準が無ければ断定しない", async () => {
  const f = fixture();
  // 割当期間が無ければ基準を決められない。
  let result: any = await (await f.read()).json();
  assert.equal(result.stalls, null);
  f.data.milestones[0].assignmentWindow = {
    policy: "sprint-v2-exclusive-jst",
    startAt: "2026-10-26T15:00:00.000Z",
    endAt: "2026-11-02T15:00:00.000Z",
  };
  f.data.refs = { a: 11, b: 12 };
  // 10/31・11/1 は休み。
  f.map.set("school-days:9", {
    schoolDays: [
      "2026-10-27",
      "2026-10-28",
      "2026-10-29",
      "2026-10-30",
      "2026-11-02",
    ],
    revision: "1",
  });
  result = await (await f.read()).json();
  assert.deepEqual(result.stalls, { planDay: "2026-10-27", items: [] });
  // 10/29: a は 10/27 から作業中のまま 2 学校日。b は未整理なので数えない。
  f.advance(86400000);
  await f.read();
  f.advance(86400000);
  result = await (await f.read()).json();
  assert.deepEqual(result.stalls.items, [
    {
      id: "a",
      status: "作業中",
      days: 2,
      since: "2026-10-27",
      until: "2026-10-29",
      ongoing: true,
      number: 11,
    },
  ]);
  // 10/30: 今は動いた。区間は残り、今も続いてはいない。
  f.advance(86400000);
  f.data.tasks[0].status = "レビュー中";
  result = await (await f.read()).json();
  assert.equal(result.stalls.items[0].ongoing, false);
  assert.equal(result.stalls.items[0].until, "2026-10-29");
  // 休みの日に開いても、休みの日を学校日に数えない。11/2 に今の観測で続きを数える。
  f.data.tasks[0].status = "作業中";
  f.data.tasks.push({
    id: "c",
    parent: "p",
    estimate: 1,
    status: "レビュー中",
    complete: false,
    milestone: 9,
  });
  f.advance(86400000);
  result = await (await f.read()).json();
  assert.equal(result.stalls.items.length, 1);
  f.advance(2 * 86400000);
  result = await (await f.read()).json();
  // c は 10/31（休み）に入れたので 11/2 の 1 日だけ。数えない。
  assert.deepEqual(
    result.stalls.items.map((i: any) => i.id),
    ["a"],
  );
});

const dailyRequest = (
  body: Record<string, unknown>,
  origin = "https://test",
  path = "https://test/api/burndown/daily",
) =>
  new Request(path, {
    method: "POST",
    headers: { Origin: origin },
    body: JSON.stringify(body),
  });
test("デイリーの時間（#156）は今の割当期間の Sprint にその日の 1 件で残り、同じ日は長いほう・同 request は同じ結果", async () => {
  const f = fixture();
  const valid = {
    durationMs: 17 * 60000,
    done: 5,
    total: 6,
  };
  // 割当期間の中に Sprint が無ければ残さない（未来の Sprint に付けない）。
  assert.equal(
    (
      await f.history.fetch(
        dailyRequest({ ...valid, requestId: crypto.randomUUID() }),
      )
    ).status,
    404,
  );
  f.data.milestones[0].assignmentWindow = {
    policy: "sprint-v2-exclusive-jst",
    startAt: "2026-10-26T15:00:00.000Z",
    endAt: "2026-11-02T15:00:00.000Z",
  };
  let result: any = await (await f.read()).json();
  assert.deepEqual(result.dailyLog, { limitMs: 15 * 60000, items: [] });
  const id = crypto.randomUUID();
  const first: any = await (
    await f.history.fetch(dailyRequest({ ...valid, requestId: id }))
  ).json();
  const entry = { day: "2026-10-27", ...valid };
  assert.deepEqual(first, { ok: true, milestone: 9, entry });
  // 同じ requestId は同じ結果。中身が違えば 409。
  assert.deepEqual(
    await (
      await f.history.fetch(dailyRequest({ ...valid, requestId: id }))
    ).json(),
    first,
  );
  assert.equal(
    (
      await f.history.fetch(
        dailyRequest({ ...valid, durationMs: 120000, requestId: id }),
      )
    ).status,
    409,
  );
  // 同じ日の短い計測（押し直し）では上書きしない。長ければ置き換える。
  const short: any = await (
    await f.history.fetch(
      dailyRequest({
        ...valid,
        durationMs: 120000,
        requestId: crypto.randomUUID(),
      }),
    )
  ).json();
  assert.deepEqual(short.entry, entry);
  await f.history.fetch(
    dailyRequest({
      durationMs: 18 * 60000,
      done: 6,
      total: 6,
      requestId: crypto.randomUUID(),
    }),
  );
  // 次の日は別の 1 件。GET は日付の古い順に返す。
  f.advance(86400000);
  await f.history.fetch(
    dailyRequest({
      durationMs: 9 * 60000,
      done: 6,
      total: 6,
      requestId: crypto.randomUUID(),
    }),
  );
  result = await (await f.read()).json();
  assert.deepEqual(result.dailyLog.items, [
    { day: "2026-10-27", durationMs: 18 * 60000, done: 6, total: 6 },
    { day: "2026-10-28", durationMs: 9 * 60000, done: 6, total: 6 },
  ]);
  // 公開範囲が失効していれば書かない。
  f.status = 403;
  assert.equal(
    (
      await f.history.fetch(
        dailyRequest({
          ...valid,
          durationMs: 3600000,
          requestId: crypto.randomUUID(),
        }),
      )
    ).status,
    403,
  );
  f.status = 200;
  assert.equal(
    (await (await f.read()).json()).dailyLog.items[1].durationMs,
    9 * 60000,
  );
});
test("デイリーの時間の検証: 1 分未満・4 時間超・人数の矛盾・余分な項目・名前・Origin・milestone 指定・大きな本文は受け取らない", async () => {
  const f = fixture();
  const ok = { durationMs: 600000, done: 1, total: 2 };
  for (const body of [
    { ...ok, durationMs: 59999 },
    { ...ok, durationMs: 4 * 3600000 + 1 },
    { ...ok, durationMs: 600000.5 },
    { ...ok, done: 3 },
    { ...ok, total: 101, done: 0 },
    { ...ok, done: -1 },
    { ...ok, speaker: "someone" },
    { ...ok, day: "2026-10-01" },
    { ...ok, durationMs: "600000" },
  ])
    assert.equal(
      (
        await f.history.fetch(
          dailyRequest({ ...body, requestId: crypto.randomUUID() }),
        )
      ).status,
      400,
      JSON.stringify(body),
    );
  assert.equal(
    (await f.history.fetch(dailyRequest({ ...ok, requestId: "x" }))).status,
    400,
  );
  assert.equal(
    (
      await f.history.fetch(
        dailyRequest(
          { ...ok, requestId: crypto.randomUUID() },
          "https://evil.test",
        ),
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await f.history.fetch(
        dailyRequest(
          { ...ok, requestId: crypto.randomUUID() },
          "https://test",
          "https://test/api/burndown/daily?milestone=9",
        ),
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await f.history.fetch(
        new Request("https://test/api/burndown/daily", {
          method: "POST",
          headers: { Origin: "https://test" },
          body: "x".repeat(4097),
        }),
      )
    ).status,
    400,
  );
  // 検証で止まった書き込みは GitHub を読まない。
  assert.equal(f.reads, 0);
  // 保存済みの壊れた 1 件は GET で捨てる（全体は捨てない）。
  f.map.set("daily-log:9", [
    { day: "2026-10-27", durationMs: 600000, done: 1, total: 2 },
    { day: "bad", durationMs: 600000, done: 1, total: 2 },
  ]);
  const result: any = await (await f.read()).json();
  assert.equal(result.dailyLog.items.length, 1);
});
test("デイリーの時間は観測と同じ 180 日で落とし、受信の控えは別の記録を挟んだ送り直しにも同じ結果を返す（#164）", async () => {
  const f = fixture();
  f.data.milestones[0].assignmentWindow = {
    policy: "sprint-v2-exclusive-jst",
    startAt: "2026-10-26T15:00:00.000Z",
    endAt: "2026-11-02T15:00:00.000Z",
  };
  const entry = (day: string) => ({
    day,
    durationMs: 600000,
    done: 1,
    total: 2,
  });
  // 今は JST 2026-10-27。180 日前（2026-04-30）は残し、それより前は落とす。
  f.map.set("daily-log:9", [entry("2026-04-29"), entry("2026-04-30")]);
  f.map.set("daily-log:3", [entry("2026-03-01")]);
  f.map.set("daily-log:5", [entry("2026-06-01")]);
  const result: any = await (await f.read()).json();
  assert.deepEqual(
    result.dailyLog.items.map((e: any) => e.day),
    ["2026-04-30"],
  );
  assert.deepEqual(f.map.get("daily-log:9"), [entry("2026-04-30")]);
  assert.equal(f.map.has("daily-log:3"), false);
  assert.deepEqual(f.map.get("daily-log:5"), [entry("2026-06-01")]);

  // 前の版の 1 件だけの控えも読み、次の書き込みで新しい控えへ移す。
  const legacyId = crypto.randomUUID(),
    legacy = {
      ok: true,
      milestone: 9,
      entry: { day: "2026-10-27", durationMs: 120000, done: 1, total: 2 },
    };
  f.map.set("daily-receipt", {
    id: legacyId,
    input: JSON.stringify([120000, 1, 2]),
    milestone: 9,
    entry: legacy.entry,
  });
  const body = { durationMs: 120000, done: 1, total: 2 };
  assert.deepEqual(
    await (
      await f.history.fetch(dailyRequest({ ...body, requestId: legacyId }))
    ).json(),
    legacy,
  );
  // 送った結果が分からない要求 A の後に別の端末の記録 B が入り、日が変わってから A を送り直す。
  const a = crypto.randomUUID();
  const first: any = await (
    await f.history.fetch(dailyRequest({ ...body, requestId: a }))
  ).json();
  await f.history.fetch(
    dailyRequest({
      durationMs: 700000,
      done: 2,
      total: 2,
      requestId: crypto.randomUUID(),
    }),
  );
  assert.equal(f.map.has("daily-receipt"), false);
  f.advance(86400000);
  assert.deepEqual(
    await (
      await f.history.fetch(dailyRequest({ ...body, requestId: a }))
    ).json(),
    first,
  );
  assert.equal(
    (
      await f.history.fetch(
        dailyRequest({ ...body, durationMs: 130000, requestId: a }),
      )
    ).status,
    409,
  );
  // 送り直しは 10/28 の 1 件を足さない（04-30 は 1 日進んで 180 日を越えたので落ちる）。
  assert.deepEqual(
    f.map.get("daily-log:9").map((e: any) => e.day),
    ["2026-10-27"],
  );
  // 前の版の控えも送り直しに使える。
  assert.deepEqual(
    await (
      await f.history.fetch(dailyRequest({ ...body, requestId: legacyId }))
    ).json(),
    legacy,
  );
  // 控えは直近 32 件まで。
  for (let i = 0; i < 40; i++)
    await f.history.fetch(
      dailyRequest({ ...body, requestId: crypto.randomUUID() }),
    );
  assert.equal(f.map.get("daily-receipts").length, 32);
});

// #176: 初日の記録でその Sprint に作業が 1 件も無く、今は Sprint に作業がある PBI を候補に返す。
test("途中で入れた PBI の候補は初日の記録に Sprint の作業が無い PBI だけで、紐付けが無ければ推測しない", () => {
  const task = (
    id: string,
    pbi: string | undefined,
    milestone = 9,
    status = "未整理",
  ): any => ({
    id,
    parent: pbi ?? "p",
    ...(pbi === undefined ? {} : { pbi }),
    estimate: 1,
    status,
    complete: false,
    milestone,
  });
  const baseline = [
    task("a1", "A"), // A は初日から Sprint 9
    task("b1", "B", 10), // B は初日に Sprint 10
    task("c1", "C", 9, "見送り"), // C は初日に見送りの作業だけ Sprint 9 にあった
    task("d1", "D"), // D は作業の一部が初日から Sprint 9（別の PBI から付け替え）
  ];
  const current = [
    task("a1", "A"),
    task("a2", "A"), // 計画済みの A に後から足した作業は PBI の候補にしない
    task("b1", "B"), // B を Sprint 9 へ
    task("b2", "B", 9, "見送り"), // 見送りの作業は候補の作業に含めない
    task("c2", "C"),
    task("d1", "E"),
    task("e2", "E"),
    task("f1", "F"), // F は初日に記録が無い（Sprint 外か、後から起票）
    task("g1", "G", 9, "見送り"), // 見送りの作業しかない G は候補にしない
    task("h1", "H", 11), // 別の Sprint の PBI は対象外
  ];
  assert.deepEqual(sprintEnteredPbis(9, current, baseline), [
    { id: "B", tasks: ["b1"] },
    { id: "F", tasks: ["f1"] },
  ]);
  // 今の観測か基準の観測に紐付けの無い作業が混ざれば null。
  assert.equal(
    sprintEnteredPbis(9, [...current, task("x", undefined)], baseline),
    null,
  );
  assert.equal(
    sprintEnteredPbis(9, current, [...baseline, task("x", undefined, 10)]),
    null,
  );
});

test("応答の entered.pbis は初日の記録で別の Sprint にあった PBI を、今 Sprint にあれば返す", async () => {
  const f = fixture();
  f.data.milestones[0].assignmentWindow = {
    policy: "sprint-v2-exclusive-jst",
    startAt: "2026-10-26T15:00:00.000Z",
    endAt: "2026-11-02T15:00:00.000Z",
  };
  f.data.milestones.push({ number: 10, title: "Sprint 10", dueOn: null });
  for (const t of f.data.tasks) t.pbi = "P";
  f.data.tasks.push({
    id: "q1",
    parent: "Q",
    pbi: "Q",
    estimate: 1,
    status: "未整理",
    complete: false,
    milestone: 10,
  });
  let result: any = await (await f.read()).json();
  assert.deepEqual(result.entered.pbis, []);
  // 翌日: Q を Sprint 9 へ入れる。
  f.advance(86400000);
  f.data.tasks[2].milestone = 9;
  result = await (await f.read()).json();
  assert.deepEqual(result.entered.ids, ["q1"]);
  assert.deepEqual(result.entered.pbis, [{ id: "Q", tasks: ["q1"] }]);
});

// レビュー用まとめの理由・反省の共有（#224）。
const reviewWrite = (
  body: Record<string, unknown>,
  origin = "https://test",
  path = "https://test/api/review-notes",
) =>
  new Request(path, {
    method: "POST",
    headers: { Origin: origin },
    body: JSON.stringify(body),
  });
const reviewRead = async (f: ReturnType<typeof fixture>, milestone = 9) =>
  f.history.fetch(
    new Request(`https://test/api/review-notes?milestone=${milestone}`),
  );
test("レビューの理由・反省（#224）は Sprint ごとに欄単位で共有され、revision で競合を検出し、同じ requestId は同じ結果", async () => {
  const f = fixture();
  assert.deepEqual(await (await reviewRead(f)).json(), {
    ok: true,
    milestone: 9,
    fields: {},
  });
  // 今の milestone に無い Sprint は読まない・書かない。
  assert.equal((await reviewRead(f, 8)).status, 404);
  const id = crypto.randomUUID();
  const good = {
    milestone: 9,
    field: "good",
    text: "毎日デモできた",
    expectedRevision: "0",
  };
  assert.equal(
    (
      await f.history.fetch(
        reviewWrite({ ...good, milestone: 8, requestId: crypto.randomUUID() }),
      )
    ).status,
    404,
  );
  const first: any = await (
    await f.history.fetch(reviewWrite({ ...good, requestId: id }))
  ).json();
  assert.equal(first.ok, true);
  assert.equal(first.note.text, "毎日デモできた");
  assert.match(first.note.revision, /^[a-f0-9-]{36}$/);
  // 受信の控えに本文を残さない（欄を消した後・保存期間の後に本文が残らない）。
  assert.equal(
    JSON.stringify(f.map.get("review-receipts")).includes("毎日デモできた"),
    false,
  );
  // 同じ requestId は同じ結果。中身が違えば 409（上書きしない）。
  assert.deepEqual(
    await (
      await f.history.fetch(reviewWrite({ ...good, requestId: id }))
    ).json(),
    first,
  );
  assert.equal(
    (
      await f.history.fetch(
        reviewWrite({ ...good, text: "別の文", requestId: id }),
      )
    ).status,
    409,
  );
  // 古い revision の書き込みは競合。今の値を返し、上書きしない。
  const stale = await f.history.fetch(
    reviewWrite({ ...good, text: "後から", requestId: crypto.randomUUID() }),
  );
  assert.equal(stale.status, 409);
  assert.deepEqual(await stale.json(), {
    error: "review_note_conflict",
    field: "good",
    note: first.note,
  });
  // 別の欄（タスクの理由）は別の revision。
  const reason: any = await (
    await f.history.fetch(
      reviewWrite({
        milestone: 9,
        field: "reason:I_kwDOabc-1",
        text: "仕様の確認待ち",
        expectedRevision: "0",
        requestId: crypto.randomUUID(),
      }),
    )
  ).json();
  assert.equal(reason.ok, true);
  assert.deepEqual((await (await reviewRead(f)).json()).fields, {
    good: first.note,
    "reason:I_kwDOabc-1": reason.note,
  });
  // 空にするとその欄を消し、全部空ならその Sprint の保存ごと消す。
  for (const [field, note] of [
    ["good", first.note],
    ["reason:I_kwDOabc-1", reason.note],
  ])
    assert.deepEqual(
      (
        await (
          await f.history.fetch(
            reviewWrite({
              milestone: 9,
              field,
              text: "",
              expectedRevision: note.revision,
              requestId: crypto.randomUUID(),
            }),
          )
        ).json()
      ).note,
      { text: "", revision: "0" },
    );
  assert.equal(f.map.has("review-notes:9"), false);
  // 公開範囲が失効していれば読まない・書かない。
  f.status = 403;
  assert.equal((await reviewRead(f)).status, 403);
  assert.equal(
    (
      await f.history.fetch(
        reviewWrite({ ...good, requestId: crypto.randomUUID() }),
      )
    ).status,
    403,
  );
  f.status = 200;
  assert.deepEqual((await (await reviewRead(f)).json()).fields, {});
});
test("レビューの理由・反省の検証と上限: 欄名・長さ・余分な項目・Origin・query・本文の大きさ、直近 12 Sprint・400 日", async () => {
  const f = fixture();
  const ok = {
    milestone: 9,
    field: "change",
    text: "見積を先に書く",
    expectedRevision: "0",
  };
  for (const body of [
    { ...ok, field: "other" },
    { ...ok, field: "reason:" },
    { ...ok, field: "reason:a/b" },
    { ...ok, field: "reason:" + "a".repeat(101) },
    { ...ok, text: "あ".repeat(1001) },
    { ...ok, field: "reason:a", text: "あ".repeat(201) },
    { ...ok, text: 1 },
    { ...ok, milestone: 0 },
    { ...ok, milestone: "9" },
    { ...ok, expectedRevision: "x" },
    { ...ok, author: "someone" },
  ])
    assert.equal(
      (
        await f.history.fetch(
          reviewWrite({ ...body, requestId: crypto.randomUUID() }),
        )
      ).status,
      400,
      JSON.stringify(body),
    );
  assert.equal(
    (await f.history.fetch(reviewWrite({ ...ok, requestId: "x" }))).status,
    400,
  );
  assert.equal(
    (
      await f.history.fetch(
        reviewWrite(
          { ...ok, requestId: crypto.randomUUID() },
          "https://evil.test",
        ),
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await f.history.fetch(
        reviewWrite(
          { ...ok, requestId: crypto.randomUUID() },
          "https://test",
          "https://test/api/review-notes?milestone=9",
        ),
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await f.history.fetch(
        new Request("https://test/api/review-notes", {
          method: "POST",
          headers: { Origin: "https://test" },
          body: "x".repeat(4097),
        }),
      )
    ).status,
    400,
  );
  assert.equal(
    (await f.history.fetch(new Request("https://test/api/review-notes")))
      .status,
    400,
  );
  // 検証で止まった書き込みは GitHub を読まない。
  assert.equal(f.reads, 0);
  // 1000 字ちょうどの反省は 4KB の本文に収まって残る。
  assert.equal(
    (
      await f.history.fetch(
        reviewWrite({
          ...ok,
          text: "あ".repeat(1000),
          requestId: crypto.randomUUID(),
        }),
      )
    ).status,
    200,
  );
  // 件数の上限: 直近 12 Sprint だけ残す（古い書き込みの Sprint から消す）。
  f.data.milestones = Array.from({ length: 14 }, (_, i) => ({
    number: i + 1,
    title: `Sprint ${i + 1}`,
    dueOn: null,
  }));
  f.map.delete("review-notes:9");
  for (let n = 1; n <= 14; n++) {
    f.advance(1000);
    await f.history.fetch(
      reviewWrite({ ...ok, milestone: n, requestId: crypto.randomUUID() }),
    );
  }
  assert.deepEqual(
    [...f.map.keys()].filter((k) => k.startsWith("review-notes:")).sort(),
    Array.from({ length: 12 }, (_, i) => `review-notes:${i + 3}`).sort(),
  );
  // 保存期間: 最後の書き込みから 400 日を過ぎた Sprint は次の書き込みで消す。
  f.advance(401 * 86400000);
  await f.history.fetch(
    reviewWrite({ ...ok, milestone: 1, requestId: crypto.randomUUID() }),
  );
  assert.deepEqual(
    [...f.map.keys()].filter((k) => k.startsWith("review-notes:")),
    ["review-notes:1"],
  );
  // 保存済みの壊れた欄は GET で捨てる（全体は捨てない）。
  f.map.set("review-notes:1", {
    at: 1,
    fields: {
      change: { text: "残す", revision: "r" },
      bad: { text: "x", revision: "r" },
      good: { text: 1, revision: "r" },
    },
  });
  assert.deepEqual((await (await reviewRead(f, 1)).json()).fields, {
    change: { text: "残す", revision: "r" },
  });
});
test("学校日程だけの GET は保存済みの日程を返し、GitHub の観測を走らせない（#252 の board_sprint 用）", async () => {
  const f = fixture();
  const read = (query: string) =>
    f.history.fetch(new Request(`https://test/api/burndown/schedule${query}`));
  const initial: any = await (await read("?milestone=9")).json();
  assert.equal(initial.ok, true);
  assert.equal(initial.schedule.schoolDays.length, 6);
  assert.equal(f.reads, 0);
  const saved: any = await (
    await f.history.fetch(settingsRequest(["2026-10-22", "2026-10-28"]))
  ).json();
  // 保存（POST）は公開確認のために観測を読む。ここから先の GET だけを数える。
  const before = f.reads;
  assert.deepEqual(
    (await (await read("?milestone=9")).json()).schedule,
    saved.schedule,
  );
  assert.deepEqual((await (await read("?milestone=12")).json()).schedule, {
    schoolDays: [],
    revision: "0",
  });
  assert.equal((await read("")).status, 400);
  assert.equal((await read("?milestone=x")).status, 400);
  assert.equal(f.reads, before);
});

// ボードの表示の共有（ADR 033）。誰かが選んだ PBI は全員に同じに出る。revision で競合を検出し、同じ requestId は同じ結果。
test("ボードの表示（ADR 033）は 1 件を共有し、revision で競合を検出し、同じ requestId は同じ結果で、GitHub を読まない", async () => {
  const f = fixture();
  const read = async () =>
    (
      await f.history.fetch(new Request("https://test/api/board-display"))
    ).json();
  const write = (body: Record<string, unknown>, origin = "https://test") =>
    f.history.fetch(
      reviewWrite(body, origin, "https://test/api/board-display"),
    );
  assert.deepEqual(await read(), { ok: true, display: null });
  const id = crypto.randomUUID();
  const choice = {
    mode: "manual",
    ids: ["I_a", "I_b"],
    topN: 6,
    sprint: 14,
    expectedRevision: "0",
  };
  const first: any = await (await write({ ...choice, requestId: id })).json();
  assert.equal(first.ok, true);
  assert.deepEqual(first.display.ids, ["I_a", "I_b"]);
  assert.match(first.display.revision, /^[a-f0-9-]{36}$/);
  assert.deepEqual((await read()).display, first.display);
  // 同じ requestId は同じ結果。中身が違えば 409（上書きしない）。
  assert.deepEqual(
    await (await write({ ...choice, requestId: id })).json(),
    first,
  );
  assert.equal(
    (await write({ ...choice, ids: ["I_c"], requestId: id })).status,
    409,
  );
  // 古い revision の書き込みは競合。今の値を返し、上書きしない。
  const stale = await write({ ...choice, requestId: crypto.randomUUID() });
  assert.equal(stale.status, 409);
  assert.deepEqual(((await stale.json()) as any).display, first.display);
  const next: any = await (
    await write({
      ...choice,
      mode: "top",
      ids: [],
      topN: 3,
      expectedRevision: first.display.revision,
      requestId: crypto.randomUUID(),
    })
  ).json();
  assert.equal(next.display.mode, "top");
  assert.notEqual(next.display.revision, first.display.revision);
  // 別の Origin・形の違う本文・query は受け取らない。
  assert.equal(
    (await write({ ...choice, requestId: crypto.randomUUID() }, "https://evil"))
      .status,
    403,
  );
  for (const bad of [
    { ...choice, requestId: crypto.randomUUID(), extra: 1 },
    { ...choice, requestId: crypto.randomUUID(), ids: ["a", "a"] },
    { ...choice, requestId: crypto.randomUUID(), ids: ["<b>"] },
    { ...choice, requestId: crypto.randomUUID(), sprint: 0 },
    { ...choice, requestId: crypto.randomUUID(), mode: "all" },
    { ...choice, requestId: "x" },
  ])
    assert.equal((await write(bad)).status, 400, JSON.stringify(bad));
  assert.equal(
    (await f.history.fetch(new Request("https://test/api/board-display?x=1")))
      .status,
    400,
  );
  // 表示の読み書きは GitHub の観測を走らせない。
  assert.equal(f.reads, 0);
});
