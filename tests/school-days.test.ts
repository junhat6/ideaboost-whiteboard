import test from "node:test";
import assert from "node:assert/strict";
import {
  CALENDAR_MAX_BYTES,
  isHoliday,
  isSchoolDay,
  nearSchoolDay,
  parseSchoolCalendar,
  schoolDaysBetween,
  schoolDaysUpTo,
  sprintOn,
} from "../web/daily-school-days.js";
import { duePromises } from "../web/daily-plans.js";
import { buildCalendar, sprintName } from "../scripts/school-calendar.mjs";
import { createWorker } from "../worker/index.ts";

// デイリーを学校の登校日に合わせる（ADR 028 追記）。実際の学校のカレンダーは公開リポジトリに置かないので、
// ここでは作り物のカレンダーを使う（12 月の 2 週と冬休みをまたぐ形）。
const sample = {
  v: 1,
  from: "2026-11-30",
  to: "2027-01-15",
  sprints: [
    ["PBL3 #7", "1130:1 1201:2 1202:3 1203:4 1204:5 1207:6"],
    ["PBL3 #8", "1208:1 1209:2 1210:3 1211:4 1214:5 0107:6"],
  ],
  other: "1215",
  events: { "1215": "代休予定？", "1216": "冬休み", "0107": "授業再開" },
};
const cal = parseSchoolCalendar(JSON.stringify(sample))!;

test("カレンダーを読み、灰色（載っていない日）を休み、範囲の外は平日を登校日とみなす", () => {
  assert.ok(cal);
  assert.equal(cal.school.size, 13);
  assert.equal(isSchoolDay(cal, "2026-12-04"), true);
  assert.equal(isSchoolDay(cal, "2026-12-05"), false); // 土
  assert.equal(isHoliday(cal, "2026-12-05"), true);
  assert.equal(isHoliday(cal, "2026-12-21"), true); // 冬休み（平日だが載っていない）
  assert.equal(isSchoolDay(cal, "2026-12-15"), true); // スプリント外の登校日
  assert.equal(cal.school.get("2026-12-15")?.event, "代休予定？");
  assert.equal(cal.events.get("2026-12-16"), "冬休み");
  // 年をまたぐ MMDD は from からの 1 年の中で決まる。
  assert.equal(cal.school.get("2027-01-07")?.sprint, "PBL3 #8");
  // 範囲の外は「分からない」: 休みと言い切らず、平日を登校日とみなす。
  assert.equal(isHoliday(cal, "2027-02-01"), false);
  assert.equal(isSchoolDay(cal, "2027-02-01"), true);
  assert.equal(isSchoolDay(cal, "2027-02-06"), false);
  // カレンダーが無ければ平日。
  assert.equal(isSchoolDay(null, "2026-12-05"), false);
  assert.equal(isSchoolDay(null, "2026-12-21"), true);
});

test("前後の登校日・登校日の数・スプリントの何日目をカレンダーで数える", () => {
  assert.equal(nearSchoolDay(cal, "2026-12-05", 1), "2026-12-07");
  assert.equal(nearSchoolDay(cal, "2026-12-05", -1), "2026-12-04");
  assert.equal(nearSchoolDay(cal, "2026-12-15", 1), "2027-01-07");
  assert.deepEqual(schoolDaysUpTo(cal, "2026-12-08", 4), [
    "2026-12-08",
    "2026-12-07",
    "2026-12-04",
    "2026-12-03",
  ]);
  // (a, b] の登校日。冬休みをはさむと 2 日。
  assert.equal(schoolDaysBetween(cal, "2026-12-14", "2027-01-07"), 2);
  assert.equal(schoolDaysBetween(cal, "2027-01-07", "2026-12-14"), -2);
  assert.equal(schoolDaysBetween(cal, "2026-12-04", "2026-12-07"), 1);
  assert.deepEqual(
    (({ name, day, total, first, last }) => ({
      name,
      day,
      total,
      first,
      last,
    }))(sprintOn(cal, "2026-12-07")!),
    {
      name: "PBL3 #7",
      day: 6,
      total: 6,
      first: "2026-11-30",
      last: "2026-12-07",
    },
  );
  assert.equal(sprintOn(cal, "2026-12-05"), null); // 休み
  assert.equal(sprintOn(cal, "2026-12-15"), null); // スプリント外
  assert.equal(sprintOn(cal, "2027-01-07")?.day, 6);
});

