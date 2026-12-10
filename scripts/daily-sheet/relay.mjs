#!/usr/bin/env node
/**
 * mini の常駐の中継（ADR 031）。作業ボードに貯まった「管理簿へ入れる」の頼みを受け取り、gog（学校のアカウント）で
 * 学校の DS 管理簿へ書き、結果を作業ボードへ返す。AI は使わない。書くのは人がボタンを押して作った頼みだけ。
 *
 *   node relay.mjs            常駐（launchd から）
 *   node relay.mjs --once     1 回だけ受け取って終わる
 *   node relay.mjs --dry-run  受け取らずに、設定のシートを読んで表の形を確かめるだけ（書かない）
 *
 * 設定: ~/.config/ideaboost-daily-sheet/config.json（DAILY_SHEET_CONFIG で替えられる）
 *   { "relayUrl": "https://<workers.dev のホスト>/relay/daily-sheet", "spreadsheetId": "...", "tab": "DS管理簿 #3",
 *     "account": "school", "keychainService": "ideaboost-daily-sheet-relay" }
 * 合言葉はキーチェーン（service = keychainService）から読む。ログには頼みの id・件数・失敗の種類だけを出し、
 * 記入の中身・氏名・合言葉は出さない。
 */
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  HEADER_ROW,
  headerOk,
  newerTabs,
  planWrite,
  verifyWrite,
} from "./plan.mjs";

const run = promisify(execFile);
const args = new Set(process.argv.slice(2));
const CONFIG =
  process.env.DAILY_SHEET_CONFIG ||
  join(homedir(), ".config/ideaboost-daily-sheet/config.json");
const GOG = process.env.GOG_PATH || "/opt/homebrew/bin/gog";

