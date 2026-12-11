// デイリースクラムの画面（ADR 028）。左に進行の 8 フェーズ、右にそのフェーズの記入。
// 記録は /api/daily（Worker の DO）に置き、GitHub へは書かない。発言の文字起こしはこのタブのメモリーにだけ持ち
// （字幕として流すだけで保存しない）、その人の番の発言全体を AI が整えた 3 欄と、人が直した内容だけを保存する。保存は項目ごとの rev で競合を検出し、結果が分からない保存は自動で送り直さない。
import {
  callNames,
  voiceCue,
  sheetRows,
  sheetOrder,
  toTsv,
  toSheetHtml,
  sheetCell,
  sheetShortOk,
  stepPhase,
  routeSegments,
  stripFillers,
  laterItems,
  mentioned,
} from "./daily-phrases.js";
import {
  planLines,
  planSpoken,
  promiseSettled,
  sameItem,
  touchesAny,
} from "./daily-plans.js";
import {
  dayLabel,
  isHoliday,
  loadSchoolCalendar,
  nearSchoolDay,
  schoolDaysUpTo,
  sprintOn,
} from "./daily-school-days.js";
import { discordDigest } from "./daily-discord.js";
import { sheetLink } from "./daily-sheet-link.js";
import {
  VOICE_MAX_MS,
  afterSpoken,
  openMicrophone,
  spokenLength,
  startRecognizer,
} from "./daily-recognizer.js";

// ボードと同じ配色の選択（操作メニューの「配色切替」で保存した値）を使う。
try {
  document.documentElement.dataset.theme =
    localStorage.getItem("ideaboost-theme") === "dark" ? "dark" : "light";
} catch {
  /* 読めなければライト */
}
const $ = (s, root = document) => root.querySelector(s);
const FIELDS = [
  ["yesterday", "昨日やったこと"],
  ["today", "今日やること"],
  ["blockers", "困っていること"],
];
const MEMO_TITLES = {
  general: "全体の連絡・共有事項",
  teacher: "先生からの講評",
};
const MESSAGES = {
  daily_conflict: "別の画面で同じ欄が書き換えられました。",
  clear_today_only: "クリアできるのは今日の分だけです。",
  clear_undo_unavailable:
    "クリアの後に書き込みがあったか、時間が過ぎたので元に戻せません。",
  daily_outcome_unresolved:
    "保存できたか分かりません。読み直して確かめてください（自動では送り直しません）。",
  network:
    "通信できませんでした。保存できたか分かりません。読み直して確かめてください。",
  text_too_long: "長すぎます（1 欄 2000 字まで）。",
  memos_full: "この日のメモが上限（50 件）です。",
  later_full: "この日の「話した」が上限（50 件）です。",
  later_not_found: "その日の記録が見つかりません。読み直してください。",
  date_out_of_range:
    "この日付には書けません（180 日より前、または明日より先）。",
  invalid_member: "このメンバーは名簿にいません。読み直してください。",
  daily_not_configured: "デイリーの保存先が設定されていません。",
  not_found: "この画面はログインが必要なチームモードでだけ使えます。",
  sign_in_required: "サインインが必要です。",
  member_not_allowed: "このアカウントでは使えません。",
  ai_not_configured: "AI はまだ有効になっていません（管理者の設定待ち）。",
  ai_daily_limit: "今日の AI の回数の上限に達しました。明日また使えます。",
  ai_busy: "AI が混み合っています。少し待ってからもう一度押してください。",
  ai_incomplete: "AI の結果を受け取れませんでした。もう一度押してください。",
  ai_failed: "AI の整理に失敗しました。もう一度押してください。",
  ai_budget_unavailable:
    "AI の利用量を確かめられませんでした。少し待ってからもう一度押してください。",
  entry_required: "まとめる記入がまだありません。",
  input_too_long:
    "文字起こしが長すぎます。古い部分を消してからもう一度押してください。",
  transcript_required: "文字起こしがまだありません。",
  github_unavailable: "GitHub の履歴を読めませんでした。",
  voice_not_configured:
    "音声入力はまだ有効になっていません（管理者の設定待ち）。",
  voice_daily_limit: "今日の音声入力の回数の上限に達しました。",
  voice_unavailable: "音声認識につなげませんでした。もう一度押してください。",
  rate_limited: "続けて操作しすぎです。少し待ってください。",
  no_sheet_rows:
    "管理簿の氏名が設定された人がいないため、管理簿へ入れられません。コピーで貼ってください。",
  sheet_daily_limit:
    "今日はもう管理簿へ入れる回数の上限です。コピーで貼ってください。",
  sheet_outcome_unresolved:
    "管理簿へ入れる頼みが届いたか分かりません。少し待って、管理簿を見て確かめてください。",
};
const message = (code) =>
  MESSAGES[code] || "うまくいきませんでした（" + code + "）。";
const requestId = () =>
  "r" + crypto.randomUUID().replace(/-/g, "") + Date.now().toString(36);
const shortDate = (d) =>
  d && `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
const WEEK = "日月火水木金土";
const weekday = (d) => WEEK[new Date(d + "T00:00:00Z").getUTCDay()];

const state = {
  date: "",
  today: "",
  roster: [],
  settings: { rev: 0, order: [], members: {} },
  day: null,
  previous: null,
  promises: {}, // login → 期限が来た約束（#285、/api/daily が返す）
  lastTeacher: null, // 前回の講評 {date, memos: [{id, text}]}（#316、/api/daily が返す）
  carry: {}, // login → 前回の「今日やること」の続いている回数と、その後出てこない項目（#288、/api/daily が返す）
  dates: [],
  features: { ai: false, voice: false, github: false, sheet: false },
  sheetJob: null, // 管理簿へ入れている頼み {id, date}（ADR 031、保存しない）
  phase: "general",
  boardPeople: new Map(),
  people: {},
  drafts: new Map(), // `${date}|${login}` → {fields, rev, dirty, saving, problem, timer}
  activity: new Map(), // `${date}|${login}` → {status, data, error}
  proposals: new Map(), // `${date}|${phase}` → {kind, result}
  transcripts: new Map(), // phase → {lines: string[], partial: string}
  memoDraft: new Map(), // `${date}|${phase}` → text
  duties: {}, // login → {duties, rev}
  dutyEdit: null, // 編集中の login
  dutyDraft: null, // 編集中に打った値（描き直しや競合で消さない）
  tidy: new Map(), // `${date}|${login}` → 発言を整える処理の状態 {running, error, doneLines, lastAt, timer, again}
  justDone: "", // 番を終えたばかりの人（#314、表でその行を省略せずに出す）
  copied: new Map(), // `${date}|${login}` → その画面で管理簿の形にコピーした 1 行（#314、保存しない）
  sheetShort: new Map(), // `${date}|${login}` → 管理簿用に短くした文 {basis, cells, failed, timer}（#324、保存しない）
  route: "prefix", // 音声の振り分け: prefix（前置き）・focus（選んだ欄）
  calendar: null, // 学校のカレンダー（登校日、/api/daily/calendar）。無ければ今までどおり暦の日で並べる
  holidayOk: new Set(), // 休みの日でも「この日に書く」を押した日（このタブだけ、保存しない）
  loading: true,
  loadError: "",
};

// ---------- 通信 ----------
async function api(path, { method = "GET", body } = {}) {
  let r;
  try {
    r = await fetch(path, {
      method,
      credentials: "same-origin",
      headers: body === undefined ? {} : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    return {
      ok: false,
      status: 0,
      data: { error: "network", ambiguous: method !== "GET" },
    };
  }
  noteVersion(r);
  let data = null;
  try {
    data = await r.json();
  } catch {
    data = { error: r.ok ? "invalid_response" : "service_unavailable" };
  }
  return { ok: r.ok, status: r.status, data: data || {} };
}

// ---------- 新しい版の知らせ ----------
// 画面を開いたままにすると、出し直した後も古い JS が動き続ける（2026-12-04 の版の差し替えで、古い画面が
// 字幕を生のままメモの入力欄へ入れる動きを続けうる）。サーバーは応答ごとに版の印（X-App-Version、
// 出し直すたびに変わる）を付けるので、最初に見た印と違う印が届いたら「読み込み直す」を出す。
// 自動では読み込み直さない（聞こえた言葉・書きかけは保存していないので、人が区切りで押す）。
const VERSION_CHECK_MS = 5 * 60_000;
const version = { seen: "", newer: false, checkedAt: 0 };
function noteVersion(response) {
  const v = response.headers?.get?.("x-app-version") || "";
  if (!v || version.newer) return;
  if (!version.seen) version.seen = v;
  else if (v !== version.seen) {
    version.newer = true;
    renderUpdateNote();
  }
}
function renderUpdateNote() {
  const n = $("#update-note");
  if (!n || !version.newer) return;
  n.replaceChildren(
    el("span", {}, "新しい版が出ています。"),
    el(
      "button",
      {
        type: "button",
        class: "small",
        title: "この画面を読み込み直して、新しい版の動きにします",
        onclick: () => {
          if (
            voice.active &&
            !confirm(
              "音声入力を止めて読み込み直します。字幕（聞こえた言葉）は消えます。よろしいですか？",
            )
          )
            return;
          location.reload();
        },
      },
      "読み込み直す",
    ),
  );
  n.hidden = false;
}
/** API を呼ばない間も（開きっぱなしの画面）、ときどき版の印だけを確かめる。 */
async function checkVersion() {
  if (version.newer || document.hidden) return;
  if (Date.now() - version.checkedAt < VERSION_CHECK_MS / 2) return;
  version.checkedAt = Date.now();
  try {
    noteVersion(
      await fetch("daily", {
        method: "HEAD",
        cache: "no-store",
        credentials: "same-origin",
        redirect: "manual",
      }),
    );
  } catch {
    /* 確かめられなくても画面は動かす */
  }
}
setInterval(checkVersion, VERSION_CHECK_MS);
document.addEventListener("visibilitychange", checkVersion);

let loadSeq = 0;
async function load(date) {
  const seq = ++loadSeq;
  if (date !== state.date) state.justDone = "";
  state.loading = true;
  render();
  const r = await api("api/daily" + (date ? "?date=" + date : ""));
  // ◀ の連打などで重なったら、最後に頼んだ日の返事だけを映す。
  if (seq !== loadSeq) return;
  state.loading = false;
  if (!r.ok) {
    state.loadError = r.data.error || "service_unavailable";
    render();
    return;
  }
  state.loadError = "";
  Object.assign(state, {
    date: r.data.day.date,
    today: r.data.today,
    roster: r.data.roster,
    settings: r.data.settings,
    day: r.data.day,
    previous: r.data.previous,
    promises: r.data.promises || {},
    carry: r.data.carry || {},
    lastTeacher: r.data.lastTeacher || null,
    laterCarry: Array.isArray(r.data.laterCarry) ? r.data.laterCarry : [],
    dates: r.data.dates,
    duties: r.data.duties || {},
    // 既定の別名（secret）。呼び名の照合にだけ使い、「並び・呼び名」の保存には入れない。
    defaultAliases: r.data.defaultAliases || {},
    // 管理簿の行の順と氏名（secret）。コピーにだけ使い、画面には出さない。
    sheetMembers: Array.isArray(r.data.sheetMembers) ? r.data.sheetMembers : [],
    // 呼び名（声で話し手を切り替える型）と Discord のアイコン（学校のスクラムの記録、2026-12-10）。日の記録を読むときだけ届く。
    ...(r.data.people && typeof r.data.people === "object"
      ? { people: r.data.people }
      : {}),
    features: r.data.features || state.features,
  });
  const phases = phaseKeys();
  if (!phases.includes(state.phase)) state.phase = "general";
  try {
    history.replaceState(null, "", "?date=" + state.date + location.hash);
  } catch {
    /* 履歴に書けなくても表示は続ける */
  }
  render();
  prefetchActivity();
  warmAi();
  if (live.date !== state.date) live.misses = 0;
  connectLive();
  followPhase();
}

async function loadBoardPeople() {
  // 呼び名が未設定の人は、ボードの担当者の名前（GitHub の表示名）を使う。読めなければ login のまま。
  const r = await api("api/board");
  if (!r.ok) return;
  for (const p of r.data.assigneeOptions || [])
    if (p?.login) state.boardPeople.set(String(p.login).toLowerCase(), p);
  render();
}

// 文字起こしは日付とフェーズごと（別の日の発言を、その日の振り分けに混ぜない）。
const tk = (phase) => state.date + "|" + phase;

// ---------- 名前・フェーズ ----------
// 表示名: 保存した呼び名 → 既定の別名の 1 つ目（secret。Access の内側の画面にだけ出す）→ GitHub の表示名 → login。
const memberName = (login) =>
  state.settings.members?.[login]?.name ||
  String(state.defaultAliases?.[login] || "")
    .split(/[、,，\s]+/)
    .find(Boolean) ||
  state.boardPeople.get(login)?.name ||
  login;
const phaseKeys = () => ["general", ...state.roster, "teacher"];
/**
 * 人の丸いアイコン（2026-12-10）。Discord と同じ絵を Worker の控え（96px・192px の WebP）から読み、Discord の CDN は
 * 読まない。控えが無ければボードの担当者の絵、それも無ければ頭文字の丸。読めなかったら頭文字に替える。
 */
function avatarEl(login, px) {
  const initial = () =>
    el(
      "span",
      {
        class: "avatar fallback",
        "aria-hidden": "true",
        style: `width:${px}px;height:${px}px;font-size:${Math.round(px / 2)}px`,
      },
      memberName(login).slice(0, 1),
    );
  const own = state.people?.[login]?.avatar;
  const src =
    typeof own === "string" &&
    /^api\/daily\/avatar\/[a-z0-9-]+\/96\?v=[0-9a-f]+$/.test(own)
      ? own
      : state.boardPeople.get(login)?.avatarUrl;
  if (!src) return initial();
  const img = el("img", {
    class: "avatar",
    src,
    srcset:
      src === own ? `${own} 1x, ${own.replace("/96?", "/192?")} 2x` : null,
    alt: "",
    width: px,
    height: px,
    loading: "lazy",
    decoding: "async",
  });
  img.addEventListener("error", () => img.replaceWith(initial()), {
    once: true,
  });
  return img;
}
const entryOf = (login) => state.day?.entries?.[login];
const absentSet = () => new Set(state.roster.filter((l) => entryOf(l)?.absent));
const phaseTitle = (key) => MEMO_TITLES[key] || memberName(key);

function draftOf(login) {
  const key = state.date + "|" + login;
  let d = state.drafts.get(key);
  const e = entryOf(login);
  if (!d) {
    d = {
      login,
      date: state.date,
      fields: {
        yesterday: e?.yesterday ?? "",
        today: e?.today ?? "",
        blockers: e?.blockers ?? "",
      },
      rev: e?.rev ?? 0,
      dirty: false,
      saving: false,
      problem: null,
    };
    state.drafts.set(key, d);
  } else if (!d.dirty && !d.saving && !d.problem && e && e.rev > d.rev) {
    // 自分が書いていない間に読み直した新しい内容は、そのまま映す。
    d.fields = { yesterday: e.yesterday, today: e.today, blockers: e.blockers };
    d.rev = e.rev;
  }
  return d;
}
const unsaved = () =>
  [...state.drafts.values()].some((d) => d.dirty || d.saving || d.problem);

const TURN_END_DELAY_MS = 2500;
function selectPhase(key, { focus = false } = {}) {
  if (!phaseKeys().includes(key)) return;
  const prev = state.phase;
  if (prev !== key) {
    cutSegment(key);
    stopFollowing();
    if (isHost()) sendLive({ t: "phase", phase: key });
  }
  state.phase = key;
  state.dutyEdit = null;
  state.dutyDraft = null;
  // 次の人へ移ったら、表で前の人の行を「いま終わった」として省略せずに出し、すぐコピーできるようにする（#314）。
  if (prev !== key && !(prev in MEMO_TITLES)) state.justDone = prev;
  else if (state.justDone === key) state.justDone = "";
  // 次の人へ移ったら、前の人の記入を管理簿用の短い文に裏でまとめる（発表の流れを止めない）。
  // 番が終わった人の発言を最後にもう一度整える。最後の発言の確定は VAD のぶん遅れて届くので、少し待つ。
  // 全体の連絡・講評の番も同じ（発言から取り出した項目を確定する）。
  if (prev !== key) {
    const date = state.date;
    setTimeout(() => {
      if (state.date === date) scheduleTidy(prev, { final: true });
    }, TURN_END_DELAY_MS);
  }
  render();
  if (focus) $(`#phases [data-phase="${CSS.escape(key)}"]`)?.focus();
  prefetchActivity();
}

// ---------- 描画 ----------
function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") node.className = v;
    else if (k === "text") node.textContent = v;
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else if (v === true) node.setAttribute(k, "");
    else node.setAttribute(k, v);
  }
  for (const c of children.flat())
    if (c !== null && c !== undefined && c !== false)
      node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return node;
}

function render() {
  renderDays();
  renderHead();
  renderRail();
  renderStage();
}

// ---------- 直近の日付（登校日） ----------
// 学校のカレンダーがあれば登校日だけを 7 日並べ、休みの日は今日・開いている日・記録のある日だけを薄く「休み」と出す
// （ADR 028 追記）。カレンダーが無ければ今までどおり暦の 7 日（土日は薄く）。
function barDays() {
  const cal = state.calendar;
  if (!cal) {
    const week = Array.from({ length: 7 }, (_, i) => addDays(state.today, -i));
    if (state.date && !week.includes(state.date)) week.push(state.date);
    return week;
  }
  const days = schoolDaysUpTo(cal, state.today, 7);
  const oldest = days.at(-1) ?? state.today;
  const extra = [state.today, state.date, ...state.dates].filter(
    (d) => d && !days.includes(d) && (d >= oldest || d === state.date),
  );
  return [...new Set([...days, ...extra])].sort().reverse();
}
function dayTitle(d) {
  const cal = state.calendar;
  if (!cal) return "";
  const s = sprintOn(cal, d);
  const ev = cal.events.get(d) || "";
  if (isHoliday(cal, d)) return `休み${ev ? `（${ev}）` : ""}`;
  if (s) return `${s.name} ${s.day} 日目 / ${s.total}${ev ? ` · ${ev}` : ""}`;
  return ev;
}
function renderDays() {
  const nav = $("#days");
  if (!state.today) return nav.replaceChildren();
  const recorded = new Set(state.dates);
  nav.replaceChildren(
    el(
      "ol",
      {},
      ...barDays().map((d) => {
        const w = weekday(d);
        const off = !!state.calendar && isHoliday(state.calendar, d);
        const info = dayTitle(d);
        return el(
          "li",
          {},
          el(
            "button",
            {
              type: "button",
              class:
                "day" +
                (d === state.date ? " current" : "") +
                (recorded.has(d) ? " recorded" : "") +
                (off ? " holiday" : "") +
                (!state.calendar && (w === "土" || w === "日")
                  ? " weekend"
                  : ""),
              "aria-current": d === state.date ? "date" : null,
              "aria-label":
                `${shortDate(d)}（${w}）` +
                (off ? " 休み" : "") +
                (recorded.has(d) ? " 記録あり" : ""),
              title: info || null,
              onclick: () => goDate(d),
            },
            el("span", { class: "day-date" }, shortDate(d)),
            el(
              "span",
              { class: "day-week" },
              d === state.today ? "今日" : off ? "休み" : w,
            ),
          ),
        );
      }),
    ),
  );
}

function renderHead() {
  const input = $("#date");
  input.value = state.date || "";
  input.max = state.today ? addDays(state.today, 1) : "";
  const note = $("#date-note");
  if (!state.date) note.textContent = "";
  else
    note.textContent =
      `（${weekday(state.date)}）` +
      (state.date === state.today
        ? " 今日"
        : state.date < state.today
          ? " 過去の日"
          : " 先の日") +
      (state.calendar && isHoliday(state.calendar, state.date)
        ? " · 休み"
        : "");
  // 今日のふつうの日は左の日付の列でも分かるので、狭い幅では隠してよい（daily.css）。
  note.dataset.plain = String(
    state.date === state.today &&
      !(state.calendar && isHoliday(state.calendar, state.date)),
  );
  $("#date-prev").disabled = !state.dates.some((d) => d < state.date);
  $("#date-next").disabled = !state.date || state.date >= state.today;
  $("#voice-toggle").hidden = !state.features.voice;
  renderMicChoice();
  renderSheetButton();
  // 今日の分だけ消せる（過去の日には出さない）。
  $("#clear-today").hidden = !state.day || state.date !== state.today;
  renderLive();
}

