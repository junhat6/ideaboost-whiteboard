import test from "node:test";
import assert from "node:assert/strict";
import {
  createMeetingHandler,
  normalizeDigest,
  MAX_SOURCE_CHARS,
  MEETING_MODEL,
  estimateNeurons,
  aiFailure,
} from "./meetings.mjs";

const ORIGIN = "https://board.example";
const SECRET_LINE = "社外秘の発言そのもの";
const digestJson = {
  headline: "企業参加の形を決めた",
  overview: "スポンサーと参加企業に分けた。",
  topics: [
    {
      title: "企業向け案内",
      summary: "導線を追加する",
      points: ["ヘッダーに導線"],
      state: "decided",
      pbis: [7, 999],
    },
  ],
  decisions: [
    { text: "スポンサーと参加企業に分ける", topic: 0, needsConfirmation: false },
  ],
  actions: [
    { text: "フォームを直す", owner: "", due: "2026-11-22", topic: 5, pbis: [7] },
  ],
  openQuestions: [{ text: "最低金額", topic: -1 }],
};

// env.AI（Workers AI の binding）と MEETINGS_BUDGET（1 日の予算の DO）の代わり。
function harness({
  aiResponse = digestJson,
  finishReason = "stop",
  aiError = null,
  hold = null,
  budgetLimit = 8000,
  budgetError = false,
} = {}) {
  const aiCalls = [];
  const budget = { used: 0, reserves: [], settles: [] };
  const MEETINGS_BUDGET = {
    getByName: (name) => {
      assert.equal(name, "meetings-ai");
      return {
        async reserve(day, estimate) {
          if (budgetError) throw new Error("do down");
          budget.reserves.push([day, estimate]);
          if (budget.used + estimate > budgetLimit)
            return { ok: false, used: budget.used };
          budget.used += estimate;
          return { ok: true, used: budget.used };
        },
        async settle(day, estimate, actual) {
          budget.settles.push([day, estimate, actual]);
          budget.used += actual - estimate;
        },
      };
    },
  };
  // Workers AI の OpenAI 互換の応答の形（choices[0].message.content に JSON の文字列）。
  const AI = {
    async run(model, inputs) {
      aiCalls.push({ model, inputs });
      if (hold) await hold;
      if (aiError) throw aiError;
      return {
        choices: [
          {
            finish_reason: finishReason,
            message: { role: "assistant", content: JSON.stringify(aiResponse) },
          },
        ],
        usage: { prompt_tokens: 1200, completion_tokens: 300, neurons: 57.3 },
      };
    },
  };
  const env = { MEETINGS_AI_ENABLED: "true", AI, MEETINGS_BUDGET };
  const handle = createMeetingHandler({
    now: () => Date.parse("2026-11-22T03:00:00Z"),
  });
  return { aiCalls, budget, env, handle };
}
const get = (path, headers = {}) =>
  new Request(ORIGIN + path, {
    headers: { "x-verified-user-id": "u1", ...headers },
  });
