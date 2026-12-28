#!/usr/bin/env node
/**
 * PR の跡を Laminar へ押し込む（Laminar の docs/SCHOOL-SCRUM.md「PR の跡」）。
 *
 *   npm run scrum:prs-laminar          5 つのリポジトリの PR を読み、Laminar の POST /bot/scrum/prs へ送る
 *   npm run scrum:sync-laminar         同期の最後（8.）でも同じことをする
 *
 * Laminar の Worker の Cron は鍵なしで GitHub を読むが、Workers の共有の出口では断られ、非公開のリポジトリは読めない。
 * GitHub App の鍵を Worker に移さないため、mini で読んで生の PR を渡す。PBI・Task への結び付けは Laminar が
 * Cron と同じ推定で決める（bot の pr op が常に勝つ）。同じ PR は Laminar で上書きされ、二重にならない。
 *
 * 読み方: まず mini の gh のログインで読み、読めない（404・403）リポジトリだけ GitHub App junhat6-ai-agent の
 * 1 時間のトークン（~/.claude/skills/token-issuer/gh_app_token.py、pull_requests=read に絞る）で読む。
 * トークンの値は環境変数で gh に渡すだけで、表示しない。
 * 各リポジトリ、更新の新しい順に 100 件ずつ、90 日より前の更新に届くか 5 ページまで。
 * 表は数字だけ（題・本文・人の名前は出さない。非公開リポジトリの題も出さない）。
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { laminarFromEnv } from "./scrum-import-laminar.mjs";

const run = promisify(execFile);
export const PR_REPOS = [
  "engineer-first/idea-boost",
  "junhat6/laminar",
  "junhat6/ideaboost-whiteboard",
  "junhat6/kobe-student-hub",
  "engineer-first/kobe-student-hack-2027",
];
const PAGES = 5;
const DAYS = 90;
/**
 * 送る本文の長さ。Laminar（pr-sync.ts の workRefs）が番号を探すのは本文の先頭 20,000 字だけなので、同じ所で切っても
 * 結び付けは変わらない。切らないと、GitHub の上限（65,536 文字）近くの絵文字入りの本文が、受け口の上限
 * （UTF-16 の数えで 65,536）を超え、まとめて送る全リポジトリ分が 400 で落ちる。
 */
const BODY_MAX = 20_000;
const APP_TOKEN = join(
  homedir(),
  ".claude/skills/token-issuer/gh_app_token.py",
);

/** GitHub の pulls の 1 件から、Laminar が読む項目だけを残す。 */
export function slim(p) {
  return {
    number: p.number,
    state: p.state,
    title: p.title,
    body: p.body?.slice(0, BODY_MAX) ?? null,
    user: p.user ? { login: p.user.login, type: p.user.type } : null,
    head: p.head ? { ref: p.head.ref } : null,
    created_at: p.created_at,
    closed_at: p.closed_at ?? null,
    merged_at: p.merged_at ?? null,
  };
}

/** gh で 1 リポジトリを読む。token があれば GH_TOKEN として渡す（値は出さない）。 */
async function readWithGh(repo, token, now = Date.now()) {
  const env = { ...process.env, ...(token ? { GH_TOKEN: token } : {}) };
  const out = [];
  const since = new Date(now - DAYS * 86_400_000).toISOString();
  for (let page = 1; page <= PAGES; page++) {
    const { stdout } = await run(
      "gh",
      [
        "api",
        `repos/${repo}/pulls?state=all&sort=updated&direction=desc&per_page=100&page=${page}`,
      ],
      { env, maxBuffer: 64 * 1024 * 1024, timeout: 60_000 },
    );
    const list = JSON.parse(stdout);
    out.push(...list.map(slim));
    if (list.length < 100 || (list.at(-1)?.updated_at ?? "") < since) break;
  }
  return out;
}

/** App の 1 時間のトークン（そのリポジトリの pull_requests=read だけ）。作れなければ null。 */
async function appToken(repo) {
  if (!existsSync(APP_TOKEN)) return null;
  const [owner, name] = repo.split("/");
  try {
    const { stdout } = await run(
      "python3",
      [APP_TOKEN, "token", owner, name, "--perm", "pull_requests=read"],
      { timeout: 60_000 },
    );
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

/** 1 リポジトリを読む: gh のログイン → だめなら App のトークン。どちらもだめなら null。 */
export async function readRepo(
  repo,
  { gh = readWithGh, token = appToken } = {},
) {
  try {
    return { prs: await gh(repo, null), via: "gh" };
  } catch {
    const t = await token(repo);
    if (!t) return { prs: null, via: null };
    try {
      return { prs: await gh(repo, t), via: "app" };
    } catch {
      return { prs: null, via: null };
    }
  }
}

/** 読めたリポジトリの PR を Laminar へ 1 回で送る。返り値は Laminar のリポジトリごとの件数。 */
export async function pushPrs(api, repos = PR_REPOS, deps) {
  const read = [];
  const unreadable = [];
  for (const repo of repos) {
    const r = await readRepo(repo, deps);
    if (r.prs) read.push({ repo, prs: r.prs, via: r.via });
    else unreadable.push(repo);
  }
  if (!read.length) return { read, unreadable, result: null };
  const result = await api.post("/bot/scrum/prs", {
    repos: read.map(({ repo, prs }) => ({ repo, prs })),
  });
  return { read, unreadable, result };
}

/** リポジトリごとの表（数字だけ）。 */
export function formatPrs({ read, unreadable, result }) {
  const rows = [
    [
      "リポジトリ",
      "読んだ",
      "読み方",
      "Laminar の PR",
      "結ばれた",
      "結ばれなかった",
    ],
  ];
  const byRepo = new Map((result?.repos ?? []).map((r) => [r.repo, r]));
  for (const r of read) {
    const l = byRepo.get(r.repo);
    rows.push([
      r.repo,
      String(r.prs.length),
      r.via,
      String(l?.prs ?? "—"),
      String(l?.linked ?? "—"),
      String(l?.unlinked ?? "—"),
    ]);
  }
  for (const repo of unreadable)
    rows.push([repo, "読めない", "—", "—", "—", "—"]);
  const w = rows[0].map((_, i) =>
    Math.max(...rows.map((r) => [...r[i]].length)),
  );
  return rows
    .map((r) =>
      r.map((c, i) => c + " ".repeat(w[i] - [...c].length)).join("  "),
    )
    .join("\n");
}

async function main() {
  const { secrets } = await import("./scrum-sync-laminar.mjs");
  const env = await secrets(process.env, [
    "LAMINAR_ACCESS_ID",
    "LAMINAR_ACCESS_SECRET",
    "LAMINAR_PK",
  ]);
  const out = await pushPrs(laminarFromEnv(env));
  console.log(formatPrs(out));
  if (out.unreadable.length) process.exit(1);
}

if (import.meta.url === `file://${process.argv[1]}`)
  main().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