function renderRail() {
  const list = $("#phases");
  const keys = phaseKeys();
  const absent = absentSet();
  const active = document.activeElement?.closest?.("#phases [data-phase]")
    ?.dataset.phase;
  list.replaceChildren(
    ...keys.map((key, i) => {
      const memo = key in MEMO_TITLES;
      const entry = memo ? null : entryOf(key);
      const draft = memo ? null : state.drafts.get(state.date + "|" + key);
      let badge = "";
      if (memo) {
        const n = state.day?.memos?.[key]?.length || 0;
        const later = key === "teacher" ? laterOpenCount() : 0;
        badge = [later ? `あとで ${later}` : "", n ? `メモ ${n}` : ""]
          .filter(Boolean)
          .join(" · ");
      } else if (entry?.absent) badge = "欠席";
      else if (draft?.problem) badge = "要確認";
      else if (entry && (entry.yesterday || entry.today || entry.blockers))
        badge = "記入済み";
      // 期限が来た約束（#285）があれば、番の前に分かるよう件数を添える。
      const due = memo || entry?.absent ? 0 : duePromisesOf(key).length;
      if (due) badge = [`期限 ${due}`, badge].filter(Boolean).join(" · ");
      return el(
        "li",
        {},
        el(
          "button",
          {
            type: "button",
            class:
              "phase" +
              (key === state.phase ? " current" : "") +
              (absent.has(key) ? " absent" : "") +
              (memo ? " memo-phase" : ""),
            "data-phase": key,
            "aria-current": key === state.phase ? "step" : null,
            onclick: () => selectPhase(key),
          },
          el(
            "span",
            { class: "phase-no", "aria-hidden": "true" },
            String(i + 1),
          ),
          memo
            ? el(
                "span",
                { class: "phase-icon", "aria-hidden": "true" },
                key === "general" ? "◎" : "✎",
              )
            : avatarEl(key, 28),
          el(
            "span",
            { class: "phase-name" },
            el("span", { class: "name" }, phaseTitle(key)),
            // 名前と login が同じ文字なら 2 行並べない。
            memo || phaseTitle(key) === key
              ? null
              : el("span", { class: "login" }, key),
          ),
          badge
            ? el(
                "span",
                { class: "phase-badge " + (badge === "要確認" ? "warn" : "") },
                badge,
              )
            : null,
        ),
      );
    }),
  );
  if (active) $(`#phases [data-phase="${CSS.escape(active)}"]`)?.focus();
}

function renderStage() {
  const stage = $("#stage");
  // 書いている欄を作り直さない（入力中のカーソルと IME を保つ）。同じフェーズ・日付なら部分だけ直す。
  const focused = document.activeElement;
  const keepKey = `${state.date}|${state.phase}|${state.loading}|${state.loadError}|${otherHost()}`;
  if (
    stage.dataset.key === keepKey &&
    stage.contains(focused) &&
    focused.matches("textarea,input")
  ) {
    refreshStageParts();
    return;
  }
  stage.dataset.key = keepKey;
  if (state.loadError) {
    stage.replaceChildren(
      el(
        "div",
        { class: "empty" },
        el("h1", { id: "stage-title" }, "読み込めませんでした"),
        el("p", {}, message(state.loadError)),
        el(
          "button",
          { type: "button", onclick: () => load(state.date) },
          "読み直す",
        ),
      ),
    );
    return;
  }
  if (!state.day) {
    stage.replaceChildren(
      el(
        "div",
        { class: "empty", "aria-busy": "true" },
        el("h1", { id: "stage-title" }, "読み込み中…"),
      ),
    );
    return;
  }
  if (holidayLocked()) {
    stage.replaceChildren(holidayStage());
    return;
  }
  stage.replaceChildren(
    state.phase in MEMO_TITLES
      ? memoStage(state.phase)
      : memberStage(state.phase),
  );
}

// ---------- 休みの日（学校のカレンダー） ----------
// 休みの日に開いたら、記入の欄の代わりに前後の登校日を出し、うっかり休みの日に記録を作らないようにする。
// 書くこと自体は止めない（「この日に書く」で開く。このタブだけで、保存しない）。記録のある休みの日は今までどおり出す。
function dayHasRecord(day) {
  return (
    !!day &&
    (Object.keys(day.entries || {}).length > 0 ||
      Object.values(day.memos || {}).some((m) => m?.length))
  );
}
function holidayLocked() {
  return (
    !!state.calendar &&
    !!state.date &&
    isHoliday(state.calendar, state.date) &&
    !state.holidayOk.has(state.date) &&
    !dayHasRecord(state.day)
  );
}
function holidayStage() {
  const cal = state.calendar;
  const prev = nearSchoolDay(cal, state.date, -1);
  const next = nearSchoolDay(cal, state.date, 1);
  const ev = cal.events.get(state.date);
  const where = (d) => {
    const s = d && sprintOn(cal, d);
    return s ? `（${s.name} ${s.day} 日目）` : "";
  };
  return el(
    "div",
    { class: "empty holiday-note" },
    el("h1", { id: "stage-title" }, `${dayLabel(state.date)} は休みの日です`),
    el(
      "p",
      {},
      `学校のカレンダーで休みの日${ev ? `（${ev}）` : ""}です。デイリーは登校日に行います。`,
    ),
    el(
      "ul",
      { class: "holiday-days" },
      prev
        ? el(
            "li",
            {},
            "前の登校日: ",
            el(
              "button",
              { type: "button", onclick: () => goDate(prev) },
              `${dayLabel(prev)} を開く`,
            ),
            where(prev),
          )
        : "",
      next
        ? el(
            "li",
            {},
            `次の登校日: ${dayLabel(next)}${where(next)}`,
            next <= addDays(state.today, 1)
              ? el(
                  "button",
                  { type: "button", onclick: () => goDate(next) },
                  "開く",
                )
              : "",
          )
        : "",
    ),
    el(
      "button",
      {
        type: "button",
        class: "quiet",
        onclick: () => {
          state.holidayOk.add(state.date);
          render();
        },
      },
      "この日に書く",
    ),
  );
}

function refreshStageParts() {
  // 保存状態・案・文字起こしだけを差し替える（textarea は残す）。
  const login = state.phase;
  if (!(login in MEMO_TITLES)) {
    const d = draftOf(login);
    const s = $("#stage .save-state");
    if (s) s.replaceWith(saveState(d));
    const p = $("#stage .entry-problem");
    const np = entryProblem(d);
    if (p) p.replaceWith(np);
  }
  const ts = $("#stage .tidy-state");
  if (ts) ts.replaceWith(tidyState(login));
  const t = $("#stage .transcript");
  if (t) t.replaceWith(transcriptBox(state.phase));
  relayCaption();
  const a = $("#stage .assist");
  if (a && !(login in MEMO_TITLES)) a.replaceWith(assistBox(login));
  const pr = $("#stage .proposal-slot");
  if (pr) pr.replaceWith(proposalBox(state.phase));
  const pl = $("#stage .plan-links");
  if (pl && !(login in MEMO_TITLES)) pl.replaceWith(planLinks(login));
  const pb = $("#stage .promise-slot");
  if (pb && !(login in MEMO_TITLES)) pb.replaceWith(promiseBox(login));
  refreshTable();
  const lb = $("#stage .later-box");
  if (lb) lb.replaceWith(laterBox());
  const du = $("#stage .duties");
  if (du && !du.contains(document.activeElement))
    du.replaceWith(dutiesBlock(login));
  // 全体の連絡・講評: 入力欄を書いている間も、ほかの画面や AI が足した項目を一覧に映す（直している項目は触らない）。
  const ml = $("#stage .memos");
  if (ml && login in MEMO_TITLES && !ml.contains(document.activeElement))
    refreshMemoList(login);
}

function stageHead(title, extra = [], icon = null) {
  const keys = phaseKeys();
  return el(
    "header",
    { class: "stage-head" },
    el(
      "span",
      { class: "stage-step" },
      `${keys.indexOf(state.phase) + 1} / ${keys.length}`,
    ),
    icon,
    el("h1", { id: "stage-title" }, title),
    ...extra,
  );
}

function saveState(d) {
  const text = d.saving
    ? "保存中…"
    : d.dirty
      ? "未保存"
      : d.problem
        ? ""
        : d.rev
          ? "保存済み"
          : "";
  return el("span", { class: "save-state", "aria-live": "off" }, text);
}

function entryProblem(d) {
  if (!d.problem) return el("div", { class: "entry-problem", hidden: true });
  const p = d.problem;
  const actions = [];
  if (p.code === "daily_conflict") {
    actions.push(
      el(
        "button",
        { type: "button", onclick: () => takeServer(d, p.entry) },
        "相手の内容にする",
      ),
      el(
        "button",
        {
          type: "button",
          class: "primary",
          onclick: () => overwrite(d, p.entry),
        },
        "自分の内容で上書き",
      ),
    );
  } else if (p.ambiguous) {
    actions.push(
      el(
        "button",
        { type: "button", class: "primary", onclick: () => verify(d) },
        "読み直して確かめる",
      ),
    );
  } else {
    actions.push(
      el(
        "button",
        {
          type: "button",
          onclick: () => {
            if (watchingOnly(d)) return;
            d.problem = null;
            d.dirty = true;
            scheduleSave(d, 0);
            render();
          },
        },
        "もう一度保存する",
      ),
    );
  }
  const server = p.entry
    ? el(
        "details",
        { class: "server-copy" },
        el("summary", {}, "相手の内容を見る"),
        ...FIELDS.map(([k, label]) =>
          el("p", {}, el("b", {}, label + "："), p.entry[k] || "（空）"),
        ),
      )
    : null;
  return el(
    "div",
    { class: "entry-problem", role: "alert" },
    el("p", {}, message(p.code)),
    server,
    el("div", { class: "actions" }, ...actions),
  );
}

function memberStage(login) {
  const d = draftOf(login);
  const entry = entryOf(login);
  const absent = !!entry?.absent;
  const head = stageHead(
    memberName(login),
    [
      memberName(login) === login
        ? null
        : el("span", { class: "stage-login" }, login),
      el(
        "label",
        { class: "absent-toggle" },
        el("input", {
          type: "checkbox",
          checked: absent,
          // 進行役が別の画面にいる間は読むだけ（発表中の人の欄を見ている人が崩さない）。
          disabled: otherHost(),
          onchange: (e) => setAbsent(login, e.target.checked),
        }),
        "欠席",
      ),
      tidyState(login),
      saveState(d),
    ],
    avatarEl(login, 48),
  );
  if (absent)
    return el(
      "div",
      { class: "stage-inner" },
      head,
      el(
        "div",
        { class: "empty absent-note" },
        el(
          "p",
          {},
          `${memberName(login)} さんは欠席です。「次へ」で飛ばします。`,
        ),
      ),
    );
  const grid = el(
    "div",
    { class: "fields" },
    ...FIELDS.map(([key, label]) =>
      el(
        "section",
        { class: "field field-" + key },
        el(
          "h2",
          {},
          el("label", { for: "f-" + key }, label),
          d.locked?.has(key) && state.features.ai && !otherHost()
            ? el(
                "button",
                {
                  type: "button",
                  class: "small quiet unlock",
                  title:
                    "手で直したのでこの欄は AI が書き換えません。押すと次の整えから AI に任せます",
                  onclick: () => {
                    d.locked.delete(key);
                    d.aiMade = null;
                    scheduleTidy(login, { final: true, force: true });
                    rerenderStage();
                  },
                },
                "手直し済み · AI に戻す",
              )
            : null,
        ),
        key === "yesterday" ? planLinks(login) : null,
        el("textarea", {
          id: "f-" + key,
          "data-field": key,
          spellcheck: "false",
          readonly: otherHost(),
          title: otherHost()
            ? `${hostName()} さんの画面が進行中のため、ここでは読むだけです`
            : null,
          placeholder:
            key === "blockers" ? "なし" : "話すと、整えた内容がここに入ります",
          oninput: (e) => {
            d.fields[key] = e.target.value;
            // 人が直した欄は、以後 AI の結果で置き換えない。
            (d.locked ??= new Set()).add(key);
            d.dirty = true;
            scheduleSave(d);
            refreshStageParts();
          },
          onblur: () => {
            // 手で直した印（「AI に戻す」）を出す。
            if (
              d.locked?.has(key) &&
              state.features.ai &&
              !$(`#stage .field-${key} .unlock`)
            )
              setTimeout(rerenderStage, 0);
            const t = state.tidy.get(tk(login));
            if (t?.waitBlur) {
              t.waitBlur = false;
              scheduleTidy(login);
            }
          },
          onkeydown: (e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              scheduleSave(d, 0);
            }
          },
        }),
      ),
    ),
  );
  for (const [key] of FIELDS) $("#f-" + key, grid).value = d.fields[key];
  return el(
    "div",
    { class: "stage-inner" },
    head,
    promiseBox(login),
    teacherNote(login),
    dutiesBlock(login),
    transcriptBox(login),
    entryProblem(d),
    grid,
    todayTable(),
    // 発表の前に見る補助。発表中に操作は要らないので、たたんでおく。
    el(
      "details",
      { class: "assist-wrap" },
      el("summary", {}, "GitHub からの案（発表の前に）"),
      assistBox(login),
      proposalBox(login),
    ),
  );
}

// ---------- 第一責任 ----------
function dutiesBlock(login) {
  const saved = state.duties[login]?.duties || [];
  if (state.dutyEdit === login) {
    if (state.dutyDraft?.login !== login)
      state.dutyDraft = {
        login,
        values: [0, 1, 2].map((i) => saved[i] || ""),
        theirs: null,
      };
    const draft = state.dutyDraft;
    const inputs = [0, 1, 2].map((i) =>
      el("input", {
        type: "text",
        maxlength: 60,
        value: draft.values[i],
        oninput: (e) => (draft.values[i] = e.target.value),
        "aria-label": `第一責任 ${i + 1}`,
        placeholder: i === 0 ? "例: IdeaBoost をより良いものにしていく" : "",
      }),
    );
    const done = async () => {
      const duties = inputs.map((x) => x.value.trim()).filter(Boolean);
      const r = await api("api/daily", {
        method: "POST",
        body: {
          requestId: requestId(),
          op: "duties",
          login,
          rev: state.duties[login]?.rev ?? 0,
          duties,
        },
      });
      if (r.ok) {
        state.duties[login] = r.data.duties;
        state.dutyEdit = null;
        state.dutyDraft = null;
      } else if (r.data.error === "daily_conflict") {
        // 自分の入力は残し、相手の内容を並べて見せる。次の保存は相手の版を前提に送る。
        state.duties[login] = r.data.duties;
        draft.theirs = r.data.duties?.duties || [];
        toast(
          "別の画面で第一責任が直されました。並べて出した内容を見て、残す方で保存してください。",
        );
      } else {
        problem(
          message(r.data.error || "service_unavailable"),
          !!r.data.ambiguous,
        );
        return;
      }
      rerenderStage();
    };
    return el(
      "form",
      {
        class: "duties editing",
        onsubmit: (e) => {
          e.preventDefault();
          done();
        },
        onkeydown: (e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            state.dutyEdit = null;
            state.dutyDraft = null;
            rerenderStage();
          }
        },
      },
      el("span", { class: "duties-label" }, "第一責任"),
      ...inputs,
      draft.theirs
        ? el(
            "span",
            { class: "muted duties-theirs" },
            "別の画面の内容: " + (draft.theirs.join(" / ") || "（なし）"),
          )
        : null,
      el("button", { type: "submit", class: "small primary" }, "保存"),
      el(
        "button",
        {
          type: "button",
          class: "small",
          onclick: () => {
            state.dutyEdit = null;
            state.dutyDraft = null;
            rerenderStage();
          },
        },
        "やめる",
      ),
    );
  }
  return el(
    "div",
    { class: "duties" },
    el("span", { class: "duties-label" }, "第一責任"),
    saved.length
      ? el("ul", {}, ...saved.map((t) => el("li", {}, t)))
      : el("span", { class: "muted" }, "まだありません"),
    el(
      "button",
      {
        type: "button",
        class: "small quiet",
        onclick: () => {
          state.dutyEdit = login;
          rerenderStage();
          $("#stage .duties input")?.focus();
        },
      },
      saved.length ? "直す" : "書く",
    ),
  );
}

// ---------- 今日の全員 ----------
const basisOf = (d) => JSON.stringify(FIELDS.map(([k]) => d.fields[k].trim()));
// 表に出している内容（書きかけの下書きを含む）を、管理簿と同じ形の 1 行にする（#314）。
function shownEntry(login) {
  const e = entryOf(login);
  const d = state.drafts.get(state.date + "|" + login);
  const f = d ? d.fields : e || { yesterday: "", today: "", blockers: "" };
  return {
    absent: !!e?.absent,
    ...Object.fromEntries(FIELDS.map(([k]) => [k, f[k] || ""])),
  };
}
// 管理簿の行の順（secret の氏名つき）。氏名が無い人は呼び名で後ろに付ける。
const sheetMembers = () =>
  sheetOrder(state.roster, state.sheetMembers, memberName);
// その人の 1 行。日付は管理簿でその日の 1 行目の人にだけ入るので、全員の並びの中で作ってから取り出す。
// short のときは、先に作っておいた管理簿用の短い文（#324）があればそれで出す。
const sheetRowOf = (login, short = false) => {
  const members = sheetMembers();
  const i = members.findIndex((m) => m.login === login);
  const entries = Object.fromEntries(
    members.map((m) => [m.login, shownEntry(m.login)]),
  );
  if (short) entries[login] = shortened(login, entries[login]);
  return [sheetRows(state.date, members, entries)[i]];
};

// ---------- 管理簿用の短い文（#324） ----------
// 画面の欄は細かいまま残し、コピーのときだけ 1 セルを管理簿の粒度（1〜2 句、30 字前後）にする。
// クリックの直後にクリップボードへ書けるよう（クリップボードはクリックから時間が空くと書けない）、
// 番を終えて整えが済んだ人の分を先に作っておく。作れていない・内容が変わった・AI が使えないときは
// 今までどおり「、」つなぎで出す。
const SHEET_SHORT_LEN = 30; // これ以下のセルは短くしない（言い換えで数字や名前を変える機会を作らない）
const SHEET_SHORT_DELAY_MS = 1500; // 欄を直している間は呼ばない
const shortBasis = (e) =>
  JSON.stringify(FIELDS.map(([k]) => (e[k] || "").trim()));
