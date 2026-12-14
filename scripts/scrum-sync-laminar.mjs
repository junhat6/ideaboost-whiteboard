#!/usr/bin/env node
/**
 * 並べて動かす間の同期（docs/SCRUM-BOT.md の「Laminar との同期」）。今のボードが正本。
 *
 *   npm run scrum:sync-laminar               今のボードから読むだけで書き出す → Laminar へ取り込む → 読み直して照らす
 *   npm run scrum:sync-laminar -- --dry-run  Laminar に書かず、作る・直す件数だけ出す
 *
 * 1. GET /bot/scrum（と履歴・最初の重み）を読み、Projektor の形に直し、元と書き出しの数字を照らす（scrum-export-projektor.mjs）。
 * 2. Laminar へ取り込む（scrum-import-laminar.mjs）。ideaboost_ref で照らし、無ければ作り、違う所だけ直す。
 * 3. Laminar を読み直し、Sprint ごとの PBI の件数・SP・Task の件数・時間・完了と、項目ごとの値を照らす。
 * 4. ジャンルと並びを Laminar の /bot/scrum（pbi の genre・order の op）で書き、get_scrum と照らす（laminar-school.mjs）。
 * 4b. Sprint の日: 今のボードの学校日程（GET /bot/scrum/schedule）がある終わっていない Sprint は、Laminar の開始日を
 *    最初の登校日の前の日（0 日目）、レビュー日を最後の登校日にする（2 の書き出しと Laminar の sprint の op）。
 *    今のボードの Sprint の日付（自動割当の期間）は書き換えない。
 * 5. 履歴（events）と予定（plan）は、Laminar に器があるときだけ送り、今の Sprint の日ごとの残り h を照らす。
 * 6. スプリント最初の重み（baseline）: 今のボードにあって Laminar に無い Sprint は、2 の値を揃える書き込みと同じ回で
 *    baseline の op を送る。Sprint ごとに今のボードと Laminar の写しを照らし、PBI ごとの重みの件数・合計が 100 でない件数を出す。
 * 7. レビュー用まとめの反省・残った理由を Laminar の school_review_notes へ写し、Sprint ごと・欄の種類ごとの件数を照らす
 *    （Laminar にだけある欄は消さない・上書きしない）。今のボードに読み口が無ければ写さない。
 * 繰り越し: Laminar は終わった Sprint の開いた PBI・Task を自分で次の Sprint へ移す（laminar-carry.mjs）。2 の前に Laminar へ
 *    carry の op を送って Laminar の側で移し、送る形にも同じ決まりを当ててから取り込み・照らす（5 の基準の再生にも足す）。
 * 型: 2 の前に、PBI・Task の題・本文を Laminar の書き方の型（Laminar の SCRUM の Wiki「Issue の書き方」）に直した物
 *    （Laminar の style）を当て、2〜4 はその形で送り・照らす（laminar-style.mjs）。新しい・変わった項目は mini の
 *    `claude -p`（定額のログイン）で書く。書けなければ止めずに今のボードのまま送る。--dry-run では書かない。
 * 8. PR の跡: 5 つのリポジトリの PR を gh（読めなければ GitHub App の 1 時間のトークン）で読み、Laminar の
 *    POST /bot/scrum/prs へ送る（laminar-prs.mjs。単独では npm run scrum:prs-laminar）。読めないリポジトリがあれば終了コード 1。
 *
 * 今のボードで消えた PBI・Task は Laminar では消さず、見送りにもせず、「今のボードに無い」件数として出すだけ。
 * 表は数字だけ（題・人の名前は出さない）。どこかで違えば終了コード 1。
 *
 * 鍵は 1Password の Automation 保管庫から op read で読む（値は出さない）。人の操作なしで動くよう、
 * OP_SERVICE_ACCOUNT_TOKEN が無ければ mini のキーチェーン（op-service-account-token）から渡す。
 * 環境変数 SCRUM_BOT_SECRET・LAMINAR_ACCESS_ID・LAMINAR_ACCESS_SECRET・LAMINAR_PK があればそれを使う。
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  DEFAULT_URL,
  readAll,
  toProjektor,
  reconcile,
  formatTable,
} from "./scrum-export-projektor.mjs";
import {
  importDoc,
  laminarFromEnv,
  formatLaminar,
} from "./scrum-import-laminar.mjs";
import {
  readLaminarScrum,
  genreOrderPlan,
  genreOrderCheck,
  formatGenreOrder,
  requestId,
  pushExtras,
  EXTRAS,
  compareFlow,
  laminarFlowCheck,
  formatFlow,
  boardFlow,
  baselineOps,
  readLaminarBaselines,
  baselineCheck,
  weightsCheck,
  formatBaselines,
  pushReviewNotes,
  formatReview,
  readSchedules,
  sprintDayPlan,
  sprintDayOps,
  sprintDayCheck,
  formatSprintDays,
} from "./laminar-school.mjs";
import { pushPrs, formatPrs } from "./laminar-prs.mjs";
import { carryDoc, carryEvents, withEvents } from "./laminar-carry.mjs";
import { styleDoc, formatStyle } from "./laminar-style.mjs";

const run = promisify(execFile);
export const SECRETS = {
  SCRUM_BOT_SECRET: "op://Automation/ideaboost SCRUM_BOT_SECRET/credential",
  LAMINAR_ACCESS_ID: "op://Automation/ideaboost-scrum-bot-access/client_id",
  LAMINAR_ACCESS_SECRET:
    "op://Automation/ideaboost-scrum-bot-access/credential",
  LAMINAR_PK: "op://Automation/ideaboost-scrum-bot-pk/credential",
};

/** 足りない鍵を op read で読む。値はこのプロセスの中だけに置き、表示しない。 */
export async function secrets(env, keys = Object.keys(SECRETS)) {
  const out = { ...env };
  const missing = keys.filter((k) => !out[k]);
  if (!missing.length) return out;
  const opEnv = { ...process.env };
  if (!opEnv.OP_SERVICE_ACCOUNT_TOKEN) {
    try {
      const { stdout } = await run("/usr/bin/security", [
        "find-generic-password",
        "-s",
        "op-service-account-token",
        "-w",
      ]);
      opEnv.OP_SERVICE_ACCOUNT_TOKEN = stdout.trim();
    } catch {
      // キーチェーンに無い（mini 以外）: op のデスクトップ連携に任せる。
    }
  }
  for (const k of missing) {
    try {
      const { stdout } = await run("op", ["read", SECRETS[k]], {
        env: opEnv,
        timeout: 60_000,
      });
      out[k] = stdout.trim();
    } catch {
      throw new Error(
        `鍵 ${k} を 1Password から読めませんでした（${SECRETS[k].replace(/\/[^/]+$/, "")}）`,
      );
    }
  }
  return out;
}