test("形の崩れたカレンダーは読まない（画面はカレンダーなしの動きに戻る）", () => {
  const bad = (patch: object) =>
    parseSchoolCalendar(JSON.stringify({ ...sample, ...patch }));
  assert.equal(parseSchoolCalendar(""), null);
  assert.equal(parseSchoolCalendar("{"), null);
  assert.equal(parseSchoolCalendar({ ok: true }), null);
  assert.equal(bad({ v: 2 }), null);
  assert.equal(bad({ from: "2026-12-31", to: "2026-12-01" }), null);
  assert.equal(bad({ to: "2028-01-01" }), null); // 1 年を超える
  assert.equal(bad({ sprints: [["PBL3 #7", "1301:1"]] }), null); // ありえない日
  assert.equal(bad({ sprints: [["PBL3 #7", "1105:1"]] }), null); // 範囲の外
  assert.equal(bad({ other: "1130" }), null); // 同じ日が 2 度
  assert.equal(bad({ sprints: [["x".repeat(25), "1130:1"]] }), null);
  assert.equal(bad({ events: { "1130": "x".repeat(25) } }), null);
  assert.equal(bad({ sprints: [], other: "" }), null);
});

test("期限が休みの日に当たる約束は次の登校日にし、過ぎた日数は登校日で数える", () => {
  const day = (date: string, today: string) => ({
    date,
    entries: { alice: { today, yesterday: "", absent: false } },
  });
  const days = [
    day("2026-12-04", "台本を書く（明日まで）"), // 金曜に「明日まで」→ 土曜は休み
  ];
  // カレンダーなし: 月曜は 2 日過ぎ。
  assert.equal(duePromises(days, ["alice"], "2026-12-07").alice[0].late, 2);
  // カレンダーあり: 期限は次の登校日（月曜）で、月曜は「今日まで」。
  const p = duePromises(days, ["alice"], "2026-12-07", cal).alice[0];
  assert.equal(p.due, "2026-12-07");
  assert.equal(p.late, 0);
  // 冬休みをまたいでも、登校日で 2 日過ぎ（暦では 24 日過ぎで出なくなる）。
  const winter = [day("2026-12-11", "発表資料（12/14 まで）")];
  assert.equal(duePromises(winter, ["alice"], "2027-01-07").alice, undefined);
  assert.equal(
    duePromises(winter, ["alice"], "2027-01-07", cal).alice[0].late,
    2,
  );
});

// ---- 取り込み（scripts/school-calendar.mjs）----
const gray = { red: 0.8156863, green: 0.8784314, blue: 0.8901961 };
function sheet(
  rows: [number, number, string, string, string, string, boolean][],
) {
  const values = [
    ["月", "日", "曜日", "行事", "内容", "詳細", "スプリント", "Day"],
  ];
  const formats: object[] = [];
  rows.forEach(([m, d, w, event, sprint, day, off], i) => {
    values.push([String(m), String(d), w, event, "", "", sprint, day]);
    if (off)
      for (const col of [1, 2, 3, 4])
        formats.push({ row: i + 2, col, format: { backgroundColor: gray } });
  });
  return { values, formats };
}

test("取り込み: 灰色の行を休み、ソフトⅣ最終日までを範囲にし、スプリント名の全角空白と添え書きを除く", () => {
  const { values, formats } = sheet([
    [12, 4, "金", "", "PBL3　#7", "5", false],
    [12, 5, "土", "", "", "", true],
    [12, 6, "日", "", "", "", true],
    [12, 7, "月", "", "PBL3 #7", "6", false],
    [12, 8, "火", "学園祭", "", "", false],
    [12, 9, "水", "", "PBL3 #11 リリーススプリント、発表準備", "1", false],
    [12, 10, "木", "冬休み\n(～1月6日)", "", "", true],
    [12, 11, "金", "ソフトⅣ最終日", "データ整理など", "", false],
    [12, 12, "土", "", "", "", false], // 最終日の後は色が当てにならないので読まない
    [1, 4, "月", "", "", "", false],
  ]);
  const built = buildCalendar({ values, formats, year: 2026 });
  assert.equal(built.calendar.from, "2026-12-04");
  assert.equal(built.calendar.to, "2026-12-11");
  assert.equal(built.ignored, 2);
  assert.deepEqual(built.calendar.sprints, [
    ["PBL3 #7", "1204:5 1207:6"],
    ["PBL3 #11", "1209:1"],
  ]);
  assert.equal(built.calendar.other, "1208 1211");
  assert.deepEqual(built.calendar.events, {
    "1208": "学園祭",
    "1210": "冬休み",
    "1211": "ソフトⅣ最終日",
  });
  const parsed = parseSchoolCalendar(built.calendar)!;
  assert.equal(isHoliday(parsed, "2026-12-05"), true);
  assert.equal(isHoliday(parsed, "2026-12-10"), true);
  assert.ok(
    Buffer.byteLength(JSON.stringify(built.calendar)) <= CALENDAR_MAX_BYTES,
  );
  assert.equal(sprintName("PBL3　#10"), "PBL3 #10");
  assert.equal(
    sprintName("Documentリリース\n発表練習"),
    "Documentリリース 発表練習",
  );
});