const tooLong = (text) => [...sheetCell(text)].length > SHEET_SHORT_LEN;
function shortened(login, e) {
  if (!e || e.absent) return e;
  const s = state.sheetShort.get(state.date + "|" + login);
  if (!s?.cells || s.basis !== shortBasis(e)) return e;
  return { ...e, ...s.cells };
}
function prepareSheetShort(login) {
  // 進行している画面だけが作る（見ているだけの画面から同じ呼び出しを重ねない）。
  if (!state.features.ai || state.date !== state.today || otherHost()) return;
  if (login === state.phase || tidyPending(login)) return;
  const e = shownEntry(login);
  if (e.absent || !FIELDS.some(([k]) => tooLong(e[k]))) return;
  const key = state.date + "|" + login;
  const basis = shortBasis(e);
  const prev = state.sheetShort.get(key);
  // 同じ内容なら作り直さない（作った・作っている・失敗したのどれでも）。
  if (prev?.basis === basis) return;
  clearTimeout(prev?.timer);
  const s = { basis };
  s.timer = setTimeout(
    () => makeSheetShort(key, login, s, e),
    SHEET_SHORT_DELAY_MS,
  );
  state.sheetShort.set(key, s);
}
async function makeSheetShort(key, login, s, e) {
  if (state.sheetShort.get(key) !== s) return;
  const r = await api("api/daily/ai", {
    method: "POST",
    body: {
      mode: "sheet",
      name: memberName(login),
      ...Object.fromEntries(
        FIELDS.map(([k]) => [k, tooLong(e[k]) ? e[k] : ""]),
      ),
    },
  });
  if (state.sheetShort.get(key) !== s) return;
  if (!r.ok) {
    s.failed = true;
    return;
  }
  // 長いセルだけ差し替える。数字・英字の語が元に無い、長すぎる、空のときは元の文のまま。
  s.cells = Object.fromEntries(
    FIELDS.map(([k]) => {
      const out = r.data.result?.[k] || "";
      return [k, tooLong(e[k]) && sheetShortOk(out, e[k]) ? out : e[k]];
    }),
  );
}
// 番を終えた人の最後の整えが、まだ済んでいない（待っている・走っている）。
function tidyPending(login) {
  if (!state.features.ai || state.date !== state.today) return false;
  const key = state.date + "|" + login;
  const t = state.tidy.get(key);
  if (t?.running) return true;
  if (t?.error || entryOf(login)?.absent) return false;
  return (state.transcripts.get(key)?.lines.length || 0) > (t?.doneLines || 0);
}
function copyButton(login) {
  prepareSheetShort(login);
  const key = state.date + "|" + login;
  const was = state.copied.get(key);
  const now = toTsv(sheetRowOf(login));
  const label = !was
    ? "コピー"
    : was === now
      ? "✓ コピー済み"
      : "変わりました · もう一度";
  return el(
    "button",
    {
      type: "button",
      "data-login": login,
      class: `small copy-row${was && was !== now ? " changed" : ""}${login === state.justDone && was !== now ? " primary" : ""}`,
      title:
        was && was !== now
          ? "コピーした後に内容が変わりました"
          : "管理簿の形（A 列の日付から J 列の困っていることまで）で 1 行コピーします",
      onclick: () => copyRow(login),
    },
    label,
    el("span", { class: "sr" }, ` ${memberName(login)} の行を管理簿の形で`),
  );
}
async function copyRow(login) {
  if (!(await writeSheet(sheetRowOf(login, true))))
    return toast(
      "コピーできませんでした。ブラウザのクリップボードの許可を確かめてください。",
    );
  // 「コピー済み」の判定は画面の内容で比べる（短い文が後から届いても「変わりました」にしない）。
  state.copied.set(state.date + "|" + login, toTsv(sheetRowOf(login)));
  refreshTable();
  toast(
    `${memberName(login)} の行をコピーしました。管理簿のその人の行に貼り付けてください。`,
  );
}
function todayTable() {
  const rows = state.roster.map((login) => {
    const e = entryOf(login);
    const d = state.drafts.get(state.date + "|" + login);
    const f = d ? d.fields : e || { yesterday: "", today: "", blockers: "" };
    const current = login === state.phase;
    const done = login === state.justDone && !current;
    const cells = e?.absent
      ? [el("td", { colspan: 3, class: "muted" }, "欠席")]
      : FIELDS.map(([k]) =>
          el(
            "td",
            {},
            el("div", { class: done ? "full" : "clip" }, f[k] || ""),
          ),
        );
    return el(
      "tr",
      {
        class: current ? "current" : done ? "just-done" : "",
        "aria-current": current ? "true" : null,
      },
      el(
        "th",
        { scope: "row" },
        el(
          "button",
          {
            type: "button",
            class: "link",
            onclick: () => selectPhase(login),
          },
          memberName(login),
        ),
        done
          ? el(
              "span",
              { class: "row-note" },
              tidyPending(login)
                ? "いま終わった · AI が整えています…"
                : "いま終わった",
            )
          : null,
      ),
      ...cells,
      el("td", { class: "copy-cell" }, copyButton(login)),
    );
  });
  return el(
    "section",
    { class: "today-table", "aria-label": "今日の全員" },
    el("h3", {}, `${shortDate(state.date)} の全員`),
    el(
      "table",
      {},
      el(
        "thead",
        {},
        el(
          "tr",
          {},
          el("th", {}, "名前"),
          ...FIELDS.map(([, l]) => el("th", {}, l)),
          el("th", { class: "copy-cell" }, "管理簿"),
        ),
      ),
      el("tbody", {}, ...rows),
    ),
  );
}
const STATUS = {
  done: ["✓", "済み"],
  progress: ["→", "進めた"],
  not_done: ["×", "できていない"],
  unknown: ["?", "履歴では確かめられない"],
};
// 前日の予定の欄（改訂 1）に、#288 の持ち越しを足す。前日に言った項目のうち前の記録の日から続けて言っているものに
// 「M/D から N 回目」、その前の記入で言ったのに出てこなくなった項目を薄く出す（みんなのやることと同じ数え方）。
// 前日に休んでいた人は、前回言った日の「今日やること」を出す。人の操作は要らない。
function carryCount(carry, text) {
  const it = carry?.items?.find((i) => i.count > 1 && sameItem(text, i.text));
  if (!it) return null;
  return el(
    "span",
    {
      class: "carry-count",
      title: `${shortDate(it.since)} から ${it.count} 回の記録の日で続けて言っています`,
    },
    `${shortDate(it.since)} から ${it.count} 回目`,
  );
}
// その後出てこない項目は、今の「昨日やったこと」（書いている途中の下書きも）に出てきたらその場で消す。
function carryDropped(login, carry) {
  if (!carry?.dropped?.items?.length) return null;
  const d = state.drafts.get(state.date + "|" + login);
  const done = planLines(d ? d.fields.yesterday : entryOf(login)?.yesterday);
  const items = carry.dropped.items.filter((it) => !touchesAny(it.text, done));
  if (!items.length) return null;
  const when = shortDate(carry.dropped.date);
  return el(
    "div",
    { class: "carry-dropped" },
    el(
      "h3",
      {
        title: `${when} の「今日やること」のうち、${shortDate(carry.date)} の「今日やること」にも「昨日やったこと」にも見つからなかった項目です（言い方と #番号の照らし合わせ）`,
      },
      `${when} に言って、その後出てこない`,
    ),
    el("ul", {}, ...items.map((it) => el("li", {}, it.text))),
  );
}
// 前日の予定の各項目に、今の番の発言で触れたかを付ける（#288）。番で何か話す（欄に入る）までは付けない。
// 照合は画面ごとに保存済みの記入と手元の下書きから毎回作るので、見ている画面にも同じ印が出る。人の操作は要らない。
const SPOKEN = {
  continued: ["今日も続ける", "「今日やること」にも出てきました"],
  spoken: ["話した", "「昨日やったこと」に出てきました"],
  untouched: [
    "まだ触れていない",
    "今の番の「昨日やったこと」にも「今日やること」にも見つかりません（言い方と #番号の照らし合わせ。言い換えると見つからないことがあります）",
  ],
};
function spokenFields(login) {
  const d = state.drafts.get(state.date + "|" + login);
  const f = d ? d.fields : entryOf(login);
  const yesterday = f?.yesterday ?? "";
  const today = f?.today ?? "";
  return yesterday.trim() || today.trim() ? { yesterday, today } : null;
}
function spokenTag(f, text) {
  if (!f) return null;
  const s = planSpoken(text, f.yesterday, f.today);
  const [label, title] = SPOKEN[s];
  return el("span", { class: "spoken is-" + s, title }, label);
}
function planHead(f, texts, title) {
  const left = f
    ? texts.filter((t) => planSpoken(t, f.yesterday, f.today) === "untouched")
        .length
    : 0;
  return el(
    "h3",
    {},
    title,
    left
      ? el("span", { class: "spoken-left" }, ` · まだ触れていない ${left} 件`)
      : null,
  );
}
function planLinks(login) {
  const plan = state.previous?.plans?.[login];
  const carry = state.carry?.[login];
  const f = spokenFields(login);
  if (!plan && carry?.date && carry.items?.length)
    return el(
      "div",
      { class: "plan-links" },
      planHead(
        f,
        carry.items.map((it) => it.text),
        `前回（${shortDate(carry.date)}）に言った「今日やること」`,
      ),
      el(
        "ul",
        {},
        ...carry.items.map((it) =>
          el(
            "li",
            { class: "plan" },
            el("span", { class: "mark" }, "・"),
            el("span", { class: "plan-text" }, it.text),
            carryCount(carry, it.text),
            spokenTag(f, it.text),
          ),
        ),
      ),
      carryDropped(login, carry),
    );
  if (!plan)
    return el(
      "div",
      { class: "plan-links none" },
      state.previous
        ? `前日（${shortDate(state.previous.date)}）の「今日やること」はありません`
        : "前日の記録はありません",
    );
  // 前日の記入と同じ日の数え方だけを使う（別の日の数え方を前日の行に付けない）。
  const counts = carry?.date === state.previous.date ? carry : null;
  const act = state.activity.get(state.date + "|" + login);
  const proposal = state.proposals.get(state.date + "|" + login);
  const links = proposal?.result?.continuity?.length
    ? proposal.result.continuity
    : act?.data?.continuity;
  const lines = links?.length
    ? links
    : planLines(plan).map((p) => ({ plan: p, status: null }));
  return el(
    "div",
    { class: "plan-links" },
    planHead(
      f,
      lines.map((c) => c.plan),
      `前日（${shortDate(state.previous.date)}）に言った「今日やること」`,
    ),
    el(
      "ul",
      {},
      ...lines.map((c) => {
        const [mark, label] = STATUS[c.status] || ["・", ""];
        return el(
          "li",
          { class: "plan " + (c.status || "") },
          el(
            "span",
            { class: "mark", title: label, "aria-label": label || null },
            mark,
          ),
          el("span", { class: "plan-text" }, c.plan),
          carryCount(counts, c.plan),
          spokenTag(f, c.plan),
          ...(c.evidence || []).map((ev) =>
            el(
              "a",
              {
                href: ev.url,
                target: "_blank",
                rel: "noopener noreferrer",
                class: "evidence",
              },
              `#${ev.number} ${ev.label}`,
            ),
          ),
          c.note ? el("span", { class: "note" }, c.note) : null,
        );
      }),
    ),
    counts ? carryDropped(login, counts) : null,
  );
}

// ツッコミで出た約束（#285）。前の日に「（明後日まで）」のように期限を言った項目を、期限の日（と過ぎた日）の番の上に出す。
// 今の「昨日やったこと」の欄（書いている途中の下書きも）に出てきたら、その場で消す。操作は要らない。
function duePromisesOf(login) {
  const list = state.promises?.[login] || [];
  if (!list.length) return [];
  const d = state.drafts.get(state.date + "|" + login);
  const yesterday = d ? d.fields.yesterday : entryOf(login)?.yesterday;
  return list.filter((p) => !promiseSettled(p.text, yesterday));
}
function promiseBox(login) {
  const list = duePromisesOf(login);
  if (!list.length) return el("div", { class: "promise-slot", hidden: true });
  return el(
    "section",
    { class: "promise-slot promise-box", "aria-labelledby": "promise-title" },
    el("h2", { id: "promise-title" }, "期限が来た約束"),
    el(
      "ul",
      { class: "promise-items" },
      ...list.map((p) =>
        el(
          "li",
          { class: "promise-item" + (p.late > 0 ? " late" : "") },
          el(
            "span",
            { class: "promise-when" },
            p.late > 0 ? `${p.late} 日過ぎ` : "今日まで",
          ),
          el("span", { class: "promise-text" }, p.text),
          el(
            "span",
            { class: "promise-said" },
            `${shortDate(p.said)} に「${p.phrase}」（${shortDate(p.due)}）`,
          ),
        ),
      ),
    ),
    el(
      "p",
      { class: "promise-note" },
      "「昨日やったこと」に出てくると消えます。",
    ),
  );
}

function assistBox(login) {
  const d = draftOf(login);
  const act = state.activity.get(state.date + "|" + login);
  const body = [];
  if (!state.features.github)
    body.push(el("p", { class: "muted" }, "GitHub の履歴は読めない設定です。"));
  else if (!act || act.status === "loading")
    body.push(
      el(
        "p",
        { class: "muted", "aria-busy": "true" },
        "GitHub の履歴を読んでいます…",
      ),
    );
  else if (act.status === "error")
    body.push(
      el(
        "p",
        { class: "muted" },
        message(act.error),
        " ",
        el(
          "button",
          {
            type: "button",
            class: "link",
            onclick: () => fetchActivity(login, true),
          },
          "読み直す",
        ),
      ),
    );
  else {
    const s = act.data.suggestion;
    const items = act.data.activity.items;
    body.push(
      el(
        "div",
        { class: "suggest" },
        ...FIELDS.map(([k, label]) =>
          el(
            "div",
            { class: "suggest-col" },
            el("h4", {}, label),
            el("pre", {}, s[k] || "（案なし）"),
            s[k]
              ? el(
                  "button",
                  {
                    type: "button",
                    class: "small",
                    onclick: () => insertText(d, k, s[k]),
                  },
                  d.fields[k] ? "下に足す" : "入れる",
                )
              : null,
          ),
        ),
      ),
      el(
        "details",
        { class: "evidence-list" },
        el(
          "summary",
          {},
          `根拠: ${act.data.since} 以降の GitHub の動き ${items.length + act.data.activity.commits.length} 件`,
        ),
        el(
          "ul",
          {},
          ...items.map((i) =>
            el(
              "li",
              {},
              el(
                "a",
                { href: i.url, target: "_blank", rel: "noopener noreferrer" },
                `${i.kind === "pr" ? "PR " : ""}#${i.number}`,
              ),
              ` ${i.title}（${i.label}）`,
            ),
          ),
          ...act.data.activity.commits.map((c) =>
            el(
              "li",
              {},
              el(
                "a",
                { href: c.url, target: "_blank", rel: "noopener noreferrer" },
                "commit",
              ),
              " " + c.message,
            ),
          ),
        ),
      ),
    );
  }
  const busy = state.proposals.get(state.date + "|" + login)?.busy;
  return el(
    "section",
    { class: "assist", "aria-label": "GitHub からの案" },
    el(
      "header",
      {},
      el("h3", {}, "GitHub からの案"),
      state.features.ai
        ? el(
            "button",
            {
              type: "button",
              disabled: !!busy || act?.status === "loading",
              onclick: () => runAi(login, "suggest"),
            },
            busy === "suggest" ? "AI が下書き中…" : "AI で下書き",
          )
        : null,
    ),
    ...body,
  );
}

const CAPTION_LINES = 3;
function transcriptBox(phase) {
  // 進行役が別の画面にいる間は、その画面から届いた字幕を出す（自分では整えない・消さない）。
  const remote = otherHost();
  const t = remote
    ? live.remote.get(tk(phase))
    : state.transcripts.get(tk(phase));
  const has = !!(t && (t.lines.length || t.partial));
  const memo = phase in MEMO_TITLES;
  if (!memo || state.features.ai) {
    // 生の文字は「今聞こえている言葉」として直近の数行を流すだけ。欄・メモには入れず、保存もしない。
    // 全体の連絡・講評の番も、AI が使えるときは同じ（取り出した項目がメモの一覧に入る）。
    if (!state.features.voice && !has && !remote)
      return el("section", { class: "transcript", hidden: true });
    const lines = (t?.lines || []).slice(-CAPTION_LINES);
    return el(
      "section",
      { class: "transcript caption", "aria-label": "聞こえている言葉" },
      el(
        "div",
        { class: "caption-text", "aria-live": "off" },
        ...lines.map((l) => el("p", {}, l)),
        t?.partial ? el("p", { class: "partial" }, t.partial) : null,
        !has
          ? el(
              "p",
              { class: "muted" },
              remote
                ? `${hostName()} さんの画面で聞こえた言葉がここに流れます`
                : voice.active
                  ? "話すと、聞こえた言葉がここに流れます"
                  : memo
                    ? "「始める」を押すと、話した内容から AI が項目を取り出して上の一覧に入れます"
                    : "「始める」を押すと、話した内容を AI が整えて上の欄に入れます",
            )
          : null,
      ),
      el(
        "p",
        { class: "caption-note muted" },
        t?.lines.length && !remote
          ? el(
              "button",
              {
                type: "button",
                class: "small quiet caption-clear",
                title: "この人の番の聞こえた言葉を消します（欄はそのまま）",
                onclick: () => {
                  // 別の人の話が混ざったときに、次の整えへ持ち込まないため。
                  clearTranscript(phase);
                  const tt = state.tidy.get(tk(phase));
                  if (tt) tt.doneLines = 0;
                  // 今の欄は「残す内容」にする（次の整えで消えないように）。
                  const dd = state.drafts.get(tk(phase));
                  if (dd) dd.aiMade = null;
                  // メモの番: 消した後の発言から取り出す間、今ある AI の項目は残す（空の結果では消さない）。
                },
              },
              "聞こえた言葉を消す",
            )
          : null,
        memo
          ? "聞こえた言葉は保存しません。言いよどみや進行の会話を除き、AI が取り出した項目が上の一覧に入ります（AI の印）。"
          : state.features.ai
            ? "聞こえた言葉は保存しません。言いよどみや進行の会話を除いて整えた内容が下の欄に入ります。"
            : "聞こえた言葉は保存しません（AI が使えないので、前置きで欄に振り分けます）。",
      ),
    );
  }
  const actions = [];
  if (t?.lines.length && !remote) {
    if (memo) {
      actions.push(
        el(
          "button",
          {
            type: "button",
            onclick: () => {
              setMemoDraft(
                phase,
                joinDraft(memoDraftOf(phase), t.lines.join("\n")),
              );
              clearTranscript(phase);
            },
          },
          "メモ欄に入れる",
        ),
      );
    } else {
      if (state.features.ai)
        actions.push(
          el(
            "button",
            {
              type: "button",
              class: "primary",
              onclick: () => runAi(phase, "sort"),
            },
            "AI で 3 つに振り分け",
          ),
        );
      for (const [k, label] of FIELDS)
        actions.push(
          el(
            "button",
            {
              type: "button",
              class: "small",
              onclick: () => {
                insertText(draftOf(phase), k, t.lines.join("\n"));
                clearTranscript(phase);
              },
            },
            `「${label}」へ`,
          ),
        );
    }
    actions.push(
      el(
        "button",
        {
          type: "button",
          class: "small quiet",
          onclick: () => clearTranscript(phase),
        },
        "消す",
      ),
    );
  }
  if (!state.features.voice && !has)
    return el("section", { class: "transcript", hidden: true });
  return el(
    "section",
    { class: "transcript", "aria-label": "文字起こし" },
    el(
      "header",
      {},
      el("h3", {}, "文字起こし"),
      el(
        "span",
        { class: "muted" },
        // 見ている画面では、自分の音声入力ではなく進行役の画面で聞き取っていることを示す。
        remote
          ? `${hostName()} さんの画面で聞き取っています`
          : voice.active
            ? voice.phaseLock
              ? ""
              : "話すとここに出ます"
            : "音声入力は止まっています",
      ),
    ),
    el(
      "div",
      { class: "transcript-text", "aria-live": "off" },
      ...(t?.lines || []).map((l) => el("p", {}, l)),
      t?.partial ? el("p", { class: "partial" }, t.partial) : null,
      !has ? el("p", { class: "muted" }, "（まだありません）") : null,
    ),
    actions.length ? el("div", { class: "actions" }, ...actions) : null,
  );
}

function proposalBox(phase) {
  const p = state.proposals.get(state.date + "|" + phase);
  if (!p?.result || phase in MEMO_TITLES)
    return el("div", { class: "proposal-slot", hidden: true });
  const d = draftOf(phase);
  const r = p.result;
  return el(
    "section",
    { class: "proposal-slot proposal", "aria-label": "AI の案" },
    el(
      "header",
      {},
      el(
        "h3",
        {},
        p.mode === "sort" ? "AI が発言を振り分けた案" : "AI の下書き",
      ),
      el(
        "span",
        { class: "muted" },
        "確かめてから入れてください。入れるまで保存されません。",
      ),
    ),
    el(
      "div",
      { class: "suggest" },
      ...FIELDS.map(([k, label]) =>
        el(
          "div",
          { class: "suggest-col" },
          el("h4", {}, label),
          el("pre", {}, r[k] || "（なし）"),
        ),
      ),
    ),
    el(
      "div",
      { class: "actions" },
      el(
        "button",
        {
          type: "button",
          class: "primary",
          onclick: () => {
            if (watchingOnly(d)) return;
            for (const [k] of FIELDS) d.fields[k] = r[k] || "";
            afterInsert(d);
            dropProposal(phase);
          },
        },
        "この内容で置き換える",
      ),
      el(
        "button",
        {
          type: "button",
          onclick: () => {
            if (watchingOnly(d)) return;
            for (const [k] of FIELDS)
              if (r[k]) d.fields[k] = joinDraft(d.fields[k], r[k]);
            afterInsert(d);
            dropProposal(phase);
          },
        },
        "下に足す",
      ),
      el(
        "button",
        { type: "button", class: "quiet", onclick: () => dropProposal(phase) },
        "捨てる",
      ),
    ),
  );
}

function memoStage(phase) {
  const memos = state.day.memos?.[phase] || [];
  const list = el(
    "ol",
    { class: "memos", "data-sig": memos.map((m) => `${m.id}:${m.rev}`).join() },
    ...memos.map((m) => memoItem(phase, m)),
  );
  if (!memos.length)
    list.append(
      el("li", { class: "muted empty-memo" }, "まだメモはありません。"),
    );
  const input = el("textarea", {
    id: "memo-input",
    rows: 4,
    placeholder:
      phase === "teacher"
        ? "講評の要点（Ctrl/⌘+Enter で追加）"
        : "連絡・共有事項（Ctrl/⌘+Enter で追加）",
    oninput: (e) =>
      state.memoDraft.set(state.date + "|" + phase, e.target.value),
    onkeydown: (e) => {
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        addMemo(phase);
      }
    },
  });
  input.value = memoDraftOf(phase);
  return el(
    "div",
    { class: "stage-inner memo-stage" },
    stageHead(MEMO_TITLES[phase], [tidyState(phase)]),
    phase === "general" ? focusBox() : null,
    phase === "general" ? teacherBox() : null,
    phase === "teacher" ? laterBox() : null,
    list,
    el(
      "form",
      {
        class: "memo-form",
        onsubmit: (e) => {
          e.preventDefault();
          addMemo(phase);
        },
      },
      el("label", { for: "memo-input", class: "sr" }, "メモ"),
      input,
      el("button", { type: "submit", class: "primary" }, "追加"),
    ),
    transcriptBox(phase),
    // 講評の番にも今日の全員を出す: 先生が一人ひとりの記入を見ながら講評でき、最後に話した人の行（いま終わった・
    // AI の整え）もそのまま見えて、管理簿へのコピーを講評の間に済ませられる。全体の連絡の番はまだ誰も話していないので出さない。
    phase === "teacher" ? todayTable() : null,
    phase === "teacher" ? discordBox() : null,
  );
}