/** 今のボードの /bot/scrum の下を読む。読み口が無い（404 not_found・503）なら null、Sprint が見えなければ空。 */
function boardReader(base, key) {
  return async (path) => {
    const r = await fetch(`${base}${path}`, {
      headers: { authorization: `Bearer ${key}` },
    });
    const body = await r.json().catch(() => null);
    if (r.ok && body?.ok) return body;
    if (r.status === 404 && body?.error === "sprint_not_found")
      return { notes: {}, hidden: true };
    if ((r.status === 404 && body?.error === "not_found") || r.status === 503)
      return null;
    throw new Error(
      `今のボードを読めませんでした: ${path.split("?")[0]} ${r.status} ${body?.error ?? ""}`,
    );
  };
}

/**
 * Laminar に自分の繰り越しをさせる（/bot/scrum の carry の op）。carry の op を知らない Laminar（入れる前）は 400 で
 * 断るので、そのときは何もせず進む（送る形に当てた決まりだけで照らす）。
 */
async function carryOnLaminar(api) {
  try {
    await api.post("/bot/scrum", {
      requestId: requestId("carry", [{ op: "carry" }]),
      ops: [{ op: "carry" }],
    });
  } catch (e) {
    if (e.status !== 400) throw e;
    console.log(
      "Laminar はまだ carry の op を持っていません（繰り越しは送る形だけで当てる）",
    );
  }
}

const sprintNumbers = (doc) =>
  doc.sprints.map((s) => Number(s.externalRef.replace(/^sprint:/, "")));

