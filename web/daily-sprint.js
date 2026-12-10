// デイリーの画面のヘッダーに、今の Sprint の状況（名前・残りの学校日・残り見積と理想の線との差）と、
// G で開く Sprint の目標を出す（#275）。デイリーはこの画面だけを映すようになり（ADR 028）、ボードの
// 「現在：Sprint」「目標」（#119）とバーンダウンの 1 行（#103）を見る場所が無くなったため。
// 読むのはボードと同じ /api/current-sprint と /api/burndown だけで、新しい経路・書き込みは無い。
// 読めないときは 0 や「理想どおり」と言わず、確認できない旨を出す。
// 学校のカレンダー（登校日、ADR 028 追記）があれば、名前・何日目・残りの学校日はカレンダーを正とする
// （GitHub の milestone の区切りと学校のスプリントはずれることがある）。理想の線との差だけはバーンダウンの数え方のまま。
import { burnPace, withDeferred } from "./burndown.js";
import { todayJst } from "./school-calendar.js";
import {
  dayLabel,
  isHoliday,
  loadSchoolCalendar,
  nearSchoolDay,
  sprintOn,
} from "./daily-school-days.js";

const $ = (s) => document.querySelector(s);
const REFRESH_MS = 5 * 60_000;
const GOAL_LIMIT = 4000;
const hours = (value) =>
  new Intl.NumberFormat("ja-JP", { maximumFractionDigits: 2 }).format(value);
const dateFormat = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  month: "numeric",
  day: "numeric",
});

const root = $("#sprint-status"),
  toggle = $("#sprint-toggle"),
  label = $("#sprint-label"),
  pace = $("#sprint-pace"),
  panel = $("#sprint-panel");
let flight = null,
  epoch = 0,
  view = null;

async function readJson(path) {
  const response = await fetch(path, { cache: "no-store" });
  const data = await response.json().catch(() => null);
  return {
    status: response.status,
    ok: response.ok && data?.ok === true,
    data,
  };
}

function validSprint(s) {
  return (
    s &&
    Number.isSafeInteger(s.number) &&
    typeof s.title === "string" &&
    typeof s.startAt === "string" &&
    (s.endAt === null || typeof s.endAt === "string") &&
    (s.goal == null || typeof s.goal === "string")
  );
}

// 今の Sprint と、その Sprint のバーンダウンを読む。Sprint が読めなければバーンダウンは読まない。
async function load() {
  const mine = ++epoch;
  let next;
  const school = schoolNow(await loadSchoolCalendar());
  try {
    const current = await readJson("api/current-sprint");
    // 公開モード・この画面を使えない構成では、何も出さない（存在を言わない）。
    if ([401, 403, 404].includes(current.status)) next = { hidden: true };
    else if (
      !current.ok ||
      (current.data.status === "current" &&
        !validSprint(current.data.currentSprint))
    )
      next = { state: "unavailable" };
    else if (current.data.status !== "current")
      next = {
        state: current.data.status === "none" ? "none" : "unavailable",
      };
    else {
      const sprint = current.data.currentSprint;
      next = { state: "current", sprint, burn: { state: "loading" } };
      try {
        const burn = await readJson(`api/burndown?milestone=${sprint.number}`);
        const data = burn.data;
        if (
          !burn.ok ||
          data.milestone !== sprint.number ||
          !data.current ||
          typeof data.current !== "object"
        )
          next.burn = { state: "unavailable" };
        else {
          // 見送りの見積は終わっていないので残りに足す（ボードのバーンダウンと同じ）。
          const summary = withDeferred(data.current);
          next.burn = {
            state: "ok",
            estimated: summary.estimated === true,
            remaining: summary.remainingHours,
            total: summary.estimatedHours,
            unestimated: Number.isSafeInteger(summary.unestimated)
              ? summary.unestimated
              : null,
            pace: burnPace(data, todayJst()),
            days: Array.isArray(data.schedule?.schoolDays)
              ? [...new Set(data.schedule.schoolDays)].sort()
              : [],
          };
        }
      } catch {
        next.burn = { state: "unavailable" };
      }
    }
  } catch {
    next = { state: "unavailable" };
  }
  if (mine !== epoch) return;
  view = { ...next, school };
  paint();
}

/**
 * 今日の学校のスプリント。登校日ならその日、休みなら次の登校日（無ければ前の登校日）のスプリントで、休みの印を付ける。
 * スプリントに入らない登校日（発表会・代休予定など）は行事の名前。カレンダーが無い・範囲の外なら null。
 */
function schoolNow(cal) {
  if (!cal) return null;
  const today = todayJst();
  if (today < cal.from || today > cal.to) return null;
  const off = isHoliday(cal, today);
  const at = off
    ? (nearSchoolDay(cal, today, 1) ?? nearSchoolDay(cal, today, -1))
    : today;
  const sprint = at && sprintOn(cal, at);
  if (sprint) return { ...sprint, at, off };
  const event = (at && cal.events.get(at)) || "";
  return { name: null, event, at, off };
}