// ---------- Discord 用のまとめ（#338） ----------
// デイリーの終わり（講評の番）に、その日のまとめを Discord に貼れる文で 1 回でコピーする。チームは文字起こしと
// AI の要約を手で Discord に貼っていたため。発表中の人の操作は増やさない（押すのは講評の後の進行役か記録係）。
// 中身は保存済みの記入（書いている途中なら手元の下書き）と、全体の連絡・講評のメモ、あとで話す。AI は呼ばない。
// AI が整えている人がいる間は押せない（Granola の Send to Slack と同じく、整え終わる前の内容を貼らせない）。
// 2000 字を超えたら、押すたびに続きを 1 通ずつコピーする。自動投稿（Webhook）はしない。
const discordCopied = { key: "", next: 0 };
function discordParts() {
  const absent = absentSet();
  const members = state.roster.map((login) => {
    const e = entryOf(login) || {};
    const d = state.drafts.get(state.date + "|" + login);
    return {
      name: memberName(login),
      absent: absent.has(login),
      ...{ yesterday: e.yesterday, today: e.today, blockers: e.blockers },
      ...(d ? d.fields : {}),
    };
  });
  const memos = (phase) => (state.day?.memos?.[phase] || []).map((m) => m.text);
  return discordDigest({
    date: state.date,
    weekday: weekday(state.date),
    general: memos("general"),
    members,
    later: laterList().map((l) => ({
      name: memberName(l.login),
      text: l.text,
    })),
    teacher: memos("teacher"),
  });
}
function discordBox() {
  if (!state.day) return null;
  const busy = phaseKeys().filter(
    (key) => state.tidy.get(state.date + "|" + key)?.running,
  );
  const parts = discordParts();
  const key = state.date + "|" + parts.join("\u0000");
  // 中身が変わったら 1 通目からやり直す。
  if (discordCopied.key !== key) {
    discordCopied.key = key;
    discordCopied.next = 0;
  }
  const n = discordCopied.next,
    total = parts.length,
    done = n >= total;
  const label = done
    ? "✓ コピー済み · もう一度"
    : total > 1
      ? n
        ? `続きをコピー（${n + 1}/${total}）`
        : `Discord 用にコピー（1/${total}）`
      : "Discord 用にコピー";
  const status = el(
    "p",
    { class: "discord-status", role: "status" },
    busy.length
      ? `AI が整えています（${busy.map(phaseTitle).join("・")}）。整え終わったらコピーできます。`
      : done
        ? total > 1
          ? `${total} 通に分けてコピーしました。順に貼ってください。`
          : "コピーしました。Discord に貼ってください。"
        : total > 1
          ? `2000 字を超えるので ${total} 通に分けます。押すたびに 1 通ずつコピーします。`
          : "全体の連絡・各人の昨日 / 今日・あとで話す・講評を、Discord に貼れる形でコピーします。",
  );
  return el(
    "section",
    { class: "discord-copy", "aria-labelledby": "discord-copy-title" },
    el("h3", { id: "discord-copy-title" }, "終わったら Discord へ"),
    el(
      "button",
      {
        type: "button",
        class: done ? "" : "primary",
        disabled: busy.length > 0,
        onclick: async () => {
          const i = done ? 0 : n;
          try {
            await navigator.clipboard.writeText(parts[i]);
          } catch {
            return toast(
              "コピーできませんでした。ブラウザのクリップボードの許可を確かめてください。",
            );
          }
          discordCopied.next = i + 1;
          render();
        },
      },
      label,
    ),
    status,
  );
}
// 「あとで話す」（#287）: 今日の記入のうち「あとで共有・相談したい」と言ったことを、講評の前にまとめて出す。
// 保存先は持たず、保存済み（書いている途中なら手元の下書き）の「今日やること」「困っていること」から毎回作る。
function laterList() {
  if (!state.day) return [];
  const entries = {};
  for (const login of state.roster) {
    const e = entryOf(login);
    const d = state.drafts.get(state.date + "|" + login);
    entries[login] = { ...(e || {}), ...(d ? d.fields : {}) };
  }
  return laterItems(callMembers(), entries);
}
// 名簿の人と、呼ばれうる名前（呼び名・別名・既定の別名・login の読み）。発表の順。
function callMembers() {
  return state.roster.map((login) => ({
    login,
    names: callNames({
      name: memberName(login),
      aliases: [
        state.settings.members?.[login]?.aliases,
        state.defaultAliases?.[login],
      ]
        .filter(Boolean)
        .join("、"),
      login,
    }),
  }));
}

// 前回の講評（#316）: 前の記録の日の講評のメモを、次のデイリーの全体の連絡の番（全部）と、名前が出てくる人の番
// （その人の分だけ）に出す。講評で言われたことに次の日どう応えたかを、進行の中でつなぐため。人の入力は増やさず、
// AI も呼ばない。サーバーが持ち越しと同じ日の読みから返す lastTeacher を映すだけ。
function teacherMemos() {
  const last = state.lastTeacher;
  if (!last?.memos?.length || last.date >= state.date) return [];
  const members = callMembers();
  return last.memos.map((m) => ({ ...m, who: mentioned(m.text, members) }));
}
function teacherBox() {
  const memos = teacherMemos();
  if (!memos.length) return null;
  return el(
    "section",
    { class: "teacher-last", "aria-labelledby": "teacher-last-title" },
    el(
      "h2",
      { id: "teacher-last-title" },
      `前回の講評（${shortDate(state.lastTeacher.date)}）`,
    ),
    el(
      "ul",
      { class: "teacher-last-items" },
      ...memos.map((m) =>
        el(
          "li",
          { class: "teacher-last-item" },
          el("p", { class: "teacher-last-text" }, m.text),
          m.who.length
            ? el(
                "span",
                { class: "teacher-last-who" },
                ...m.who.map((login) =>
                  el(
                    "button",
                    {
                      type: "button",
                      class: "link",
                      onclick: () => selectPhase(login),
                    },
                    memberName(login),
                  ),
                ),
              )
            : null,
        ),
      ),
    ),
  );
}
function teacherNote(login) {
  const memos = teacherMemos().filter((m) => m.who.includes(login));
  if (!memos.length) return null;
  return el(
    "section",
    {
      class: "teacher-last teacher-note",
      "aria-labelledby": "teacher-note-title",
    },
    el(
      "h2",
      { id: "teacher-note-title" },
      `前回の講評で（${shortDate(state.lastTeacher.date)}）`,
    ),
    el(
      "ul",
      { class: "teacher-last-items" },
      ...memos.map((m) =>
        el(
          "li",
          { class: "teacher-last-item" },
          el("p", { class: "teacher-last-text" }, m.text),
        ),
      ),
    ),
  );
}
// 「話した」（#340）: あとで話すの項目に 1 回押して付ける。付いていない項目は次の登校日の講評の番に
// 「前回からの持ち越し」として残る（Range の Snooze と違い、話し終えるまで残す）。印は項目を言った日に置き、
// 保存は op "later"（付け外しは集合の操作で、同じ要求をくり返しても結果は同じ）。押すのは講評の番の進行役で、
// 発表中の人の操作は増やさない。見ている画面では押せない（ほかの記入と同じ）。
const laterDoneOn = (day) =>
  new Set((day?.laterDone || []).map((l) => l.login + "\n" + l.text));
const laterBusy = new Set();
// このタブで「話した」を押した持ち越しの項目（開いている日ごと）。読み直すと持ち越しから消えるが、
// 押し間違いを戻せるよう、この画面では「✓ 話した」の行として残す。
const laterClosed = new Map();
const laterKey = (it) => it.login + "\n" + it.text;
async function markLater(at, it, done) {
  const key = at + "|" + laterKey(it);
  if (laterBusy.has(key) || otherHost()) return;
  laterBusy.add(key);
  render();
  const date = state.date;
  const r = await api("api/daily", {
    method: "POST",
    body: {
      requestId: requestId(),
      op: "later",
      date,
      from: at,
      login: it.login,
      text: it.text,
      done,
    },
  });
  laterBusy.delete(key);
  if (r.ok) {
    if (state.date === date) {
      if (at === date && state.day) {
        // 応答の一覧で置き換えず、この 1 件だけを反映する（続けて押した応答が逆順に届いても戻らない）。
        const rest = (state.day.laterDone || []).filter(
          (l) => laterKey(l) !== laterKey(it),
        );
        state.day.laterDone = done
          ? [...rest, { login: it.login, text: it.text }]
          : rest;
      } else {
        const closed = laterClosed.get(date) || new Map();
        if (done)
          closed.set(laterKey(it), {
            from: it.from,
            last: at,
            login: it.login,
            text: it.text,
          });
        else closed.delete(laterKey(it));
        laterClosed.set(date, closed);
        if (
          !done &&
          !state.laterCarry.some((c) => laterKey(c) === laterKey(it))
        )
          state.laterCarry = [
            ...state.laterCarry,
            { from: it.from, last: at, login: it.login, text: it.text },
          ];
      }
    }
    render();
  } else {
    render();
    // 結果が分からないときは自動で送り直さず、読み直して確かめてもらう。
    problem(message(r.data.error || "service_unavailable"), !!r.data.ambiguous);
  }
}
// 左のバーの講評の行の「あとで n」: 今日のまだ話していない項目と持ち越しの数。
function laterOpenCount() {
  const done = laterDoneOn(state.day);
  return (
    laterList().filter((it) => !done.has(laterKey(it))).length +
    laterCarried().filter((c) => !c.done).length
  );
}
// 保存済みの記入から拾った今日の項目（「話した」を押せるのはこれだけ。下書きの文は保存されてから）。
function laterSaved() {
  if (!state.day) return new Set();
  const entries = {};
  for (const login of state.roster) entries[login] = entryOf(login) || {};
  return new Set(laterItems(callMembers(), entries).map(laterKey));
}
// 前回からの持ち越し: 前の記録の日に拾われ、まだ「話した」の付いていない項目。今日も同じことを言っていれば
// 今日の行だけを出す。何日目かは、最初に言った日から開いている日までの記録の日の数。
// 印は、まだ閉じていない一番新しく言った日（last）に置く（その日以前の同じ項目がまとめて閉じる）。
function laterCarried() {
  const today = new Set(laterList().map(laterKey));
  const members = callMembers();
  const closed = laterClosed.get(state.date) || new Map();
  const open = (state.laterCarry || []).filter((c) => !closed.has(laterKey(c)));
  return [
    ...open.map((c) => ({ ...c, done: false })),
    ...[...closed.values()].map((c) => ({ ...c, done: true })),
  ]
    .filter((c) => c.from < state.date && state.roster.includes(c.login))
    .filter((c) => !today.has(laterKey(c)))
    .sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0))
    .map((c) => ({
      ...c,
      last: c.last || c.from,
      with: mentioned(c.text, members).filter((l) => l !== c.login),
      days: (state.dates || []).filter((d) => d > c.from && d <= state.date)
        .length,
    }));
}
function laterRow(it, from, done, extra, unsaved = false) {
  const busy = laterBusy.has(from + "|" + laterKey(it));
  const viewer = otherHost();
  return el(
    "li",
    { class: "later-item" + (done ? " done" : "") },
    el(
      "button",
      {
        type: "button",
        class: "link later-who",
        onclick: () => selectPhase(it.login),
      },
      memberName(it.login),
    ),
    el("p", { class: "later-text" }, it.text),
    el(
      "button",
      {
        type: "button",
        class: "small later-done",
        "aria-pressed": String(done),
        "aria-label": `${memberName(it.login)}の「${it.text}」を${done ? "まだ話していないに戻す" : "話した"}`,
        disabled: busy || viewer || unsaved,
        title: viewer
          ? "進行役の画面で押してください"
          : unsaved
            ? "記入が保存されてから押せます"
            : null,
        onclick: () => markLater(from, it, !done),
      },
      busy ? "保存中…" : done ? "✓ 話した" : "話した",
    ),
    extra || it.with.length
      ? el(
          "span",
          { class: "later-with" },
          [
            extra,
            it.with.length
              ? "関係する人: " + it.with.map(memberName).join("・")
              : "",
          ]
            .filter(Boolean)
            .join(" · "),
        )
      : null,
  );
}
function laterBox() {
  const items = laterList();
  const done = laterDoneOn(state.day);
  const carried = laterCarried();
  const saved = laterSaved();
  const open = items.filter((it) => !done.has(laterKey(it)));
  const carryOpen = carried.filter((c) => !c.done).length;
  const said = items.length - open.length + carried.length - carryOpen;
  return el(
    "section",
    { class: "later-box", "aria-labelledby": "later-title" },
    el(
      "h2",
      { id: "later-title" },
      "あとで話す",
      el(
        "span",
        { class: "later-count" },
        items.length || carried.length
          ? `まだ ${open.length + carryOpen} 件` +
              (said ? ` · 話した ${said} 件` : "")
          : "",
      ),
    ),
    items.length
      ? el(
          "ul",
          { class: "later-items" },
          ...items.map((it) =>
            laterRow(
              it,
              state.date,
              done.has(laterKey(it)),
              "",
              !saved.has(laterKey(it)),
            ),
          ),
        )
      : el(
          "p",
          { class: "muted later-empty" },
          "今日の発表に「あとで共有・相談したい」ことはありませんでした。",
        ),
    carried.length
      ? el(
          "div",
          { class: "later-carry" },
          el(
            "h3",
            { class: "later-carry-title" },
            "前回からの持ち越し",
            el("span", { class: "later-count" }, `${carryOpen} 件`),
          ),
          el(
            "ul",
            { class: "later-items" },
            ...carried.map((c) =>
              laterRow(
                c,
                c.last,
                c.done,
                `${shortDate(c.from)} から · ${c.days + 1} 日目`,
              ),
            ),
          ),
        )
      : null,
    el(
      "p",
      { class: "later-note" },
      "発表の「今日やること」「困っていること」から拾っています。直すときはその人の欄を直してください。話し終えたら「話した」を押すと、次の登校日に持ち越しません。",
    ),
  );
}

// 今日気にかけること（#308）: 全体の連絡の番に、全員分の「期限が来た約束」（#285）と、前の記録の日から
// LONG_CARRY 回以上続けて言っている「今日やること」（#288 の持ち越し）をまとめて出す。進行役が最初に
// 「今日はここを聞こう」と分かるようにするため。保存先・経路・AI の呼び出しは持たず、/api/daily の
// promises と carry から毎回作る。今日欠席の人は出さず、「昨日やったこと」に出てきた項目はその場で消える。
const LONG_CARRY = 3;
function focusList() {
  if (!state.day) return [];
  const absent = absentSet();
  const out = [];
  for (const login of state.roster) {
    if (absent.has(login)) continue;
    const promises = duePromisesOf(login);
    for (const p of promises)
      out.push({ login, kind: "promise", text: p.text, p });
    const carry = state.carry?.[login];
    if (!carry?.items?.length) continue;
    const d = state.drafts.get(state.date + "|" + login);
    const done = planLines(d ? d.fields.yesterday : entryOf(login)?.yesterday);
    for (const it of carry.items) {
      if (it.count < LONG_CARRY) continue;
      if (touchesAny(it.text, done)) continue;
      // 同じ項目を期限の約束として出していれば、そちらだけにする。
      if (promises.some((p) => sameItem(p.text, it.text))) continue;
      out.push({ login, kind: "carry", text: it.text, it, date: carry.date });
    }
  }
  // 期限を過ぎた約束 → 今日までの約束 → 長く続いている項目（回数の多い順）。同じ並びなら進行の順。
  const rank = (x) => (x.kind === "promise" ? 1000 + x.p.late : x.it.count);
  return out
    .map((x, i) => ({ x, i }))
    .sort((a, b) => rank(b.x) - rank(a.x) || a.i - b.i)
    .map(({ x }) => x);
}
function focusBox() {
  const items = focusList();
  return el(
    "section",
    { class: "focus-box", "aria-labelledby": "focus-title" },
    el(
      "h2",
      { id: "focus-title" },
      "今日気にかけること",
      el(
        "span",
        { class: "focus-count" },
        items.length ? `${items.length} 件` : "",
      ),
    ),
    items.length
      ? el(
          "ul",
          { class: "focus-items" },
          ...items.map((it) =>
            el(
              "li",
              {
                class:
                  "focus-item " +
                  it.kind +
                  (it.kind === "promise" && it.p.late > 0 ? " late" : ""),
              },
              el(
                "button",
                {
                  type: "button",
                  class: "link focus-who",
                  onclick: () => selectPhase(it.login),
                },
                memberName(it.login),
              ),
              el(
                "span",
                { class: "focus-tag" },
                it.kind === "promise"
                  ? it.p.late > 0
                    ? `期限 ${it.p.late} 日過ぎ`
                    : "期限 今日まで"
                  : `${it.it.count} 回続けて言っている`,
              ),
              el("p", { class: "focus-text" }, it.text),
              el(
                "span",
                { class: "focus-said" },
                it.kind === "promise"
                  ? `${shortDate(it.p.said)} に「${it.p.phrase}」（${shortDate(it.p.due)}）`
                  : `${shortDate(it.it.since)} から ${shortDate(it.date)} まで`,
              ),
            ),
          ),
        )
      : el(
          "p",
          { class: "muted focus-empty" },
          `期限が来た約束や、${LONG_CARRY} 回以上続けて言っている「今日やること」はありません。`,
        ),
    el(
      "p",
      { class: "focus-note" },
      "前の記録の「今日やること」から拾っています。その人の番で「昨日やったこと」に出てくると消えます。",
    ),
  );
}

const memoDraftOf = (phase) =>
  state.memoDraft.get(state.date + "|" + phase) || "";
function setMemoDraft(phase, text) {
  state.memoDraft.set(state.date + "|" + phase, text);
  const input = $("#memo-input");
  if (input) input.value = text;
}

function memoItem(phase, m) {
  const time = new Date(m.at).toLocaleTimeString("ja-JP", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Asia/Tokyo",
  });
  const li = el(
    "li",
    { class: m.ai ? "memo ai" : "memo", "data-memo": m.id },
    el(
      "span",
      { class: "memo-time" },
      time,
      // AI が発言から取り出した項目。直すと人のメモになり、以後 AI は置き換えない。
      m.ai
        ? el(
            "span",
            {
              class: "memo-by",
              title:
                "AI が発言から取り出した項目です。直すと手書きのメモになり、AI は置き換えません",
            },
            "AI",
          )
        : null,
    ),
    el("p", { class: "memo-text" }, m.text),
    el(
      "span",
      { class: "memo-actions" },
      el(
        "button",
        {
          type: "button",
          class: "small quiet",
          onclick: () => editMemo(phase, m, li),
        },
        "直す",
      ),
      el(
        "button",
        {
          type: "button",
          class: "small quiet",
          onclick: () => removeMemo(phase, m),
        },
        "消す",
      ),
    ),
  );
  return li;
}