async function main() {
  const argv = process.argv.slice(2);
  const dryRun = argv.includes("--dry-run");
  const unknown = argv.filter((a) => a !== "--dry-run");
  if (unknown.length) throw new Error(`知らない引数: ${unknown.join(" ")}`);
  const env = await secrets(process.env);

  console.log("1. 今のボードを読む（読むだけ）");
  const base = (env.SCRUM_BOT_URL || DEFAULT_URL).replace(/\/$/, "");
  const data = await readAll(base, env.SCRUM_BOT_SECRET);
  const exportedDoc = toProjektor(data);
  const exported = reconcile(data.snapshot, exportedDoc);
  console.log(formatTable(exported));
  if (!exported.ok) {
    console.error(
      "書き出しが今のボードと合いません:",
      exported.problems.join(" / "),
    );
    process.exit(1);
  }
  // Sprint の日を学校日程に合わせる（今のボードの開始日・レビュー日は自動割当の期間。今のボードは書き換えない）。
  const schedules = await readSchedules(
    boardReader(base, env.SCRUM_BOT_SECRET),
    data.snapshot.sprints.map((s) => s.number),
  );
  const days = sprintDayPlan(
    exportedDoc,
    data.snapshot.sprints,
    schedules,
    new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10),
  );
  console.log(
    `学校日程: ${days.want.size ? `Sprint ${[...days.want.keys()].join("・")}` : "なし"}${days.changes.length ? `（開始日・レビュー日を合わせる: ${days.changes.map((c) => `Sprint ${c.sprint} ${c.from.start}→${c.to.start}・${c.from.review}→${c.to.review}`).join(" / ")}）` : ""}`,
  );
  // Laminar の自動の繰り越しと同じ決まりを、送る形に当てる（今のボードは読むだけ）。
  const { doc: carriedDoc, moved } = carryDoc(days.doc);
  const sprintsMoved = [...new Set(moved.map((m) => m.from))];
  console.log(
    `繰り越し（Laminar と同じ決まり）: ${moved.length ? `Sprint ${sprintsMoved.join("・")} から ${moved[0].to} へ PBI ${moved.filter((m) => m.type === "story").length} 件・Task ${moved.filter((m) => m.type === "task").length} 件` : "なし"}`,
  );

  console.log(
    `\n2. Laminar へ取り込む${dryRun ? "（--dry-run: 書かない）" : ""}`,
  );
  const api = laminarFromEnv(env);
  if (!dryRun) await carryOnLaminar(api);
  // 書き方の型（題・本文）を当てる。数字（件数・SP・時間・Status・Sprint・親）は変えない。
  const style = await styleDoc(carriedDoc, api, { dryRun });
  const doc = style.doc;
  console.log(`書き方の型${dryRun ? "（--dry-run: 書かない）" : ""}`);
  console.log(formatStyle(style));
  // 今のボードに baseline のある Sprint のうち、Laminar にまだ写しが無いもの（Laminar の写しは置き換えない）。
  const before = await readLaminarBaselines(
    api,
    doc.extras.baselines.map((b) => b.sprint),
  );
  const blOps = baselineOps(doc, before);
  const { result } = await importDoc(doc, api, { dryRun, ops: blOps });
  if (dryRun) {
    const lam = await readLaminarScrum(api);
    const g = genreOrderPlan(doc, lam);
    console.log(
      `\n4. ジャンル・並び: 送る op ${g.ops.length} 件（ジャンル ${g.ops.filter((o) => o.op === "pbi").length}・並び ${g.orderByLaminar ? "Laminar で並べるので送らない" : g.orderSame ? "そのまま" : "並べ直す"}）`,
    );
    console.log(
      `\n4b. Sprint の日: 送る op ${sprintDayOps(lam, days.want).length} 件`,
    );
    console.log("\n5. 履歴・予定");
    await pushExtras(api, doc, lam, { dryRun: true });
    await pushReviewNotes(
      api,
      boardReader(base, env.SCRUM_BOT_SECRET),
      doc,
      lam,
      sprintNumbers(doc),
      { dryRun: true },
    );
    console.log(
      `\n6. 最初の重み: 送る baseline ${blOps.length} 件${blOps.length ? `（Sprint ${blOps.map((o) => o.sprint).join("・")}）` : ""}`,
    );
    return console.log("書いていません（--dry-run）。");
  }

  console.log("\n3. Laminar を読み直して照らす（今のボード → Laminar）");
  console.log(formatLaminar(result));
  if (!result.ok) {
    console.error("照らし合わせが合いません:", result.problems.join(" / "));
    process.exit(1);
  }

  console.log("\n4. ジャンルと並び（今のボード → Laminar の get_scrum）");
  let lam = await readLaminarScrum(api);
  const g = genreOrderPlan(doc, lam);
  if (g.ops.length) {
    await api.post("/bot/scrum", {
      requestId: requestId("genre-order", g.ops),
      ops: g.ops,
    });
    lam = await readLaminarScrum(api);
  }
  console.log(
    `送った op ${g.ops.length} 件（ジャンル ${g.ops.filter((o) => o.op === "pbi").length}・並び ${g.orderByLaminar ? "Laminar で並べるので送らない" : g.orderSame ? "そのまま" : "並べ直し"}）`,
  );
  const check = genreOrderCheck(doc, lam);
  console.log(formatGenreOrder(check));

  console.log("\n4b. Sprint の日（学校日程 → Laminar）");
  const dayOps = sprintDayOps(lam, days.want);
  if (dayOps.length) {
    await api.post("/bot/scrum", {
      requestId: requestId("sprint-days", dayOps),
      ops: dayOps,
    });
    lam = await readLaminarScrum(api);
  }
  const dayRows = sprintDayCheck(lam, days.want);
  console.log(`送った op ${dayOps.length} 件`);
  console.log(formatSprintDays(dayRows));
  const daysOk = dayRows.every((r) => r.ok);

  console.log("\n5. 履歴と予定");
  const { can } = await pushExtras(api, doc, lam);
  let flowOk = true;
  if (can.events) {
    const current = doc.sprints.find((s) => s.status === "active");
    if (current) {
      const n = Number(current.externalRef.replace(/^sprint:/, ""));
      const board = await fetch(`${base}/flow?sprint=${n}`, {
        headers: { authorization: `Bearer ${env.SCRUM_BOT_SECRET}` },
      }).then((r) => r.json());
      // 今のボードの /flow は残り・全体・見積なししか返さない。同じ時点を履歴から再生して見送りの h・見積なしの未完了を
      // 数え、再生が /flow の 3 つと合うこと（同期の側の再生が正しいこと）を先に確かめる。
      const ats = board.points.map((p) => p.at);
      const replayed = boardFlow(doc.extras.events, n, ats);
      const self = compareFlow(board.points, replayed, [
        "remainingHours",
        "totalHours",
        "unestimated",
      ]);
      // 繰り越した項目があれば、今のボードの /flow には入っていないので、その分を足した再生を基準にする。
      const carried = carryEvents(doc, moved);
      const withCarry = carried.length
        ? boardFlow(withEvents(doc.extras.events, carried), n, ats)
        : null;
      const truth = board.points.map((p, i) =>
        withCarry
          ? { ...p, ...withCarry[i] }
          : {
              ...p,
              deferredHours: replayed[i].deferredHours,
              openUnestimated: replayed[i].openUnestimated,
            },
      );
      const laminar = await api.get(EXTRAS.flowPath(n));
      const flow = laminarFlowCheck(truth, laminar);
      if (flow.corrected)
        console.log(
          `Sprint ${n} の日ごとの数字: Laminar で跡から直した履歴なので、今のボードとは照らさない`,
        );
      else {
        console.log(
          `Sprint ${n} の日ごとの数字（今のボード → Laminar、違えば「今のボード → Laminar」）`,
        );
        console.log(formatFlow(flow));
      }
      if (!self.ok)
        console.error(
          "同期の側の再生が今のボードの /flow と合いません（見送りの h・見積なしの件数は当てにならない）:\n" +
            formatFlow(self),
        );
      flowOk = flow.ok && self.ok;
    }
  }

  console.log(
    `\n6. スプリント最初の重み（今のボード → Laminar、送った baseline ${blOps.length} 件）`,
  );
  const after = await readLaminarBaselines(api, [
    ...doc.extras.baselines.map((b) => b.sprint),
    ...doc.sprints.map((s) => Number(s.externalRef.replace(/^sprint:/, ""))),
  ]);
  const bl = baselineCheck(doc, after);
  const w = weightsCheck(lam);
  console.log(formatBaselines(bl, w));

  console.log(
    "\n7. レビュー用まとめの反省・残った理由（今のボード → Laminar、件数だけ）",
  );
  const review = await pushReviewNotes(
    api,
    boardReader(base, env.SCRUM_BOT_SECRET),
    doc,
    lam,
    sprintNumbers(doc),
  );
  if (review.available) {
    console.log(`送った欄 ${review.sent} 件`);
    console.log(formatReview(review.rows));
  }
  const reviewOk = review.rows.every((r) => r.ok);

  console.log("\n8. PR の跡（GitHub → Laminar、件数だけ）");
  const prs = await pushPrs(api);
  console.log(formatPrs(prs));
  const prsOk = prs.unreadable.length === 0;

  if (
    !check.ok ||
    !daysOk ||
    !flowOk ||
    !bl.ok ||
    !w.ok ||
    !reviewOk ||
    !prsOk
  ) {
    console.error(
      "照らし合わせが合いません:",
      [
        !check.ok && "ジャンル・並び",
        !daysOk && "Sprint の日（学校日程）",
        !flowOk && "日ごとの残り h・見送り h・見積なし",
        !bl.ok && "スプリント最初の重み",
        !w.ok && "重みの合計",
        !reviewOk && "反省・残った理由",
        !prsOk && `PR を読めないリポジトリ（${prs.unreadable.join("・")}）`,
      ]
        .filter(Boolean)
        .join(" / "),
    );
    process.exit(1);
  }
  console.log("一致しました。");
}

if (import.meta.url === `file://${process.argv[1]}`)
  main().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