// ヘッダーの一番上の短い表示（2026-12-10 オーナー「Sprint 14・3 日目」程度）。名前は今の Sprint（ボードの「今」と
// 同じ /api/current-sprint）、何日目は学校のカレンダー。Sprint が読めなければカレンダーの名前で出す。
// 「/ 6」・次の何日目・残りの学校日は短い表示に入れず、読み上げ名（title）と G の目標の欄で読む。
function schoolLabel(school, title = school.name) {
  if (!school.name)
    return school.off
      ? "休み"
      : school.event
        ? short(school.event)
        : "スプリント外";
  return `${title}・${school.off ? "休み" : `${school.day} 日目`}`;
}
/** 読み上げ名と title に入れる、略さない言い方。 */
function schoolSpoken(school, title = school.name) {
  if (!school.name)
    return school.off
      ? `休み（次の登校日 ${dayLabel(school.at)}）`
      : `スプリント外${school.event ? ` · ${school.event}` : ""}`;
  if (school.off)
    return `${title} · 休み（${school.at > todayJst() ? "次は" : "前は"} ${school.day} 日目 / ${school.total}）`;
  return `${title} · ${school.day} 日目 / ${school.total}`;
}
const short = (t) =>
  [...t].length > 12 ? [...t].slice(0, 11).join("") + "…" : t;

/** カレンダーで今日を含めた残りの登校日（スプリントの中だけ）。 */
function calendarLeft(school) {
  if (!school?.name || school.off) return null;
  return school.days.filter((d) => d >= school.at).length;
}

function refresh() {
  if (flight) return flight;
  flight = load().finally(() => {
    flight = null;
  });
  return flight;
}

function sprintDates(s) {
  const start = dateFormat.format(new Date(s.startAt));
  if (s.endAt === null) return `${start}〜（終わり未定）`;
  // endAt は排他的な終わり。最終日はその前日。
  const last = dateFormat.format(new Date(Date.parse(s.endAt) - 1));
  return `${start}〜${last}`;
}

// 学校日程の外（開始前・最終学校日の後）や日程なしでは、残りの学校日を推測しない。
function schoolDaysLeft(burn) {
  if (burn?.state !== "ok" || burn.days.length === 0) return null;
  const today = todayJst();
  if (today < burn.days[0] || today > burn.days.at(-1)) return null;
  return burn.days.filter((d) => d >= today).length;
}

function gapText(pace) {
  return pace.diff === 0
    ? "理想の線どおり"
    : `理想の線より ${hours(Math.abs(pace.diff))}h ${pace.diff > 0 ? "多い" : "少ない"}`;
}

function paceText(burn, school) {
  if (!burn || burn.state === "loading") return "見積を確認中…";
  if (burn.state !== "ok") return "見積を確認できません";
  // 学校のスプリントの中なら、残りの学校日はカレンダーで数える（名前の「N 日目 / M」と食い違わせない）。
  const left = school?.name ? calendarLeft(school) : schoolDaysLeft(burn);
  const when =
    left === null
      ? ""
      : left === 1
        ? "今日が最終学校日"
        : `残り ${left} 学校日`;
  if (burn.pace) {
    if (!school?.name) return burn.pace.text;
    return when ? `${when} · ${gapText(burn.pace)}` : gapText(burn.pace);
  }
  const remaining =
    burn.estimated && Number.isFinite(burn.remaining)
      ? `残り ${hours(burn.remaining)}h`
      : "残りの見積なし";
  return left === null ? remaining : `残り ${left} 学校日 · ${remaining}`;
}

function paint() {
  root.hidden = !view || view.hidden === true;
  if (root.hidden) {
    closePanel();
    return;
  }
  root.dataset.state = view.state;
  if (view.state !== "current") {
    label.textContent = view.school
      ? schoolLabel(view.school)
      : view.state === "none"
        ? "今の Sprint なし"
        : "Sprint を確認できません";
    pace.textContent = view.school
      ? view.state === "none"
        ? "今の milestone なし"
        : "milestone を確認できません"
      : "";
    pace.hidden = !view.school;
    toggle.title = view.school ? schoolSpoken(view.school) : "";
    toggle.disabled = true;
    closePanel();
    return;
  }
  toggle.disabled = false;
  label.textContent = view.school
    ? schoolLabel(view.school, view.sprint.title)
    : view.sprint.title;
  pace.hidden = false;
  pace.textContent = paceText(view.burn, view.school);
  pace.dataset.trend =
    view.burn?.pace && view.burn.pace.diff > 0
      ? "behind"
      : view.burn?.pace
        ? "ahead"
        : "";
  const spoken = view.school
    ? `今のスプリント: ${schoolSpoken(view.school, view.sprint.title)}。${paceText(view.burn, view.school)}。G で目標を開く`
    : `今の Sprint: ${view.sprint.title}。${view.burn?.pace?.label ?? paceText(view.burn)}。G で目標を開く`;
  toggle.setAttribute("aria-label", spoken);
  toggle.title = spoken;
  if (!panel.hidden) paintPanel();
}