// ---------- 保存 ----------
function scheduleSave(d, delay = 1200) {
  if (d.problem) return; // 競合・結果不明の間は自動で送らない（人が選ぶ）。
  clearTimeout(d.timer);
  d.timer = setTimeout(() => save(d), delay);
}
async function save(d, { overwriteRev } = {}) {
  if (d.saving || d.problem || (!d.dirty && overwriteRev === undefined)) return;
  d.saving = true;
  d.dirty = false;
  const sent = { ...d.fields };
  render();
  const r = await api("api/daily", {
    method: "POST",
    body: {
      requestId: requestId(),
      op: "entry",
      date: d.date,
      login: d.login,
      rev: overwriteRev ?? d.rev,
      fields: sent,
    },
  });
  d.saving = false;
  if (r.ok) {
    d.rev = r.data.entry.rev;
    if (state.day?.date === d.date) state.day.entries[d.login] = r.data.entry;
    // 送った後に書き足していたら、続けて送る。
    if (FIELDS.some(([k]) => d.fields[k] !== sent[k])) {
      d.dirty = true;
      scheduleSave(d);
    }
  } else {
    d.dirty = true;
    d.problem = {
      code: r.data.error || "service_unavailable",
      entry: r.data.entry || null,
      ambiguous: !!r.data.ambiguous || r.status === 0 || r.status >= 500,
    };
  }
  render();
}
function takeServer(d, entry) {
  d.fields = {
    yesterday: entry?.yesterday || "",
    today: entry?.today || "",
    blockers: entry?.blockers || "",
  };
  d.rev = entry?.rev || 0;
  d.dirty = false;
  d.problem = null;
  if (entry && state.day?.date === d.date) state.day.entries[d.login] = entry;
  rerenderStage();
}
function overwrite(d, entry) {
  if (watchingOnly(d)) return;
  d.problem = null;
  d.rev = entry?.rev ?? 0;
  d.dirty = true;
  save(d);
}
async function verify(d) {
  const r = await api("api/daily?date=" + d.date);
  if (!r.ok) {
    toast(message(r.data.error || "service_unavailable"));
    return;
  }
  if (state.date === d.date) {
    state.day = r.data.day;
  }
  const entry = r.data.day.entries[d.login] || null;
  const same =
    entry &&
    FIELDS.every(([k]) => (entry[k] || "") === (d.fields[k] || "").trim());
  if (same) {
    d.rev = entry.rev;
    d.dirty = false;
    d.problem = null;
    toast("保存できていました。");
  } else {
    d.problem = { code: "daily_conflict", entry, ambiguous: false };
  }
  render();
}
function rerenderStage() {
  $("#stage").dataset.key = "";
  render();
}
function insertText(d, key, text) {
  if (watchingOnly(d)) return;
  d.fields[key] = joinDraft(d.fields[key], text);
  afterInsert(d);
}
const joinDraft = (a, b) => (a?.trim() ? a.replace(/\s+$/, "") + "\n" + b : b);
function afterInsert(d) {
  if (watchingOnly(d)) return;
  d.dirty = true;
  scheduleSave(d);
  rerenderStage();
}

async function setAbsent(login, absent) {
  const d = draftOf(login);
  if (watchingOnly(d)) return rerenderStage();
  if (d.saving || d.problem) {
    toast("保存の確認が終わってから切り替えてください。");
    rerenderStage();
    return;
  }
  d.saving = true;
  render();
  const date = state.date;
  const r = await api("api/daily", {
    method: "POST",
    body: {
      requestId: requestId(),
      op: "entry",
      date,
      login,
      rev: d.rev,
      fields: { absent },
    },
  });
  d.saving = false;
  if (r.ok) {
    d.rev = r.data.entry.rev;
    // 返事を待つ間に日付を変えていたら、今の日の画面へは入れない（下書きは日付ごと）。
    if (state.day?.date === date) state.day.entries[login] = r.data.entry;
    // 送信中に書き足した分は、ここで改めて予約する。
    if (d.dirty) scheduleSave(d);
  } else {
    d.problem = {
      code: r.data.error || "service_unavailable",
      entry: r.data.entry || null,
      ambiguous: !!r.data.ambiguous || r.status === 0 || r.status >= 500,
    };
  }
  rerenderStage();
}

async function addMemo(phase) {
  const text = memoDraftOf(phase).trim();
  if (!text) return;
  const date = state.date;
  const r = await api("api/daily", {
    method: "POST",
    body: {
      requestId: requestId(),
      op: "memo-add",
      date,
      phase,
      text,
    },
  });
  if (r.ok) {
    state.memoDraft.delete(date + "|" + phase);
    if (state.day?.date !== date) return;
    state.day.memos[phase].push(r.data.memo);
    rerenderStage();
    $("#memo-input")?.focus();
  } else
    problem(
      message(r.data.error || "service_unavailable") +
        (r.data.ambiguous || r.status === 0
          ? " 一覧を読み直してから、もう一度追加するか決めてください。"
          : ""),
      r.data.ambiguous || r.status === 0,
    );
}
function editMemo(phase, m, li) {
  const area = el("textarea", { rows: 3, "aria-label": "メモを直す" });
  area.value = m.text;
  const done = async () => {
    const text = area.value.trim();
    if (!text || text === m.text) return rerenderStage();
    const date = state.date;
    const r = await api("api/daily", {
      method: "POST",
      body: {
        requestId: requestId(),
        op: "memo-edit",
        date,
        phase,
        id: m.id,
        rev: m.rev,
        text,
      },
    });
    if (r.ok) {
      if (state.day?.date !== date) return;
      const list = state.day.memos[phase];
      list[list.findIndex((x) => x.id === m.id)] = r.data.memo;
      rerenderStage();
    } else problem(message(r.data.error || "service_unavailable"), true);
  };
  li.replaceChildren(
    area,
    el(
      "span",
      { class: "memo-actions" },
      el(
        "button",
        { type: "button", class: "small primary", onclick: done },
        "保存",
      ),
      el(
        "button",
        { type: "button", class: "small", onclick: rerenderStage },
        "やめる",
      ),
    ),
  );
  // 直している間に AI の取り出しを待たせたら、離れてから取り出す。
  area.addEventListener("blur", () => resumeMemoTidy(phase));
  area.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      done();
    } else if (e.key === "Escape") {
      e.preventDefault();
      rerenderStage();
    }
  });
  area.focus();
}
async function removeMemo(phase, m) {
  if (!confirm("このメモを消しますか？")) return;
  const date = state.date;
  const r = await api("api/daily", {
    method: "POST",
    body: {
      requestId: requestId(),
      op: "memo-remove",
      date,
      phase,
      id: m.id,
      rev: m.rev,
    },
  });
  if (r.ok) {
    if (state.day?.date !== date) return;
    state.day.memos[phase] = state.day.memos[phase].filter(
      (x) => x.id !== m.id,
    );
    // DO と同じく、消した AI の項目を覚える（次の取り出しで作り直させない。読み直すまで待たない）。
    if (m.ai) {
      const dropped = (state.day.dropped ??= {});
      dropped[phase] = [
        m.text,
        ...(dropped[phase] || []).filter((x) => x !== m.text),
      ];
    }
    rerenderStage();
  } else problem(message(r.data.error || "service_unavailable"), true);
}

// ---------- 案（GitHub・AI） ----------
function prefetchActivity() {
  if (!state.features.github || !state.day) return;
  if (!(state.phase in MEMO_TITLES)) fetchActivity(state.phase);
  // 次の人の分も先に読んでおく（発表の前に案が出ているように）。
  const next = stepPhase(phaseKeys(), state.phase, 1, absentSet());
  if (next && !(next in MEMO_TITLES)) fetchActivity(next);
}
async function fetchActivity(login, force = false) {
  const key = state.date + "|" + login;
  const cur = state.activity.get(key);
  if (!force && cur && cur.status !== "error") return;
  state.activity.set(key, { status: "loading" });
  if (state.phase === login) refreshStageParts();
  const params = new URLSearchParams({ login, date: state.date });
  if (state.previous?.date) params.set("since", state.previous.date);
  const date = state.date;
  const r = await api("api/daily/activity?" + params);
  state.activity.set(
    date + "|" + login,
    r.ok
      ? { status: "ready", data: r.data }
      : { status: "error", error: r.data.error || "github_unavailable" },
  );
  if (state.date === date && state.phase === login) refreshStageParts();
  else renderRail();
}

function activityText(login) {
  const act = state.activity.get(state.date + "|" + login)?.data;
  if (!act) return "";
  return [
    ...act.activity.items.map(
      (i) =>
        `${i.kind === "pr" ? "PR " : ""}#${i.number} ${i.title}（${i.label}）`,
    ),
    ...act.activity.commits.map((c) => `commit: ${c.message}`),
    ...act.work.map(
      (t) => `担当の${t.status}のタスク: #${t.number} ${t.title}`,
    ),
    ...act.openPrs.map(
      (p) =>
        `開いたままの自分の PR: #${p.number} ${p.title}（${p.createdAt?.slice(0, 10)} から）`,
    ),
  ].join("\n");
}

async function runAi(phase, mode) {
  const key = state.date + "|" + phase;
  const prior = state.proposals.get(key) || {};
  if (prior.busy) return;
  state.proposals.set(key, { ...prior, busy: mode });
  refreshStageParts();
  const t = state.transcripts.get(tk(phase));
  const body = { mode };
  {
    const d = draftOf(phase);
    body.name = memberName(phase);
    body.plan = state.previous?.plans?.[phase] || "";
    body.activity = activityText(phase);
    body.draft = FIELDS.map(([k, l]) =>
      d.fields[k] ? `${l}:\n${d.fields[k]}` : "",
    )
      .filter(Boolean)
      .join("\n");
    if (mode === "sort") body.transcript = t?.lines.join("\n") || "";
  }
  const date = state.date;
  const r = await api("api/daily/ai", { method: "POST", body });
  if (!r.ok) {
    state.proposals.set(key, { ...prior, busy: null });
    toast(message(r.data.error || "ai_failed"));
  } else {
    state.proposals.set(key, { mode, result: r.data.result, busy: null });
    if (mode === "sort") clearTranscript(phase, false);
  }
  if (state.date === date) rerenderStage();
}
function dropProposal(phase) {
  state.proposals.delete(state.date + "|" + phase);
  rerenderStage();
}

// ---------- 発言を整える（ADR 028 改訂 2） ----------
// 生の文字起こしは欄に入れない。発言の区切りごと（少し間があいたとき）に、その人の番の文字起こし全体を
// AI が読み直して 3 欄を作り直し、番が終わったら最後にもう一度整える。人がやるのは「次の人へ移る」と「話す」だけ。
const TIDY_QUIET_MS = 2500; // 最後の確定からこれだけ待って整える
const TIDY_MIN_GAP_MS = 6000; // 同じ人を続けて整える間隔（回数と予算を抑える）
const TIDY_TRANSCRIPT_MAX = 15000;
const TIDY_SLOW_MS = 8000; // これより長く待つと「遅れています」と出す
// 温め: Workers AI は使われていない間の最初の 1 回が数十秒かかることがある（2026-12-03 の本番で 63 秒）。
// 1 人目の発表で待たせないよう、今日の画面を開いたときと音声入力を始めたときに裏で 1 回呼んでおく。
const WARM_AGAIN_MS = 10 * 60_000;
let warmedAt = 0;
function warmAi() {
  if (!state.features.ai || state.date !== state.today) return;
  if (Date.now() - warmedAt < WARM_AGAIN_MS) return;
  warmedAt = Date.now();
  // 結果は使わない。失敗しても画面には出さない（本番の整えで理由を出す）。
  api("api/daily/ai", { method: "POST", body: { mode: "warm" } }).catch(
    () => {},
  );
}
// これ以上送っても同じ結果になるエラー。その日のうちは自動で呼び直さない（人が「整え直す」を押す）。
const TIDY_STOP = new Set([
  "ai_daily_limit",
  "ai_not_configured",
  "ai_budget_unavailable",
  "not_found",
  "memos_full",
]);
function tidyOf(key) {
  let t = state.tidy.get(key);
  if (!t)
    state.tidy.set(
      key,
      (t = { running: false, error: null, doneLines: 0, lastAt: 0, timer: 0 }),
    );
  return t;
}
function scheduleTidy(login, { final = false, force = false } = {}) {
  if (!state.features.ai) return;
  const key = state.date + "|" + login;
  const t = tidyOf(key);
  if (!force && t.error && TIDY_STOP.has(t.error)) return;
  if (force) t.error = null;
  clearTimeout(t.timer);
  const wait = final
    ? 0
    : Math.max(TIDY_QUIET_MS, t.lastAt + TIDY_MIN_GAP_MS - Date.now());
  t.timer = setTimeout(() => runTidy(key, login, force), wait);
}
async function runTidy(key, login, force) {
  if (login in MEMO_TITLES) return runMemoTidy(key, login, force);
  const t = tidyOf(key);
  if (t.running) {
    t.again = true;
    return;
  }
  const date = key.slice(0, key.indexOf("|"));
  // 今日の記録だけを整える（過去の日を音声で書き換えない）。
  if (date !== state.date || date !== state.today) return;
  const lines = state.transcripts.get(key)?.lines || [];
  if (!lines.length || (!force && lines.length === t.doneLines)) return;
  if (entryOf(login)?.absent) return;
  const d = draftOf(login);
  if (d.problem) return;
  // 欄を書いている最中は上書きしない。欄から離れたら整える。
  if (editingFieldOf(login, date)) {
    t.waitBlur = true;
    return;
  }
  const basis = basisOf(d);
  const sent = lines.length;
  Object.assign(t, {
    running: true,
    error: null,
    lastAt: Date.now(),
    startedAt: Date.now(),
  });
  refreshTidy(login);
  // 遅いときは、待っていることが分かるように表示を替える。
  const slow = setTimeout(() => {
    if (state.date === date) refreshTidy(login);
  }, TIDY_SLOW_MS + 50);
  const r = await api("api/daily/ai", {
    method: "POST",
    body: {
      mode: "tidy",
      name: memberName(login),
      terms: teamTerms().join("\n"),
      transcript: lines.join("\n").slice(-TIDY_TRANSCRIPT_MAX),
      plan: state.previous?.plans?.[login] || "",
      activity: activityText(login).slice(0, 2000),
      // 前に AI が作った内容は送らない（毎回発言全体から作り直し、最初の誤りを持ち越さない）。
      // 人が書いた・前から保存されていた内容だけを「残す内容」として送る。
      ...Object.fromEntries(FIELDS.map(([k]) => [k, keptOf(d, k)])),
    },
  });
  t.running = false;
  clearTimeout(slow);
  if (!r.ok) {
    t.error = r.data.error || "ai_failed";
    // 止まった（上限・未設定）なら、まだ欄に入っていない発言を予備の振り分けで入れる（落とさない）。
    if (TIDY_STOP.has(t.error) && state.date === date) {
      const rest = (state.transcripts.get(key)?.lines || []).slice(t.doneLines);
      t.doneLines += rest.length;
      ruleRoute(login, rest);
    }
  } else if (basisOf(d) !== basis || d.problem || entryOf(login)?.absent) {
    // 待つ間に人が欄を直した・保存に問題が出た。上書きせず、直した内容を前提に整え直す。
    t.again = !d.problem;
  } else if (editingFieldOf(login, date)) {
    // 返事を待つ間に欄へ入った。書いている欄を差し替えず、離れてから整え直す。
    t.waitBlur = true;
  } else {
    const next = r.data.result;
    const merged = {};
    for (const [k] of FIELDS) {
      const kept = keptOf(d, k);
      // 人が手で直した欄はそのまま。残す内容を空にする結果は捨てる（消える道を作らない）。
      merged[k] = d.locked?.has(k)
        ? d.fields[k]
        : kept.trim() && !(next[k] || "").trim()
          ? d.fields[k]
          : next[k] || "";
    }
    if (FIELDS.some(([k]) => merged[k] !== d.fields[k])) {
      d.fields = merged;
      d.dirty = true;
      scheduleSave(d);
      if (state.date === date && state.phase === login) showFields(d);
    }
    d.aiMade = Object.fromEntries(
      FIELDS.filter(([k]) => !d.locked?.has(k) && merged[k] === next[k]).map(
        ([k]) => [k, merged[k]],
      ),
    );
    t.doneLines = sent;
  }
  const more = (state.transcripts.get(key)?.lines.length || 0) > sent;
  if (!t.error && (t.again || more)) {
    t.again = false;
    scheduleTidy(login);
  }
  if (state.date === date) {
    refreshTidy(login);
    if (state.phase === login) refreshStageParts();
  }
}
// ---------- 全体の連絡・講評の番も発言から（ADR 028 追記） ----------
// メンバーの番と同じく、区切りごとに番の発言全体から AI が項目を取り出し、番を移ったらもう一度取り出して確定する。
// AI の項目は印（ai）の付いたメモとして保存し、置き換えるのは印の付いた項目だけ（op `memo-ai`）。人が書いた・直したメモは
// 「すでに記録にある」として渡し、人が消した AI の項目は DO が覚えて「出さない」として渡す（消しても作り直されないように）。
const memoKey = (text) => String(text).replace(/\s+/g, "").toLowerCase();
const aiMemosOf = (phase) =>
  (state.day?.memos?.[phase] || []).filter((m) => m.ai);
const memoBase = (phase) =>
  aiMemosOf(phase)
    .map((m) => `${m.id}:${m.rev}`)
    .sort()
    .join();
// 一覧のメモを直している最中（直す欄・入力欄に focus がある）は置き換えない。離れてから取り出す。
const editingMemoOf = (phase, date) =>
  state.date === date &&
  state.phase === phase &&
  !!document.activeElement?.closest?.("#stage .memos");
function resumeMemoTidy(phase) {
  const t = state.tidy.get(tk(phase));
  if (t?.waitBlur) {
    t.waitBlur = false;
    // blur の直後は focus がまだ移りきっていないので、次の tick で確かめる。
    setTimeout(() => scheduleTidy(phase), 0);
  }
}
async function runMemoTidy(key, phase, force) {
  const t = tidyOf(key);
  if (t.running) {
    t.again = true;
    return;
  }
  const date = key.slice(0, key.indexOf("|"));
  if (date !== state.date || date !== state.today || !state.day) return;
  // 結果が分からなかった後の「整え直す」は、読み直して今の記録を土台にする（同じ置き換えを重ねない）。
  if (force && t.unresolved) {
    t.unresolved = false;
    await refreshDay();
    if (state.date !== date) return;
  }
  const lines = state.transcripts.get(key)?.lines || [];
  if (!lines.length || (!force && lines.length === t.doneLines)) return;
  if (editingMemoOf(phase, date)) {
    t.waitBlur = true;
    return;
  }
  const memos = state.day.memos?.[phase] || [];
  const humans = memos.filter((m) => !m.ai);
  const dropped = state.day.dropped?.[phase] || [];
  const base = memoBase(phase);
  const sent = lines.length;
  Object.assign(t, {
    running: true,
    error: null,
    lastAt: Date.now(),
    startedAt: Date.now(),
  });
  refreshTidy(phase);
  const slow = setTimeout(() => {
    if (state.date === date) refreshTidy(phase);
  }, TIDY_SLOW_MS + 50);
  const r = await api("api/daily/ai", {
    method: "POST",
    body: {
      mode: "memo",
      phase,
      terms: teamTerms().join("\n"),
      transcript: lines.join("\n").slice(-TIDY_TRANSCRIPT_MAX),
      current: humans
        .map((m) => m.text.replace(/\s+/g, " "))
        .join("\n")
        .slice(0, 8000),
      dropped: dropped.join("\n").slice(0, 4000),
    },
  });
  clearTimeout(slow);
  let saved = null;
  if (!r.ok) {
    t.error = r.data.error || "ai_failed";
  } else if (state.date !== date || !state.day || memoBase(phase) !== base) {
    // 待つ間に AI の項目が直された・消された・ほかの画面で置き換わった。読み直した記録を土台に取り出し直す。
    t.again = state.date === date;
  } else if (editingMemoOf(phase, date)) {
    t.waitBlur = true;
  } else {
    const known = new Set(
      [
        ...(state.day.memos?.[phase] || []).filter((m) => !m.ai),
        ...dropped.map((text) => ({ text })),
      ].map((m) => memoKey(m.text)),
    );
    const texts = (r.data.result?.items || []).filter(
      (x) => typeof x === "string" && x.trim() && !known.has(memoKey(x)),
    );
    const olds = aiMemosOf(phase);
    const same =
      texts.length === olds.length && texts.every((x, i) => x === olds[i].text);
    // 今ある AI の項目を空の結果で消さない（聞こえた言葉を消した直後など。消すのは人が行う）。
    if (!same && !(olds.length && !texts.length)) {
      saved = await api("api/daily", {
        method: "POST",
        body: {
          requestId: requestId(),
          op: "memo-ai",
          date,
          phase,
          base: olds.map((m) => `${m.id}:${m.rev}`),
          texts,
        },
      });
      if (saved.ok) {
        t.conflicts = 0;
        if (state.day?.date === date) state.day.memos[phase] = saved.data.memos;
      } else if (
        saved.status === 409 &&
        saved.data.error === "daily_conflict"
      ) {
        // 確かな競合（人が直した・消した）。読み直してから、その内容を土台に取り出し直す。
        // 続けて競合するなら（読み直せないなど）、止めて人に任せる（AI を呼び続けない）。
        t.conflicts = (t.conflicts || 0) + 1;
        if (t.conflicts > 2) t.error = "daily_conflict";
        else {
          await refreshDay();
          t.again = state.date === date;
        }
      } else {
        // 結果が分からない（通信・5xx）ものは自動で送り直さない。読み直してから人が「整え直す」。
        t.error = saved.data.error || "service_unavailable";
        t.unresolved =
          !!saved.data.ambiguous || saved.status === 0 || saved.status >= 500;
        if (t.unresolved) t.error = "daily_outcome_unresolved";
      }
    }
    if (!t.error && !t.again) t.doneLines = sent;
  }
  t.running = false;
  // 止まった（上限・未設定・メモの上限）ときも、まだ取り出していない発言を生のままメモの入力欄へは入れない。
  // 発言は字幕（文字起こし）に残り、「整え直す」で番の発言全体からもう一度取り出せる。
  const more = (state.transcripts.get(key)?.lines.length || 0) > sent;
  if (!t.error && (t.again || more)) {
    t.again = false;
    scheduleTidy(phase);
  }
  if (state.date === date) {
    refreshTidy(phase);
    if (saved?.ok) {
      if (state.phase === phase) refreshMemoList(phase);
      renderRail();
    }
  }
}
// メモの一覧だけを差し替える（入力欄・字幕はそのまま）。
function refreshMemoList(phase) {
  const list = $("#stage .memos");
  if (!list || list.contains(document.activeElement)) return rerenderStage();
  const memos = state.day.memos?.[phase] || [];
  const sig = memos.map((m) => `${m.id}:${m.rev}`).join();
  if (list.dataset.sig === sig) return;
  list.dataset.sig = sig;
  list.replaceChildren(
    ...(memos.length
      ? memos.map((m) => memoItem(phase, m))
      : [el("li", { class: "muted empty-memo" }, "まだメモはありません。")]),
  );
}

