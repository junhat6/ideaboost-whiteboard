#!/usr/bin/env node
/**
 * 1 回だけの手順: Sprint の最初に決めた PBI ごとの重み（各メンバーの貢献の割合）を、Google スプレッドシートから
 * Laminar の /bot/scrum の pbi の weights（Laminar の docs/SCHOOL-SCRUM.md）へ入れる。
 *
 *   node scripts/scrum-weights-laminar.mjs --sheet <スプレッドシート id> --tab <タブ名> --sprint 14 \
 *     --columns <列と login の対応が書かれたファイル> --decided 2026-12-09 [--account school] [--dry-run]
 *
 * - シートは gog（読むだけ、--readonly）でその場で読み、リポジトリには入れない。列の見出しは人の名前なので、
 *   名前 → GitHub の login の対応は --columns のファイル（git の外）の「列：名前=login・…」の行から引く。
 * - 見出しの行（PBI・GitHub・SP と人の列）を探し、「Sprint <N>」の行だけを読む。割合は「65%」の形。0% の人は入れない。
 * - PBI は GitHub の列の Issue 番号（#1293）で ideaboost_ref（github:1293）に当て、無ければ題で当てる。
 *   当てられない行・合計が 100 でない行は入れず、件数だけを出す。Laminar にもう別の重みがある PBI は上書きしない。
 * - Laminar の pbi の op に出どころの欄は無いので、決めた日は requestId（sheet-weights-<決めた日>-…）にだけ残る。
 *   Laminar は最初に付けた重みを school_weights.first に置き（上書きしない）、Sprint の写しに重みが無い PBI は
 *   first を開始の値として出す。
 * - 出すのは件数と ref だけ（人の名前・題は出さない）。
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { laminarFromEnv } from "./scrum-import-laminar.mjs";
import { secrets } from "./scrum-sync-laminar.mjs";

const run = promisify(execFile);

/** 「列：名前=login・名前=login」の行から、名前 → login。 */
export function columnLogins(text) {
  const line = text.split("\n").find((l) => /列[:：]/.test(l));
  if (!line)
    throw new Error("列と login の対応の行（列：名前=login・…）がありません");
  const body = line.split(/列[:：]/)[1].replace(/[。.]\s*$/, "");
  return new Map(
    body
      .split(/[・,、]/)
      .map((p) => p.trim().split("="))
      .filter((p) => p.length === 2 && p[0] && p[1])
      .map(([name, login]) => [name.trim(), login.trim()]),
  );
}

const share = (v) => {
  const m = String(v ?? "")
    .trim()
    .match(/^(\d+(?:\.\d+)?)\s*%?$/);
  return m ? Number(m[1]) : null;
};

