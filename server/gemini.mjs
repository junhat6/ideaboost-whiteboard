// Gemini API（Google AI Studio の API キー）を呼ぶ共通の口（ADR 028）。
// デイリースクラムの提案と整理が使う。会議まとめ（ADR 015、今は Workers AI）も、あとでここへ寄せられるよう、
// 「system・本文・JSON Schema を渡して、検証前の JSON を受け取る」だけの形にしてある。
// キー（GEMINI_API_KEY）が無ければ呼ばない（呼び出し側で閉じる）。本文・応答・キーはログにもエラーにも出さない。

/** モデルはコードで固定する。差し替えるときは実際の入力で試してから（ADR 028）。 */
export const GEMINI_MODEL = "gemini-3.6-flash";
const ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models";

export class GeminiError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

export function geminiConfigured(env) {
  return (
    typeof env?.GEMINI_API_KEY === "string" && env.GEMINI_API_KEY.length >= 20
  );
}

/**
 * JSON Schema に沿った JSON を 1 つ返してもらう。失敗は GeminiError（コードだけ）。自動で再送しない。
 * @param {object} env GEMINI_API_KEY を持つ Worker の env
 * @param {{system: string, prompt: string, schema: object, maxOutputTokens?: number, fetch?: typeof fetch, timeoutMs?: number}} options
 */
export async function generateJson(
  env,
  {
    system,
    prompt,
    schema,
    maxOutputTokens = 2048,
    fetch: fetcher = globalThis.fetch,
    timeoutMs = 45_000,
  },
) {
  if (!geminiConfigured(env)) throw new GeminiError(503, "ai_not_configured");
  let r;
  try {
    r = await fetcher(`${ENDPOINT}/${GEMINI_MODEL}:generateContent`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-goog-api-key": env.GEMINI_API_KEY,
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: {
          responseMimeType: "application/json",
          responseJsonSchema: schema,
          maxOutputTokens,
          temperature: 0.2,
          // 整理と下書きだけなので深い思考は要らない。速さと費用を優先する。
          thinkingConfig: { thinkingLevel: "minimal" },
        },
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new GeminiError(502, "ai_failed");
  }
  if (r.status === 429) throw new GeminiError(429, "ai_busy");
  // キーの拒否だけを「未設定」と同じに扱う。入力が原因の 400 は失敗として返す。
  if (r.status === 401 || r.status === 403)
    throw new GeminiError(503, "ai_not_configured");
  if (r.status === 400) {
    // 無効なキーは 400（API_KEY_INVALID）で返る。理由の名前だけを見る（本文は返さない）。
    const reason = await r.text().catch(() => "");
    throw new GeminiError(
      reason.includes("API_KEY_INVALID") ? 503 : 502,
      reason.includes("API_KEY_INVALID") ? "ai_not_configured" : "ai_failed",
    );
  }
  if (!r.ok) throw new GeminiError(502, "ai_failed");
  let data;
  try {
    data = await r.json();
  } catch {
    throw new GeminiError(502, "ai_incomplete");
  }
  const candidate = data?.candidates?.[0];
  if (candidate?.finishReason && candidate.finishReason !== "STOP")
    throw new GeminiError(502, "ai_incomplete");
  const text = (candidate?.content?.parts ?? [])
    .filter((p) => typeof p?.text === "string" && !p.thought)
    .map((p) => p.text)
    .join("");
  try {
    return JSON.parse(text);
  } catch {
    throw new GeminiError(502, "ai_incomplete");
  }
}