function refreshTable() {
  const tt = $("#stage .today-table");
  if (!tt) return;
  // コピーを押した後もフォーカスを同じ行のボタンに残す（キーボードで続けて押せるように）。
  const focused = tt.contains(document.activeElement)
    ? document.activeElement.dataset?.login
    : "";
  const next = todayTable();
  tt.replaceWith(next);
  if (focused)
    next
      .querySelector(`.copy-row[data-login="${CSS.escape(focused)}"]`)
      ?.focus();
}
const editingFieldOf = (login, date) =>
  state.date === date &&
  state.phase === login &&
  FIELDS.some(([k]) => document.activeElement?.id === "f-" + k);
// AI に「残す内容」として渡す欄。前回 AI が作ったままの欄は渡さない。
const keptOf = (d, k) =>
  d.aiMade && d.aiMade[k] === d.fields[k] ? "" : d.fields[k];
const tidyStopped = (login) =>
  TIDY_STOP.has(state.tidy.get(state.date + "|" + login)?.error);
// 欄の値を書き換える。書いている最中の欄（focus があり、変換中）は触らない。
function showFields(d) {
  for (const [k] of FIELDS) {
    const area = $("#f-" + k);
    if (!area || area.value === d.fields[k]) continue;
    if (document.activeElement === area && voice.composing) continue;
    area.value = d.fields[k];
  }
}
function refreshTidy(login) {
  // 番を終えた人の整えは、表のその行の「AI が整えています…」と内容を差し替える（#314）。
  if (state.phase !== login) return refreshTable();
  const ts = $("#stage .tidy-state");
  if (ts) ts.replaceWith(tidyState(login));
}
function tidyState(login) {
  const t = state.tidy.get(state.date + "|" + login);
  if (!state.features.ai)
    return el("span", { class: "tidy-state", hidden: true });
  if (t?.running)
    return Date.now() - (t.startedAt || 0) > TIDY_SLOW_MS
      ? el(
          "span",
          { class: "tidy-state slow", "aria-busy": "true" },
          "AI の整えが遅れています。欄は前の内容のまま、聞こえた言葉は残っています",
        )
      : el(
          "span",
          { class: "tidy-state", "aria-busy": "true" },
          "AI が整えています…",
        );
  if (t?.error)
    return el(
      "span",
      { class: "tidy-state error" },
      message(t.error) +
        (login in MEMO_TITLES && TIDY_STOP.has(t.error)
          ? " 聞こえた言葉はメモに入れず、字幕にだけ残しています。"
          : "") +
        " ",
      el(
        "button",
        {
          type: "button",
          class: "small",
          onclick: () => scheduleTidy(login, { final: true, force: true }),
        },
        "整え直す",
      ),
    );
  return el("span", { class: "tidy-state", hidden: true });
}

// ---------- 音声 ----------
const voice = {
  active: false,
  rec: null, // この PC のマイクの音声認識（startRecognizer の戻り）
  stream: null,
  remote: false, // 教室のマイクで聞き取っている
  session: "", // 教室のマイクに聞き取らせている回の印
  remoteTimer: null,
  stopTimer: null,
  phaseLock: false,
  lastField: new Map(), // `${date}|${phase}` → 前置きの無い続きを入れる欄（AI が使えないときの予備）
  // 話し始めた時点の {date, phase, skip}。確定した区切りはここへ入れる。skip は、区切りの途中で番を替えたときに
  // 前の人へ渡した先頭の文字数（句読点・空白を除く。同じ区切りの続きは、その後ろだけを今の人のものにする）。
  anchor: null,
  partial: "", // 今の区切りの確定前の文字（音声認識から届いたまま）
  composing: false, // 日本語入力の変換中
  pending: [], // 変換中に届いた確定（変換が終わってから流し込む）
  switchedAt: 0, // 声で番を移した時刻（弱い合図を続けて見ないため）
};

function clearTranscript(phase, rerender = true) {
  state.transcripts.delete(tk(phase));
  if (rerender) refreshStageParts();
}
function transcriptOf(phase) {
  let t = state.transcripts.get(tk(phase));
  if (!t) state.transcripts.set(tk(phase), (t = { lines: [], partial: "" }));
  return t;
}
/**
 * ヘッダーのマイクの状態。tone で色と形を分け、文字を読まなくても一目で分かるようにする（2026-12-09）:
 * prep 準備中（灰の点線）・on 聞き取り中（赤の点が言葉の届くたびに光る）・retry つなぎ直し中（橙）・
 * lost 切れた・返事が無い（error の面）。教室で画面を映したまま、進行役が目の端で見て分かる強さにする。
 */
