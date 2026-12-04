// ログイン必須化（Cloudflare Access）の設定を、agent が何度でも同じ結果になるように流すための道具（runbook 3〜6 章）。
//
// 使い方（作業ツリーの直下で）:
//   node scripts/access-admin.mjs status    何がそろっているかを数だけ出す（メール・秘密は出さない）
//   node scripts/access-admin.mjs apply     OTP・CI 用 service token・ポリシー・Access アプリ・Worker の secret をそろえる
//   node scripts/access-admin.mjs apply --dev   dev（ideaboost-whiteboard-dev）の Access アプリと secret をそろえる
//   node scripts/access-admin.mjs members <file>   メンバー一覧（1 行 1 人: login とメール）から Access のグループを作り直す
//   node scripts/access-admin.mjs claims    service token で入ったときの JWT の claim の名前と、sub が空かを出す
//   node scripts/access-admin.mjs switch    本番 Worker をチームモードに切り替える（AUTH_MODE を外す）
//   node scripts/access-admin.mjs classroom-mic [--rotate]   教室のマイク（#266）の service token とポリシーを足し、apply する
//   node scripts/access-admin.mjs classroom-mic-install <ssh先>   教室のマイクの設定ファイル（秘密を含む）を教室の PC へ置く
//
// 秘密の扱い:
// - Access を変える API token は、オーナーが macOS のキーチェーン（service `ideaboost-cloudflare-access`）に入れる。
//   このスクリプトはそれを読むだけで、表示・ファイル・コマンド引数に出さない。
// - CI 用 service token の Client Secret は、作った応答から直接 GitHub の production environment の secret と
//   キーチェーン（service `ideaboost-ci-smoke`）へ標準入力で渡す。画面には出さない。
// - 教室のマイクの service token の Client Secret も、作った応答からキーチェーン（service `ideaboost-classroom-mic`）へ
//   渡すだけ。教室の PC へは classroom-mic-install が ssh の標準入力で渡し、権限 600 のファイルに置く。
// - メンバーのメールは Access のグループ（名前 `ideaboost:<メンバーのキー>`）にだけ人が入れる。ここではそれを読み、
//   Worker の secret `MEMBER_DIRECTORY` へ標準入力で渡す。出力は人数とメールの数だけ。
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const account = "29a0469ba7d11f29ac94e3ed41f388a8";
const repository = "junhat6/ideaboost-whiteboard";
/**
 * 設定する先。本番と dev（ADR 017、runbook 9 章）は同じ Zero Trust の組織・同じメンバーのポリシーを使い、
 * Access アプリ・Worker・ホストだけが別。dev には CI の service token を付けない（CI は dev を見ない）。
 */
