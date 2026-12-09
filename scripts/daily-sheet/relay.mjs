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

async function gog(cfg, argv) {
  const { stdout } = await run(
    GOG,
    [...argv, "-a", cfg.account, "--json", "--no-input"],
    { maxBuffer: 32 * 1024 * 1024, timeout: 60_000 },
  );
  return JSON.parse(stdout);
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
async function tabTitles(cfg) {
  const r = await gog(cfg, ["sheets", "metadata", cfg.spreadsheetId]);
  return (r.sheets ?? []).map((s) => s.properties?.title ?? "");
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

/** 1 件の頼みを管理簿へ入れる。結果は作業ボードへ返す形（中身・氏名を含めない）。 */
export async function apply(cfg, job, { write = true } = {}) {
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
  try {
    const newer = newerTabs(await tabTitles(cfg), cfg.tab);
    if (newer.length)
      warnings.push(
        `新しいタブ「${newer.join("」「")}」があります。期が変わったら mini の設定のタブを替えてください。`,
      );
  } catch {
    /* タブの一覧は知らせのためだけ。読めなくても書く */
  }
  const base = {
    tab: plan.tab,
    firstRow: plan.firstRow,
    lastRow: plan.lastRow,
    appended: plan.appended,
    cells: plan.cells.map((c) => c.cell),
    warnings,
  };
  if (!write) return { ok: true, dryRun: true, ...base };
  // 日付（A）だけはシートに日付として読ませる（USER_ENTERED）。ほかは書いた文字のまま（RAW。"=" で始まる文も数式にしない）。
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
  try {
    result = await apply(cfg, job);
  } catch (e) {
    // gog の失敗（権限・通信）。標準エラーに中身が混ざりうるので、種類だけを返す。
    log("job", job.id, "gog failed", e?.code ?? "", e?.killed ? "timeout" : "");
    result = {
      ok: false,
      error: "sheet_unavailable",
      message:
        "mini から管理簿を読み書きできませんでした（Google の許可か通信）。管理簿を見て、入っていなければコピーで貼ってください。",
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
    const values = await readTable(cfg);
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