function voiceState(text, tone = text ? "on" : "") {
  const s = $("#voice-state");
  s.hidden = !text;
  s.textContent = text || "";
  s.dataset.tone = tone;
  s.title = text || ""; // 狭い幅では … で切れる
}
/** 言葉が届いた（確定前・確定）。聞き取り中の点を一度光らせ、マイクが音を拾えていると分かるようにする。 */
function heardPulse() {
  const s = $("#voice-state");
  if (!s || s.dataset.tone !== "on") return;
  s.classList.remove("heard");
  void s.offsetWidth; // アニメーションを最初からやり直す
  s.classList.add("heard");
}
async function startVoice() {
  if (voice.active) return;
  if (holidayLocked()) {
    toast(
      "休みの日です。書くときは「この日に書く」を押してから始めてください。",
    );
    return;
  }
  if (otherHost()) {
    toast(
      `${hostName()} さんの画面が進行役です。終わってから「音声入力」を押してください。`,
    );
    return;
  }
  if (micChoice() === "classroom") return startClassroomVoice();
  warmAi();
  const button = $("#voice-toggle");
  button.disabled = true;
  voiceState("準備中…", "prep");
  let stream;
  try {
    stream = await openMicrophone();
  } catch {
    button.disabled = false;
    voiceState("");
    toast(
      "マイクを使えませんでした。ブラウザのマイクの許可を確かめてください。",
    );
    return;
  }
  const r = await api("api/daily/voice-token", { method: "POST", body: {} });
  if (!r.ok) {
    stream.getTracks().forEach((t) => t.stop());
    button.disabled = false;
    voiceState("");
    toast(message(r.data.error || "voice_unavailable"));
    return;
  }
  Object.assign(voice, {
    active: true,
    stream,
    remote: false,
    session: "",
    startedAt: Date.now(),
  });
  // この画面が進行役になる（だれかが先に名乗っていたら denied で止まる）。
  claimHost();
  voice.rec = startRecognizer({
    token: r.data,
    keyterms: voiceKeyterms(),
    stream,
    onPartial: heardPartial,
    onCommitted: heardCommitted,
    onAudio: liveBeat,
    onFail: (code) =>
      stopVoice(
        code === "recognizer_closed"
          ? "音声認識が切れました。続けるときは「音声入力」を押してください。"
          : code === "audio_failed"
            ? "音声の準備に失敗しました。"
            : "音声認識が止まりました。もう一度「音声入力」を押してください。",
      ),
    onReady: () => voiceStarted("● 聞き取り中"),
  });
}
// 呼び名を語彙として渡し、「〇〇が話します」を聞き取りやすくする（名前は文字起こしと同じ送り先にだけ渡る）。
// 声の切り替えで照らす呼び名（記録の callNames・表示名・別名・既定の別名）と同じものを渡す。2026-12-11 のデイリーで
// 切り替わったのは 1 人だけだった。照らす側は記録の callNames を見ていたのに、語彙には表示名と画面の別名しか渡しておらず、
// 認識が呼び名を語彙に無い書き方で書くと照らせなかったため。
// チームの用語（#341）も渡す。各人の 1 つ目 → 各人の 2 つ目 → 用語 → 残りの呼び名の順に並べ、上限（自分のマイクは
// 50 語、教室のマイクの中継は 30 語）で後ろから切る。ひらがなとカタカナだけが違う書き方は 1 つにまとめる（照らす側で同じに見る）。
function voiceKeyterms(limit = VOICE_TERMS_MAX) {
  const lists = voiceMembers({ all: true }).map(({ names }) => {
    const seen = new Set();
    return names.filter((n) => {
      const k = n.replace(/[ァ-ヶ]/g, (c) =>
        String.fromCharCode(c.charCodeAt(0) - 0x60),
      );
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  });
  const first = lists.map((l) => l[0]),
    second = lists.map((l) => l[1]),
    rest = lists.flatMap((l) => l.slice(2));
  return [
    ...new Set(
      [...first, ...second, ...teamTerms(), ...rest].filter(Boolean),
    ),
  ].slice(0, limit);
}
// ElevenLabs のリアルタイムの keyterms は 50 語までの版がある（超えると接続が拒まれうる）。
const VOICE_TERMS_MAX = 50;
const teamTerms = () =>
  Array.isArray(state.settings.terms) ? state.settings.terms : [];
function voiceStarted(text, tone = "on") {
  voice.startedAt = Date.now();
  const button = $("#voice-toggle");
  button.disabled = false;
  button.setAttribute("aria-pressed", "true");
  button.textContent = "音声入力を止める";
  voiceState(text, tone);
  clearTimeout(voice.stopTimer);
  voice.stopTimer = setTimeout(
    () => stopVoice("30 分たったので音声入力を止めました。"),
    VOICE_MAX_MS,
  );
  renderMicChoice();
  refreshStageParts();
  // 今日のデイリーで音声入力を始めたら、時間も計り始める（#344、daily-clock.js が受ける）。押すボタンを 1 つ減らし、
  // 時計の押し忘れで「話した」の印（#337）が出ないことを防ぐ。止めるのは今までどおり人で、音声を止めても時計は止めない。
  if (state.date === state.today)
    document.dispatchEvent(new CustomEvent("daily-voice-started"));
}
function heardPartial(text) {
  voice.partial = text || "";
  if (voice.partial.trim()) heardPulse();
  if (!voice.anchor && voice.partial.trim())
    voice.anchor = { date: state.date, phase: state.phase, skip: 0 };
  partialSwitch();
  showPartial(state.phase, afterSpoken(voice.partial, voice.anchor?.skip ?? 0));
}
/**
 * 確定前の文字で話し手を切り替える（2026-12-11）。確定は無音の区切り（VAD）を待つので、名前を言ってから 1〜2 秒、
 * 教室の雑音で無音が来なければもっと遅れる。確定前の文字に合図が見えた時点で移り、合図より前の言葉は前の人の発言として
 * 確定させ、合図の後ろの言葉は移った先の人の字幕に出す（手で「次へ」を押したときの切り分け cutSegment と同じ扱い）。
 * 同じ区切りの確定で同じ合図をもう一度見ないよう、合図の終わりまでを skip に足し、移った先を anchor に覚える。
 */
function partialSwitch() {
  const a = voice.anchor;
  if (!a || a.date !== state.date) return;
  const heard = afterSpoken(voice.partial, a.skip);
  const hit = voiceSwitchTo(heard, { final: false, anchor: a });
  if (!hit) return;
  const { to, cue } = hit;
  if (cue.before) onCommitted(cue.before, a, { cue: false });
  voice.anchor = {
    date: a.date,
    phase: to ?? a.phase,
    skip: a.skip + cue.upto,
    switched: to ?? a.switched,
  };
  if (to) switchTo(to);
}
function heardCommitted(text) {
  if ((text || "").trim()) heardPulse();
  const anchor = voice.anchor ?? {
    date: state.date,
    phase: state.phase,
    skip: 0,
  };
  voice.anchor = null;
  voice.partial = "";
  onCommitted(afterSpoken(text || "", anchor.skip), anchor);
}
/**
 * 区切りの途中で番を替えた（話し続けていて、無音で区切られる前に「次へ」を押した）。
 * それまでに聞こえた分は前の人の言葉として確定させ、同じ区切りの続きは移った先の人の字幕と欄に入れる。
 * 区切りを待つと、教室の雑音で無音が来ない間は次の人の字幕が出ず、その人の最初の言葉が前の人の欄へ入るため。
 */
function cutSegment(phase) {
  const a = voice.anchor;
  if (!voice.active || !a || a.date !== state.date || a.phase === phase) return;
  const heard = afterSpoken(voice.partial, a.skip);
  voice.anchor = {
    date: state.date,
    phase,
    skip: a.skip + spokenLength(heard),
  };
  if (heard.trim()) onCommitted(heard, a);
}

// ---------- 教室のマイク（#266） ----------
// 教室の PC に常駐するプログラム（agents/classroom-mic）が中継につながって待っている。この画面で音声入力を
// 始めると、回の印（session）を中継で伝え、教室のマイクが聞き取って、聞こえた言葉をこの画面へだけ返す。
// 番・欄・整えは今までどおりこの画面が持つ。教室のマイクがいない間は「この PC」のマイクで聞き取る。
const MIC_CHOICE_KEY = "ideaboost-daily-mic";
const MIC_ACK_MS = 15_000;
function storedMicChoice() {
  try {
    const v = localStorage.getItem(MIC_CHOICE_KEY);
    return v === "classroom" || v === "local" ? v : "";
  } catch {
    return "";
  }
}
/** 使うマイク。選んだことがなければ、教室のマイクがつながっているときは教室のマイク。 */
let micPicked = ""; // この画面で選んだマイク（覚えられない環境でも今回は使う）
function micChoice() {
  return (
    micPicked ||
    storedMicChoice() ||
    (live.mic && !micMissing() ? "classroom" : "local")
  );
}
/** 教室の PC はつながっているが、会議用マイク（USB）が外れていて読めない（2026-12-09 に実機で起きた）。 */
const micMissing = () =>
  live.mic?.state === "idle" && live.mic.error === "mic_missing";
const MIC_MISSING_TEXT =
  "教室の PC に会議用マイクがつながっていません。マイクの USB を差し直すか、マイクを「この PC」にしてください。";
function renderMicChoice() {
  const select = $("#mic-source");
  if (!select) return;
  // 音声入力の間は選べないので隠す（使っているマイクと状態は横の文字で出す。ヘッダーを折り返させない）。
  select.hidden = !state.features.voice || voice.active;
  const choice = micChoice();
  const room = select.querySelector('option[value="classroom"]');
  room.textContent = !live.mic
    ? "教室のマイク（つながっていません）"
    : micMissing()
      ? "教室のマイク（マイクが外れています）"
      : live.mic.state === "listening"
        ? "教室のマイク（聞き取り中）"
        : live.mic.state === "reconnecting"
          ? "教室のマイク（つなぎ直し中）"
          : "教室のマイク（待機中）";
  select.value = choice;
  select.disabled = voice.active;
  select.dataset.mic = !live.mic ? "off" : micMissing() ? "missing" : "on";
  select.dataset.choice = choice;
  select.title = !live.mic
    ? "教室の PC のマイクがつながっていません"
    : micMissing()
      ? MIC_MISSING_TEXT
      : "教室の PC のマイクがつながっています";
}
function startClassroomVoice() {
  if (!live.mic) {
    toast(
      "教室のマイクがつながっていません。マイクを「この PC」にするか、教室の PC を確かめてください。",
    );
    return;
  }
  if (micMissing()) {
    toast(MIC_MISSING_TEXT);
    return;
  }
  if (!live.you) {
    toast(
      "ほかの画面との中継につながっていません。少し待ってから押してください。",
    );
    return;
  }
  warmAi();
  const session = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  Object.assign(voice, {
    active: true,
    remote: true,
    session,
    startedAt: Date.now(),
  });
  claimHost();
  // 教室のマイクが聞き取りを始めたら（mic-state の listening）始まった表示にする。
  voiceStarted("教室のマイクに始めるよう伝えています…", "prep");
  voice.remoteTimer = setInterval(() => {
    liveBeat();
    if (
      voice.remote &&
      Date.now() - voice.remoteSince > MIC_ACK_MS &&
      !(
        ["listening", "reconnecting"].includes(live.mic?.state) &&
        live.mic.session === voice.session
      )
    )
      voiceState(
        live.mic
          ? "● 教室のマイクから返事がありません"
          : "● 教室のマイクが切れています",
        "lost",
      );
  }, 5000);
  voice.remoteSince = Date.now();
}
/** 教室のマイクの状態が変わった（中継の mic）。 */
function onMicState(mic) {
  const had = live.mic;
  live.mic = mic || null;
  if (voice.active && voice.remote) {
    if (!mic) {
      voiceState("● 教室のマイクが切れています", "lost");
      if (had)
        toast("教室のマイクとの接続が切れました。戻れば続きから聞き取ります。");
    } else if (mic.session === voice.session) {
      if (mic.state === "listening") voiceState("● 教室のマイクで聞き取り中");
      // 教室のマイクの音声認識・マイクの読み取りが切れ、教室の PC が自分でつなぎ直している（人の操作は要らない）。
      else if (mic.state === "reconnecting")
        voiceState("● 教室のマイクをつなぎ直しています…", "retry");
      else if (mic.state === "error") stopVoice(micErrorMessage(mic.error));
      else if (mic.error === "time_limit")
        stopVoice("30 分たったので音声入力を止めました。");
      else if (mic.error === "host_gone")
        stopVoice(
          "この画面とのつながりが途切れたので、教室のマイクを止めました。続けるときは「音声入力」を押してください。",
        );
    }
  }
  renderMicChoice();
}
function micErrorMessage(code) {
  if (code === "voice_daily_limit") return message(code);
  if (code === "mic_missing") return MIC_MISSING_TEXT;
  if (code === "mic_unavailable")
    return "教室の PC でマイクを読めませんでした。マイクの接続を確かめてください。";
  if (code === "voice_not_configured") return message(code);
  return "教室のマイクの音声認識が止まりました。もう一度「音声入力」を押してください。";
}
function stopVoice(note) {
  if (!voice.active) return;
  const { rec, stream } = voice;
  clearInterval(voice.remoteTimer);
  Object.assign(voice, {
    active: false,
    rec: null,
    stream: null,
    remote: false,
    session: "",
    remoteTimer: null,
    anchor: null,
    partial: "",
  });
  clearTimeout(voice.stopTimer);
  // 進行役を降りると、教室のマイクも止まる（中継が教室のマイクへ伝える）。
  releaseHost();
  rec?.stop();
  stream?.getTracks().forEach((t) => t.stop());
  for (const t of state.transcripts.values()) t.partial = "";
  const button = $("#voice-toggle");
  button.disabled = false;
  button.setAttribute("aria-pressed", "false");
  button.textContent = "音声入力";
  voiceState("");
  if (note) toast(note);
  renderMicChoice();
  refreshStageParts();
}
function refreshTranscript() {
  const t = $("#stage .transcript");
  if (t) t.replaceWith(transcriptBox(state.phase));
  relayCaption();
}
function onCommitted(
  text,
  anchor = { date: state.date, phase: state.phase },
  { cue: useCue = true } = {},
) {
  const clean = text.trim();
  const partialOf = state.transcripts.get(anchor.date + "|" + anchor.phase);
  if (partialOf) partialOf.partial = "";
  if (!clean) return refreshTranscript();
  // 話している間に別の日を開いたら、欄には入れずにその日・その人の「文字起こし」へ残す。
  if (anchor.date !== state.date) {
    const key = anchor.date + "|" + anchor.phase;
    let t = state.transcripts.get(key);
    if (!t) state.transcripts.set(key, (t = { lines: [], partial: "" }));
    t.lines.push(clean);
    return refreshTranscript();
  }
  // 振り分け先は話し始めた時点のフェーズ（確定が届く前に次の人へ移っても、前の人の欄に入れる）。
  const before = phaseKeys().includes(anchor.phase)
    ? anchor.phase
    : state.phase;
  // 番は人が「次へ」・↓ キー・左のバーで動かす。声では文が決まった型（「<呼び名>です」「<呼び名>が話します」
  // 「<呼び名>さんお願いします」「次、<呼び名>。」「以上です」など、voiceCue）で始まったときだけ移す
  // （2026-12-10・12-11 オーナー。話の途中の名前では移らない。ADR 028 の追記）。合図より前の言葉は前の人へ入れる。
  // 確定前の文字で切り替えた区切り（partialSwitch）は、同じ先へもう一度は移らない（「元に戻す」を押した後も）。
  const hit =
    useCue && anchor.date === state.date
      ? voiceSwitchTo(clean, { final: true, anchor })
      : null;
  if (hit) {
    const { to, cue } = hit;
    if (cue.before) routeVoice(before, cue.before);
    if (to) switchTo(to);
    if (cue.rest) routeVoice(to ?? before, cue.rest);
    else refreshTranscript();
    return;
  }
  routeVoice(before, clean);
}
// 弱い合図（呼び名だけの文・「以上です」）は、声で移ってからこの間は見ない（「以上です。以上です」で 2 人進む、
// 名前を言い直して行き来する、を防ぐ）。強い合図（「〇〇です」「〇〇が話します」「〇〇さんお願いします」）は待たない。
const VOICE_SWITCH_QUIET_MS = 3000;
/**
 * 声の切り替えの先。欠席の人には移らない。今の話し手と同じ人・同じ区切りで移った先と同じ人では移らない
 * （to は null。合図の言葉は外し、言葉は区切りの話し手に入れる）。advance（「以上です」）は今の番の次（欠席を飛ばす）。
 * @returns {{to: string | null, cue: ReturnType<typeof voiceCue>} | null}
 */
function voiceSwitchTo(text, { final, anchor }) {
  const cue = voiceCue(text, voiceMembers(), { final });
  if (!cue) return null;
  if (cue.weak && Date.now() - (voice.switchedAt || 0) < VOICE_SWITCH_QUIET_MS)
    return null;
  const to = cue.advance
    ? stepPhase(phaseKeys(), state.phase, 1, absentSet())
    : cue.login;
  if (to === state.phase || to === anchor?.switched) {
    // 進む先が無い「以上です」は、言葉をそのまま今の人に残す（合図として扱わない）。
    if (cue.advance) return null;
    // 今の人が名乗った・同じ区切りで同じ人をもう一度: 移らずに、合図の言葉だけ外す。
    return { to: null, cue };
  }
  return { to, cue };
}
/** 声で番を移す。今と同じなら何もしない。 */
function switchTo(to) {
  const from = state.phase;
  if (to === from) return;
  voice.switchedAt = Date.now();
  selectPhase(to);
  announceSwitch(to, from);
}
/**
 * 名簿の人と、声で呼ばれうる名前（記録の callNames → 表示名・別名・既定の別名・login の読み）。発表の順。
 * all: false（既定）なら欠席の人を除く（声で欠席の人へは移らない）。
 */
function voiceMembers({ all = false } = {}) {
  const absent = all ? new Set() : absentSet();
  return state.roster
    .filter((login) => !absent.has(login))
    .map((login) => ({
      login,
      names: [
        ...new Set([
          ...(Array.isArray(state.people?.[login]?.callNames)
            ? state.people[login].callNames
            : []),
          ...callNames({
            name: memberName(login),
            aliases: [
              state.settings.members?.[login]?.aliases,
              state.defaultAliases?.[login],
            ]
              .filter(Boolean)
              .join("、"),
            login,
          }),
        ]),
      ],
    }));
}
/** 声で切り替えたことを一目で分かるように、見出しと左の行を光らせ、「元に戻す」を 8 秒出す。 */
function announceSwitch(to, from) {
  for (const node of [
    document.querySelector("#stage .stage-head"),
    document.querySelector(`#phases [data-phase="${CSS.escape(to)}"]`),
  ]) {
    if (!node) continue;
    node.classList.remove("voice-switched");
    void node.offsetWidth; // アニメーションを最初からやり直す
    node.classList.add("voice-switched");
  }
  toast(
    `🎤 ${memberName(to)} の番`,
    { label: "元に戻す", run: () => selectPhase(from) },
    8000,
  );
}

// 確定した区切りを、その人の番の文字起こしに積む。欄には AI が番の発言全体から整えた内容だけを入れる。
// AI が使えないときだけ、言いよどみを消して前置きで欄へ振り分ける（予備）。
function routeVoice(phase, text) {
  // 変換中の欄の値を差し替えると変換が切れるので、変換が終わってから流し込む。
  if (voice.composing && (!state.features.ai || tidyStopped(phase))) {
    voice.pending.push({ date: state.date, phase, text });
    return;
  }
  // 全体の連絡・講評: AI が無い構成（手元の確認など）だけ、言葉をメモの入力欄へ流し込む（「追加」は人が押す）。
  if (phase in MEMO_TITLES && !state.features.ai) {
    setMemoDraft(phase, joinDraft(memoDraftOf(phase), text));
    return refreshTranscript();
  }
  transcriptOf(phase).lines.push(text);
  // AI が止まった（上限など）ときは、生の言葉をメモにも入力欄にも入れない。字幕に流して残すだけにし、
  // 理由と「整え直す」を出す（押すと残っている発言全体から取り出す）。言いよどみや進行の会話が
  // メモの入力欄に入り、そのまま「追加」されるのを防ぐ（2026-12-05 のオーナーの指摘）。
  if (phase in MEMO_TITLES && tidyStopped(phase)) return refreshTranscript();
  // AI が止まった（上限・未設定）ときは、その後の発言を予備の振り分けで欄へ入れる（発言を落とさない）。
  if (state.features.ai && !tidyStopped(phase)) {
    scheduleTidy(phase);
    return refreshTranscript();
  }
  ruleRoute(phase, [text]);
  refreshStageParts();
}
// 予備: 言いよどみを消して、前置きで欄へ振り分ける（AI が無い・止まったとき）。
function ruleRoute(phase, texts) {
  const d = draftOf(phase);
  // 今日以外の日・欠席・保存の確認中は、欄へ入れない（字幕に残るだけ）。
  if (state.date !== state.today || entryOf(phase)?.absent || d.problem) return;
  let changed = false;
  for (const text of texts)
    for (const { field, text: t } of routeSegments(
      text,
      voice.lastField.get(tk(phase)) ?? null,
    )) {
      const clean = stripFillers(t);
      if (!field || !clean) continue;
      voice.lastField.set(tk(phase), field);
      d.fields[field] = joinDraft(d.fields[field], clean);
      changed = true;
    }
  if (changed) {
    d.dirty = true;
    scheduleSave(d);
    if (state.phase === phase) showFields(d);
  }
}
function flushPendingVoice() {
  const items = voice.pending.splice(0);
  for (const { date, phase, text } of items) {
    if (date !== state.date) {
      const key = date + "|" + phase;
      let t = state.transcripts.get(key);
      if (!t) state.transcripts.set(key, (t = { lines: [], partial: "" }));
      t.lines.push(text);
    } else routeVoice(phase, text);
  }
}
document.addEventListener(
  "compositionstart",
  () => {
    voice.composing = true;
  },
  true,
);
document.addEventListener(
  "compositionend",
  () => {
    voice.composing = false;
    // 変換の確定の input が先に反映されるよう、次の処理で流し込む。
    setTimeout(flushPendingVoice, 0);
  },
  true,
);
function showPartial(phase, text) {
  // 確定前の文字は、話し始めた人の字幕にだけ出す（移った先の人には出さない）。
  const anchor = voice.anchor;
  const key = anchor ? anchor.date + "|" + anchor.phase : tk(phase);
  let t = state.transcripts.get(key);
  if (!t) state.transcripts.set(key, (t = { lines: [], partial: "" }));
  t.partial = text || "";
  refreshTranscript();
}

// ---------- 同じ日の画面どうしの中継（ADR 028 改訂 3） ----------
// 音声入力を始めた画面が「進行役」になり、選んだ番と聞こえている言葉を同じ日を開いている画面へ流す。
// 他の画面は既定で進行役の番に合わせ、3 つの欄と欠席は読むだけにする（見ている人の操作で発表を崩さない）。
// 番や日付を自分で選ぶと合わせるのをやめ、「進行に合わせる」で戻る。字幕は中継だけで、どこにも保存しない。
const LIVE_BEAT_MS = 10_000;
const LIVE_CAPTION_MS = 200;
const live = {
  ws: null,
  date: "", // つないでいる日
  you: "", // この接続の id
  host: null, // {id, user, phase}
  mic: null, // 教室のマイク {state, session?, error?}（つながっていなければ null）
  follow: true,
  back: null, // 合わせるのをやめて別の日へ移ったときの、進行中の日 {date, user}
  remote: new Map(), // `${date}|${phase}` → {lines, partial}（進行役から届いた字幕。保存しない）
  sent: new Map(), // phase → 最後に送った字幕（同じものを送り直さない）
  retry: 0,
  timer: null,
  captionTimer: null,
  refreshTimer: null,
  beatAt: 0,
  ever: false, // 一度でもつながったか（つながらない構成で「切れています」と出さない）
  misses: 0, // 一度もつながらないまま閉じた回数（中継の無い構成でつなぎ直し続けない）
  // このタブの印。回線の瞬断でつなぎ直したとき、古い接続の席から進行役を名乗り直すのに使う。
  tab: Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join(""),
};
const LIVE_MISSES_MAX = 5;
const LIVE_SLOW_RETRY_MS = 90_000;
const LIVE_BACK_MS = 15 * 60_000;
/** 進行役が別の画面にいる間、見ている画面からその日の 3 欄・欠席を書かせない。 */
function watchingOnly(d) {
  if (!otherHost() || d.date !== state.date) return false;
  toast(`${hostName()} さんの画面が進行中のため、ここでは読むだけです。`);
  return true;
}
const isHost = () => !!live.host && !!live.you && live.host.id === live.you;
const otherHost = () =>
  !!live.host && live.host.id !== live.you && live.date === state.date;
const hostName = (h = live.host) =>
  h?.user?.startsWith("member:") ? memberName(h.user.slice(7)) : "別の人";

function connectLive() {
  if (typeof WebSocket !== "function" || !state.date) return;
  if (live.ws && live.date === state.date) return;
  closeLive();
  const date = state.date;
  const url = new URL("api/daily/live?date=" + date, location.href);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  let ws;
  try {
    ws = new WebSocket(url);
  } catch {
    return;
  }
  Object.assign(live, { ws, date, you: "", host: null });
  live.remote.clear();
  live.sent.clear();
  ws.addEventListener("message", (e) => onLive(ws, e.data));
  ws.addEventListener("close", () => {
    if (live.ws !== ws) return;
    const had = live.host;
    if (!live.you) live.misses++;
    Object.assign(live, { ws: null, you: "", host: null, mic: null });
    live.remote.clear();
    if (voice.remote) voiceState("● 中継が切れています", "lost");
    renderMicChoice();
    if (had) render();
    else renderLive();
    // 切れたらつなぎ直す（失敗が続くほど間を空ける）。
    clearTimeout(live.timer);
    // 一度もつながらない構成（中継の無い手元の確認など）では間を大きく空ける。止めはしない（教室の回線断から戻す）。
    live.timer = setTimeout(
      connectLive,
      live.misses >= LIVE_MISSES_MAX
        ? LIVE_SLOW_RETRY_MS
        : Math.min(30_000, 1000 * 2 ** live.retry++),
    );
  });
}
function closeLive() {
  const ws = live.ws;
  clearTimeout(live.timer);
  Object.assign(live, { ws: null, you: "", host: null });
  try {
    ws?.close();
  } catch {
    /* 閉じ済み */
  }
}
function sendLive(m) {
  if (live.ws?.readyState !== WebSocket.OPEN) return false;
  live.ws.send(JSON.stringify(m));
  return true;
}
function onLive(ws, raw) {
  if (live.ws !== ws) return;
  let m;
  try {
    m = JSON.parse(raw);
  } catch {
    return;
  }
  if (m.t === "hello") {
    live.claimed = false;
    live.you = m.you;
    live.retry = 0;
    live.misses = 0;
    live.ever = true;
    live.mic = m.mic || null;
    setHost(m.host);
    onMicState(m.mic);
  } else if (m.t === "host") setHost(m.host);
  else if (m.t === "mic") onMicState(m.mic);
  else if (m.t === "heard") {
    // 教室のマイクで聞こえた言葉（この画面が聞き取らせている回の分だけ）。
    if (!voice.active || !voice.remote || m.session !== voice.session) return;
    liveBeat();
    if (live.mic?.state !== "listening")
      voiceState("● 教室のマイクで聞き取り中");
    if (m.kind === "partial") heardPartial(String(m.text || ""));
    else if (m.kind === "commit") heardCommitted(String(m.text || ""));
  } else if (m.t === "denied") {
    // 先に止める（止めずに setHost すると、音声入力中として名乗り直しをくり返す）。
    if (voice.active)
      stopVoice(
        `${hostName(m.host)} さんの画面が進行役です。終わってから「音声入力」を押してください。`,
      );
    setHost(m.host);
  } else if (m.t === "phase") {
    if (live.host) live.host.phase = m.phase;
    followPhase();
  } else if (m.t === "caption") {
    live.remote.set(live.date + "|" + m.phase, {
      lines: Array.isArray(m.lines) ? m.lines.map(String) : [],
      partial: String(m.partial || ""),
    });
    if (otherHost() && state.phase === m.phase) refreshTranscript();
  } else if (m.t === "cleared") {
    // 今日の分がクリアされた（または元に戻された）: 手元の下書き・聞こえた言葉を捨てて読み直す
    // （残した発言から AI が整え直して、消した内容を戻さないため）。
    if (m.date) forgetDay(m.date);
    refreshSoon();
  } else if (m.t === "entry") applyLiveEntry(m);
  else if (m.t === "changed") refreshSoon();
}
function setHost(h) {
  const had = live.host;
  live.host = h || null;
  if (!h) live.remote.clear();
  if (voice.active && Date.now() - voice.startedAt > VOICE_MAX_MS) {
    // スリープなどで timer が止まっていた: 30 分を過ぎた回を名乗り直して再開しない。
    stopVoice("30 分たったので音声入力を止めました。");
  } else if (voice.active && live.you && !isHost()) {
    // 音声入力中なのに進行役でない（つなぎ直した・時間切れで外れた）: 名乗り直す。
    // 同じタブの古い席なら DO が通し、別の画面が進行役になっていれば denied で止まる。
    claimHost();
  } else if (otherHost()) {
    live.back = null;
    followPhase();
  } else if (had && !h && had.id !== live.you) {
    live.follow = true;
    toast(
      "進行役の画面がいなくなりました。続けるときは、どの画面からでも「音声入力」を押すと進行役を代われます。",
    );
  }
  render();
}
function claimHost() {
  live.follow = true;
  live.back = null;
  live.beatAt = Date.now();
  live.claimed = true;
  sendLive({
    t: "claim",
    phase: state.phase,
    tab: live.tab,
    // 教室のマイクで聞き取るときは、その回の印と語彙を添える（名乗り直しでも同じ印で続ける）。
    ...(voice.remote
      ? { listen: voice.session, terms: voiceKeyterms(30) }
      : {}),
  });
}
function releaseHost() {
  // 名乗った直後（host の知らせが届く前）に止めても、必ず降りる（教室のマイクを始めさせない）。
  if (isHost() || live.claimed) sendLive({ t: "release" });
  live.claimed = false;
}
/** 進行役の生存通知。音声の処理から呼ぶ（裏のタブで timer が間引かれても途切れない）。 */
function liveBeat() {
  if (voice.active && Date.now() - voice.startedAt > VOICE_MAX_MS)
    return stopVoice("30 分たったので音声入力を止めました。");
  if (!isHost() || Date.now() - live.beatAt < LIVE_BEAT_MS) return;
  live.beatAt = Date.now();
  sendLive({ t: "beat" });
}
function followPhase() {
  const phase = live.host?.phase;
  if (!otherHost() || !live.follow || !phase || state.phase === phase) return;
  if (!phaseKeys().includes(phase)) return;
  state.phase = phase;
  state.dutyEdit = null;
  state.dutyDraft = null;
  render();
  prefetchActivity();
}
/** 自分で番や日付を選んだ（見ている人だけ）: 進行に合わせるのをやめる。 */
function stopFollowing(toDate) {
  if (!otherHost()) return;
  live.follow = false;
  if (toDate && toDate !== live.date)
    live.back = { date: live.date, user: live.host.user, at: Date.now() };
}
function resumeFollowing() {
  live.follow = true;
  const back = live.back;
  live.back = null;
  if (back && back.date !== state.date) load(back.date);
  else {
    followPhase();
    render();
  }
}
function relayCaption() {
  if (!isHost() || live.captionTimer) return;
  live.captionTimer = setTimeout(() => {
    live.captionTimer = null;
    if (!isHost()) return;
    const phases = new Set([state.phase]);
    if (voice.anchor?.date === state.date) phases.add(voice.anchor.phase);
    for (const phase of phases) {
      const t = state.transcripts.get(state.date + "|" + phase);
      const m = {
        t: "caption",
        phase,
        lines: (t?.lines || []).slice(-CAPTION_LINES),
        partial: t?.partial || "",
      };
      const s = JSON.stringify(m);
      if (live.sent.get(phase) === s) continue;
      live.sent.set(phase, s);
      sendLive(m);
    }
  }, LIVE_CAPTION_MS);
}
function applyLiveEntry(m) {
  if (m.date !== state.date || !state.day || !m.entry || !m.login) return;
  const cur = state.day.entries[m.login];
  if (cur && cur.rev >= m.entry.rev) return;
  const absentChanged = !!cur?.absent !== !!m.entry.absent;
  state.day.entries[m.login] = m.entry;
  if (state.phase === m.login) {
    const d = draftOf(m.login); // 自分が書いていない下書きは新しい内容を取り込む
    if (absentChanged) rerenderStage();
    else {
      showFields(d);
      refreshStageParts();
    }
  }
  renderRail();
}
function refreshSoon() {
  clearTimeout(live.refreshTimer);
  live.refreshTimer = setTimeout(refreshDay, 300);
}
/** 読み込み中の表示を出さずに、今の日の記録だけを読み直す（他の画面での保存を映す）。 */
async function refreshDay() {
  const date = state.date;
  const seq = loadSeq;
  if (!date || state.loading) return;
  const r = await api("api/daily?date=" + date);
  if (!r.ok || seq !== loadSeq || state.date !== date) return;
  Object.assign(state, {
    roster: r.data.roster,
    settings: r.data.settings,
    day: r.data.day,
    previous: r.data.previous,
    promises: r.data.promises || {},
    carry: r.data.carry || {},
    dates: r.data.dates,
    duties: r.data.duties || {},
  });
  render();
}
function renderLive() {
  const box = $("#live-state");
  if (!box) return;
  let text = "";
  let note = "";
  let action = null;
  if (!live.ws && live.ever && live.misses >= 2)
    text = "ほかの画面との中継が切れています（つなぎ直しています）";
  else if (isHost()) {
    // 短く出し、何をしているかは title に（マイクの状態の文字を … で切らせないため。2026-12-09）。
    text = "● この画面が進行役";
    note = "この画面が進行役（番と字幕を全員の画面へ流しています）";
  } else if (otherHost()) {
    if (live.follow) text = `${hostName()} さんの画面に合わせています`;
    else {
      text = `${hostName()} さんが進行中`;
      action = ["進行に合わせる", resumeFollowing];
    }
  } else if (
    live.back &&
    live.back.date !== state.date &&
    Date.now() - live.back.at < LIVE_BACK_MS
  ) {
    text = `${hostName(live.back)} さんが ${shortDate(live.back.date)} を進行中`;
    action = ["進行中の日に戻る", resumeFollowing];
  }
  box.hidden = !text;
  // 狭い幅では … で切れるので、全文を title にも持たせる。
  box.title = note || text;
  // replaceChildren は null を "null" と描くので、ボタンが無いときは渡さない。
  box.replaceChildren(
    el("span", {}, text),
    ...(action
      ? [
          el(
            "button",
            { type: "button", class: "small", onclick: action[1] },
            action[0],
          ),
        ]
      : []),
  );
}

// ---------- 並び・呼び名 ----------
let orderDraft = null;
function openOrder() {
  orderDraft = state.roster.map((login) => ({
    login,
    name: state.settings.members?.[login]?.name || "",
    aliases: state.settings.members?.[login]?.aliases || "",
  }));
  $("#order-terms").value = (state.settings.terms || []).join("\n");
  termsError("");
  $("#order-form").hidden = false;
  $("#edit-order").setAttribute("aria-pressed", "true");
  renderOrder();
  $("#order-list input")?.focus();
}
function closeOrder() {
  orderDraft = null;
  $("#order-form").hidden = true;
  $("#edit-order").setAttribute("aria-pressed", "false");
}
function renderOrder() {
  $("#order-list").replaceChildren(
    ...orderDraft.map((m, i) =>
      el(
        "li",
        {},
        el("span", { class: "order-login" }, m.login),
        el("input", {
          "aria-label": `${m.login} の呼び名`,
          placeholder: state.boardPeople.get(m.login)?.name || "呼び名",
          value: m.name,
          maxlength: 40,
          oninput: (e) => (m.name = e.target.value),
        }),
        el("input", {
          "aria-label": `${m.login} の別名`,
          placeholder: "別名（読点区切り）",
          value: m.aliases,
          maxlength: 120,
          oninput: (e) => (m.aliases = e.target.value),
        }),
        el(
          "button",
          {
            type: "button",
            class: "small",
            "aria-label": `${m.login} を上へ`,
            disabled: i === 0,
            onclick: () => moveOrder(i, -1),
          },
          "↑",
        ),
        el(
          "button",
          {
            type: "button",
            class: "small",
            "aria-label": `${m.login} を下へ`,
            disabled: i === orderDraft.length - 1,
            onclick: () => moveOrder(i, 1),
          },
          "↓",
        ),
      ),
    ),
  );
}
function moveOrder(i, delta) {
  const [m] = orderDraft.splice(i, 1);
  orderDraft.splice(i + delta, 0, m);
  renderOrder();
  $(
    `#order-list li:nth-child(${i + delta + 1}) button[aria-label$="${delta < 0 ? "上へ" : "下へ"}"]`,
  )?.focus();
}
// 聞き取りの用語（#341）: 1 行 1 語（読点・カンマでも区切れる）。同じ語は 1 つにし、上限は DO と同じ。
const TERMS_MAX = 24,
  TERM_MAX = 20;
function parseTerms(text) {
  const out = [];
  for (const raw of String(text || "").split(/[\n、,，]/)) {
    const t = raw.trim();
    if (t && !out.includes(t)) out.push(t);
  }
  return out;
}
function termsError(text) {
  const p = $("#order-terms-error");
  p.textContent = text;
  p.hidden = !text;
}
async function saveOrder(e) {
  e.preventDefault();
  const terms = parseTerms($("#order-terms").value);
  const long = terms.find((t) => [...t].length > TERM_MAX);
  if (terms.length > TERMS_MAX || long) {
    termsError(
      long
        ? `「${long}」が ${TERM_MAX} 字を超えています。短い言い方にしてください。`
        : `用語は ${TERMS_MAX} 語までです（今 ${terms.length} 語）。`,
    );
    $("#order-terms").focus();
    return;
  }
  termsError("");
  const members = Object.fromEntries(
    orderDraft.map((m) => [
      m.login,
      { name: m.name.trim(), aliases: m.aliases.trim() },
    ]),
  );
  const r = await api("api/daily", {
    method: "POST",
    body: {
      requestId: requestId(),
      op: "settings",
      rev: state.settings.rev,
      order: orderDraft.map((m) => m.login),
      members,
      terms,
    },
  });
  if (r.ok) {
    state.settings = r.data.settings;
    state.roster = orderDraft.map((m) => m.login);
    closeOrder();
    render();
    toast("並び・呼び名・用語を保存しました。");
  } else if (r.data.error === "daily_conflict") {
    state.settings = r.data.settings;
    toast(
      "別の画面で並びが変わりました。読み直した並びで、もう一度直してください。",
    );
    closeOrder();
    load(state.date);
  } else
    problem(message(r.data.error || "service_unavailable"), !!r.data.ambiguous);
}

// ---------- 管理簿のコピー ----------
// ---------- 今日の分をクリア ----------
let clearing = false;
async function clearToday() {
  const date = state.date;
  if (!state.day || date !== state.today) return;
  if (otherHost())
    return toast(
      `${hostName()} さんの画面が進行中のため、ここではクリアできません。`,
    );
  if (clearing) return;
  if (
    !confirm(
      `本当に削除しますか？\n今日（${shortDate(date)}）の全員の記入・欠席・メモを消します。`,
    )
  )
    return;
  clearing = true;
  $("#clear-today").disabled = true;
  const r = await api("api/daily", {
    method: "POST",
    body: { requestId: requestId(), op: "clear", date },
  });
  clearing = false;
  $("#clear-today").disabled = false;
  if (!r.ok) {
    // 結果が分からないときは送り直さない。読み直して確かめてもらう。
    return problem(
      message(r.data.error || "service_unavailable") +
        (r.data.ambiguous || r.status === 0
          ? " 読み直して、消えたか確かめてください。"
          : ""),
      r.data.ambiguous || r.status === 0,
    );
  }
  forgetDay(date);
  await load(date);
  toast(`今日（${shortDate(date)}）の分をクリアしました。`, {
    label: "元に戻す",
    run: () => undoClear(date),
  });
}
async function undoClear(date) {
  const r = await api("api/daily", {
    method: "POST",
    body: { requestId: requestId(), op: "clear-undo", date },
  });
  if (!r.ok)
    return problem(
      message(r.data.error || "service_unavailable"),
      r.data.ambiguous || r.status === 0,
    );
  forgetDay(date);
  await load(date);
  toast("クリアを元に戻しました。");
}
/** その日の手元の下書き・聞こえた言葉・整えの状態を捨てる（消した内容を後から保存し直さない）。 */
function forgetDay(date) {
  const mine = (key) => key.startsWith(date + "|");
  for (const key of [...state.drafts.keys()].filter(mine)) {
    clearTimeout(state.drafts.get(key).timer);
    state.drafts.delete(key);
  }
  for (const key of [...state.sheetShort.keys()].filter(mine)) {
    clearTimeout(state.sheetShort.get(key).timer);
    state.sheetShort.delete(key);
  }
  for (const key of [...state.tidy.keys()].filter(mine)) {
    clearTimeout(state.tidy.get(key).timer);
    state.tidy.delete(key);
  }
  for (const key of [...state.transcripts.keys()].filter(mine))
    state.transcripts.delete(key);
  for (const key of [...state.proposals.keys()].filter(mine))
    state.proposals.delete(key);
  for (const key of [...voice.lastField.keys()].filter(mine))
    voice.lastField.delete(key);
}

// ---------- 管理簿へ入れる（ADR 031） ----------
// 中継（mini の常駐）があれば、ボタンはその日の全員分を学校の DS 管理簿へ直接入れる頼みを置く。
// 入ったか・失敗したかは頼みの結果を読んで出す。失敗・mini が止まっているときは、今までどおりコピーへ落とせる。
const SHEET_POLL_MS = 2000;
const SHEET_WAIT_MS = 90_000; // これ以上待っても入らなければ、知らせて待つのをやめる（頼みは残り、mini が戻れば入る）
function renderSheetButton() {
  const b = $("#copy-sheet");
  const insert = !!state.features.sheet;
  const busy = insert && state.sheetJob?.date === state.date;
  b.disabled = !state.day || busy;
  const label = insert
    ? busy
      ? "管理簿へ入れています…"
      : "管理簿へ入れる"
    : "管理簿の形でコピー";
  if (b.dataset.mode !== (insert ? (busy ? "busy" : "insert") : "copy")) {
    b.dataset.mode = insert ? (busy ? "busy" : "insert") : "copy";
    b.setAttribute("aria-label", label);
    b.title = insert
      ? "その日の全員の行を、学校の DS 管理簿へ直接入れます（同じ日をもう一度押しても行は増えません）"
      : "管理簿の形（A 列の日付から J 列の困っていることまで）でコピーします";
    b.replaceChildren(
      ...(insert
        ? [label]
        : ["管理簿", el("span", { class: "wide" }, "の形で"), "コピー"]),
    );
  }
}
const copyAction = { label: "コピーする", run: () => copySheet() };
function sheetRowsToSend() {
  const members = sheetMembers().filter((m) => m.full);
  return members.map((m) => {
    const e = shortened(m.login, state.day.entries[m.login]) || {};
    return {
      login: m.login,
      absent: !!e.absent,
      yesterday: e.absent ? "" : e.yesterday || "",
      today: e.absent ? "" : e.today || "",
      blockers: e.absent ? "" : e.blockers || "",
    };
  });
}
function sheetRange(result) {
  const rows =
    result.firstRow === result.lastRow
      ? `${result.firstRow} 行目`
      : `${result.firstRow}〜${result.lastRow} 行目`;
  return `${result.tab || "管理簿"} の ${rows}`;
}
// 頼みを置けなかったときの知らせ。コードだけにせず、次に何をすればよいかを書く（2026-12-09 の invalid_request）。
function sheetError(data) {
  const code = data?.error || "service_unavailable";
  const copy = "今日の分は「コピーする」で管理簿に貼れます。";
  if (code === "sheet_cell_too_long")
    return `${data.login ? memberName(data.login) + " さんの" : ""}記入が長すぎて、管理簿の 1 セルに入れられません。その人の欄を短くしてから、もう一度押してください。${copy}`;
  if (code === "invalid_date")
    return `管理簿へ入れられるのは今日から 7 日前までの日だけです。${copy}`;
  if (["invalid_request", "sheet_rows_invalid", "invalid_query"].includes(code))
    return `作業ボードが管理簿へ入れる頼みを受け付けませんでした（${code}）。画面を読み込み直してもう一度押し、同じなら作業ボードの係に知らせてください。${copy}`;
  if (code === "not_found")
    return `いまは管理簿へ直接入れられない設定です。画面を読み込み直してください。${copy}`;
  return `${message(code)} ${copy}`;
}
async function insertSheet() {
  if (!state.day || state.sheetJob) return;
  const date = state.date;
  const rows = sheetRowsToSend();
  const nicknamed = sheetMembers().filter((m) => !m.full).length;
  if (!rows.length) return toast(message("no_sheet_rows"), copyAction);
  // 入ったら管理簿の書いた行を新しいタブで開く。ポップアップの遮断を避けるため、押した瞬間（await の前）に空のタブを
  // 開いておき、入ったらそこへ移す。入らなければ閉じる（タブを残さない）。
  const tab = window.open("", "_blank");
  state.sheetJob = { id: "", date };
  renderSheetButton();
  const r = await api("api/daily/sheet", {
    method: "POST",
    body: { requestId: requestId(), date, rows },
  });
  if (!r.ok) {
    tab?.close();
    state.sheetJob = null;
    renderSheetButton();
    // 結果が分からないときも自動では送り直さない（同じ日をもう一度押しても行は増えないので、人が押し直せる）。
    return toast(sheetError(r.data), copyAction, 15000);
  }
  state.sheetJob = { id: r.data.job.id, date };
  if (!r.data.relay?.alive)
    toast(
      "管理簿へ書く mini が止まっているようです。頼みは残してあり、mini が戻ったら入ります。今すぐ要るときはコピーで貼ってください。",
      copyAction,
      12000,
    );
  else if (nicknamed)
    toast(
      `${nicknamed} 人は管理簿の氏名が未設定のため入れません。その人の行はコピーで貼ってください。`,
    );
  await waitSheet(r.data.job.id, date, tab);
}
/** 入れた行を開いたタブへ移す。入らなかった・リンクが作れないときは閉じる。 */
function openSheetTab(tab, job) {
  if (!tab) return;
  const url = job?.state === "done" ? sheetLink(job.result) : null;
  if (!url || tab.closed) return tab.close();
  tab.opener = null;
  tab.location.replace(url);
}
async function waitSheet(id, date, tab) {
  const until = Date.now() + SHEET_WAIT_MS;
  let job = null;
  while (Date.now() < until) {
    await new Promise((res) => setTimeout(res, SHEET_POLL_MS));
    const r = await api(`api/daily/sheet?id=${encodeURIComponent(id)}`);
    if (!r.ok) continue;
    job = r.data.job;
    if (job && !["pending", "working"].includes(job.state)) break;
  }
  state.sheetJob = null;
  renderSheetButton();
  openSheetTab(tab, job);
  showSheetResult(job, shortDate(date));
}
function showSheetResult(job, day) {
  const res = job?.result;
  if (!job || job.state === "pending")
    return toast(
      `${day} の分はまだ管理簿に入っていません（mini が受け取っていません）。頼みは残してあり、mini が戻ったら入ります。今すぐ要るときはコピーで貼ってください。`,
      copyAction,
      12000,
    );
  if (job.state === "working" || job.state === "unknown")
    return toast(
      `${day} の分が管理簿に入ったか分かりません。管理簿を見て確かめてください（もう一度押しても行は増えません）。`,
      copyAction,
      12000,
    );
  if (job.state === "done") {
    const n = res?.cells?.length || 0;
    const warn = res?.warnings?.length ? " " + res.warnings.join(" ") : "";
    return toast(
      n
        ? `管理簿に入れました（${sheetRange(res)}、${n} セル${res.appended ? `・${res.appended} 行を追加` : ""}）。${warn}`
        : `管理簿はもう同じ内容でした（${sheetRange(res)}、書き換えなし）。${warn}`,
      undefined,
      12000,
    );
  }
  if (job.state === "failed")
    return toast(
      `管理簿に入れられませんでした: ${res?.message || res?.error || "理由が分かりません"}`,
      copyAction,
      15000,
    );
  // superseded / expired
  return toast(
    `${day} の分は管理簿に入れていません（${job.state === "expired" ? "期限が過ぎました" : "新しい頼みに置き換わりました"}）。`,
    copyAction,
  );
}
function sheetButton() {
  if (state.features.sheet) insertSheet();
  else copySheet();
}

async function copySheet() {
  const members = sheetMembers();
  const entries = Object.fromEntries(
    members.map((m) => [
      m.login,
      shortened(m.login, state.day.entries[m.login]),
    ]),
  );
  const rows = sheetRows(state.date, members, entries);
  if (!(await writeSheet(rows)))
    return toast(
      "コピーできませんでした。ブラウザのクリップボードの許可を確かめてください。",
    );
  const nicknamed = members.filter((m) => !m.full).length;
  toast(
    `${rows.length} 人分をコピーしました。管理簿のその日の 1 行目の A 列（日付）に貼り付けてください。` +
      (nicknamed
        ? ` ${nicknamed} 人は氏名が未設定のため呼び名で入れました。`
        : ""),
  );
}
// 管理簿へ貼る形（TSV と HTML の表）でクリップボードへ置く。置けたら true。
// スプレッドシートは HTML の表を優先して貼る。結合と罫線が残るのは HTML のほう（toSheetHtml）。
async function writeSheet(rows) {
  const tsv = toTsv(rows);
  try {
    if (window.ClipboardItem)
      await navigator.clipboard.write([
        new ClipboardItem({
          "text/plain": new Blob([tsv], { type: "text/plain" }),
          "text/html": new Blob([toSheetHtml(rows)], { type: "text/html" }),
        }),
      ]);
    else await navigator.clipboard.writeText(tsv);
    return true;
  } catch {
    return false;
  }
}

// ---------- 通知 ----------
let toastTimer;
function toast(text, action, ms) {
  const t = $("#toast");
  t.replaceChildren(
    el("span", {}, text),
    action
      ? el(
          "button",
          {
            type: "button",
            onclick: () => {
              t.hidden = true;
              action.run();
            },
          },
          action.label,
        )
      : "", // replaceChildren は null を "null" と描く
  );
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(
    () => (t.hidden = true),
    ms || (action ? 8000 : 5000),
  );
}
function problem(text, reload) {
  const p = $("#problem");
  p.replaceChildren(
    el("span", {}, text),
    reload
      ? el(
          "button",
          {
            type: "button",
            onclick: () => {
              p.hidden = true;
              load(state.date);
            },
          },
          "読み直す",
        )
      : "",
    el(
      "button",
      { type: "button", class: "quiet", onclick: () => (p.hidden = true) },
      "閉じる",
    ),
  );
  p.hidden = false;
}

// ---------- 日付 ----------
function addDays(date, n) {
  return new Date(Date.parse(date + "T00:00:00Z") + n * 86400_000)
    .toISOString()
    .slice(0, 10);
}
function goDate(date) {
  if (!date || date === state.date) return;
  // 進行役が別の日へ移ると、今の日の全員の画面から進行役が外れる（移った先の日で進行役になる）。
  if (
    isHost() &&
    voice.active &&
    !confirm(
      "この画面は進行役です。別の日へ移ると、今の日を見ている画面から進行役が外れます。移りますか？",
    )
  )
    return renderHead();
  stopFollowing(date);
  load(date);
}

// ---------- 起動 ----------
$("#date").addEventListener("change", (e) => goDate(e.target.value));
$("#date-prev").addEventListener("click", () =>
  goDate([...state.dates].reverse().find((d) => d < state.date)),
);
$("#date-next").addEventListener("click", () => {
  const next = state.dates.find((d) => d > state.date);
  goDate(
    next && next <= state.today
      ? next
      : state.date < state.today
        ? state.today
        : "",
  );
});
$("#date-today").addEventListener("click", () => goDate(state.today));
$("#phase-next").addEventListener("click", () =>
  selectPhase(stepPhase(phaseKeys(), state.phase, 1, absentSet())),
);
// 押し間違いで次へ進んだときに戻る。番を移るだけで、記入・話した時間（時計）は消さない。
$("#phase-prev").addEventListener("click", () =>
  selectPhase(stepPhase(phaseKeys(), state.phase, -1, absentSet())),
);
$("#edit-order").addEventListener("click", () =>
  orderDraft ? closeOrder() : openOrder(),
);
$("#order-cancel").addEventListener("click", closeOrder);
$("#order-form").addEventListener("submit", saveOrder);
$("#copy-sheet").addEventListener("click", sheetButton);
$("#clear-today").addEventListener("click", clearToday);
$("#voice-toggle").addEventListener("click", () =>
  voice.active ? stopVoice() : startVoice(),
);
// 大きい「始める」（2026-12-10 オーナー）: 押すと時間（daily-clock.js が同じ押下で受ける）と音声入力がまとめて始まる。
// マイクの許可はブラウザが初回だけ聞く。音声が使えない構成・休みの日・別の画面が進行役のときは、時間だけ始まる。
$("#daily-start").addEventListener("click", () => {
  if (state.features.voice && !voice.active) startVoice();
});
// 止めるも 1 つ（2026-12-11 オーナー）: 左の「止める」（と D）で時間と一緒に音声入力も止める（daily-clock.js が送る）。
document.addEventListener("daily-stop", () => {
  if (voice.active) stopVoice();
});
$("#mic-source").addEventListener("change", (e) => {
  micPicked = e.target.value === "classroom" ? "classroom" : "local";
  try {
    localStorage.setItem(MIC_CHOICE_KEY, e.target.value);
  } catch {
    /* 覚えられなくても今回の選択は使う */
  }
  renderMicChoice();
});

// 回線が戻った・画面に戻ったら、間を空けずにつなぎ直す。
function reconnectLiveNow() {
  if (live.ws || document.hidden) return;
  live.misses = 0;
  live.retry = 0;
  clearTimeout(live.timer);
  connectLive();
}
window.addEventListener("online", reconnectLiveNow);
document.addEventListener("visibilitychange", reconnectLiveNow);

document.addEventListener("keydown", (e) => {
  if (e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey)
    return;
  const t = e.target;
  if (t.closest?.("textarea,input,select,[contenteditable]")) {
    if (e.key === "Escape") t.blur();
    return;
  }
  const keys = phaseKeys();
  // 次へ: ↓ / → / J / PageDown、前へ: ↑ / ← / K / PageUp。→ ← は「次・前」と読みやすく、PageDown / PageUp は
  // プレゼン用のリモコン（クリッカー）が送るキー。入力欄・選択の中では効かない（上の判定）。
  if (
    e.key === "ArrowDown" ||
    e.key === "ArrowRight" ||
    e.key === "PageDown" ||
    e.key === "j" ||
    e.key === "J"
  ) {
    e.preventDefault();
    selectPhase(stepPhase(keys, state.phase, 1, absentSet()), {
      focus: !!t.closest?.("#phases"),
    });
  } else if (
    e.key === "ArrowUp" ||
    e.key === "ArrowLeft" ||
    e.key === "PageUp" ||
    e.key === "k" ||
    e.key === "K"
  ) {
    e.preventDefault();
    selectPhase(stepPhase(keys, state.phase, -1, absentSet()), {
      focus: !!t.closest?.("#phases"),
    });
  } else if (/^[1-9]$/.test(e.key) && Number(e.key) <= keys.length) {
    e.preventDefault();
    selectPhase(keys[Number(e.key) - 1]);
  } else if ((e.key === "v" || e.key === "V") && state.features.voice) {
    e.preventDefault();
    if (voice.active) stopVoice();
    else startVoice();
  }
});
window.addEventListener("beforeunload", (e) => {
  if (
    unsaved() ||
    voice.active ||
    [...state.transcripts.values()].some((t) => t.lines.length)
  ) {
    e.preventDefault();
    e.returnValue = "";
  }
});

// 学校のカレンダーは記録と別に 1 度だけ読む（読めなければ今までどおり暦の日で動く）。
loadSchoolCalendar().then((cal) => {
  if (!cal) return;
  state.calendar = cal;
  render();
});
const initial = new URLSearchParams(location.search).get("date");
load(/^\d{4}-\d{2}-\d{2}$/.test(initial || "") ? initial : "");
loadBoardPeople();