const post = (body, headers = {}) =>
  new Request(ORIGIN + "/api/meetings/digest", {
    method: "POST",
    headers: {
      "x-verified-user-id": "u1",
      origin: ORIGIN,
      "content-type": "application/json",
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
const pbis = [{ number: 7, title: "企業向けページ" }];

test("public-temporary mode never exposes meeting routes or calls the AI", async () => {
  const { aiCalls, env, handle } = harness();
  for (const request of [get("/api/meetings"), post({ text: "議事録", pbis })]) {
    const r = await handle(request, { ...env, AUTH_MODE: "public-temporary" });
    assert.equal(r.status, 404);
    assert.deepEqual(await r.json(), { ok: false, error: "not_found" });
  }
  assert.equal(aiCalls.length, 0);
});

test("unconfigured AI fails closed and reports capability", async () => {
  const { aiCalls, env, handle } = harness();
  const list = await handle(get("/api/meetings"), {});
  assert.deepEqual(await list.json(), { ok: true, ai: false });
  const r = await handle(post({ text: "議事録", pbis }), {});
  assert.equal(r.status, 503);
  assert.equal((await r.json()).error, "meeting_ai_not_configured");
  // フラグだけ立っていて AI の binding か 1 日の予算が無い構成も閉じる（予算が無いと課金を止められない）。
  for (const missing of ["AI", "MEETINGS_BUDGET"]) {
    const partial = { ...env };
    delete partial[missing];
    const p = await handle(post({ text: "議事録", pbis }), partial);
    assert.equal(p.status, 503, missing);
    assert.equal((await p.json()).error, "meeting_ai_not_configured");
    const l = await handle(get("/api/meetings"), partial);
    assert.equal((await l.json()).ai, false, missing);
  }
  assert.equal(aiCalls.length, 0);
  const on = await handle(get("/api/meetings"), env);
  assert.deepEqual(await on.json(), { ok: true, ai: true });
});

test("requests need the worker principal and same origin", async () => {
  const { aiCalls, env, handle } = harness();
  const anon = await handle(new Request(ORIGIN + "/api/meetings"), env);
  assert.equal(anon.status, 401);
  const cross = await handle(
    post({ text: "議事録", pbis }, { origin: "https://evil.example" }),
    env,
  );
  assert.equal(cross.status, 403);
  assert.equal(aiCalls.length, 0);
});

test("pasted text is digested with only verifiable PBI and topic links", async () => {
  const { aiCalls, env, handle } = harness();
  const r = await handle(post({ text: "決まったこと: A", pbis }), env);
  assert.equal(r.status, 200);
  const data = await r.json();
  const { digest } = data;
  assert.deepEqual(digest.topics[0].pbis, [7], "PBI outside the board is dropped");
  assert.equal(digest.actions[0].topic, -1, "out-of-range topic index is dropped");
  assert.equal(data.model, MEETING_MODEL);
  assert.equal(aiCalls.length, 1);
  const { model, inputs: sent } = aiCalls[0];
  assert.equal(model, MEETING_MODEL);
  assert.equal(sent.response_format.type, "json_schema");
  assert.equal(sent.response_format.json_schema.additionalProperties, false);
  // 思考を切らないと出力上限を思考で使い切り、JSON が返らない（ADR 015 のモデル比較）。
  assert.deepEqual(sent.chat_template_kwargs, { enable_thinking: false });
  assert.equal(sent.stream, undefined);
  const userText = sent.messages.find((m) => m.role === "user").content;
  assert.ok(userText.includes("#7 企業向けページ"));
  assert.ok(userText.includes('<source kind="pasted">\n決まったこと: A\n</source>'));
});

test("the daily neuron budget is reserved before calling AI and settled with the real usage", async () => {
  const { aiCalls, budget, env, handle } = harness();
  const r = await handle(post({ text: "決まったこと: A", pbis }), env);
  assert.equal(r.status, 200);
  assert.equal(budget.reserves.length, 1);
  const [day, estimate] = budget.reserves[0];
  assert.equal(day, "2026-11-22", "UTC day, same as the Workers AI free allocation");
  assert.ok(estimate >= 218, "reserves at least the maximum output");
  assert.deepEqual(budget.settles, [[day, estimate, 58]]);
  assert.equal(budget.used, 58);
  assert.equal(aiCalls.length, 1);
});

test("over budget, the AI is never called (no billing beyond the free allocation)", async () => {
  const { aiCalls, budget, env, handle } = harness({ budgetLimit: 100 });
  const r = await handle(post({ text: SECRET_LINE, pbis }), env);
  assert.equal(r.status, 429);
  assert.deepEqual(await r.json(), { ok: false, error: "meeting_ai_daily_limit" });
  assert.equal(aiCalls.length, 0);
  assert.equal(budget.used, 0);
  // 予算を確かめられないときも呼ばない。
  const broken = harness({ budgetError: true });
  const b = await broken.handle(post({ text: "議事録", pbis }), broken.env);
  assert.equal(b.status, 503);
  assert.equal((await b.json()).error, "meeting_ai_budget_unavailable");
  assert.equal(broken.aiCalls.length, 0);
});

test("a failed AI call keeps its reservation (unknown usage is not counted as zero)", async () => {
  const { budget, env, handle } = harness({ aiError: new Error("5007: internal") });
  const r = await handle(post({ text: "議事録", pbis }), env);
  assert.equal(r.status, 502);
  assert.equal(budget.settles.length, 0);
  assert.equal(budget.used, budget.reserves[0][1]);
});

test("the largest allowed input fits in one day's budget several times over", () => {
  const max = estimateNeurons(MAX_SOURCE_CHARS + 5000);
  assert.ok(max < 8000 / 4, String(max));
});

test("oversized input is refused instead of silently truncated", async () => {
  const { aiCalls, env, handle } = harness();
  const r = await handle(post({ text: "あ".repeat(MAX_SOURCE_CHARS + 1), pbis }), env);
  assert.equal(r.status, 413);
  assert.equal((await r.json()).error, "meeting_input_too_long");
  assert.equal(aiCalls.length, 0);
});

test("invalid request shapes are rejected before any AI call", async () => {
  const { aiCalls, env, handle } = harness();
  for (const body of [
    "not json",
    [],
    { pbis },
    { text: "   ", pbis },
    { text: 1, pbis },
    // meeting-logger の日付選択は作業ボードでは扱わない（2026-12-03）。
    { date: "2026-11-20", pbis },
    { text: "x", transcript: true },
    { text: "x", extra: 1 },
  ]) {
    const r = await handle(post(body), env);
    assert.equal(r.status, 400, JSON.stringify(body));
  }
  assert.equal(aiCalls.length, 0);
});

test("incomplete or failed AI output is an error that never echoes meeting text", async () => {
  for (const options of [
    { finishReason: "length" },
    { aiResponse: { nope: true } },
    { aiError: new Error("5007: internal") },
    { aiError: new Error("JSON Mode couldn't be met") },
  ]) {
    const { aiCalls, env, handle } = harness(options);
    const r = await handle(post({ text: SECRET_LINE, pbis }), env);
    assert.equal(r.status, 502, JSON.stringify(options));
    const raw = await r.text();
    assert.ok(!raw.includes(SECRET_LINE));
    assert.match(JSON.parse(raw).error, /^meeting_ai_(incomplete|failed)$/);
    assert.equal(aiCalls.length, 1, "never retried automatically");
  }
});

test("Workers AI free-allocation exhaustion stops with its own code instead of retrying", async () => {
  const { aiCalls, env, handle } = harness({
    aiError: new Error(
      "3036: You have used up your daily free allocation of 10,000 neurons, please upgrade to Cloudflare's Workers Paid plan if you would like to continue usage.",
    ),
  });
  const r = await handle(post({ text: SECRET_LINE, pbis }), env);
  assert.equal(r.status, 429);
  assert.deepEqual(await r.json(), { ok: false, error: "meeting_ai_daily_limit" });
  assert.equal(aiCalls.length, 1);
  assert.deepEqual(aiFailure(new Error("3040: Capacity temporarily exceeded")), [
    429,
    "meeting_ai_busy",
  ]);
});

test("a second digest from the same person while one runs is refused", async () => {
  let release;
  const hold = new Promise((r) => (release = r));
  const { env, handle } = harness({ hold });
  const first = handle(post({ text: "議事録", pbis }), env);
  await new Promise((r) => setTimeout(r, 10));
  const second = await handle(post({ text: "議事録", pbis }), env);
  assert.equal(second.status, 409);
  release();
  assert.equal((await first).status, 200);
  const third = await handle(post({ text: "議事録", pbis }), env);
  assert.equal(third.status, 200, "lock is released after completion");
});

test("normalizeDigest is defensive about shape", () => {
  assert.equal(normalizeDigest(null), null);
  assert.equal(normalizeDigest({ headline: "", topics: [] }), null);
  const d = normalizeDigest({ headline: "h", topics: "x", decisions: [{ text: 3 }] });
  assert.deepEqual(d.topics, []);
  assert.deepEqual(d.decisions, []);
});
