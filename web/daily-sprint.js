// デイリーの画面のヘッダーに、今の Sprint の状況（名前・残りの学校日・残り見積と理想の線との差）と、
// G で開く Sprint の目標を出す（#275）。デイリーはこの画面だけを映すようになり（ADR 028）、ボードの
// 「現在：Sprint」「目標」（#119）とバーンダウンの 1 行（#103）を見る場所が無くなったため。
// 読むのはボードと同じ /api/current-sprint と /api/burndown だけで、新しい経路・書き込みは無い。
// 読めないときは 0 や「理想どおり」と言わず、確認できない旨を出す。
import { burnPace } from "./burndown.js";
import { todayJst } from "./school-calendar.js";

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
          const summary = data.current;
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
  view = next;
  paint();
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

function paceText(burn) {
  if (!burn || burn.state === "loading") return "見積を確認中…";
  if (burn.state !== "ok") return "見積を確認できません";
  if (burn.pace) return burn.pace.text;
  const left = schoolDaysLeft(burn);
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
    label.textContent =
      view.state === "none" ? "今の Sprint なし" : "Sprint を確認できません";
    pace.textContent = "";
    pace.hidden = true;
    toggle.disabled = true;
    closePanel();
    return;
  }
  toggle.disabled = false;
  label.textContent = view.sprint.title;
  pace.hidden = false;
  pace.textContent = paceText(view.burn);
  pace.dataset.trend =
    view.burn?.pace && view.burn.pace.diff > 0
      ? "behind"
      : view.burn?.pace
        ? "ahead"
        : "";
  const spoken = `今の Sprint: ${view.sprint.title}。${view.burn?.pace?.label ?? paceText(view.burn)}。G で目標を開く`;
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
  dates.textContent = `${sprintDates(s)}（JST）`;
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
    const left = schoolDaysLeft(burn);
    add(
      "残りの学校日",
      left === null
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
    "目標は GitHub の milestone の説明をそのまま表示しています。見積は作業ボードのバーンダウンと同じ数え方です。";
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