test("取り込み: --off の日は灰色でなくても休みにし、行事の名前は残して知らせる", () => {
  const { values, formats } = sheet([
    [12, 17, "木", "", "PBL3 #9", "2", false],
    [12, 18, "金", "代休予定", "", "", false],
    [12, 21, "月", "冬休み", "", "", true],
    [1, 7, "木", "ソフトⅣ最終日", "PBL3 #9", "3", false],
  ]);
  const plain = buildCalendar({ values, formats, year: 2026 });
  assert.equal(plain.calendar.other, "1218");
  const built = buildCalendar({
    values,
    formats,
    year: 2026,
    off: ["2026-12-18"],
  });
  assert.equal(built.calendar.other, "");
  assert.deepEqual(built.calendar.sprints, [["PBL3 #9", "1217:2 0107:3"]]);
  assert.equal(built.calendar.events["1218"], "代休予定");
  const parsed = parseSchoolCalendar(built.calendar)!;
  assert.equal(isHoliday(parsed, "2026-12-18"), true);
  assert.equal(isHoliday(parsed, "2026-12-17"), false);
  assert.ok(built.warnings.some((w: string) => /12-18.*--off/.test(w)));
  assert.throws(
    () => buildCalendar({ values, formats, year: 2026, off: ["12/18"] }),
    /--off/,
  );
});

test("取り込み: 曜日が合わない・最終日が無いときは止め、灰色なのにスプリントがある行は知らせる", () => {
  const wrong = sheet([[12, 4, "木", "ソフトⅣ最終日", "", "", false]]);
  assert.throws(() => buildCalendar({ ...wrong, year: 2026 }), /曜日/);
  const noEnd = sheet([[12, 4, "金", "", "PBL3 #7", "5", false]]);
  assert.throws(() => buildCalendar({ ...noEnd, year: 2026 }), /最終日/);
  assert.equal(
    buildCalendar({ ...noEnd, year: 2026, to: "2026-12-04" }).calendar.to,
    "2026-12-04",
  );
  const odd = sheet([
    [12, 4, "金", "", "PBL3 #7", "5", true],
    [12, 5, "土", "ソフトⅣ最終日", "", "", false],
  ]);
  const built = buildCalendar({ ...odd, year: 2026 });
  assert.equal(built.calendar.sprints.length, 0);
  assert.match(built.warnings.join("\n"), /2026-12-04.*灰色/);
  assert.match(built.warnings.join("\n"), /2026-12-05（土）は灰色でない/);
});

// ---- Worker の経路 ----
test("GET /api/daily/calendar は置いたカレンダーを返し、無い・崩れていれば null。書き込み・query は断る", async () => {
  const worker = createWorker(
    async () => ({ id: "member:alice", email: "a@example.com" }),
    async () => null,
    async () => null,
    (async () => null) as any,
  );
  const env = (extra: object = {}) =>
    ({
      APP_ORIGIN: "https://board.example",
      ASSETS: { fetch: async () => new Response("asset") },
      MEMBER_DIRECTORY: JSON.stringify({ alice: ["a@example.com"] }),
      DAILY: {},
      ...extra,
    }) as any;
  const call = (e: object, path = "/api/daily/calendar", method = "GET") =>
    worker.fetch(
      new Request("https://board.example" + path, {
        method,
        headers: { Origin: "https://board.example" },
      }),
      env(e),
    );
  const ok = await call({ SCHOOL_CALENDAR: JSON.stringify(sample) });
  assert.equal(ok.status, 200);
  assert.deepEqual((await ok.json()).calendar, sample);
  for (const value of [undefined, "{", JSON.stringify({ ...sample, v: 9 })])
    assert.equal(
      (await (await call({ SCHOOL_CALENDAR: value })).json()).calendar,
      null,
    );
  assert.equal((await call({}, "/api/daily/calendar", "POST")).status, 405);
  assert.equal((await call({}, "/api/daily/calendar?x=1")).status, 400);
});