/** シートの値（行の配列）から、Sprint N の行ごとの { issue, title, weights } を作る。 */
export function sheetWeights(values, logins, sprint) {
  const hi = values.findIndex(
    (r) =>
      r.includes("GitHub") && r.includes("SP") && r.some((c) => logins.has(c)),
  );
  if (hi < 0)
    throw new Error("見出しの行（GitHub・SP・人の列）が見つかりません");
  const head = values[hi];
  const col = (name) => head.findIndex((c) => c === name || c.startsWith(name));
  const cGit = head.indexOf("GitHub");
  const cTitle = col("PBI");
  const cSprint = head.indexOf("スプリント");
  const people = head.flatMap((c, i) =>
    logins.has(c) ? [[i, logins.get(c)]] : [],
  );
  const rows = [];
  for (const r of values.slice(hi + 1)) {
    if (!r.length || r.every((c) => !String(c).trim())) break; // 表の終わり
    if (
      cSprint >= 0 &&
      !new RegExp(`Sprint ${sprint}\\b`).test(r[cSprint] ?? "")
    )
      continue;
    const m = String(r[cGit] ?? "").match(/^#(\d+)$/);
    const weights = people
      .map(([i, login]) => ({ login, share: share(r[i]) }))
      .filter((w) => w.share);
    const bad = people.some(
      ([i]) => share(r[i]) === null && String(r[i] ?? "").trim(),
    );
    rows.push({
      issue: m ? Number(m[1]) : null,
      title: String(r[cTitle] ?? "").trim(),
      weights,
      sum: Math.round(weights.reduce((a, w) => a + w.share, 0) * 100) / 100,
      bad,
    });
  }
  return rows;
}

/** Laminar の PBI に当て、送る op と件数を作る。 */
export function weightOps(rows, lamPbis) {
  const byRef = new Map(lamPbis.map((p) => [p.ref, p]));
  const byTitle = new Map(lamPbis.map((p) => [p.title, p]));
  const same = (a, b) =>
    a.length === b.length &&
    a.every((w) =>
      b.some(
        (x) =>
          x.login.toLowerCase() === w.login.toLowerCase() &&
          x.share === w.share,
      ),
    );
  const ops = [];
  const c = {
    rows: rows.length,
    unmatched: 0,
    notHundred: 0,
    kept: 0,
    same: 0,
    duplicate: 0,
  };
  const used = new Set();
  for (const r of rows) {
    const p =
      (r.issue && byRef.get(`github:${r.issue}`)) || byTitle.get(r.title);
    if (!p) {
      c.unmatched++;
      continue;
    }
    if (used.has(p.ref)) {
      c.duplicate++;
      continue;
    }
    used.add(p.ref);
    if (
      r.bad ||
      !r.weights.length ||
      Math.abs(r.sum - 100) > 0.01 ||
      r.weights.length > 6
    ) {
      c.notHundred++;
      continue;
    }
    const have = p.weights ?? [];
    if (have.length && same(have, r.weights)) c.same++;
    else if (have.length) c.kept++;
    else ops.push({ op: "pbi", ref: p.ref, weights: r.weights });
  }
  c.noRow = lamPbis.filter((p) => !used.has(p.ref)).length;
  return { ops, counts: c };
}

export function formatWeights(c, after) {
  return [
    "| 重み（シート → Laminar） | 件数 |",
    "|---|---|",
    `| シートの Sprint の行 | ${c.rows} |`,
    `| 当てられない行（入れない） | ${c.unmatched} |`,
    `| 合計が 100 でない行（入れない） | ${c.notHundred} |`,
    `| 同じ PBI に 2 行（入れない） | ${c.duplicate} |`,
    `| Laminar にもう別の重み（上書きしない） | ${c.kept} |`,
    `| Laminar にもう同じ重み | ${c.same} |`,
    `| 送った | ${c.sent} |`,
    `| Laminar の Sprint の PBI でシートに行が無い | ${c.noRow} |`,
    ...(after
      ? [
          `| 入れた後: 重みのある PBI（Sprint / 全体） | ${after.sprintWeighted} / ${after.weighted} |`,
          `| 入れた後: 合計が 100 の PBI | ${after.hundred} |`,
          `| 入れた後: 開始の値（start）に重みのある PBI | ${after.started} |`,
        ]
      : []),
  ].join("\n");
}

function args(argv) {
  const a = { dryRun: false, account: "school" };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === "--dry-run") a.dryRun = true;
    else if (
      [
        "--sheet",
        "--tab",
        "--sprint",
        "--columns",
        "--decided",
        "--account",
      ].includes(k)
    )
      a[k.slice(2)] = argv[++i];
    else throw new Error(`知らない引数: ${k}`);
  }
  for (const k of ["sheet", "tab", "sprint", "columns", "decided"])
    if (!a[k]) throw new Error(`--${k} がありません`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(a.decided))
    throw new Error("--decided は YYYY-MM-DD");
  a.sprint = Number(a.sprint);
  return a;
}

async function main() {
  const a = args(process.argv.slice(2));
  const logins = columnLogins(await readFile(a.columns, "utf8"));
  // gog の失敗の文はアカウントのメールを含むので、そのまま出さない。
  const { stdout } = await run(
    "gog",
    [
      "--readonly",
      "-a",
      a.account,
      "sheets",
      "get",
      a.sheet,
      `'${a.tab}'!A1:Z200`,
      "--json",
      "--no-input",
    ],
    { maxBuffer: 10_000_000 },
  ).catch(() => {
    throw new Error(
      `シートを gog で読めませんでした（アカウント ${a.account}、タブ ${a.tab}）。gog sheets get を手で試してください`,
    );
  });
  const rows = sheetWeights(JSON.parse(stdout).values ?? [], logins, a.sprint);
  const env = await secrets(process.env, [
    "LAMINAR_ACCESS_ID",
    "LAMINAR_ACCESS_SECRET",
    "LAMINAR_PK",
  ]);
  const api = laminarFromEnv(env);
  const lam = await api.get(`/bot/scrum?body=0&sprint=${a.sprint}`);
  const pbis = lam.pbis.filter((p) => p.sprint === a.sprint);
  const { ops, counts } = weightOps(rows, pbis);
  counts.sent = 0;
  if (!a.dryRun && ops.length) {
    const h = createHash("sha256")
      .update(JSON.stringify(ops))
      .digest("hex")
      .slice(0, 12);
    await api.post("/bot/scrum", {
      requestId: `sheet-weights-${a.decided}-sprint${a.sprint}-${Date.now()}-${h}`,
      ops,
    });
    counts.sent = ops.length;
  }
  const all = (await api.get("/bot/scrum?body=0")).pbis;
  const total = (ws) => ws.reduce((s, w) => s + w.share, 0);
  const flow = await api.get(`/bot/scrum/flow?sprint=${a.sprint}`);
  const after = {
    weighted: all.filter((p) => p.weights?.length).length,
    sprintWeighted: all.filter(
      (p) => p.sprint === a.sprint && p.weights?.length,
    ).length,
    hundred: all.filter(
      (p) => p.weights?.length && Math.abs(total(p.weights) - 100) <= 0.01,
    ).length,
    started: (flow.pbis ?? []).filter((p) => p.start?.length).length,
  };
  console.log(formatWeights(counts, after));
  if (a.dryRun)
    console.log(`書いていません（--dry-run）。送る op ${ops.length} 件。`);
}

if (import.meta.url === `file://${process.argv[1]}`)
  main().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
