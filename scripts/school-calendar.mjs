#!/usr/bin/env node
// 学校の「プロジェクトカレンダー」（Google スプレッドシート）から登校日を取り込み、本番の secret SCHOOL_CALENDAR に置く
// （ADR 028 追記「デイリーを登校日に合わせる」、手順は docs/OPERATIONS.md）。
//
//   node scripts/school-calendar.mjs --sheet <ID>            # 読んで、まとめを出すだけ（何も書かない）
//   node scripts/school-calendar.mjs --sheet <ID> --put      # 本番の secret に置く（wrangler secret put）
//   node scripts/school-calendar.mjs --values v.json --format f.json   # gog の出力を手元のファイルから読む
//   … --off 2027-01-04,2027-01-05                            # 灰色でなくても休みにする日（学校が後から休みにした日）
//
// --off（または SCHOOL_CALENDAR_OFF、カンマ区切り）は、カレンダーの色がまだ直っていない休み（代休など、オーナーが
// 確かめた日）を休みとして扱う。行事の名前は残す。日付はリポジトリに書かず、取り込むたびに渡す。
//
// 読むのは gog CLI（school アカウント、--readonly）だけで、スプレッドシートには書かない。
// 列: A 月・B 日・C 曜日・D 学校行事・E 内容・F 詳細・G スプリント・H Day。灰色の行が休み、色の無い行が登校日。
// 学校の予定表なので、取り込んだ中身・スプレッドシートの ID はリポジトリ・Issue・ログに書かない。
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import {
  CALENDAR_MAX_BYTES,
  mmdd,
  parseSchoolCalendar,
} from "../web/daily-school-days.js";

const EVENT_MAX = 20;
const NAME_MAX = 24;
const WEEK = "日月火水木金土";
const pad = (n) => String(n).padStart(2, "0");
const flat = (v) =>
  String(v ?? "")
    .replace(/[\s\u3000]+/g, " ")
    .trim();
const firstLine = (v) => flat(String(v ?? "").split(/\r?\n/)[0]);
const short = (v, max) => {
  const chars = [...v];
  return chars.length > max ? chars.slice(0, max - 1).join("") + "…" : v;
};

/** 背景が塗られているか（白と色なしは塗られていない）。Google は 0 の成分を省く。 */
function painted(bg) {
  if (!bg || !Object.keys(bg).length) return false;
  const [r, g, b] = [bg.red ?? 0, bg.green ?? 0, bg.blue ?? 0];
  return !(r > 0.98 && g > 0.98 && b > 0.98);
}