const log = (...m) =>
  console.log(new Date().toISOString(), ...m.map((x) => String(x)));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function loadConfig() {
  const c = JSON.parse(await readFile(CONFIG, "utf8"));
  for (const k of ["relayUrl", "spreadsheetId", "tab", "account"])
    if (typeof c[k] !== "string" || !c[k])
      throw new Error(`設定に ${k} がありません`);
  if (!/^DS管理簿\s*#\d+$/.test(c.tab))
    throw new Error("tab は「DS管理簿 #番号」の形だけを許します");
  return { keychainService: "ideaboost-daily-sheet-relay", ...c };
}
async function secret(cfg) {
  if (process.env.DAILY_SHEET_RELAY_SECRET)
    return process.env.DAILY_SHEET_RELAY_SECRET;
  const { stdout } = await run("/usr/bin/security", [
    "find-generic-password",
    "-s",
    cfg.keychainService,
    "-w",
  ]);
  return stdout.trim();
}

/**
 * gog に渡す環境。mini の gog は鍵を暗号化ファイル（file keyring）に置き、その合言葉をログインシェル（~/.zshenv）が
 * GOG_KEYRING_PASSWORD に入れている。launchd の常駐はシェルを通らないので、同じファイルから読んで gog にだけ渡す
 * （2026-12-09: 常駐だけ「no TTY available for keyring file backend password prompt」で落ちた）。値はログに出さない。
 */
const KEYRING_PASS =
  process.env.GOG_KEYRING_PASS_FILE ||
  join(homedir(), ".local/state/gog-setup/keyring-pass");
async function gogEnv() {
  if (process.env.GOG_KEYRING_PASSWORD) return process.env;
  try {
    const pass = (await readFile(KEYRING_PASS, "utf8")).trim();
    if (pass)
      return {
        ...process.env,
        GOG_KEYRING_BACKEND: "file",
        GOG_KEYRING_PASSWORD: pass,
      };
  } catch {
    /* ファイルが無ければ gog の既定（キーチェーン）に任せる */
  }
  return process.env;
}
/** gog の失敗の種類。標準エラーには氏名やメールが混ざりうるので、種類だけを取り出して返す・記録する。 */
export function gogFailure(stderr) {
  const s = String(stderr ?? "");
  if (/keyring/i.test(s)) return "gog_keyring";
  if (/invalid_grant|expired|revoked|unauthorized_client|reauth/i.test(s))
    return "gog_auth_expired";
  if (/PERMISSION_DENIED|403|insufficient/i.test(s)) return "gog_permission";
  if (/timeout|ETIMEDOUT|ENOTFOUND|ECONNRESET|network|dial tcp/i.test(s))
    return "gog_network";
  return "gog_failed";
}
async function gog(cfg, argv) {
  try {
    const { stdout } = await run(
      GOG,
      [...argv, "-a", cfg.account, "--json", "--no-input"],
      { maxBuffer: 32 * 1024 * 1024, timeout: 60_000, env: await gogEnv() },
    );
    return JSON.parse(stdout);
  } catch (e) {
    const err = new Error("gog failed");
    err.kind = e?.killed ? "gog_network" : gogFailure(e?.stderr);
    throw err;
  }
}
const range = (cfg, from, to = "") =>
  `'${cfg.tab.replaceAll("'", "''")}'!A${from}:L${to}`;
async function readTable(cfg) {
  const r = await gog(cfg, [
    "sheets",
    "get",
    cfg.spreadsheetId,
    range(cfg, HEADER_ROW),
    "--render",
    "UNFORMATTED_VALUE",
  ]);
  return r.values ?? [];
}
/** タブの一覧（名前と gid）。gid は画面が書いた行を開くリンクに使う。 */
async function tabs(cfg) {
  const r = await gog(cfg, ["sheets", "metadata", cfg.spreadsheetId]);
  return (r.sheets ?? []).map((s) => ({
    title: s.properties?.title ?? "",
    gid: s.properties?.sheetId,
  }));
}
async function batchUpdate(cfg, cells, input) {
  if (!cells.length) return;
  const dir = await mkdtemp(join(tmpdir(), "daily-sheet-"));
  const file = join(dir, "data.json");
  try {
    await writeFile(
      file,
      JSON.stringify(
        cells.map((c) => ({ range: c.range, values: [[c.value]] })),
      ),
      { mode: 0o600 },
    );
    await gog(cfg, [
      "sheets",
      "batch-update",
      cfg.spreadsheetId,
      "--data-json",
      "@" + file,
      "--input",
      input,
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
const jstYear = () => new Date(Date.now() + 9 * 3600_000).getUTCFullYear();

/** 失敗の知らせ。原因と、人が次にすることを書く。 */
export function failureMessage(kind, wrote) {
  const why =
    {
      gog_keyring:
        "mini の常駐が Google の鍵（gog）を開けませんでした。mini の設定の問題で、作業ボードの係が直します。",
      gog_auth_expired:
        "mini の学校のアカウントの Google の許可が切れています。作業ボードの係が mini で許可をやり直します。",
      gog_permission:
        "mini の学校のアカウントに管理簿を書く権限がありません（共有の設定を確かめてください）。",
      gog_network:
        "mini から Google へつながりませんでした（通信）。少し待ってもう一度押してください。",
    }[kind] ?? "mini から管理簿を読み書きできませんでした。";
  return wrote
    ? `${why} 書いている途中で止まったので、管理簿の今日の行を見て確かめてください（もう一度押しても行は増えません）。`
    : `${why} 管理簿には何も書いていません。今日の分は「コピーする」で貼れます。`;
}

/** 1 件の頼みを管理簿へ入れる。結果は作業ボードへ返す形（中身・氏名を含めない）。 */
export async function apply(cfg, job, { write = true, stage = {} } = {}) {
  const values = await readTable(cfg);
  const plan = planWrite({
    tab: cfg.tab,
    values,
    date: job.date,
    rows: job.rows,
    thisYear: jstYear(),
  });
  if (!plan.ok) return { ok: false, error: plan.error, message: plan.message };
  const warnings = [];
  let link = {};
  try {
    const all = await tabs(cfg);
    const gid = all.find((t) => t.title === cfg.tab)?.gid;
    // 画面が書いた行を開くため（ADR 031 追記）。読めなければ付けず、画面はタブを開かない。
    if (Number.isSafeInteger(gid))
      link = { spreadsheetId: cfg.spreadsheetId, gid };
    const newer = newerTabs(
      all.map((t) => t.title),
      cfg.tab,
    );
    if (newer.length)
      warnings.push(
        `新しいタブ「${newer.join("」「")}」があります。期が変わったら mini の設定のタブを替えてください。`,
      );
  } catch {
    /* タブの一覧は知らせとリンクのためだけ。読めなくても書く */
  }
  const base = {
    tab: plan.tab,
    firstRow: plan.firstRow,
    lastRow: plan.lastRow,
    appended: plan.appended,
    cells: plan.cells.map((c) => c.cell),
    warnings,
    ...link,
  };
  if (!write) return { ok: true, dryRun: true, ...base };
  // 日付（A）だけはシートに日付として読ませる（USER_ENTERED）。ほかは書いた文字のまま（RAW。"=" で始まる文も数式にしない）。
  stage.wrote = true;
  await batchUpdate(
    cfg,
    plan.cells.filter((c) => c.input === "USER_ENTERED"),
    "USER_ENTERED",
  );
  await batchUpdate(
    cfg,
    plan.cells.filter((c) => c.input === "RAW"),
    "RAW",
  );
  const after = await readTable(cfg);
  const bad = verifyWrite(plan, after, job.date);
  if (bad.length)
    return {
      ok: false,
      error: "verify_mismatch",
      message: `書いた後に読み直すと ${bad.length} セルが違いました（${bad.slice(0, 5).join("・")}）。管理簿を見て確かめてください。`,
      ...base,
    };
  return { ok: true, ...base };
}

async function relay(cfg, token, body) {
  const res = await fetch(cfg.relayUrl, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`relay ${res.status}`);
  return res.json();
}

async function once(cfg, token) {
  const { job } = await relay(cfg, token, { op: "claim" });
  if (!job) return false;
  log("job", job.id, "rows", job.rows.length);
  let result;
  const stage = { wrote: false };
  try {
    result = await apply(cfg, job, { stage });
  } catch (e) {
    // gog の失敗。標準エラーに中身が混ざりうるので、種類だけを返す・記録する。
    const kind = e?.kind ?? "gog_failed";
    log(
      "job",
      job.id,
      "gog failed",
      kind,
      stage.wrote ? "after-write" : "before-write",
    );
    result = {
      ok: false,
      error: kind,
      message: failureMessage(kind, stage.wrote),
    };
  }
  log(
    "job",
    job.id,
    result.ok ? `ok cells=${result.cells.length}` : `failed ${result.error}`,
  );
  // 返せなかった結果は、作業ボードが「結果が分かりません」にする（書いたかどうかを人が管理簿で確かめる）。
  for (let n = 0; ; n++) {
    try {
      await relay(cfg, token, { op: "finish", id: job.id, result });
      break;
    } catch (e) {
      if (n >= 2) throw e;
      await sleep(3_000);
    }
  }
  return true;
}

/** 学校のある時間（JST 7〜20 時の平日）は 5 秒ごと、ほかは 60 秒ごとに受け取りに行く。 */
function interval() {
  const jst = new Date(Date.now() + 9 * 3600_000);
  const h = jst.getUTCHours();
  const wd = jst.getUTCDay();
  return wd >= 1 && wd <= 5 && h >= 7 && h < 20 ? 5_000 : 60_000;
}

async function main() {
  const cfg = await loadConfig();
  if (args.has("--dry-run")) {
    let values;
    try {
      values = await readTable(cfg);
    } catch (e) {
      console.log(`管理簿を読めません: ${e?.kind ?? "gog_failed"}`);
      process.exitCode = 1;
      return;
    }
    console.log(
      headerOk(values)
        ? `表の形 OK（${cfg.tab}、${HEADER_ROW} 行目が見出し、${HEADER_ROW + values.length - 1} 行目まで記入あり）`
        : `表の形が違います（${cfg.tab} の ${HEADER_ROW} 行目）`,
    );
    return;
  }
  const token = await secret(cfg);
  if (args.has("--once")) {
    await once(cfg, token);
    return;
  }
  log("start", cfg.tab);
  // 起動したら、書かずに読むだけで確かめる（常駐の環境で gog が使えるか）。結果の種類だけを記録する。
  try {
    log(
      "self-check",
      headerOk(await readTable(cfg)) ? "ok" : "header_mismatch",
    );
  } catch (e) {
    log("self-check failed", e?.kind ?? "gog_failed");
  }
  let wait = 0;
  for (;;) {
    await sleep(wait);
    try {
      wait = (await once(cfg, token)) ? 0 : interval();
    } catch (e) {
      log("relay error", e?.message?.slice(0, 80) ?? "");
      wait = 60_000;
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`)
  main().catch((e) => {
    log("fatal", e?.message?.slice(0, 120) ?? "");
    process.exit(1);
  });
