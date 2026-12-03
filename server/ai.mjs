// デイリーの AI の共通の口（ADR 028）。Gemini のキーがあれば Gemini、無ければ Cloudflare Workers AI を使う。
// Workers AI は会議まとめ（ADR 015）と同じモデル・同じ 1 日の neurons の予算（MEETINGS_BUDGET）の中で動かし、
// 予算に届かない・使い切ったときは呼ばない（アカウントは Workers Paid で、無料枠を超えると課金されるため）。
// 本文・応答はログにもエラーにも出さない。自動で送り直さない。
import { generateJson, geminiConfigured, GeminiError } from "./gemini.mjs";
import { MEETING_MODEL } from "./meetings.mjs";

const BUDGET_NAME = "meetings-ai"; // worker/meetings-budget.ts の MEETINGS_BUDGET_NAME
// MEETING_MODEL の単価を neurons へ直した値（meetings.mjs と同じ）。日本語 1 字 0.75 トークンで多めに見積もる。
const IN = 0.1 / 0.011 / 1000,
  OUT = 0.3 / 0.011 / 1000;
export const estimateNeurons = (chars, maxTokens) =>
  Math.ceil(chars * 0.75 * IN + maxTokens * OUT);

export const workersAiConfigured = (env) =>
  env?.MEETINGS_AI_ENABLED === "true" &&
  typeof env.AI?.run === "function" &&
  typeof env.MEETINGS_BUDGET?.getByName === "function";
export const aiAvailable = (env) =>
  geminiConfigured(env) || workersAiConfigured(env);
export const aiProvider = (env) =>
  geminiConfigured(env)
    ? "gemini"
    : workersAiConfigured(env)
      ? "workers-ai"
      : null;

/** 失敗は GeminiError（status・code だけ）で返す。 */
export async function aiJson(
  env,
  {
    system,
    prompt,
    schema,
    maxOutputTokens = 1500,
    fetch,
    now = Date.now,
    guard,
  },
) {
  if (geminiConfigured(env))
    return generateJson(env, {
      system,
      prompt,
      schema,
      maxOutputTokens,
      fetch,
    });
  if (!workersAiConfigured(env))
    throw new GeminiError(503, "ai_not_configured");
  const day = new Date(now()).toISOString().slice(0, 10); // 無料枠と同じ UTC の日付
  const estimate = estimateNeurons(
    system.length + prompt.length,
    maxOutputTokens,
  );
  // 呼び出し側の上限（デイリー専用の neurons の枠）。共有の予算より先に確かめ、超えるなら呼ばない。
  if (guard) {
    let allowed = false;
    try {
      allowed = await guard(estimate);
    } catch {
      allowed = false;
    }
    if (!allowed) throw new GeminiError(429, "ai_daily_limit");
  }
  const budget = env.MEETINGS_BUDGET.getByName(BUDGET_NAME);
  let reserved;
  try {
    reserved = await budget.reserve(day, estimate);
  } catch {
    throw new GeminiError(503, "ai_budget_unavailable");
  }
  if (!reserved?.ok) throw new GeminiError(429, "ai_daily_limit");
  let response;
  try {
    response = await env.AI.run(MEETING_MODEL, {
      messages: [
        { role: "system", content: system },
        { role: "user", content: prompt },
      ],
      response_format: { type: "json_schema", json_schema: schema },
      max_tokens: maxOutputTokens,
      temperature: 0.2,
      chat_template_kwargs: { enable_thinking: false },
    });
  } catch {
    // 使った量が分からないので、予約した見積りのまま数える。
    throw new GeminiError(502, "ai_failed");
  }
  const neurons = response?.usage?.neurons;
  if (typeof neurons === "number" && Number.isFinite(neurons)) {
    try {
      await budget.settle(day, estimate, Math.ceil(neurons));
    } catch {
      // 精算できなくても見積り（多め）のまま残るだけ。
    }
  }
  const choice = Array.isArray(response?.choices) ? response.choices[0] : null;
  if (!choice || choice.finish_reason !== "stop" || choice.message?.refusal)
    throw new GeminiError(502, "ai_incomplete");
  const out = choice.message?.content;
  try {
    return typeof out === "string" ? JSON.parse(out) : out;
  } catch {
    throw new GeminiError(502, "ai_incomplete");
  }
}
