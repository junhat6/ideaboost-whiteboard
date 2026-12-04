import {
  createLocalJWKSet,
  createRemoteJWKSet,
  jwtVerify,
  type JSONWebKeySet,
  type JWTVerifyGetKey,
} from "jose";

export interface AuthConfig {
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  ALLOWED_EMAILS?: string;
  APP_ORIGIN?: string;
  /**
   * ローカルの `wrangler dev` 専用。Access の公開鍵の代わりに使う JWKS（JSON）。
   * 試験用の鍵で署名した JWT で、認証そのもの（署名・issuer・audience・許可一覧）を通して確かめるため。
   * APP_ORIGIN が http://localhost か http://127.0.0.1 のときだけ使える。それ以外で置かれていたら、
   * チームモード（authenticate() を通る全ルート）を 503 にする。public-temporary はこの関数を通らないので影響しない。
   */
  ACCESS_DEV_JWKS?: string;
  /**
   * CI の本番スモーク用の Access service token の Client ID（runbook 4.3）。
   * service token の JWT には email が無く、common_name に Client ID が入る。これと一致するときだけ、
   * 読み取り専用の主体 `service:ci-smoke` として通す（どの要求を許すかは Worker が絞る）。
   */
  ACCESS_SERVICE_TOKEN_CLIENT_ID?: string;
  /**
   * 教室のマイク（#266、agents/classroom-mic）の Access service token の Client ID。一致するときだけ
   * 主体 `device:classroom-mic` として通す。できるのはデイリーの中継につなぐことと音声の一時トークンだけ（Worker が絞る）。
   */
  ACCESS_CLASSROOM_MIC_CLIENT_ID?: string;
  /**
   * メンバー対応表（runbook 6 章）。secret に JSON で置く: `{"<メンバーのキー>": ["<メール>", …]}`。
   * 1 人が複数のメールでログインしても、同じ主体 `member:<キー>` にそろえる（付箋の作者・要求 ID・レート制限の単位）。
   * 置かれていれば、許可するメールはこの表から決まる（ALLOWED_EMAILS も置かれていれば、両方にある人だけ）。
   * 形が誤っていれば、チームモードの全ルートを 503 で閉じる（fail closed）。
   */
  MEMBER_DIRECTORY?: string;
}
/** メンバーのキー。GitHub の login と同じ形（英小文字・数字・ハイフン、39 文字まで）。 */
const MEMBER_KEY = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/;
/** 対応表を「メール → メンバーのキー」に引き直す。形が誤っていれば null（呼び出し側で 503）。 */
export function parseMemberDirectory(raw: string): Map<string, string> | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const byEmail = new Map<string, string>();
  for (const [key, emails] of Object.entries(value)) {
    if (!MEMBER_KEY.test(key) || !Array.isArray(emails) || !emails.length)
      return null;
    for (const email of emails) {
      if (typeof email !== "string") return null;
      const normalized = email.trim().toLowerCase();
      // 1 つのメールが 2 人に属すると、どちらの主体か決められない。
      if (!/^[^\s@,]+@[^\s@,]+$/.test(normalized) || byEmail.has(normalized))
        return null;
      byEmail.set(normalized, key);
    }
  }
  return byEmail.size ? byEmail : null;
}
/** CI の service token の主体。メンバーの ID（Access の sub）と混ざらない固定値。 */
export const SERVICE_PRINCIPAL = "service:ci-smoke";
/** 教室のマイクの主体。記録を読めず、デイリーの中継で聞こえた言葉を送ることだけができる。 */
export const CLASSROOM_MIC_PRINCIPAL = "device:classroom-mic";
const LOCAL_ORIGIN = /^http:\/\/(?:localhost|127\.0\.0\.1):\d{1,5}$/;
const keySets = new Map<string, JWTVerifyGetKey>();
export class AccessError extends Error {
  constructor(
    public status: number,
    public code: string,
  ) {
    super(code);
  }
}
export async function authenticate(
  request: Request,
  env: AuthConfig,
  getKey?: JWTVerifyGetKey,
) {
  const domain = env.ACCESS_TEAM_DOMAIN;
  const allowed = (env.ALLOWED_EMAILS ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const directory =
    env.MEMBER_DIRECTORY === undefined
      ? undefined
      : parseMemberDirectory(env.MEMBER_DIRECTORY);
  if (
    !domain ||
    !/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(domain) ||
    !env.ACCESS_AUD ||
    !env.APP_ORIGIN ||
    directory === null ||
    (!allowed.length && !directory)
  ) {
    throw new AccessError(503, "access_not_configured");
  }
  // 開発用の鍵は本番・dev（https の workers.dev）では使えない。誤って置かれたら、チームモードの全ルートを閉じる。
  if (env.ACCESS_DEV_JWKS !== undefined && !LOCAL_ORIGIN.test(env.APP_ORIGIN))
    throw new AccessError(503, "dev_keys_not_allowed");
  if (new URL(request.url).origin !== env.APP_ORIGIN)
    throw new AccessError(403, "hostname_not_allowed");
  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!token || token.length > 16000)
    throw new AccessError(401, "sign_in_required");
  const issuer = `https://${domain}`;
  if (!getKey && env.ACCESS_DEV_JWKS !== undefined) {
    try {
      getKey = createLocalJWKSet(
        JSON.parse(env.ACCESS_DEV_JWKS) as JSONWebKeySet,
      );
    } catch {
      throw new AccessError(503, "access_not_configured");
    }
  }
  if (!getKey) {
    if (!keySets.has(issuer))
      keySets.set(
        issuer,
        createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`)),
      );
    getKey = keySets.get(issuer)!;
  }
  let payload;
  try {
    ({ payload } = await jwtVerify(token, getKey, {
      issuer,
      audience: env.ACCESS_AUD,
      algorithms: ["RS256"],
      // sub・email は人の主体でだけ要求する（service token の JWT には email が無い）。下で種別ごとに検査する。
      requiredClaims: ["iat", "exp"],
      clockTolerance: 5,
    }));
  } catch {
    throw new AccessError(401, "invalid_access_token");
  }
  // service token: email が無く、common_name が登録済みの Client ID と完全一致するときだけ。
  // 検証（署名・issuer・audience）は人と同じで、緩めない。
  if (payload.email === undefined && payload.common_name !== undefined) {
    const clientId = env.ACCESS_SERVICE_TOKEN_CLIENT_ID;
    const micId = env.ACCESS_CLASSROOM_MIC_CLIENT_ID;
    if (micId && payload.common_name === micId && micId !== clientId)
      return {
        id: CLASSROOM_MIC_PRINCIPAL,
        email: "",
        service: true as const,
        device: true as const,
      };
    if (
      !clientId ||
      typeof payload.common_name !== "string" ||
      payload.common_name !== clientId
    )
      throw new AccessError(403, "service_token_not_allowed");
    return { id: SERVICE_PRINCIPAL, email: "", service: true as const };
  }
  // 人の主体: 以前の requiredClaims と同じく、sub・email が無ければ 401。
  if (
    typeof payload.email !== "string" ||
    typeof payload.sub !== "string" ||
    !payload.sub
  )
    throw new AccessError(401, "invalid_access_token");
  const email = payload.email.toLowerCase();
  if (allowed.length && !allowed.includes(email))
    throw new AccessError(403, "member_not_allowed");
  if (directory) {
    const key = directory.get(email);
    if (!key) throw new AccessError(403, "member_not_allowed");
    return { id: `member:${key}`, email };
  }
  return { id: payload.sub, email };
}