/** スプリントの名前。「PBL3（全角空白）#7」「PBL3 #11 リリーススプリント、発表準備」→「PBL3 #7」「PBL3 #11」。 */
export function sprintName(raw) {
  const v = flat(raw);
  const m = v.match(/^(PBL\s*\d+)\s*#\s*(\d+)/i);
  return m ? `${m[1].replace(/\s+/g, "")} #${m[2]}` : short(v, NAME_MAX);
}

/**
 * gog の values（A〜H）と read-format（A〜D の背景）から、置く形を作る。
 * @param {{values: string[][], formats: Array<{row: number, col: number, format?: {backgroundColor?: object}}>, year: number, to?: string, off?: string[]}} input
 */
export function buildCalendar({ values, formats, year, to, off = [] }) {
  const offDays = new Set(off);
  for (const d of offDays)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d))
      throw new Error(`--off の日付が読めません: ${d}（YYYY-MM-DD）`);
  const paintedRows = new Set(
    formats
      .filter((f) => f.col <= 4 && painted(f.format?.backgroundColor))
      .map((f) => f.row),
  );
  const rows = [];
  const warnings = [];
  let y = year,
    lastMonth = 0;
  values.forEach((r, i) => {
    const month = Number(r?.[0]),
      day = Number(r?.[1]);
    if (!(month >= 1 && month <= 12 && day >= 1 && day <= 31)) return;
    if (month < lastMonth) y++;
    lastMonth = month;
    const date = `${y}-${pad(month)}-${pad(day)}`;
    const t = new Date(date + "T00:00:00Z");
    if (t.toISOString().slice(0, 10) !== date)
      throw new Error(`${i + 1} 行目の日付が読めません`);
    if (r[2] && r[2] !== WEEK[t.getUTCDay()])
      throw new Error(
        `${i + 1} 行目の曜日（${r[2]}）が ${date} と合いません。--year を確かめてください`,
      );
    rows.push({
      line: i + 1,
      date,
      weekday: WEEK[t.getUTCDay()],
      holiday: paintedRows.has(i + 1) || offDays.has(date),
      offByHand: offDays.has(date) && !paintedRows.has(i + 1),
      event: firstLine(r[3]),
      sprint: flat(r[6]),
      day: /^\s*\d+\s*$/.test(r[7] ?? "") ? Number(r[7]) : null,
    });
  });
  if (!rows.length) throw new Error("日付の行がありません");
  // 色を信じるのは「ソフトⅣ最終日」まで（その後の行は色が塗られておらず、土日も灰色でない）。
  const last =
    to ?? rows.find((r) => /ソフト.*最終日/.test(r.event) && !r.holiday)?.date;
  if (!last)
    throw new Error(
      "「ソフトⅣ最終日」の行が見つかりません。--to YYYY-MM-DD で色を信じる最後の日を指定してください",
    );
  const from = rows[0].date;
  const inRange = rows.filter((r) => r.date <= last);
  const sprints = new Map(),
    other = [],
    events = {};
  for (const r of inRange) {
    if (r.event) events[mmdd(r.date)] = short(r.event, EVENT_MAX);
    if (r.offByHand)
      warnings.push(
        `${r.date}（${r.weekday}）は灰色でないが --off で休みにします${r.event ? `（${r.event}）` : ""}`,
      );
    if (r.holiday) {
      if (r.sprint || r.day !== null)
        warnings.push(
          `${r.date}（${r.weekday}）は灰色ですが、スプリントか Day が書かれています（休みとして扱います）`,
        );
      continue;
    }
    if (r.weekday === "土" || r.weekday === "日")
      warnings.push(
        `${r.date}（${r.weekday}）は灰色でないので登校日にします${r.event ? `（${r.event}）` : ""}`,
      );
    if (r.sprint && r.day !== null) {
      const name = sprintName(r.sprint);
      if (!sprints.has(name)) sprints.set(name, []);
      sprints.get(name).push(r);
    } else {
      other.push(r.date);
      // スプリントの欄にだけ書かれた行事（「PBL3 作品展示」など）も名前として出す。
      if (!r.event && r.sprint)
        events[mmdd(r.date)] = short(r.sprint, EVENT_MAX);
    }
  }
  for (const [name, list] of sprints) {
    const days = list.map((r) => r.day);
    const expected = days.map((_, i) => days[0] + i);
    if (days.some((d, i) => d !== expected[i]))
      warnings.push(
        `${name} の Day が続いていません（${days.join(", ")}）。書かれたとおりに使います`,
      );
  }
  const calendar = {
    v: 1,
    from,
    to: last,
    sprints: [...sprints].map(([name, list]) => [
      name,
      list.map((r) => `${mmdd(r.date)}:${r.day}`).join(" "),
    ]),
    other: other.map(mmdd).join(" "),
    events,
  };
  const ignored = rows.length - inRange.length;
  return { calendar, warnings, rows: inRange, ignored };
}

