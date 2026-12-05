import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPair, SignJWT, createLocalJWKSet, exportJWK } from "jose";
import { authenticate } from "../worker/auth.ts";
import { createWorker } from "../worker/index.ts";
const keys = await generateKeyPair("RS256");
const jwks = createLocalJWKSet({
  keys: [{ ...(await exportJWK(keys.publicKey)), kid: "test", alg: "RS256" }],
});
const env = {
  ACCESS_TEAM_DOMAIN: "team.cloudflareaccess.com",
  ACCESS_AUD: "board",
  APP_ORIGIN: "https://board.example",
  ALLOWED_EMAILS: "member@example.com",
};
async function token(overrides: Record<string, unknown> = {}) {
  return new SignJWT({ email: "member@example.com", ...overrides })
    .setProtectedHeader({ alg: "RS256", kid: "test" })
    .setSubject("member")
    .setIssuer("https://team.cloudflareaccess.com")
    .setAudience("board")
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(keys.privateKey);
}
const req = (path = "/", jwt?: string) =>
  new Request("https://board.example" + path, {
    headers: jwt ? { "Cf-Access-Jwt-Assertion": jwt } : {},
  });
test("valid member JWT; spoofed email/header alone rejected", async () => {
  assert.equal(
    (await authenticate(req("/", await token()), env, jwks)).email,
    "member@example.com",
  );
  await assert.rejects(
    authenticate(
      new Request("https://board.example", {
        headers: {
          "Cf-Access-Authenticated-User-Email": "member@example.com",
          "x-verified-user-id": "fake",
        },
      }),
      env,
      jwks,
    ),
    { status: 401 },
  );
});
test("nonmember, wrong audience, expired, forged, unconfigured denied", async () => {
  await assert.rejects(
    authenticate(
      req("/", await token({ email: "outsider@example.com" })),
      env,
      jwks,
    ),
    { status: 403 },
  );
  await assert.rejects(
    authenticate(
      req("/", await token()),
      { ...env, ACCESS_AUD: "other" },
      jwks,
    ),
    { status: 401 },
  );
  const expired = await new SignJWT({ email: "member@example.com" })
    .setProtectedHeader({ alg: "RS256", kid: "test" })
    .setSubject("member")
    .setIssuer("https://team.cloudflareaccess.com")
    .setAudience("board")
    .setIssuedAt(1)
    .setExpirationTime(2)
    .sign(keys.privateKey);
  await assert.rejects(authenticate(req("/", expired), env, jwks), {
    status: 401,
  });
  await assert.rejects(authenticate(req("/", "fake.fake.fake"), env, jwks), {
    status: 401,
  });
  await assert.rejects(authenticate(req(), {}, jwks), { status: 503 });
});
test("all HTML, static and API routes are gated, including nonmember", async () => {
  const worker = createWorker((r, e) => authenticate(r, e, jwks));
  let assets = 0;
  const bindings = {
    ...env,
    ASSETS: {
      fetch: async () => {
        assets++;
        return new Response("private");
      },
    },
  } as any;
  for (const path of [
    "/",
    "/app.js",
    "/styles.css",
    "/api/board",
    "/api/health",
    "/mcp",
  ]) {
    assert.equal((await worker.fetch(req(path), bindings)).status, 401);
    assert.equal(
      (
        await worker.fetch(
          req(path, await token({ email: "outsider@example.com" })),
          bindings,
        )
      ).status,
      403,
    );
  }
  assert.equal(assets, 0);
  assert.equal(
    (await worker.fetch(req("/", await token()), bindings)).status,
    200,
  );
  assert.equal(assets, 1);
});
test("cross-origin writes and alternate host denied before API invocation", async () => {
  let calls = 0;
  const w = createWorker(
    (r, e) => authenticate(r, e, jwks),
    async () => {
      calls++;
      return new Response("ok");
    },
  );
  const jwt = await token();
  const bindings = { ...env, ASSETS: {} } as any;
  const request = new Request("https://board.example/api/issues/1", {
    method: "POST",
    headers: { "Cf-Access-Jwt-Assertion": jwt, Origin: "https://evil.example" },
  });
  assert.equal((await w.fetch(request, bindings)).status, 403);
  assert.equal(
    (
      await w.fetch(
        new Request("https://preview.example/", {
          headers: { "Cf-Access-Jwt-Assertion": jwt },
        }),
        bindings,
      )
    ).status,
    403,
  );
  assert.equal(calls, 0);
});
test("worker replaces spoofed identity and sets security headers", async () => {
  const w = createWorker(
    (r, e) => authenticate(r, e, jwks),
    async (r) => {
      assert.equal(r.headers.get("x-verified-user-id"), "member");
      assert.equal(r.headers.get("oai-authenticated-user-id"), null);
      return new Response("ok");
    },
  );
  const r = await w.fetch(
    new Request("https://board.example/api/board", {
      headers: {
        "Cf-Access-Jwt-Assertion": await token(),
        "x-verified-user-id": "attacker",
        "oai-authenticated-user-id": "owner",
      },
    }),
    { ...env, ASSETS: {} } as any,
  );
  assert.equal(r.status, 200);
  assert.match(
    r.headers.get("Content-Security-Policy")!,
    /frame-ancestors 'none'/,
  );
  assert.equal(r.headers.get("Cache-Control"), "private, no-store");
});
test("応答に版の印を付け、開きっぱなしの古い画面が新しい版に気づけるようにする（印が無い構成では付けない）", async () => {
  const w = createWorker(
    (r, e) => authenticate(r, e, jwks),
    async () => new Response("ok"),
  );
  const request = async () =>
    new Request("https://board.example/api/board", {
      headers: { "Cf-Access-Jwt-Assertion": await token() },
    });
  const withVersion = await w.fetch(await request(), {
    ...env,
    ASSETS: {},
    CF_VERSION_METADATA: { id: "version-a" },
  } as any);
  assert.equal(withVersion.headers.get("X-App-Version"), "version-a");
  const without = await w.fetch(await request(), {
    ...env,
    ASSETS: {},
  } as any);
  assert.equal(without.headers.get("X-App-Version"), null);
});
test("リモート MCP も Access の JWT が無い・不正なら閉じ（許可外は上の経路一覧で確かめる）、ローカル専用の鍵は https の本番・dev では全ルート 503", async () => {
  const worker = createWorker();
  const mcpEnv = {
    ...env,
    TEAM_NOTES_ENABLED: "true",
    TEAM_NOTES_MCP_ENABLED: "true",
    TEAM_NOTES: {
      getByName: () => ({ fetch: async () => Response.json({ ok: true }) }),
    },
    ASSETS: { fetch: async () => new Response("private") },
  } as any;
  const post = (jwt?: string, base = "https://board.example") =>
    new Request(base + "/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(jwt ? { "Cf-Access-Jwt-Assertion": jwt } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
  const devKeys = JSON.stringify({
    keys: [{ ...(await exportJWK(keys.publicKey)), kid: "test", alg: "RS256" }],
  });
  // https の APP_ORIGIN（本番・dev の workers.dev）に開発用の鍵が置かれていたら、署名が正しくても閉じる。
  for (const jwt of [undefined, await token()]) {
    const response = await worker.fetch(post(jwt), {
      ...mcpEnv,
      ACCESS_DEV_JWKS: devKeys,
    });
    assert.equal(response.status, 503);
    assert.equal(
      ((await response.json()) as any).error,
      "dev_keys_not_allowed",
    );
  }
  // localhost の wrangler dev だけ、試験用の鍵で署名した JWT を同じ検証（issuer・audience・許可一覧）に通す。
  const local = {
    ...mcpEnv,
    APP_ORIGIN: "http://localhost:8787",
    ACCESS_DEV_JWKS: devKeys,
  };
  const at = "http://localhost:8787";
  assert.equal((await worker.fetch(post(undefined, at), local)).status, 401);
  assert.equal(
    (await worker.fetch(post("fake.fake.fake", at), local)).status,
    401,
  );
  assert.equal(
    (await worker.fetch(post(await token(), at), local)).status,
    200,
  );
  // 別の鍵で署名した JWT は、開発用の鍵があっても通らない。
  const other = await generateKeyPair("RS256");
  const forged = await new SignJWT({ email: env.ALLOWED_EMAILS })
    .setProtectedHeader({ alg: "RS256", kid: "test" })
    .setSubject("member")
    .setIssuer("https://team.cloudflareaccess.com")
    .setAudience("board")
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(other.privateKey);
  assert.equal((await worker.fetch(post(forged, at), local)).status, 401);
});

// CI の本番スモーク用の Access service token（runbook 4.3）。漏れても読み取りしかできないことが契約。
async function serviceToken(commonName: string) {
  return new SignJWT({ common_name: commonName })
    .setProtectedHeader({ alg: "RS256", kid: "test" })
    .setSubject("")
    .setIssuer("https://team.cloudflareaccess.com")
    .setAudience("board")
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(keys.privateKey);
}
const serviceEnv = { ...env, ACCESS_SERVICE_TOKEN_CLIENT_ID: "ci.access" };
test("service token は登録済みの Client ID だけ通り、email も common_name も無い JWT は 401", async () => {
  const principal = await authenticate(
    req("/", await serviceToken("ci.access")),
    serviceEnv,
    jwks,
  );
  assert.equal(principal.id, "service:ci-smoke");
  await assert.rejects(
    authenticate(
      req("/", await serviceToken("other.access")),
      serviceEnv,
      jwks,
    ),
    { status: 403 },
  );
  // Client ID の登録が無ければ、どの service token も通さない。
  await assert.rejects(
    authenticate(req("/", await serviceToken("ci.access")), env, jwks),
    { status: 403 },
  );
  const bare = await new SignJWT({})
    .setProtectedHeader({ alg: "RS256", kid: "test" })
    .setSubject("member")
    .setIssuer("https://team.cloudflareaccess.com")
    .setAudience("board")
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(keys.privateKey);
  await assert.rejects(authenticate(req("/", bare), serviceEnv, jwks), {
    status: 401,
  });
  // 署名・audience の検証は人と同じ。
  await assert.rejects(
    authenticate(
      req("/", await serviceToken("ci.access")),
      { ...serviceEnv, ACCESS_AUD: "other" },
      jwks,
    ),
    { status: 401 },
  );
});

test("教室のマイクの service token は、登録した Client ID のときだけ device の主体になる", async () => {
  const micEnv = {
    ...serviceEnv,
    ACCESS_CLASSROOM_MIC_CLIENT_ID: "mic.access",
  };
  const mic = await authenticate(
    req("/", await serviceToken("mic.access")),
    micEnv,
    jwks,
  );
  assert.equal(mic.id, "device:classroom-mic");
  // CI の token は CI のまま（教室のマイクの権限を持たない）。登録が無ければ教室のマイクも通さない。
  const ci = await authenticate(
    req("/", await serviceToken("ci.access")),
    micEnv,
    jwks,
  );
  assert.equal(ci.id, "service:ci-smoke");
  await assert.rejects(
    authenticate(req("/", await serviceToken("mic.access")), serviceEnv, jwks),
    { status: 403 },
  );
});

test("service token の主体はスモークが読む経路と静的ファイルの GET だけ。書き込み・付箋・MCP は 403", async () => {
  let apiCalls = 0;
  const worker = createWorker(
    async () => ({ id: "service:ci-smoke", email: "", service: true as const }),
    async (request: Request) => {
      if (!new URL(request.url).pathname.startsWith("/api/")) return null;
      apiCalls++;
      return Response.json({ ok: true });
    },
  );
  const workerEnv = {
    ...serviceEnv,
    TEAM_NOTES_ENABLED: "true",
    TEAM_NOTES_MCP_ENABLED: "true",
    ASSETS: { fetch: async () => new Response("asset") },
  } as any;
  const call = (path: string, method = "GET") =>
    worker.fetch(
      new Request("https://board.example" + path, {
        method,
        headers: {
          Origin: "https://board.example",
          "content-type": "application/json",
        },
        body: method === "POST" ? "{}" : undefined,
      }),
      workerEnv,
    );
  for (const path of ["/api/health", "/api/current-sprint", "/", "/app.js"])
    assert.equal((await call(path)).status, 200, path);
  for (const [path, method] of [
    ["/api/board", "GET"],
    ["/api/team-notes", "GET"],
    ["/api/team-notes", "POST"],
    ["/api/issues/2", "POST"],
    ["/api/burndown/schedule", "POST"],
    ["/api/burndown/daily", "POST"],
    ["/api/review-notes?milestone=9", "GET"],
    ["/api/review-notes", "POST"],
    ["/mcp", "POST"],
  ]) {
    const response = await call(path, method);
    assert.equal(response.status, 403, `${method} ${path}`);
    assert.equal(
      ((await response.json()) as any).error,
      "service_token_read_only",
    );
  }
  assert.equal(apiCalls, 2);
});

test("service token の会議まとめは、確認用の secret がある間の POST /api/meetings/digest だけ通り、枠でも数える", async () => {
  const keys: string[] = [];
  let digests = 0;
  const worker = createWorker(
    async () => ({ id: "service:ci-smoke", email: "", service: true as const }),
    async () => null,
    async (request: Request) => {
      if (!new URL(request.url).pathname.startsWith("/api/meetings"))
        return null;
      digests++;
      return Response.json({ ok: true });
    },
  );
  const base = {
    ...serviceEnv,
    MEETINGS_AI_ENABLED: "true",
    MEETINGS_LIMITER: {
      limit: async ({ key }: { key: string }) => (
        keys.push(key),
        { success: true }
      ),
    },
    ASSETS: { fetch: async () => new Response("asset") },
  };
  const call = (
    e: Record<string, unknown>,
    path = "/api/meetings/digest",
    method = "POST",
  ) =>
    worker.fetch(
      new Request("https://board.example" + path, {
        method,
        headers: {
          Origin: "https://board.example",
          "content-type": "application/json",
        },
        body: method === "POST" ? "{}" : undefined,
      }),
      e as any,
    );
  // secret が無い（既定）・"true" 以外では今までどおり 403。
  for (const flag of [undefined, "TRUE", "1"]) {
    const r = await call({ ...base, MEETINGS_SERVICE_SMOKE: flag });
    assert.equal(r.status, 403, String(flag));
    assert.equal(((await r.json()) as any).error, "service_token_read_only");
  }
  const smoke = { ...base, MEETINGS_SERVICE_SMOKE: "true" };
  // 一覧や、ほかの書き込みは secret があっても 403。
  for (const [path, method] of [
    ["/api/meetings", "GET"],
    ["/api/issues/2", "POST"],
    ["/api/team-notes", "POST"],
  ])
    assert.equal(
      (await call(smoke, path, method)).status,
      403,
      `${method} ${path}`,
    );
  assert.equal(digests, 0);
  assert.equal((await call(smoke)).status, 200);
  assert.equal(digests, 1);
  assert.deepEqual(keys, ["meetings:service:ci-smoke"]);
});

test("チームモードの旧 public path は、認証の後に GET だけルートへ 308 で転送し、POST は 404", async () => {
  const legacy = "/b/" + "c".repeat(48);
  let authCalls = 0;
  const worker = createWorker(async () => {
    authCalls++;
    return { id: "member", email: "member@example.com" };
  });
  const workerEnv = {
    ...env,
    LEGACY_PUBLIC_PATH: legacy,
    ASSETS: { fetch: async () => new Response("asset") },
  } as any;
  const get = await worker.fetch(
    new Request("https://board.example" + legacy + "/app.js?v=1"),
    workerEnv,
  );
  assert.equal(get.status, 308);
  assert.equal(get.headers.get("location"), "https://board.example/app.js?v=1");
  const bare = await worker.fetch(
    new Request("https://board.example" + legacy),
    workerEnv,
  );
  assert.equal(bare.headers.get("location"), "https://board.example/");
  const post = await worker.fetch(
    new Request("https://board.example" + legacy + "/api/issues/2", {
      method: "POST",
      headers: { Origin: "https://board.example" },
      body: "{}",
    }),
    workerEnv,
  );
  assert.equal(post.status, 404);
  assert.equal(authCalls, 3);
  // 未認証なら転送より先に認証で止まる（転送が認証を迂回しない）。
  const guarded = createWorker(async () => {
    throw new (await import("../worker/auth.ts")).AccessError(
      401,
      "sign_in_required",
    );
  });
  assert.equal(
    (
      await guarded.fetch(
        new Request("https://board.example" + legacy + "/"),
        workerEnv,
      )
    ).status,
    401,
  );
});

test("旧ホストの旧 public path は、認証の前に新ホストのルートへ 1 回の 308。それ以外の旧ホストの要求は API に届かない", async () => {
  const legacy = "/b/" + "d".repeat(48);
  let authCalls = 0;
  let apiCalls = 0;
  const worker = createWorker(
    async () => {
      authCalls++;
      return { id: "member", email: "member@example.com" };
    },
    async () => {
      apiCalls++;
      return new Response("ok");
    },
  );
  const workerEnv = {
    ...env,
    LEGACY_PUBLIC_PATH: legacy,
    ASSETS: { fetch: async () => new Response("asset") },
  } as any;
  const old = "https://old.workers.example";
  const get = await worker.fetch(
    new Request(old + legacy + "/app.js?v=1"),
    workerEnv,
  );
  assert.equal(get.status, 308);
  // 転送先は APP_ORIGIN に固定（Host ヘッダーや path から作らない）。新ホストで旧 path を経由しない。
  assert.equal(get.headers.get("location"), "https://board.example/app.js?v=1");
  const bare = await worker.fetch(new Request(old + legacy), workerEnv);
  assert.equal(bare.headers.get("location"), "https://board.example/");
  const post = await worker.fetch(
    new Request(old + legacy + "/api/issues/2", { method: "POST", body: "{}" }),
    workerEnv,
  );
  assert.equal(post.status, 404);
  for (const path of ["/", "/api/health", "/b/" + "e".repeat(48) + "/"]) {
    const response = await worker.fetch(new Request(old + path), workerEnv);
    assert.equal(response.status, 403, path);
    assert.equal(
      ((await response.json()) as any).error,
      "hostname_not_allowed",
    );
  }
  assert.equal(authCalls, 0);
  assert.equal(apiCalls, 0);
});

test("メンバー対応表: 複数のメールを 1 人の主体にそろえ、表に無い人・壊れた表は閉じる", async () => {
  const directory = JSON.stringify({
    "member-a": ["member@example.com", "Member.School@example.edu"],
    "member-b": ["other@example.com"],
  });
  const directoryEnv = {
    ...env,
    ALLOWED_EMAILS: undefined,
    MEMBER_DIRECTORY: directory,
  };
  const first = await authenticate(req("/", await token()), directoryEnv, jwks);
  const second = await authenticate(
    req("/", await token({ email: "member.school@example.edu" })),
    directoryEnv,
    jwks,
  );
  assert.equal(first.id, "member:member-a");
  assert.equal(second.id, "member:member-a");
  await assert.rejects(
    authenticate(
      req("/", await token({ email: "outsider@example.com" })),
      directoryEnv,
      jwks,
    ),
    { status: 403, code: "member_not_allowed" },
  );
  // ALLOWED_EMAILS も置かれていれば、両方にある人だけ。
  await assert.rejects(
    authenticate(
      req("/", await token({ email: "other@example.com" })),
      { ...directoryEnv, ALLOWED_EMAILS: "member@example.com" },
      jwks,
    ),
    { status: 403 },
  );
  for (const broken of [
    "not json",
    "[]",
    "{}",
    JSON.stringify({ "Member A": ["member@example.com"] }),
    JSON.stringify({ "member-a": [] }),
    JSON.stringify({ "member-a": ["no-at-sign"] }),
    // 1 つのメールが 2 人に属する表は、どちらの主体か決められないので閉じる。
    JSON.stringify({
      "member-a": ["member@example.com"],
      "member-b": ["MEMBER@example.com"],
    }),
  ])
    await assert.rejects(
      authenticate(
        req("/", await token()),
        { ...env, MEMBER_DIRECTORY: broken },
        jwks,
      ),
      { status: 503, code: "access_not_configured" },
      broken,
    );
});

test("会議まとめの AI 生成はチームモードで利用者ごとの枠を通る。枠切れは 429、binding が無ければ 503 で、handler に届かない", async () => {
  const keys: string[] = [];
  let digests = 0;
  const worker = createWorker(
    async () => ({ id: "member", email: "member@example.com" }),
    async () => null,
    async (request: Request) => {
      if (!new URL(request.url).pathname.startsWith("/api/meetings"))
        return null;
      digests++;
      return Response.json({ ok: true });
    },
  );
  const limiter = (success: boolean) => ({
    limit: async ({ key }: { key: string }) => {
      keys.push(key);
      return { success };
    },
  });
  const base = {
    ...env,
    MEETINGS_AI_ENABLED: "true",
    ASSETS: { fetch: async () => new Response("asset") },
  };
  const call = (
    e: Record<string, unknown>,
    path = "/api/meetings/digest",
    method = "POST",
  ) =>
    worker.fetch(
      new Request("https://board.example" + path, {
        method,
        headers: {
          Origin: "https://board.example",
          "content-type": "application/json",
        },
        body: method === "POST" ? "{}" : undefined,
      }),
      e as any,
    );
  assert.equal(
    (await call({ ...base, MEETINGS_LIMITER: limiter(true) })).status,
    200,
  );
  assert.deepEqual(keys, ["meetings:member"]);
  assert.equal(
    (await call({ ...base, MEETINGS_LIMITER: limiter(false) })).status,
    429,
  );
  assert.equal((await call(base)).status, 503);
  // 一覧（GET）は AI を呼ばないので枠を使わない。
  assert.equal((await call(base, "/api/meetings", "GET")).status, 200);
  assert.equal(digests, 2);
});