export const targets = {
  production: { worker: "ideaboost-whiteboard", env: "", host: "ideaboost.junhat6.com", appName: "ideaboost-board", ci: true },
  dev: { worker: "ideaboost-whiteboard-dev", env: "dev", host: "ideaboost-dev.junhat6.com", appName: "ideaboost-board-dev", ci: false },
};
const { worker, host } = targets.production;
const serviceTokenName = "ideaboost-ci-smoke";
/** メンバーのグループ名。後ろはメンバーのキー（worker/auth.ts の MEMBER_KEY と同じ形）。 */
export const MEMBER_GROUP = /^ideaboost:([a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?)$/;
// 1 か月（Access の上限 730h）。2026-11-30 にオーナーが「1 週間で切れるのは早い」と希望して 168h から延ばした。
// 退会の反映はセッション切れを待たず、Zero Trust の画面でセッションを取り消す（runbook 6 章）。
const sessionDuration = "730h";
/**
 * リモート MCP（ADR 018、runbook 8.1）の Access managed OAuth。未ログインの MCP クライアントに 401 と OAuth の案内を返し、
 * ログイン後はブラウザと同じ Access の JWT がオリジンに届く（Worker の認証と対応表をそのまま使う）。
 * redirect URI は、使う AI クライアントの callback だけ。Claude Code・Codex などの手元のクライアントはループバックで受ける。
 */
const oauthConfiguration = {
  enabled: true,
  dynamic_client_registration: {
    enabled: true,
    allow_any_on_localhost: true,
    allow_any_on_loopback: true,
    allowed_uris: [
      "https://claude.ai/api/mcp/auth_callback",
      "https://claude.com/api/mcp/auth_callback",
      "https://chatgpt.com/connector_platform_oauth_redirect",
    ],
  },
  // grant はセッションと同じ 1 週間。access token は短くし、退会の反映を早める。
  grant: { session_duration: sessionDuration, access_token_lifetime: "15m" },
};
const keychainAccess = "ideaboost-cloudflare-access";
const keychainCi = "ideaboost-ci-smoke";
// 教室のマイク（#266、agents/classroom-mic）。できるのはデイリーの中継と音声の一時トークンだけ（worker/index.ts が絞る）。
const classroomTokenName = "ideaboost-classroom-mic";
const keychainClassroom = "ideaboost-classroom-mic";

function keychain(service) {
  try {
    return execFileSync("security", ["find-generic-password", "-s", service, "-w"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
}
function keychainPut(service, accountName, value) {
  // -w の値を引数に出さないよう、security の対話モードへ標準入力で渡す。
  if (/["\\\n]/.test(value)) throw new Error("unexpected characters in secret");
  execFileSync("security", ["-i"], {
    input: `add-generic-password -U -s ${service} -a ${accountName} -w "${value}"\n`,
    stdio: ["pipe", "ignore", "inherit"],
  });
}
// 手元の wrangler には 2 つのアカウントが見えるため、本番のアカウントを明示する（非対話では選べずに止まる）。
const wranglerEnv = { ...process.env, CLOUDFLARE_ACCOUNT_ID: account };
function wranglerToken() {
  return execFileSync("npx", ["--no-install", "wrangler", "auth", "token"], {
    env: wranglerEnv,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  })
    .trim()
    .split("\n")
    .pop();
}
function accessToken() {
  const token = process.env.CLOUDFLARE_ACCESS_API_TOKEN || keychain(keychainAccess);
  if (!token)
    throw new Error(
      `Access の API token が無い。キーチェーンの service "${keychainAccess}" に入れてもらう（runbook 3.0）`,
    );
  return token;
}

async function api(token, method, path, body) {
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(20000),
  });
  const data = await response.json().catch(() => ({}));
  if (!data.success) {
    // エラーの本文には値を含めない（code と message だけ）。
    const errors = (data.errors ?? []).map((e) => `${e.code}:${e.message}`).join(", ");
    throw new Error(`${method} ${path.replace(/[0-9a-f-]{32,}/g, "<id>")} failed: ${response.status} ${errors}`);
  }
  return data.result;
}

/**
 * メンバー一覧のファイル（git の外、権限 600）を読む。1 行 1 人で「GitHub の login と、その人のメール（空白区切り）」。
 * 形が誤っていれば、どの行かだけを言って止める（メールは出さない）。
 */
export function parseMembersFile(text) {
  const members = {};
  const seen = new Set();
  text.split("\n").forEach((line, index) => {
    const [login, ...emails] = line.trim().split(/[\s,]+/).filter(Boolean);
    if (!login || login.startsWith("#")) return;
    const key = login.toLowerCase();
    const normalized = emails.map((e) => e.toLowerCase());
    if (
      !MEMBER_GROUP.test(`ideaboost:${key}`) ||
      members[key] ||
      !normalized.length ||
      normalized.some((e) => !/^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/.test(e) || seen.has(e))
    )
      throw new Error(`メンバー一覧の ${index + 1} 行目の形が違う（login の重複・メールの重複・メールの形）`);
    normalized.forEach((e) => seen.add(e));
    members[key] = normalized;
  });
  if (!Object.keys(members).length) throw new Error("メンバー一覧が空");
  return members;
}

/** メンバー一覧から Access のグループ `ideaboost:<login>` を作る・直す。一覧に無いグループは消さずに数だけ出す。 */
async function syncMemberGroups(file) {
  const { readFile } = await import("node:fs/promises");
  const members = parseMembersFile(await readFile(file, "utf8"));
  const token = accessToken();
  const groups = await api(token, "GET", "access/groups?per_page=100");
  let created = 0;
  let updated = 0;
  for (const [key, emails] of Object.entries(members)) {
    const name = `ideaboost:${key}`;
    const body = { name, include: emails.map((email) => ({ email: { email } })) };
    const existing = groups.find((g) => g.name === name);
    if (existing) {
      await api(token, "PUT", `access/groups/${existing.id}`, body);
      updated++;
    } else {
      await api(token, "POST", "access/groups", body);
      created++;
    }
  }
  const stale = groups.filter((g) => MEMBER_GROUP.test(g.name ?? "") && !members[MEMBER_GROUP.exec(g.name)[1]]).length;
  console.log(JSON.stringify({ members: Object.keys(members).length, emails: Object.values(members).flat().length, created, updated, stale }));
}

/** グループ一覧から対応表 `{キー: [メール]}` を作る。グループの Include の email 規則だけを数える。 */
export function directoryFromGroups(groups) {
  const directory = {};
  for (const group of groups) {
    const match = MEMBER_GROUP.exec(group.name ?? "");
    if (!match) continue;
    const emails = (group.include ?? [])
      .map((rule) => rule?.email?.email)
      .filter((e) => typeof e === "string" && e.includes("@"))
      .map((e) => e.trim().toLowerCase());
    if (emails.length) directory[match[1]] = [...new Set(emails)];
  }
  return directory;
}

async function state(token) {
  const [organization, providers, groups, tokens, policies, apps] = await Promise.all([
    api(token, "GET", "access/organizations"),
    api(token, "GET", "access/identity_providers"),
    api(token, "GET", "access/groups?per_page=100"),
    api(token, "GET", "access/service_tokens?per_page=100"),
    api(token, "GET", "access/policies?per_page=100"),
    api(token, "GET", "access/apps?per_page=100"),
  ]);
  const memberGroups = groups.filter((g) => MEMBER_GROUP.test(g.name ?? ""));
  return {
    teamDomain: organization?.auth_domain,
    otp: providers.find((p) => p.type === "onetimepin"),
    memberGroups,
    directory: directoryFromGroups(memberGroups),
    serviceToken: tokens.find((t) => t.name === serviceTokenName),
    classroomToken: tokens.find((t) => t.name === classroomTokenName),
    policies,
    apps,
  };
}

async function status() {
  const s = await state(accessToken());
  const apps = Object.fromEntries(
    Object.entries(targets).map(([name, t]) => {
      const app = s.apps.find((a) => a.domain === t.host);
      return [name, app ? { policies: app.policies?.map((p) => p.name) ?? [], sessionDuration: app.session_duration } : null];
    }),
  );
  const emails = Object.values(s.directory).flat().length;
  console.log(
    JSON.stringify({
      teamDomain: Boolean(s.teamDomain),
      oneTimePin: Boolean(s.otp),
      memberGroups: s.memberGroups.length,
      members: Object.keys(s.directory).length,
      memberEmails: emails,
      serviceToken: Boolean(s.serviceToken),
      serviceTokenSecretInKeychain: Boolean(keychain(keychainCi)),
      classroomToken: Boolean(s.classroomToken),
      classroomTokenSecretInKeychain: Boolean(keychain(`${keychainClassroom}-secret`)),
      apps,
    }),
  );
}

async function ensurePolicy(token, policies, name, body) {
  const existing = policies.find((p) => p.name === name);
  if (existing) return api(token, "PUT", `access/policies/${existing.id}`, { name, ...body });
  return api(token, "POST", "access/policies", { name, ...body });
}

function storeServiceToken(clientId, clientSecret) {
  for (const [name, value] of [
    ["CF_ACCESS_CLIENT_ID", clientId],
    ["CF_ACCESS_CLIENT_SECRET", clientSecret],
  ])
    execFileSync("gh", ["secret", "set", name, "--env", "production", "--repo", repository], {
      input: value,
      stdio: ["pipe", "ignore", "inherit"],
    });
  keychainPut(keychainCi, "client_id", clientId);
  keychainPut(`${keychainCi}-secret`, "client_secret", clientSecret);
}

async function apply(options = {}) {
  const target = targets[options.target ?? "production"];
  const token = accessToken();
  let s = await state(token);
  if (!s.teamDomain) throw new Error("Zero Trust の組織（team domain）が無い");
  if (!s.otp)
    await api(token, "POST", "access/identity_providers", {
      name: "One-time PIN",
      type: "onetimepin",
      config: {},
    });
  // CI 用 service token（本番だけ）。Secret は作った時（と rotate の時）にしか読めないので、その場で GitHub とキーチェーンへ渡す。
  let serviceToken = target.ci ? s.serviceToken : undefined;
  if (!target.ci) {
    // dev は人のログインだけ。
  } else if (!serviceToken) {
    serviceToken = await api(token, "POST", "access/service_tokens", {
      name: serviceTokenName,
      duration: "8760h",
    });
    storeServiceToken(serviceToken.client_id, serviceToken.client_secret);
  } else if (options.rotate || !keychain(`${keychainCi}-secret`)) {
    const rotated = await api(token, "POST", `access/service_tokens/${serviceToken.id}/rotate`);
    storeServiceToken(serviceToken.client_id, rotated.client_secret);
  }
  const ci = serviceToken
    ? await ensurePolicy(token, s.policies, "ideaboost-ci-smoke", {
        decision: "non_identity",
        include: [{ service_token: { token_id: serviceToken.id } }],
      })
    : undefined;
  // 教室のマイク（本番だけ・token を作った後だけ）。作るのは classroom-mic のサブコマンド。
  const classroom =
    target.ci && s.classroomToken
      ? await ensurePolicy(token, s.policies, "ideaboost-classroom-mic", {
          decision: "non_identity",
          include: [{ service_token: { token_id: s.classroomToken.id } }],
        })
      : undefined;
  // メンバーのグループが 1 つも無ければ、members ポリシーを付けない（誰も入れない＝fail closed）。
  let members;
  if (s.memberGroups.length)
    members = await ensurePolicy(token, s.policies, "ideaboost-members", {
      decision: "allow",
      include: s.memberGroups.map((g) => ({ group: { id: g.id } })),
      session_duration: sessionDuration,
    });
  const appBody = {
    name: target.appName,
    domain: target.host,
    type: "self_hosted",
    session_duration: sessionDuration,
    app_launcher_visible: false,
    // One-time PIN だけでログインさせる（runbook 3.1）。選択画面を出さずに PIN へ進む。
    allowed_idps: [(s.otp ?? (await state(token)).otp).id],
    auto_redirect_to_identity: true,
    ...(options.oauth === false ? {} : { oauth_configuration: oauthConfiguration }),
    policies: [ci, classroom, members].filter(Boolean).map((p, i) => ({ id: p.id, precedence: i + 1 })),
  };
  const existing = s.apps.find((a) => a.domain === target.host);
  const app = existing
    ? await api(token, "PUT", `access/apps/${existing.id}`, appBody)
    : await api(token, "POST", "access/apps", appBody);
  // Worker の secret。値は標準入力で wrangler に渡し、画面に出さない。
  const secrets = { ACCESS_TEAM_DOMAIN: s.teamDomain, ACCESS_AUD: app.aud };
  if (serviceToken) secrets.ACCESS_SERVICE_TOKEN_CLIENT_ID = serviceToken.client_id;
  if (classroom) secrets.ACCESS_CLASSROOM_MIC_CLIENT_ID = s.classroomToken.client_id;
  // dev は vars を wrangler.jsonc が正本にしていて（deploy で消える）、APP_ORIGIN も secret で持つ（runbook 9.3）。
  // 本番の APP_ORIGIN は switch で替える（public-temporary の間は旧ホストのまま）。
  if (!target.ci) secrets.APP_ORIGIN = `https://${target.host}`;
  if (Object.keys(s.directory).length) secrets.MEMBER_DIRECTORY = JSON.stringify(s.directory);
  // --env dev に --name を足すと、wrangler が名前の後ろにさらに -dev を付けた別の Worker を作る（2026-11-30 に踏んだ）。
  // env を使う先は名前を wrangler.jsonc から決めさせ、本番だけ名前を明示する。
  const where = target.env ? ["--env", target.env] : ["--name", target.worker, "--env", ""];
  execFileSync("npx", ["--no-install", "wrangler", "secret", "bulk", ...where], {
    env: wranglerEnv,
    input: JSON.stringify(secrets),
    stdio: ["pipe", "ignore", "inherit"],
  });
  s = await state(token);
  console.log(
    JSON.stringify({
      target: options.target ?? "production",
      policies: s.apps.find((a) => a.domain === target.host)?.policies?.map((p) => p.name),
      members: Object.keys(s.directory).length,
      workerSecrets: Object.keys(secrets),
    }),
  );
}

/** 教室のマイクの service token を作り（--rotate で作り直し）、Secret をキーチェーンへ入れてから apply する。 */
async function classroomMic(options = {}) {
  const token = accessToken();
  const s = await state(token);
  let created = s.classroomToken;
  if (!created) {
    created = await api(token, "POST", "access/service_tokens", {
      name: classroomTokenName,
      duration: "8760h",
    });
    keychainPut(keychainClassroom, "client_id", created.client_id);
    keychainPut(`${keychainClassroom}-secret`, "client_secret", created.client_secret);
  } else if (options.rotate || !keychain(`${keychainClassroom}-secret`)) {
    const rotated = await api(token, "POST", `access/service_tokens/${created.id}/rotate`);
    keychainPut(keychainClassroom, "client_id", created.client_id);
    keychainPut(`${keychainClassroom}-secret`, "client_secret", rotated.client_secret);
  }
  await apply({ target: "production" });
}

/** 教室の PC に設定ファイルを置く。秘密は ssh の標準入力で渡し、画面・引数・ログに出さない。 */
async function classroomMicInstall(destination, source) {
  if (!/^[a-z0-9][a-z0-9_.-]*@[a-z0-9][a-z0-9_.-]*$/i.test(destination ?? ""))
    throw new Error("ssh 先を user@host で渡す");
  const id = keychain(keychainClassroom);
  const secret = keychain(`${keychainClassroom}-secret`);
  if (!id || !secret) throw new Error("キーチェーンに教室のマイクの token が無い（classroom-mic を先に流す）");
  if (source && !/^[A-Za-z0-9_.:-]+$/.test(source)) throw new Error("source の名前が不正");
  const lines = [
    `IDEABOOST_ORIGIN=https://${host}`,
    `CF_ACCESS_CLIENT_ID=${id}`,
    `CF_ACCESS_CLIENT_SECRET=${secret}`,
    ...(source ? [`MIC_SOURCE=${source}`] : []),
  ];
  execFileSync(
    "ssh",
    [
      destination,
      "umask 077 && mkdir -p ~/.config/ideaboost-classroom-mic && cat > ~/.config/ideaboost-classroom-mic/env.new && mv ~/.config/ideaboost-classroom-mic/env.new ~/.config/ideaboost-classroom-mic/env",
    ],
    { input: lines.join("\n") + "\n", stdio: ["pipe", "ignore", "inherit"] },
  );
  console.log(JSON.stringify({ installed: true, source: source || "(default)" }));
}

function decodeClaims(jwt) {
  const [, payload] = jwt.split(".");
  return JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
}

/** service token で Access を通ったときの JWT の形（claim の名前と、sub が空か）を確かめる（runbook 4.3 の未確認事項）。 */
async function claims() {
  const id = keychain(keychainCi);
  const secret = keychain(`${keychainCi}-secret`);
  if (!id || !secret) throw new Error("service token がキーチェーンに無い（apply を先に流す）");
  const response = await fetch(`https://${host}/api/health`, {
    headers: { "CF-Access-Client-Id": id, "CF-Access-Client-Secret": secret },
    redirect: "manual",
    signal: AbortSignal.timeout(20000),
  });
  const cookie = (response.headers.getSetCookie?.() ?? []).find((c) => c.startsWith("CF_Authorization="));
  if (!cookie) {
    console.log(JSON.stringify({ status: response.status, jwt: false }));
    return;
  }
  const value = decodeClaims(cookie.slice("CF_Authorization=".length).split(";")[0]);
  console.log(
    JSON.stringify({
      status: response.status,
      claimNames: Object.keys(value).sort(),
      sub: value.sub === undefined ? "missing" : value.sub === "" ? "empty" : "present",
      email: value.email === undefined ? "missing" : "present",
      commonNameMatchesClientId: value.common_name === id,
      type: value.type ?? null,
    }),
  );
}

/**
 * 本番 Worker の変数をチームモードへ替える（runbook 2 章の (3)）。変えない binding は全部 inherit にして、
 * 前の版からそのまま引き継ぐ（secret の値を読み書きしない）。
 * - AUTH_MODE を外す（チームモード）
 * - PUBLIC_PATH を外し、同じ値を LEGACY_PUBLIC_PATH に移す（旧 URL の転送。移行期間だけ）
 * - APP_ORIGIN を新しいホストにする
 */
async function switchToTeam() {
  const token = wranglerToken();
  const settings = await api(token, "GET", `workers/scripts/${worker}/settings`);
  const byName = new Map(settings.bindings.map((b) => [b.name, b]));
  for (const name of ["ACCESS_TEAM_DOMAIN", "ACCESS_AUD", "ACCESS_SERVICE_TOKEN_CLIENT_ID", "MEMBER_DIRECTORY"])
    if (!byName.has(name)) throw new Error(`Worker の secret ${name} が無い（apply を先に流す）`);
  const publicPath = byName.get("PUBLIC_PATH");
  if (byName.get("AUTH_MODE")?.text !== "public-temporary" || publicPath?.type !== "plain_text")
    throw new Error("public-temporary ではない（切り替え済みか、想定と違う状態）");
  const bindings = [];
  for (const binding of settings.bindings) {
    if (["AUTH_MODE", "PUBLIC_PATH", "APP_ORIGIN"].includes(binding.name)) continue;
    bindings.push({ name: binding.name, type: "inherit" });
  }
  bindings.push({ name: "APP_ORIGIN", type: "plain_text", text: `https://${host}` });
  // plain_text のまま移す。チームモードでは旧 path は転送の鍵でしかなく（能力ではない）、切り戻し（runbook 7 章）で
  // 同じ path に戻すときに値を読み返せるようにする。
  bindings.push({ name: "LEGACY_PUBLIC_PATH", type: "plain_text", text: publicPath.text });
  const form = new FormData();
  form.set("settings", new Blob([JSON.stringify({ bindings })], { type: "application/json" }));
  const response = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${account}/workers/scripts/${worker}/settings?bindings_inherit=strict`,
    {
      method: "PATCH",
      headers: { Authorization: `Bearer ${token}` },
      body: form,
      redirect: "error",
      signal: AbortSignal.timeout(20000),
    },
  );
  const data = await response.json();
  if (!data.success)
    throw new Error(`switch failed: ${(data.errors ?? []).map((e) => `${e.code}:${e.message}`).join(", ")}`);
  // 応答は変えた binding だけを返すので、読み直して全体を確かめる（値は出さない）。
  const after = await api(token, "GET", `workers/scripts/${worker}/settings`);
  const names = after.bindings.map((b) => b.name);
  const missing = settings.bindings
    .map((b) => b.name)
    .filter((n) => !["AUTH_MODE", "PUBLIC_PATH"].includes(n) && !names.includes(n));
  if (names.includes("AUTH_MODE") || names.includes("PUBLIC_PATH") || missing.length)
    throw new Error(`switch の読み直しが想定と違う: missing=${missing.join(",")}`);
  // CI のスモークの宛先を新ホストのルートにする（guard が受け入れるのは新ホストのルートか旧ホストの旧 path だけ）。
  execFileSync("gh", ["secret", "set", "PRODUCTION_BASE_URL", "--env", "production", "--repo", repository], {
    input: `https://${host}/`,
    stdio: ["pipe", "ignore", "inherit"],
  });
  console.log(JSON.stringify({ switched: true, bindings: names.length, productionBaseUrl: "updated" }));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const command = process.argv[2];
  const target = process.argv.includes("--dev") ? "dev" : "production";
  const run = {
    status,
    apply: () => apply({ target, rotate: process.argv.includes("--rotate") }),
    claims,
    members: () => syncMemberGroups(process.argv[3]),
    "classroom-mic": () => classroomMic({ rotate: process.argv.includes("--rotate") }),
    "classroom-mic-install": () => classroomMicInstall(process.argv[3], process.argv[4]),
    switch: switchToTeam,
  }[command];
  if (!run) {
    console.error("usage: node scripts/access-admin.mjs status|apply [--dev] [--rotate]|members <file>|claims|switch");
    process.exit(2);
  }
  run().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