function summary({ calendar, warnings, rows, ignored }) {
  const parsed = parseSchoolCalendar(calendar);
  if (!parsed)
    throw new Error("作った形を読み直せません（形の決まりに合いません）");
  const bytes = Buffer.byteLength(JSON.stringify(calendar));
  const out = [
    `範囲: ${calendar.from} 〜 ${calendar.to}（この外は平日を登校日とみなします${ignored ? `。後ろの ${ignored} 行は読みません` : ""}）`,
    `登校日 ${parsed.school.size} 日・休み ${rows.length - parsed.school.size} 日・大きさ ${bytes} / ${CALENDAR_MAX_BYTES} バイト`,
    "スプリント:",
    ...[...parsed.sprints].map(
      ([name, days]) =>
        `  ${name}: ${days[0]} 〜 ${days.at(-1)}（${days.length} 日）`,
    ),
    "スプリントに入らない登校日:",
    ...[...parsed.school]
      .filter(([, s]) => !s.sprint)
      .map(([d, s]) => `  ${d} ${s.event}`),
    ...(warnings.length
      ? ["確かめてほしいこと:", ...warnings.map((w) => "  " + w)]
      : []),
  ];
  if (bytes > CALENDAR_MAX_BYTES)
    throw new Error(
      out.join("\n") +
        `\n大きすぎます（secret は 5 KB まで）。行事の名前を短くするか、範囲を狭めてください`,
    );
  return out.join("\n");
}

function args(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--put") out.put = true;
    else if (a.startsWith("--")) out[a.slice(2)] = argv[++i];
  }
  return out;
}

function gog(argv) {
  return JSON.parse(
    execFileSync("gog", argv, { encoding: "utf8", maxBuffer: 64 << 20 }),
  );
}

export function main(argv = process.argv.slice(2)) {
  const a = args(argv);
  const tab = a.tab ?? "2026";
  const year = Number(a.year ?? tab);
  let values, formats;
  if (a.values && a.format) {
    values = JSON.parse(readFileSync(a.values, "utf8")).values;
    formats = JSON.parse(readFileSync(a.format, "utf8")).formats;
  } else {
    const sheet = a.sheet ?? process.env.SCHOOL_CALENDAR_SHEET_ID;
    if (!sheet)
      throw new Error(
        "--sheet <スプレッドシートの ID>（または SCHOOL_CALENDAR_SHEET_ID）が要ります",
      );
    const account = a.account ?? "school";
    values = gog([
      "sheets",
      "get",
      sheet,
      `${tab}!A1:H400`,
      "-a",
      account,
      "--readonly",
      "--json",
    ]).values;
    formats = gog([
      "sheets",
      "read-format",
      sheet,
      `${tab}!A1:D400`,
      "-a",
      account,
      "--readonly",
      "--json",
    ]).formats;
  }
  const off = (a.off ?? process.env.SCHOOL_CALENDAR_OFF ?? "")
    .split(",")
    .map((d) => d.trim())
    .filter(Boolean);
  const built = buildCalendar({ values, formats, year, to: a.to, off });
  const missing = off.filter((d) => !built.rows.some((r) => r.date === d));
  if (missing.length)
    throw new Error(`--off の日が範囲にありません: ${missing.join(", ")}`);
  console.error(summary(built));
  const json = JSON.stringify(built.calendar);
  if (a.out) {
    writeFileSync(a.out, json + "\n");
    console.error(`書き出しました: ${a.out}（リポジトリの外に置いてください）`);
  }
  if (a.put) {
    execFileSync(
      "npx",
      [
        "wrangler",
        "secret",
        "put",
        "SCHOOL_CALENDAR",
        "--name",
        "ideaboost-whiteboard",
      ],
      {
        input: json,
        stdio: ["pipe", "inherit", "inherit"],
        // wrangler のログインが複数のアカウントを持つとき、本番の Worker のアカウントを選ぶ（scripts/deployment-check.mjs と同じ）。
        env: {
          ...process.env,
          CLOUDFLARE_ACCOUNT_ID:
            process.env.CLOUDFLARE_ACCOUNT_ID ??
            "29a0469ba7d11f29ac94e3ed41f388a8",
        },
      },
    );
    console.error(
      "本番の secret SCHOOL_CALENDAR を置き直しました。開いているデイリーの画面は読み込み直すと反映されます。",
    );
  } else if (!a.out)
    console.error("（何も書いていません。本番に置くときは --put を付けます）");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    main();
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  }
}