function paintPanel() {
  const s = view?.sprint;
  if (!s) return;
  const heading = document.createElement("h2");
  heading.id = "sprint-panel-title";
  heading.textContent = `${s.title} の目標`;
  const dates = document.createElement("p");
  dates.className = "sprint-dates";
  const sc = view.school;
  dates.textContent = sc?.name
    ? `学校のカレンダー: ${sc.name}（${dayLabel(sc.first)}〜${dayLabel(sc.last)}、${sc.total} 日）· GitHub の milestone: ${s.title}（${sprintDates(s)}、JST）`
    : `${sprintDates(s)}（JST）`;
  const goal = document.createElement("p");
  const text = (s.goal ?? "").trim();
  goal.className = "sprint-goal";
  goal.dataset.empty = String(!text);
  goal.textContent = text
    ? text.length > GOAL_LIMIT
      ? text.slice(0, GOAL_LIMIT) + "…"
      : text
    : "この Sprint の milestone に目標が書かれていません。";
  const figures = document.createElement("dl");
  figures.className = "sprint-figures";
  const add = (term, value) => {
    const dt = document.createElement("dt"),
      dd = document.createElement("dd");
    dt.textContent = term;
    dd.textContent = value;
    figures.append(dt, dd);
  };
  const burn = view.burn;
  if (burn?.state === "ok") {
    const calLeft = calendarLeft(sc);
    const left = sc?.name ? calLeft : schoolDaysLeft(burn);
    add(
      sc?.name ? "残りの学校日（カレンダー）" : "残りの学校日",
      sc?.name && left === null
        ? `今日は休み（次の登校日 ${dayLabel(sc.at)} は ${sc.day} 日目）`
        : left === null
          ? burn.days.length
            ? "学校日程の外"
            : "学校日程が未設定"
          : left === 1
            ? "今日が最終学校日"
            : `${left} 日`,
    );
    add(
      "残りの見積",
      burn.estimated && Number.isFinite(burn.remaining)
        ? `${hours(burn.remaining)}h${Number.isFinite(burn.total) ? ` / 全体 ${hours(burn.total)}h` : ""}${burn.unestimated ? `（未見積 ${burn.unestimated} 件を含まない）` : ""}`
        : "見積のある作業がありません",
    );
    add(
      "理想の線との差",
      burn.pace
        ? burn.pace.diff === 0
          ? "理想の線どおり"
          : `${hours(Math.abs(burn.pace.diff))}h ${burn.pace.diff > 0 ? "多い（遅れ）" : "少ない（先行）"}`
        : "出せません（学校日程の外か日程が未設定）",
    );
  } else
    add(
      "見積",
      burn?.state === "loading"
        ? "確認中…"
        : "確認できません（0 ではありません）",
    );
  const note = document.createElement("p");
  note.className = "sprint-note";
  note.textContent =
    "目標は GitHub の milestone の説明をそのまま表示しています。見積と理想の線は作業ボードのバーンダウンと同じ数え方です。" +
    (sc
      ? "スプリントの名前・何日目・残りの学校日は学校のカレンダーで数えます。"
      : "");
  panel.replaceChildren(heading, dates, goal, figures, note);
}

function openPanel() {
  if (!view?.sprint) return;
  paintPanel();
  panel.hidden = false;
  toggle.setAttribute("aria-expanded", "true");
  refresh();
}
function closePanel() {
  if (panel.hidden) return;
  panel.hidden = true;
  toggle.setAttribute("aria-expanded", "false");
}

toggle.addEventListener("click", () =>
  panel.hidden ? openPanel() : closePanel(),
);
document.addEventListener("keydown", (e) => {
  if (e.defaultPrevented || e.isComposing) return;
  if (e.key === "Escape" && !panel.hidden) {
    e.preventDefault();
    closePanel();
    toggle.focus();
    return;
  }
  if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  if (e.target.closest?.("textarea,input,select,[contenteditable]")) return;
  if (e.key === "g" || e.key === "G") {
    if (root.hidden || toggle.disabled) return;
    e.preventDefault();
    if (panel.hidden) openPanel();
    else closePanel();
  }
});
document.addEventListener("click", (e) => {
  if (!panel.hidden && !e.target.closest?.("#sprint-status")) closePanel();
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") refresh();
});
setInterval(() => {
  if (document.visibilityState === "visible") refresh();
}, REFRESH_MS);
refresh();
