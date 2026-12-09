"use strict";
const iconMarkup = (name) => window.BoardIcons[name] || "";
const isMacKeyboard = /Mac|iPhone|iPad/.test(navigator.platform);
const saveKeys = `<span class="keycaps" aria-hidden="true"><kbd>${isMacKeyboard ? "⌘" : "Ctrl"}</kbd><kbd>↵</kbd></span>`;
const columns = ["ToDo", "Doing", "Wait", "Done"];
const rawStatuses = [
  "未整理",
  "壁打ち中",
  "着手可能",
  "作業中",
  "レビュー中",
  "完了",
  "見送り",
];
const targetStatus = {
  ToDo: "未整理",
  Doing: "作業中",
  Wait: "レビュー中",
  Done: "完了",
};
const statusColumn = (s) =>
  s === "未整理"
    ? "ToDo"
    : ["壁打ち中", "着手可能", "作業中"].includes(s)
      ? "Doing"
      : s === "レビュー中"
        ? "Wait"
        : s === "完了"
          ? "Done"
          : null;
const people = { a: "デモ A", b: "デモ B", c: "デモ C", none: "未割り当て" };
const initial = { lanes: [], tasks: [] };
const clone = (x) => JSON.parse(JSON.stringify(x));
const $ = (s) => document.querySelector(s);
let toolbarSelects = null;
// 詳細の Sprint 選択（#186）の候補の使い回し。
let milestoneOptions = null,
  milestoneOptionsAt = 0,
  milestoneOptionsError = "",
  milestoneOptionsLoading = null;
const esc = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
let state = clone(initial),
  stale = false,
  loading = false,
  scopeSwitchPending = false,
  selectedMilestone = "",
  editorBaseline = null,
  adapter = null,
  connectionError = "",
  initialLoading = true,
  initialSlow = false,
  initialTimer = null,
  lastReadError = "",
  page = 0,
  editing = null,
  returnFocus = null,
  dragged = null,
  boardRenderQueued = false,
  pending = false,
  storageFailed = false,
  toastTimer,
  editMode = false,
  lastReceivedAt = null,
  lastAutoAttempt = 0,
  autoRefreshRequested = false,
  autoTimer = null,
  bootstrapAttempt = false,
  detailUnavailable = false,
  listContext = null,
  snapshotPending = false,
  highlightUnestimated = false,
  unestimatedScope = null,
  // 全画面で発表している PBI（#101）。null は発表していない。presentAnchor は発表前のページの目印。
  presentLane = null,
  // 開いた「終わった PBI」の行（この端末・この画面の間だけ）。既定はたたむ。
  unfoldedLanes = new Set(),
  presentAnchor = null,
  // デイリー用: 前の学校日の最終観測からの変化。切替を押したときだけ読み、初期は OFF。
  highlightDaily = false,
  dailyScope = null,
  dailyData = null,
  dailyEpoch = 0,
  // デイリーの経過時間（D、#142）。null は計っていない。表示だけで GitHub へは書かない。
  dailyTimer = null,
  dailyTimerModule = null,
  dailyTimerTick = null,
  dailyTimerOverAnnounced = false,
  // 再読み込みで戻した計測の「話している人」を、次の絞り込みの同期で選び直す（#148）。null は戻すものなし。
  dailySpeakerToRestore = null,
  unestimatedObserver = null;
function valid(s) {
  return (
    s &&
    Array.isArray(s.lanes) &&
    Array.isArray(s.tasks) &&
    s.lanes.every(
      (l) =>
        l.id &&
        typeof l.title === "string" &&
        typeof l.body === "string" &&
        (l.status == null || typeof l.status === "string"),
    ) &&
    s.tasks.every(
      (t) =>
        t.id &&
        typeof t.title === "string" &&
        typeof t.body === "string" &&
        (t.status == null || typeof t.status === "string") &&
        (t.lane == null || typeof t.lane === "string"),
    )
  );
}

function announce(text) {
  $("#announcement").textContent = text;
  $("#announcement").classList.add("visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(
    () => $("#announcement").classList.remove("visible"),
    4500,
  );
}
// Display preferences only: never included in Issue save payloads.
const DISPLAY_KEY = "idea-boost-whiteboard-display-v1",
  DISPLAY_V2_KEY = "idea-boost-whiteboard-display-v2",
  ROWS_KEY = "idea-boost-whiteboard-rows-v1",
  RECENT_CLOSED_KEY = "idea-boost-whiteboard-recent-closed-v1",
  DEFAULT_ROWS = 6,
  // 発表中、発表していない行を題だけの帯にするときの高さ（px）。
  PRESENT_STRIP = 40;
const displaySelections = new Map(),
  displayLayouts = new Map();
// Opt-in per browser: closed PBIs leave view 16, but sprint reviews need them.
let includeClosed = readDisplayPreference(RECENT_CLOSED_KEY) === true,
  closedReloading = false;
let pickerDraft = null,
  pickerScope = null,
  pickerLanes = [],
  pickerMode = "manual",
  pickerPoints = null,
  pickerSession = 0,
  // 平均ベロシティ（#209）の計算は estimate-input.js にある。読み終えるまでは平均の行を出さない。
  pickerVelocityMath = null;
function displayScope() {
  const s = state.scope || {};
  return JSON.stringify([
    adapter ? "github" : "sample",
    s.owner || "",
    s.repo || "",
    s.projectNumber || s.projectUrl || "",
    s.viewNumber || "",
    String(
      selectedMilestone || s.selectedMilestone || s.milestone || "default",
    ),
  ]);
}
function readDisplayPreference(key) {
  try {
    return JSON.parse(localStorage.getItem(key));
  } catch {
    storageFailed = true;
    return null;
  }
}
function writeDisplayPreference(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    storageFailed = true;
  }
}
function validTopCount(value) {
  const n = Number(value);
  return (
    ["string", "number"].includes(typeof value) &&
    String(value).trim() !== "" &&
    Number.isSafeInteger(n) &&
    n >= 1
  );
}
// 表示の共有（2026-12-09、ADR 033）。どの PBI を出すかをチームで 1 つ持ち、誰かが選び直すと全員に同じに出る。
// 共有の値は選んだときの Sprint を持ち、今の Sprint と違えば使わず、今の Sprint の PBI 全件を出す
// （新しい Sprint では人が選び直さなくても切り替わる）。共有が読めない・現在 Sprint が分からない・別の
// Sprint で絞っているときは、従来どおりこのブラウザーの選択（下の saveDisplay の localStorage）。
// 表示する PBI を決めたときの現在 Sprint（変わったら描き直す）。
let displaySprintSeen = null;
const sharedDisplay = {
  state: "idle", // idle | ready | unavailable
  value: null, // 画面に出している共有の値（送信中は送った値）
  confirmed: null, // サーバーで確かめた最後の値（expectedRevision に使う）
  flight: null,
  queued: null,
  epoch: 0,
};
function sharedSelection() {
  if (!adapter || sharedDisplay.state !== "ready") return null;
  const sprint = currentSprintNumber();
  if (!sprint) return null;
  if (selectedMilestone && Number(selectedMilestone) !== sprint) return null;
  const v = sharedDisplay.value;
  if (v && v.sprint === sprint)
    return {
      mode: v.mode,
      ids: [...v.ids],
      topN: v.topN,
      sprint,
      shared: true,
    };
  const ids = state.lanes
    .filter((l) => l.milestone?.number === sprint)
    .map((l) => l.id);
  if (!ids.length) return null;
  return { mode: "manual", ids, topN: DEFAULT_ROWS, sprint, shared: true };
}
const validSharedDisplay = (d) =>
  d === null ||
  (!!d &&
    ["manual", "top"].includes(d.mode) &&
    Array.isArray(d.ids) &&
    d.ids.every((id) => typeof id === "string") &&
    validTopCount(d.topN) &&
    Number.isSafeInteger(d.sprint) &&
    typeof d.revision === "string");
async function loadSharedDisplay() {
  const source = adapter;
  if (!source || snapshotPending) return;
  const epoch = ++sharedDisplay.epoch;
  let response = null,
    data = null;
  try {
    response = await fetch("api/board-display", { cache: "no-store" });
    data = await response.json().catch(() => null);
  } catch {
    response = null;
  }
  // 送信中・送信待ちの間は読んだ値で上書きしない（送った結果で決める）。
  if (
    source !== adapter ||
    epoch !== sharedDisplay.epoch ||
    sharedDisplay.flight ||
    sharedDisplay.queued
  )
    return;
  const before = JSON.stringify([sharedDisplay.state, sharedDisplay.value]);
  if (response?.ok && data?.ok === true && validSharedDisplay(data.display)) {
    sharedDisplay.state = "ready";
    sharedDisplay.value = data.display;
    sharedDisplay.confirmed = data.display;
  } else if (sharedDisplay.state !== "ready")
    sharedDisplay.state = "unavailable";
  if (before !== JSON.stringify([sharedDisplay.state, sharedDisplay.value])) {
    resetBoardPage();
    render();
  }
}
async function pushSharedDisplay(value, sprint) {
  const next = {
    mode: value.mode,
    ids: value.mode === "top" ? value.ids.slice(0, 120) : [...value.ids],
    topN: value.topN,
    sprint,
  };
  sharedDisplay.value = { ...next, revision: sharedDisplay.value?.revision };
  if (sharedDisplay.flight) {
    sharedDisplay.queued = next;
    return;
  }
  const source = adapter;
  sharedDisplay.flight = next;
  sharedDisplay.epoch++;
  let response = null,
    data = null;
  try {
    response = await fetch("api/board-display", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ...next,
        expectedRevision: sharedDisplay.confirmed?.revision ?? "0",
        requestId: crypto.randomUUID(),
      }),
    });
    data = await response.json().catch(() => null);
  } catch {
    response = null;
  }
  sharedDisplay.flight = null;
  if (source !== adapter) return;
  const queued = sharedDisplay.queued;
  sharedDisplay.queued = null;
  if (response?.ok && data?.ok === true && validSharedDisplay(data.display)) {
    sharedDisplay.confirmed = data.display;
    if (queued) {
      void pushSharedDisplay(queued, queued.sprint);
      return;
    }
    sharedDisplay.value = data.display;
    return;
  }
  if (
    response?.status === 409 &&
    data?.error === "display_conflict" &&
    validSharedDisplay(data.display)
  ) {
    // ほかの人が先に選び直した。黙って上書きせず、その表示にする（選び直すかは人が決める）。
    sharedDisplay.confirmed = data.display;
    sharedDisplay.value = data.display;
    resetBoardPage();
    render();
    announce(
      "ほかの人が先に表示を変えていました。その表示にしました。必要なら選び直してください。",
    );
    return;
  }
  // 結果が分からない・保存できない。自動で送り直さず、共有の値を読み直す。
  announce(
    "表示をチームで共有できたか確かめられませんでした。最新の共有の表示を読み直します。",
  );
  await loadSharedDisplay();
  render();
}
function saveDisplay(key, preference) {
  const shared = key === displayScope() ? sharedSelection() : null;
  const value = {
    mode: preference.mode,
    ids: [...preference.ids],
    topN: preference.topN,
    // 選んだときの現在 Sprint（2026-12-09、ADR 032）。Sprint が変わったら今の Sprint の全 PBI に戻す。
    sprint: Object.hasOwn(preference, "sprint")
      ? preference.sprint
      : currentSprintNumber(),
  };
  displaySelections.set(key, value);
  // Never rewrite the legacy array: older bundles can still restore manual membership.
  writeDisplayPreference(DISPLAY_V2_KEY + ":" + key, value);
  if (shared) void pushSharedDisplay(value, shared.sprint);
}
function displaySelection() {
  const shared = sharedSelection();
  if (shared) return shared;
  const key = displayScope();
  if (!displaySelections.has(key)) {
    const saved = readDisplayPreference(DISPLAY_V2_KEY + ":" + key);
    if (
      saved &&
      ["manual", "top"].includes(saved.mode) &&
      Array.isArray(saved.ids) &&
      saved.ids.every((id) => typeof id === "string") &&
      validTopCount(saved.topN)
    ) {
      displaySelections.set(key, {
        mode: saved.mode,
        ids: [...new Set(saved.ids)],
        topN: Number(saved.topN),
        sprint: Number.isSafeInteger(saved.sprint) ? saved.sprint : null,
      });
    } else {
      const legacy = readDisplayPreference(DISPLAY_KEY + ":" + key);
      const ids =
        Array.isArray(legacy) && legacy.every((id) => typeof id === "string")
          ? [...new Set(legacy)]
          : state.lanes.slice(0, DEFAULT_ROWS).map((l) => l.id);
      // 初めての表示では Sprint を記さない（現在 Sprint が分かった時点で、その全 PBI に合わせる）。
      saveDisplay(key, {
        mode: "manual",
        ids,
        topN: DEFAULT_ROWS,
        sprint: null,
      });
    }
  }
  return displaySelections.get(key);
}
// 手選びを今の Sprint に合わせる（2026-12-09、ADR 032）。選んだときと現在 Sprint が違えば（記録の無い古い
// 選択を含む）、今の Sprint の PBI 全件に戻す。古い手選び（例：前の Sprint の 6 件）が残ってボードの数字を
// 狭めないように。人に選び直させない。現在 Sprint が分からない・別の Sprint で絞っている・その Sprint の
// PBI が読めていないときは変えない。戻したら true。
function alignSelectionToSprint() {
  const sprint = currentSprintNumber();
  if (!adapter || snapshotPending || !sprint) return false;
  if (selectedMilestone && Number(selectedMilestone) !== sprint) return false;
  const selection = displaySelection();
  if (selection.sprint === sprint) return false;
  const ids = state.lanes
    .filter((l) => l.milestone?.number === sprint)
    .map((l) => l.id);
  if (!ids.length) return false;
  saveDisplay(displayScope(), {
    mode: "manual",
    ids,
    topN: selection.topN,
    sprint,
  });
  resetBoardPage();
  return true;
}
function selectedIds() {
  const selection = displaySelection();
  return selection.mode === "top"
    ? state.lanes.slice(0, selection.topN).map((l) => l.id)
    : selection.ids;
}
function selectedLanes() {
  const ids = new Set(selectedIds());
  // 上のタブのジャンルの絞り込み（2026-12-09）。どの画面でも同じ絞り方を続けるため、板の行もここで絞る。
  const genre = globalThis.BoardViews?.genre?.() || null;
  return state.lanes.filter(
    (l) => ids.has(l.id) && (!genre || (l.genre ?? null) === genre),
  );
}
function displayLayout() {
  const key = displayScope();
  if (!displayLayouts.has(key)) {
    const saved = readDisplayPreference(ROWS_KEY + ":" + key);
    const numeric = (n) => Number.isInteger(n) && n >= 1 && n <= DEFAULT_ROWS;
    const value =
      saved?.value === "all" || numeric(saved?.value)
        ? saved.value
        : DEFAULT_ROWS;
    displayLayouts.set(key, {
      value,
      lastRows: numeric(saved?.lastRows)
        ? saved.lastRows
        : value === "all"
          ? DEFAULT_ROWS
          : value,
      anchorId: null,
      anchorIndex: 0,
    });
  }
  return displayLayouts.get(key);
}
function saveBoardRows(layout) {
  writeDisplayPreference(ROWS_KEY + ":" + displayScope(), {
    value: layout.value,
    lastRows: layout.lastRows,
  });
}
function resetBoardPage() {
  const layout = displayLayout();
  layout.anchorId = null;
  layout.anchorIndex = 0;
  page = 0;
}
function rememberBoardAnchor(preferFocus = false) {
  const root = $("#board");
  if (root.dataset.displayScope !== displayScope()) return;
  const layout = displayLayout(),
    lanes = selectedLanes();
  const focused =
    preferFocus && root.contains(document.activeElement)
      ? document.activeElement
          .closest(".board-row")
          ?.querySelector("[data-pbi-row]")?.dataset.pbiRow
      : null;
  const scroll = $("#board-scroll");
  let scrolled = null;
  if (layout.value === "all" && scroll.scrollTop > 0) {
    const top = scroll.getBoundingClientRect().top + 44;
    scrolled = [...root.querySelectorAll("[data-pbi-row]")].find(
      (row) => row.getBoundingClientRect().bottom > top + 1,
    )?.dataset.pbiRow;
  }
  const id =
    focused ||
    scrolled ||
    layout.anchorId ||
    root.querySelector("[data-pbi-row]")?.dataset.pbiRow;
  const index = lanes.findIndex((l) => l.id === id);
  if (index >= 0) {
    layout.anchorId = id;
    layout.anchorIndex = index;
  }
}
function boardPage(lanes, layout) {
  const found = lanes.findIndex((l) => l.id === layout.anchorId);
  const index = Math.min(
    Math.max(0, found >= 0 ? found : layout.anchorIndex),
    Math.max(0, lanes.length - 1),
  );
  const rows =
    layout.value === "all" ? Math.max(1, lanes.length) : layout.value;
  const currentPage = layout.value === "all" ? 0 : Math.floor(index / rows);
  // Density changes never round the anchor back to a page boundary. In
  // particular, 6 -> 5 -> 6 keeps the same PBI rather than jumping to page 1.
  layout.anchorId = lanes[index]?.id || null;
  layout.anchorIndex = index;
  return { rows, currentPage };
}
function syncRowsControl(layout) {
  const select = $("#fit-mode");
  select.value = String(layout.value);
  const hint =
    layout.value === "all"
      ? "N：6件 / P：上限"
      : layout.value === DEFAULT_ROWS
        ? "N：減らす / P：全体一覧"
        : "N：減らす / P：増やす";
  select.dataset.tooltip = hint;
  const trigger = $("#fit-mode-trigger");
  if (trigger) trigger.dataset.tooltip = hint;
  toolbarSelects?.sync();
}
function setBoardRows(value) {
  const next = value === "all" ? "all" : Number(value);
  if (
    next !== "all" &&
    (!Number.isInteger(next) || next < 1 || next > DEFAULT_ROWS)
  )
    return false;
  rememberBoardAnchor(true);
  const layout = displayLayout();
  if (layout.value === next) return false;
  const root = $("#board"),
    hadBoardFocus = root.contains(document.activeElement);
  layout.value = next;
  if (next !== "all") layout.lastRows = next;
  saveBoardRows(layout);
  render();
  if (hadBoardFocus && !root.contains(document.activeElement))
    root.focus({ preventScroll: true });
  return true;
}
function pickerSelectedIds() {
  if (pickerMode !== "top") return pickerDraft || [];
  const count = validTopCount($("#pbi-top-count").value)
    ? Number($("#pbi-top-count").value)
    : 0;
  return pickerLanes.slice(0, count).map((l) => l.id);
}
function renderPicker() {
  const q = $("#pbi-search").value.trim().toLocaleLowerCase(),
    top = pickerMode === "top",
    validCount = validTopCount($("#pbi-top-count").value),
    selected = pickerSelectedIds(),
    ids = new Set(selected),
    missing = top
      ? []
      : pickerDraft.filter((id) => !pickerLanes.some((l) => l.id === id));
  $("#pbi-mode-manual").checked = !top;
  $("#pbi-mode-top").checked = top;
  $("#pbi-top-controls").hidden = !top;
  $("#pbi-top-count").disabled = !top;
  $("#pbi-top-count").setAttribute("aria-invalid", String(top && !validCount));
  $("#pbi-clear").disabled = top;
  $("#pbi-selection-count").textContent = `${selected.length} PBI`;
  $("#pbi-selection-error").hidden = !top || validCount;
  $("#pbi-selection-error").textContent =
    top && !validCount ? "1以上の整数を入力してください。" : "";
  $("#pbi-apply").disabled = top && !validCount;
  $("#pbi-options").innerHTML =
    pickerLanes
      .filter(
        (l) =>
          !q ||
          `${l.number ? "#" + l.number : l.id} ${l.title}`
            .toLocaleLowerCase()
            .includes(q),
      )
      .map(
        (l) =>
          `<label class="pbi-option"><input type="checkbox" data-select-pbi="${esc(l.id)}" ${ids.has(l.id) ? "checked" : ""} ${top ? "disabled" : ""}><span class="pbi-option-text"><small>${esc(issueLabel(l))}</small> ${esc(l.title)}${l.state === "CLOSED" ? ' <em class="pbi-closed-label">Close済み</em>' : ""}</span>${pickerPointText(l) ? `<span class="pbi-option-points" data-picker-points="${esc(l.id)}">${esc(pickerPointText(l))}</span>` : ""}</label>`,
      )
      .join("") || "<p>一致するPBIはありません。</p>";
  renderClosedToggle();
  renderPickerPlan(selected);
  renderPickerLoad(selected);
  $("#pbi-missing").innerHTML = missing.length
    ? "<p>選択済みですが現在の範囲にないPBIです。自動で別のPBIには置き換えません。</p>" +
      missing
        .map(
          (id) =>
            `<label class="pbi-option"><input type="checkbox" data-select-pbi="${esc(id)}" checked><span>範囲外 / ${esc(id)}</span></label>`,
        )
        .join("")
    : "";
}
// プランニング（#109）: PBI を選びながら、選んだ PBI の SP 合計と前回のベロシティを並べる。
// SP はボード読み取りに同梱された値（管理外の候補を含む view 全体）だけを使い、追加の読み取りはしない。
// 公開確認済みの未設定（null）と、値が無い「確かめられない」を分け、後者があれば合計を断定しない。
function capturePickerPoints() {
  const values = state.storyPoints?.values;
  if (
    !adapter ||
    !values ||
    typeof values !== "object" ||
    Array.isArray(values) ||
    !Object.keys(values).length
  )
    return null;
  const result = new Map();
  for (const lane of state.lanes) {
    if (lane.type !== "PBI" || !Number.isSafeInteger(lane.number)) continue;
    // ボード上で書き換えた直後の値（同じ snapshot の確認済み値）を優先する。
    const local =
      pointsSnapshot === state && Object.hasOwn(pointsValues, lane.number)
        ? pointsValues[lane.number]
        : undefined;
    const value =
      local !== undefined
        ? local
        : Object.hasOwn(values, lane.number)
          ? values[lane.number]
          : undefined;
    if (value === null || (typeof value === "number" && Number.isFinite(value)))
      result.set(lane.id, value);
  }
  return result;
}
function pickerPointText(lane) {
  if (!pickerPoints || !pickerPoints.has(lane.id)) return "";
  const value = pickerPoints.get(lane.id);
  return value === null ? "SP 未設定" : `${hoursText(value)} SP`;
}
function pickerPlan(selected) {
  if (!pickerPoints) return null;
  let total = 0,
    unset = 0,
    unknown = 0,
    counted = 0;
  for (const id of selected) {
    const lane = pickerLanes.find((l) => l.id === id);
    if (!lane) {
      unknown++;
      continue;
    }
    if (lane.type !== "PBI" || canceledLane(lane)) continue;
    if (!pickerPoints.has(id)) {
      unknown++;
      continue;
    }
    const value = pickerPoints.get(id);
    counted++;
    if (value === null) unset++;
    else total += value;
  }
  total = Math.round(total * 1000) / 1000;
  const { state: loaded, sprints = [] } = reviewNotes.velocity;
  // 直近の終わった Sprint（サーバーは新しい順）。SP 未設定の完了 PBI があれば値を断定しない。
  const last = loaded === "ok" ? sprints[0] || null : null;
  const velocity =
    last &&
    typeof last.velocity === "number" &&
    Number.isFinite(last.velocity) &&
    !last.unpointed
      ? last.velocity
      : null;
  // 直近 3 Sprint の平均（#209）。同じ /api/velocity の値から計算するだけで、読み取りは増やさない。
  const average =
    loaded === "ok" && pickerVelocityMath
      ? pickerVelocityMath.averageVelocity(sprints)
      : null;
  return { total, unset, unknown, counted, loaded, last, velocity, average };
}
function renderPickerPlan(selected) {
  const box = $("#pbi-plan"),
    plan = pickerPlan(selected);
  box.hidden = !plan;
  if (!plan) {
    box.replaceChildren();
    return;
  }
  const sum = plan.unknown
    ? `選択中の SP: 確認できない PBI ${plan.unknown}件（合計は出しません）`
    : `選択中 計 ${hoursText(plan.total)} SP${plan.unset ? `（SP 未設定 ${plan.unset}件）` : ""}`;
  let previous;
  if (plan.loaded === "loading") previous = "前回のベロシティ: 読み込み中…";
  else if (plan.loaded !== "ok") previous = "前回のベロシティ: 取得できません";
  else if (!plan.last)
    previous = "前回のベロシティ: 終わった Sprint がありません";
  else if (plan.velocity === null)
    previous = `前回のベロシティ（${plan.last.title}）: ${
      typeof plan.last.velocity === "number" && plan.last.unpointed
        ? `${hoursText(plan.last.velocity)} SP・SP 未設定 ${plan.last.unpointed}件`
        : "取得できません"
    }`;
  else {
    const diff = Math.round((plan.total - plan.velocity) * 1000) / 1000;
    // 未設定や確認できない PBI がある間は差を出さない（部分和との比較になるため）。
    const delta =
      plan.unknown || plan.unset || !plan.counted
        ? ""
        : diff === 0
          ? "（同じ）"
          : `（${diff > 0 ? "+" : "−"}${hoursText(Math.abs(diff))}）`;
    previous = `前回のベロシティ ${hoursText(plan.velocity)} SP（${plan.last.title}）${delta}`;
  }
  // 計画との差は前回と同じ条件（未設定・確認できない PBI が無い）で出す。
  const comparable = !plan.unknown && !plan.unset && !!plan.counted;
  let averageText = "";
  if (plan.average?.state === "unavailable")
    averageText = `直近 ${plan.average.count} Sprint の平均: 取得できない Sprint があります`;
  else if (plan.average?.state === "ok") {
    const { average, count, unpointed } = plan.average;
    const diff = Math.round((plan.total - average) * 1000) / 1000;
    averageText = unpointed
      ? `直近 ${count} Sprint の平均 ${hoursText(average)} SP・SP 未設定 ${unpointed}件`
      : `直近 ${count} Sprint の平均 ${hoursText(average)} SP${
          !comparable
            ? ""
            : diff === 0
              ? "（同じ）"
              : `（${diff > 0 ? "+" : "−"}${hoursText(Math.abs(diff))}）`
        }`;
  }
  const sumEl = document.createElement("span"),
    prevEl = document.createElement("span");
  sumEl.dataset.planTotal = "";
  sumEl.textContent = sum;
  prevEl.dataset.planVelocity = "";
  prevEl.textContent = previous;
  sumEl.classList.toggle("plan-unset", !!(plan.unknown || plan.unset));
  prevEl.classList.toggle(
    "plan-unset",
    plan.loaded === "ok" && !!plan.last && plan.velocity === null,
  );
  const parts = [sumEl, prevEl];
  if (averageText) {
    const averageEl = document.createElement("span");
    averageEl.dataset.planAverage = "";
    averageEl.textContent = averageText;
    averageEl.classList.toggle(
      "plan-unset",
      plan.average.state !== "ok" || !!plan.average.unpointed,
    );
    parts.push(averageEl);
  }
  const cut = renderPickerCut(plan);
  if (cut) parts.push(cut);
  box.replaceChildren(...parts);
}
// 平均に収まる線（#216）: 共有手動順の上から SP を足し、目安に収まる最後の PBI の下に線を引く。
// 目安は直近 3 Sprint の平均（SP 未設定の Sprint を含まないとき）、出せなければ前回のベロシティ。
// どちらも断定できなければ線も文も出さない。候補の一覧は描き直さず、線の印だけを付け替える
// （ベロシティを読み終えたときに一覧を作り直すと、チェック中のフォーカスを奪うため）。
// 「上位 N 件にする」は「上位から自動で選ぶ」の下書きを N 件にするだけで、適用は人が押す。
function renderPickerCut(plan) {
  for (const marked of $("#pbi-options").querySelectorAll(".velocity-cut")) {
    marked.classList.remove("velocity-cut");
    delete marked.dataset.cutLabel;
  }
  if (!pickerVelocityMath?.velocityCut) return null;
  const target =
    plan.average?.state === "ok" && !plan.average.unpointed
      ? {
          value: plan.average.average,
          label: `直近 ${plan.average.count} Sprint の平均`,
        }
      : plan.velocity !== null
        ? { value: plan.velocity, label: "前回のベロシティ" }
        : null;
  if (!target) return null;
  const cut = pickerVelocityMath.velocityCut(
    pickerLanes.map((l) => ({
      id: l.id,
      skip: l.type !== "PBI" || l.state === "CLOSED" || canceledLane(l),
    })),
    pickerPoints,
    target.value,
  );
  if (!cut) return null;
  const goal = `${target.label} ${hoursText(target.value)} SP`,
    laneOf = (id) => pickerLanes.find((l) => l.id === id),
    upTo = `上から ${cut.count} 件で計 ${hoursText(cut.total)} SP`;
  let text;
  if (cut.state === "short")
    text = `候補すべて（計 ${hoursText(cut.total)} SP）でも${goal} に届きません`;
  else if (cut.state === "ok")
    text = cut.count
      ? `上から ${cut.count} 件（計 ${hoursText(cut.total)} SP）が${goal} に収まります`
      : `最初の ${issueLabel(laneOf(cut.over))}（${hoursText(pickerPoints.get(cut.over))} SP）だけで${goal} を超えます`;
  else
    text = `${issueLabel(laneOf(cut.at))} の SP が${cut.state === "unset" ? "未設定の" : "確かめられない"}ため、${goal} に収まる位置を出せません${cut.count ? `（${upTo}）` : ""}`;
  const el = document.createElement("span");
  el.className = "plan-cut";
  el.dataset.planCut = "";
  const words = document.createElement("span");
  words.textContent = text;
  words.classList.toggle("plan-unset", cut.state !== "ok");
  el.append(words);
  if (cut.state === "ok" && cut.count) {
    const last = pickerLanes[cut.count - 1],
      option = last
        ? $("#pbi-options")
            .querySelector(`[data-select-pbi="${CSS.escape(last.id)}"]`)
            ?.closest(".pbi-option")
        : null;
    if (option) {
      option.classList.add("velocity-cut");
      option.dataset.cutLabel = `ここまで 計 ${hoursText(cut.total)} SP`;
    }
    const button = document.createElement("button");
    button.type = "button";
    button.className = "plan-cut-apply";
    button.dataset.planCutApply = String(cut.count);
    button.textContent = `上位 ${cut.count} 件にする`;
    button.disabled =
      pickerMode === "top" && $("#pbi-top-count").value === String(cut.count);
    el.append(button);
  }
  return el;
}
// プランニングの負荷（#158）: 選んでいる PBI の作業を担当者ごとに足した残り見積時間と、
// 6 登校日分の稼働の目安を並べる。載せすぎの人を Sprint を始める前に見つけるため。
// 数え方はボードの担当者の候補（#52）と同じ assigneeHours を、選択中の PBI に向けて使う
// （別の数え方を作ると、Sprint が始まってからボードの数字と食い違う）。
// 1 日の稼働はチームで共有する正本が無いので、このブラウザーだけに置き GitHub へは書かない。
const SPRINT_SCHOOL_DAYS = 6,
  DAILY_HOURS_KEY = "ideaboost-planning-daily-hours";
function validDailyHours(value) {
  const n = Number(value);
  return (
    String(value ?? "").trim() !== "" && Number.isFinite(n) && n > 0 && n <= 24
  );
}
function plannedDailyHours() {
  const value = $("#pbi-daily-hours").value;
  return validDailyHours(value) ? Number(value) : null;
}
function assigneeDisplayNames() {
  const names = new Map();
  for (const a of [
    ...(state.assigneeOptions || []),
    ...[...state.lanes, ...state.tasks].flatMap((i) => i.assignees || []),
  ])
    if (a?.login && !names.has(a.login)) names.set(a.login, a.name || a.login);
  return names;
}
function renderPickerLoad(selected) {
  const box = $("#pbi-load");
  const hours =
    pickerDraft && adapter && state.scope?.estimateHoursField === true
      ? assigneeHours(new Set(selected))
      : new Map();
  box.hidden = !hours.size;
  if (!hours.size) {
    $("#pbi-load-list").replaceChildren();
    $("#pbi-capacity").textContent = "";
    return;
  }
  const daily = plannedDailyHours(),
    capacity =
      daily === null
        ? null
        : Math.round(daily * SPRINT_SCHOOL_DAYS * 1000) / 1000;
  $("#pbi-capacity").textContent =
    capacity === null
      ? "入れると目安を超える人に印を付けます（このブラウザーだけに保存）"
      : `目安 ${hoursText(capacity)}h / 人`;
  const names = assigneeDisplayNames();
  const rows = [...hours.entries()].sort(([a, x], [b, y]) => {
    // 未割り当てと確かめられない人は後ろへ。残りの多い人から並べる。
    const rank = (login, v) => (login === UNASSIGNED ? 2 : v === null ? 1 : 0);
    return (
      rank(a, x) - rank(b, y) ||
      (y?.remaining ?? 0) - (x?.remaining ?? 0) ||
      a.localeCompare(b)
    );
  });
  const items = rows.map(([login, value]) => {
    const li = document.createElement("li"),
      who = document.createElement("span"),
      amount = document.createElement("span");
    li.dataset.planAssignee = login;
    who.className = "load-who";
    who.textContent =
      login === UNASSIGNED ? "未割り当て" : names.get(login) || login;
    amount.className = "load-hours";
    let label;
    if (!value) {
      amount.textContent = "確認できない作業あり";
      li.classList.add("plan-unset");
      label = `${who.textContent}: 見積を確認できない作業があるため合計を出しません`;
    } else {
      const unestimated = value.unestimated
        ? `（未見積 ${value.unestimated}件）`
        : "";
      // 未割り当ては誰の稼働にも載らないので、目安とは比べない。
      const over =
        capacity !== null && login !== UNASSIGNED && value.remaining > capacity
          ? Math.round((value.remaining - capacity) * 1000) / 1000
          : 0;
      amount.textContent = `${hoursText(value.remaining)}h${unestimated}${over ? ` · 目安超え +${hoursText(over)}h` : ""}`;
      li.classList.toggle("load-over", !!over);
      label = `${who.textContent}: 残り見積 ${hoursText(value.remaining)}時間${value.unestimated ? `（未見積 ${value.unestimated}件を含まない）` : ""}${over ? `、目安 ${hoursText(capacity)}時間を ${hoursText(over)}時間超えています` : ""}`;
    }
    li.setAttribute("aria-label", label);
    li.title = label;
    li.append(who, amount);
    return li;
  });
  $("#pbi-load-list").replaceChildren(...items);
}
function renderClosedToggle() {
  const box = $("#pbi-include-closed"),
    applied = state.scope?.recentClosed,
    closedCount = pickerLanes.filter((l) => l.state === "CLOSED").length;
  box.checked = includeClosed;
  box.disabled = closedReloading || !adapter;
  $("#pbi-closed-note").textContent = !adapter
    ? "GitHub接続時に使えます。"
    : closedReloading
      ? "読み込み中…"
      : !includeClosed
        ? "Closeしたスプリントの成果を振り返るときに使います。"
        : applied
          ? `Close済み ${closedCount}件を候補に含めています（${applied.days}日以内にClose）。`
          : "このビュー条件ではClose済みPBIを追加取得できません。";
}
async function toggleIncludeClosed(checked) {
  if (!pickerDraft || closedReloading || checked === includeClosed) return;
  includeClosed = checked;
  writeDisplayPreference(RECENT_CLOSED_KEY, includeClosed);
  closedReloading = true;
  renderPicker();
  try {
    // An in-flight ordinary refresh may have started before the toggle.
    for (let attempt = 0; attempt < 2; attempt++) {
      await refreshBoard(undefined, { allowPicker: true });
      if (!!state.scope?.recentClosed === includeClosed || !includeClosed)
        break;
    }
  } finally {
    closedReloading = false;
    if (pickerDraft) {
      pickerLanes = clone(state.lanes);
      pickerPoints = capturePickerPoints();
      renderPicker();
      $("#pbi-include-closed").focus();
    }
  }
}
function openPicker() {
  if (pending || loading || dragged || ($("#details").open && editMode))
    return false;
  pickerScope = displayScope();
  const selection = displaySelection();
  pickerDraft = [...selection.ids];
  pickerMode = selection.mode;
  pickerLanes = clone(state.lanes);
  pickerPoints = capturePickerPoints();
  $("#pbi-top-count").value = String(selection.topN);
  $("#pbi-search").value = "";
  const daily = readDisplayPreference(DAILY_HOURS_KEY);
  $("#pbi-daily-hours").value = validDailyHours(daily) ? String(daily) : "";
  renderPicker();
  // 前回のベロシティはレビュー用まとめと同じ読み取り（5 分は使い回す）。SP が出せない間は読まない。
  // 読み終えたら合計の行だけを描き直す（候補の一覧は描き直さず、フォーカスを奪わない）。
  if (pickerPoints) {
    const session = ++pickerSession;
    const paint = () => {
      if (pickerDraft && session === pickerSession)
        renderPickerPlan(pickerSelectedIds());
    };
    estimateInputModule ||= import("./estimate-input.js");
    // 片方が失敗しても、もう片方を待ってから描き直す（平均が出せないだけで前回は出す）。
    void Promise.allSettled([
      estimateInputModule.then((m) => {
        pickerVelocityMath = m;
      }),
      loadReviewVelocity(),
    ]).then(paint);
    paint();
  }
  $("#pbi-picker").showModal();
  (pickerMode === "top" ? $("#pbi-top-count") : $("#pbi-search")).focus();
  return true;
}
function clearPicker() {
  pickerDraft = null;
  pickerScope = null;
  pickerLanes = [];
  pickerPoints = null;
  pickerSession++;
  $("#pbi-options").replaceChildren();
  $("#pbi-missing").replaceChildren();
  $("#pbi-load-list").replaceChildren();
  $("#pbi-load").hidden = true;
  $("#pbi-selection-error").textContent = "";
  $("#pbi-selection-error").hidden = true;
  $("#pbi-selection-count").textContent = "0 PBI";
  $("#pbi-search").value = "";
  $("#pbi-picker").close();
}
function closePicker() {
  clearPicker();
  $("#choose-pbis").focus();
  resumeAutoRefresh();
}
function togglePbi(id, checked) {
  if (
    !pickerDraft ||
    pickerMode !== "manual" ||
    (!pickerLanes.some((l) => l.id === id) && !pickerDraft.includes(id))
  )
    return false;
  if (checked && !pickerDraft.includes(id)) pickerDraft.push(id);
  else if (!checked) pickerDraft = pickerDraft.filter((x) => x !== id);
  renderPicker();
  return true;
}
function applyPicker() {
  if (
    !pickerDraft ||
    pickerScope !== displayScope() ||
    (pickerMode === "top" && !validTopCount($("#pbi-top-count").value))
  )
    return false;
  rememberBoardAnchor();
  saveDisplay(pickerScope, {
    mode: pickerMode,
    ids: pickerDraft,
    topN: validTopCount($("#pbi-top-count").value)
      ? Number($("#pbi-top-count").value)
      : displaySelection().topN,
  });
  const shared = sharedSelection();
  closePicker();
  render();
  if (shared) {
    announce(
      "管理するPBIをチームの表示に保存しました。全員のボードに同じに出ます。",
    );
    return true;
  }
  announce(
    storageFailed
      ? "管理するPBIを変更しました。このページ内のみ保持します。"
      : "管理するPBIをこのブラウザーに保存しました。Issueは変更していません。",
  );
  return true;
}
function issue(kind, id) {
  return (
    (kind === "PBI" ? state.lanes : state.tasks).find((t) => t.id === id) ||
    // 親 PBI の無いタスク（#238）も詳細から開いて親を付けられるようにする。
    (kind === "PBI" ? undefined : unparentedTasks().find((t) => t.id === id))
  );
}
// PBI 本文から Demo goal の見出しの節を取り出す（コードフェンスとコメントの中は見ない）。
// 同じ見出しが複数あれば本文の順につなぐ。ボードの goal() とレビュー用まとめ（#185）が同じ読み方をするため。
const GOAL_HEADINGS = [
  "ユーザーに提供する体験",
  "受け入れ条件・デモ確認内容",
  "受け入れ条件",
  "デモゴール",
  "提供したい体験",
  "Demo goal",
  "デモのゴール",
];
function goalSections(body) {
  const clean = String(body ?? "").replace(/<!--[\s\S]*?(?:-->|$)/g, "");
  let fence = null,
    sections = [],
    current = null;
  for (const line of clean.split("\n")) {
    const f = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (f) {
      if (!fence) fence = f[1];
      else if (
        f[1][0] === fence[0] &&
        f[1].length >= fence.length &&
        !f[2].trim()
      )
        fence = null;
      continue;
    }
    if (fence) continue;
    const h = line.match(/^ {0,3}(#{1,6})\s+(.+?)\s*#*$/);
    if (h) {
      if (current && h[1].length <= current.level) current = null;
      const name = h[2].trim();
      if (GOAL_HEADINGS.includes(name)) {
        current = { name, level: h[1].length, lines: [] };
        sections.push(current);
        continue;
      }
    }
    if (current) current.lines.push(line);
  }
  return GOAL_HEADINGS.flatMap((name) => {
    const matches = sections.filter((s) => s.name === name);
    return matches.length
      ? [
          {
            name,
            text: matches
              .map((s) => s.lines.join("\n").trim())
              .filter(Boolean)
              .join("\n\n"),
          },
        ]
      : [];
  });
}
// ボードの Demo goal 欄: 見出しの優先順で最初に見つかった 1 節（空でも見出しがあればそれ）。
function goal(body) {
  return goalSections(body)[0]?.text ?? "";
}
// 受け入れ条件が未記入の PBI（#129）: リファインメントで「スプリントに入れられる状態か」を
// 6 行から見分けるため、goal() が節を取り出せない PBI の Demo goal 欄に「未記入」と出す。
// 空白のままだと読み込み途中と区別できない。サンプル・共有スナップショットの間と、
// 見送り・取消の PBI では断定しない。本文以外は読まず、GitHub への読み書きも増やさない。
const GOAL_MISSING_LABEL =
  "受け入れ条件が未記入です。PBI 本文に「ユーザーに提供する体験」または「受け入れ条件」の見出しで書くと、ここに出ます";
function goalMissing(lane, text) {
  return (
    !text &&
    !!adapter &&
    !snapshotPending &&
    lane?.type === "PBI" &&
    typeof lane.body === "string" &&
    !canceledLane(lane)
  );
}
// 受け入れ条件のチェックの済み数（#191）: デイリーやスプリントレビューで「デモできる状態か」を
// 1 件ずつ開かずに 6 行から見比べるため、Demo goal の節（体験・受け入れ条件 等、レビュー用まとめと
// 同じ見出し）にあるチェックリスト（- [x] / - [ ]）を数える。欄に出す本文は最初の節だけだが、
// チェックは受け入れ条件の節にあることが多いので全ての節を数える。取得済みの本文だけを読む。
// 文の無い項目（`- [ ]` だけ）は数えない。節の末尾では後ろの空白が trim で消えて数え方が揺れるため（#195）。
const GOAL_CHECK_LINE = /^\s*[-*+]\s+\[([ xX])\]\s+\S/;
function goalChecks(body) {
  let done = 0,
    total = 0;
  for (const s of goalSections(body))
    for (const line of s.text.split("\n")) {
      const m = line.match(GOAL_CHECK_LINE);
      if (!m) continue;
      total++;
      if (m[1].trim()) done++;
    }
  return { done, total };
}
function goalChecksMarkup(lane) {
  if (
    !adapter ||
    snapshotPending ||
    lane?.type !== "PBI" ||
    typeof lane.body !== "string" ||
    canceledLane(lane)
  )
    return "";
  const { done, total } = goalChecks(lane.body);
  if (!total) return "";
  const complete = done === total;
  return `<p class="goal-checks" data-goal-checks="${esc(lane.id)}" data-state="${complete ? "complete" : "open"}"><span class="goal-checks-label">受け入れ条件のチェック ${total} 件中 ${done} 件済み</span><span aria-hidden="true">受け入れ条件 ✓ ${done}/${total}</span></p>`;
}
function goalButton(lane) {
  const text = goal(lane.body || "");
  return goalMissing(lane, text)
    ? `<button class="goal-text goal-missing" data-pbi="${esc(lane.id)}" aria-label="${esc(`${GOAL_MISSING_LABEL}（#${lane.number}）`)}">受け入れ条件 未記入</button>`
    : `${goalChecksMarkup(lane)}<button class="goal-text" data-pbi="${esc(lane.id)}">${esc(text)}</button>`;
}
// 全画面の発表中の行（#197）: スプリントレビューのデモで、話している PBI の体験と受け入れ条件を
// 詳細を開かずに映すため、発表中の 1 行だけレビュー用まとめのデモゴール（#185）と同じ選び方で
// 両方の節を小見出し付きで並べ、チェック（- [x] / - [ ]）は ✓ / □ にする。片方だけなら最初の節。
// 取得済みの本文だけを読み、GitHub への読み書きは増やさない。通常の 6 行は goalButton のまま。
const GOAL_EXPERIENCE = GOAL_HEADINGS.filter(
  (h) => !h.startsWith("受け入れ条件"),
);
const GOAL_CRITERIA = GOAL_HEADINGS.filter((h) => h.startsWith("受け入れ条件"));
const GOAL_CHECK_TEXT = /^(\s*)[-*+]\s+\[([ xX])\](?=\s)\s*/;
function presentedGoalSections(body) {
  const sections = goalSections(body),
    first = (names) =>
      names
        .map((name) => sections.find((s) => s.name === name))
        .find((s) => s && s.text);
  const experience = first(GOAL_EXPERIENCE),
    criteria = first(GOAL_CRITERIA);
  if (experience && criteria)
    return [
      { heading: experience.name, text: experience.text },
      { heading: criteria.name, text: criteria.text },
    ];
  const single = sections[0]?.text ?? "";
  return single ? [{ heading: "", text: single }] : [];
}
function presentedGoalLine(line) {
  const m = line.match(GOAL_CHECK_TEXT);
  if (!m) return `<span class="goal-line">${esc(line) || " "}</span>`;
  const done = !!m[2].trim(),
    text = line.slice(m[0].length);
  return `<span class="goal-line goal-check" data-check="${done ? "done" : "open"}">${esc(m[1])}<span class="goal-check-mark" aria-hidden="true">${done ? "✓" : "□"}</span><span class="goal-checks-label">${done ? "済み:" : "未:"}</span> ${esc(text)}</span>`;
}
function presentedGoalButton(lane) {
  const text = goal(lane.body || "");
  if (goalMissing(lane, text)) return goalButton(lane);
  const groups = presentedGoalSections(lane.body || "");
  const content = groups
    .map(
      (g) =>
        `${g.heading ? `<span class="goal-heading">${esc(g.heading)}</span>` : ""}${g.text
          .split("\n")
          .map(presentedGoalLine)
          .join("")}`,
    )
    .join("");
  return `${goalChecksMarkup(lane)}<button class="goal-text goal-presented" data-pbi="${esc(lane.id)}">${content}</button>`;
}
// 担当者の絞り込みの「未割り当て」（#127）。GitHub の login に ":" は使えないので、人と衝突しない。
const UNASSIGNED = ":unassigned";
function unassignedTask(t) {
  return Array.isArray(t.assignees)
    ? t.assignees.length === 0
    : !t.assignee || t.assignee === "none";
}
function person(t) {
  return t.assignees
    ? t.assignees.map((a) => a.name || a.login).join("・") || "未割り当て"
    : people[t.assignee] || t.assignee || "未割り当て";
}
// Use only the avatar URL supplied by GitHub; never infer one from a login.
const failedAvatarUrls = new Set();
function safeAvatarUrl(value) {
  if (typeof value !== "string" || !value) return "";
  try {
    const url = new URL(value);
    return url.protocol === "https:" &&
      url.hostname === "avatars.githubusercontent.com" &&
      !url.username &&
      !url.password &&
      !url.port
      ? url.href
      : "";
  } catch {
    return "";
  }
}
function assigneeAvatars(t, hints = true) {
  const hint = (name) => (hints ? ` title="${esc(name)}"` : "");
  const assigned = Array.isArray(t.assignees)
    ? t.assignees
    : t.assignee && t.assignee !== "none"
      ? [{ name: person(t) }]
      : [];
  if (!assigned.length)
    return `<span class="avatar none" role="img" aria-label="未割り当て"${hint("未割り当て")}><svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><circle cx="8" cy="5" r="2.5"/><path d="M3 14v-1a5 5 0 0 1 10 0v1"/></svg></span>`;
  const shown = assigned
    .slice(0, 2)
    .map((a) => {
      const name = a.name || a.login || "担当者",
        url = safeAvatarUrl(a.avatarUrl),
        initial = Array.from(name.replace(/^デモ /, "").trim())[0] || "?";
      return `<span class="avatar" role="img" aria-label="${esc(name)}"${hint(name)}><span aria-hidden="true">${esc(initial)}</span>${url && !failedAvatarUrls.has(url) ? `<img class="avatar-image" src="${esc(url)}" alt="${esc(name)}"${hint(name)} width="16" height="16" loading="lazy" decoding="async" referrerpolicy="no-referrer" draggable="false">` : ""}</span>`;
    })
    .join("");
  const remaining = assigned.slice(2),
    more = remaining.length
      ? `<span class="avatar-count" role="img" aria-label="ほか ${remaining.length} 人: ${esc(remaining.map((a) => a.name || a.login || "担当者").join("・"))}"${hint(remaining.map((a) => a.name || a.login || "担当者").join("・"))}>+${remaining.length}</span>`
      : "";
  return `<span class="avatar-stack">${shown}${more}</span>`;
}
function handleAvatarError(event) {
  const img = event.target;
  if (!img.matches?.("img.avatar-image")) return;
  failedAvatarUrls.add(img.getAttribute("src"));
  img.remove(); // Reveal initials beneath it; no replacement URL or retry loop.
}
function issueLabel(t) {
  return adapter ? (t.number ? `#${t.number}` : "Issue") : `DEMO-${t.id}`;
}
const issueTypeStyles = [
  { type: "Task", kind: "task", label: "Task" },
  { type: "競合調査", kind: "research", label: "競合調査" },
  { type: null, kind: "unknown", label: "その他・未設定" },
];
function issueTypeStyle(type) {
  return (
    issueTypeStyles.find(
      (style) => style.type !== null && style.type === type,
    ) || issueTypeStyles.at(-1)
  );
}
function renderTypeLegend() {
  const unknown = [
    ...new Set(
      state.tasks
        .filter((task) => issueTypeStyle(task.type).kind === "unknown")
        .map((task) =>
          typeof task.type === "string" && task.type ? task.type : "未設定",
        ),
    ),
  ];
  const root = $("#type-legend"),
    key = JSON.stringify(unknown);
  if (root.dataset.types === key) return;
  root.dataset.types = key;
  root.innerHTML =
    '<span class="type-legend-heading">付箋の色</span>' +
    issueTypeStyles
      .map((style) => {
        const description =
          style.kind === "unknown"
            ? `Task・競合調査以外とIssue type未設定${unknown.length ? `（${unknown.join("・")}）` : ""}`
            : style.label;
        return `<span class="type-legend-item" role="listitem" data-type-kind="${style.kind}" data-tooltip="${esc(description)}" title="${esc(description)}" aria-label="${esc(description)}"><i class="type-legend-swatch type-${style.kind}" aria-hidden="true"></i><span>${esc(style.label)}</span></span>`;
      })
      .join("");
}
function cardEstimate(t) {
  const ready =
    adapter &&
    !snapshotPending &&
    state.scope?.estimateHoursField === true &&
    estimateTarget(t) === true;
  if (ready && t.estimateHours === null)
    return { state: "unset", text: "未設定", label: "見積時間: 未設定" };
  if (
    ready &&
    typeof t.estimateHours === "number" &&
    Number.isFinite(t.estimateHours) &&
    t.estimateHours >= 0 &&
    t.estimateHours <= 1000
  )
    return {
      state: "set",
      text: `${t.estimateHours}h`,
      label: `見積時間: ${t.estimateHours}時間`,
    };
  return { state: "unavailable", text: "—", label: "見積時間を確認できません" };
}
// バーンダウンと同じ対象（末端作業・見送り/取消を除く）と完了の定義で、PBI 行の見積を集計する。
// 対象か不明・値が未取得の作業が 1 件でもあれば、合計を断定せず出さない。
// 終わった PBI（2026-12-07）。PBI 自身が完了で、見送り・not planned・duplicate を除いた子が 1 件以上あり、
// すべて完了なら、行を 1 本のバーにたたむ。残りの見積が 0h の行と同じ集合を、見積なしでも判定できる形で数える。
function laneFinished(laneId) {
  const own = state.tasks.filter(
    (t) =>
      t.lane === laneId &&
      t.status !== "見送り" &&
      !(
        t.state === "CLOSED" &&
        ["NOT_PLANNED", "DUPLICATE"].includes(t.stateReason)
      ),
  );
  const lane = state.lanes.find((l) => l.id === laneId);
  // PBI 自身も完了（Status 完了か Close 済み）の行だけ。子だけ終わった行は「子タスク完了」（#311）の
  // 印で PBI の閉じ忘れを知らせる役があるので、たたまずに残す。
  return (
    !!lane &&
    (lane.status === "完了" || lane.state === "CLOSED") &&
    own.length > 0 &&
    own.every(completedTask)
  );
}
const FOLD_STRIP = 40;
const completedTask = (t) =>
  t.status === "完了" ||
  (t.state === "CLOSED" && t.stateReason === "COMPLETED");
const hoursText = (value) =>
  new Intl.NumberFormat("ja-JP", { maximumFractionDigits: 2 }).format(value);
function laneHours(laneId) {
  return hoursOf(new Set([laneId]));
}
function hoursOf(laneIds) {
  if (!adapter || snapshotPending || state.scope?.estimateHoursField !== true)
    return null;
  let total = 0,
    remaining = 0,
    unestimated = 0,
    targets = 0;
  for (const t of state.tasks) {
    if (!laneIds.has(t.lane)) continue;
    const target = estimateTarget(t);
    if (target === null) return null;
    if (!target) continue;
    targets++;
    if (t.estimateHours === null) {
      unestimated++;
      continue;
    }
    if (
      typeof t.estimateHours !== "number" ||
      !Number.isFinite(t.estimateHours) ||
      t.estimateHours < 0 ||
      t.estimateHours > 1000
    )
      return null;
    total += t.estimateHours;
    if (!completedTask(t)) remaining += t.estimateHours;
  }
  return targets ? { total, remaining, unestimated } : null;
}
// 担当者ごとの残りの見積時間（#52）。PBI 行と同じ対象・完了の定義で、管理中の PBI
// （ページ外を含む。担当者の絞り込みと同じ範囲）の作業を数える。複数担当は各人に全量を数える。
// done / tasks は同じ対象の完了件数 / 件数（候補の「完了 3/5件」#78 とレビュー用まとめ #76）。
// 対象不明・値の未取得が 1 件でもある人は null（断定しない）。対象が無い人は入れない。
function assigneeHours(laneIds = null) {
  const result = new Map();
  if (!adapter || snapshotPending || state.scope?.estimateHoursField !== true)
    return result;
  const lanes = laneIds || new Set(selectedLanes().map((l) => l.id));
  for (const t of state.tasks) {
    if (!lanes.has(t.lane) || !Array.isArray(t.assignees)) continue;
    const target = estimateTarget(t);
    if (target === false) continue;
    const valid =
      target === true &&
      (t.estimateHours === null ||
        (typeof t.estimateHours === "number" &&
          Number.isFinite(t.estimateHours) &&
          t.estimateHours >= 0 &&
          t.estimateHours <= 1000));
    // 担当者の居ない作業は「未割り当て」の候補へまとめて数える（#127）。
    const owners = t.assignees.length ? t.assignees : [{ login: UNASSIGNED }];
    for (const a of owners) {
      if (!a?.login) continue;
      if (!result.has(a.login))
        result.set(a.login, {
          remaining: 0,
          unestimated: 0,
          done: 0,
          tasks: 0,
        });
      const value = result.get(a.login);
      if (value === null) continue;
      if (!valid) {
        result.set(a.login, null);
        continue;
      }
      // 完了件数は見積の有無に関わらず数える（レビュー用まとめの「完了 3/5件」、#76）。
      value.tasks++;
      if (completedTask(t)) value.done++;
      if (t.estimateHours === null) value.unestimated++;
      else if (!completedTask(t)) value.remaining += t.estimateHours;
    }
  }
  return result;
}
function assigneeHoursText(value) {
  if (!value) return "";
  // 完了件数は未見積の作業も数える（#78）。残りと同じ 1 行に並べ、候補の高さを増やさない。
  return `残り ${hoursText(value.remaining)}h${value.unestimated ? ` · 未見積 ${value.unestimated}件` : ""} · 完了 ${value.done}/${value.tasks}件`;
}
function paintLaneHours() {
  for (const badge of $("#board").querySelectorAll("[data-lane-hours]")) {
    const value = laneHours(badge.dataset.laneHours);
    badge.hidden = !value;
    if (!value) {
      badge.textContent = "";
      badge.removeAttribute("aria-label");
      continue;
    }
    // 未見積がある間は件数を添え、見積済みだけの合計であることを示す（断定しない）。
    badge.textContent = `残り ${hoursText(value.remaining)}h / ${hoursText(value.total)}h${value.unestimated ? ` · 未見積 ${value.unestimated}件` : ""}`;
    const label = `見積時間: 残り${hoursText(value.remaining)}時間 / 全体${hoursText(value.total)}時間${value.unestimated ? `（未見積 ${value.unestimated}件を含まない）` : ""}`;
    badge.setAttribute("aria-label", label);
    badge.title = label;
  }
  paintBoardTotals();
}
// ボード全体（管理中の PBI。ページ外を含み、バーンダウン・担当者の絞り込みと同じ範囲）の
// 計画 SP と残りの見積時間（#61）。デイリーやリファインメントで、PBI 行の SP と h を
// 足さずに「今の Sprint にどれだけ載っていて、あとどれだけ残るか」を見るため。
// SP はまとめの「計画」と同じく見送り・取消の PBI を数えない。値を確かめられない PBI が
// 1 件でもあれば SP の合計は断定せず出さない。未設定（公開確認済みの null）は件数で添える。
const canceledLane = (l) =>
  l.status === "見送り" ||
  (l.state === "CLOSED" &&
    ["NOT_PLANNED", "DUPLICATE"].includes(l.stateReason));
function boardPoints() {
  if (!adapter || snapshotPending || pointsSnapshot !== state) return null;
  let total = 0,
    unset = 0,
    counted = 0;
  for (const lane of selectedLanes()) {
    if (lane.type !== "PBI" || canceledLane(lane)) continue;
    if (!Object.hasOwn(pointsValues, lane.number)) return null;
    const value = pointsValues[lane.number];
    if (value === null) unset++;
    else if (typeof value === "number" && Number.isFinite(value))
      total += value;
    else return null;
    counted++;
  }
  return counted && counted > unset
    ? { total: Math.round(total * 1000) / 1000, unset }
    : null;
}
function boardTotals() {
  const chosen = $("#assignee-filter").value;
  if (chosen) return assigneeTotals(chosen);
  const parts = [],
    labels = [];
  const points = boardPoints();
  if (points) {
    parts.push(
      `計 ${hoursText(points.total)} SP${points.unset ? `（未設定 ${points.unset}件）` : ""}`,
    );
    labels.push(
      `計画 ${hoursText(points.total)} Story points${points.unset ? `（未設定 ${points.unset}件を含まない）` : ""}`,
    );
  }
  const hours = hoursOf(new Set(selectedLanes().map((l) => l.id)));
  if (hours) {
    // 見出しは付箋の棚を開いた 1920 で幅 約 145px しかないため、見えるのは残りだけにし、
    // 全体は aria-label / title に残す（PBI 行には「残り / 全体」がある）。
    parts.push(
      `残り ${hoursText(hours.remaining)}h${hours.unestimated ? `（未見積 ${hours.unestimated}件）` : ""}`,
    );
    labels.push(
      `見積時間: 残り${hoursText(hours.remaining)}時間 / 全体${hoursText(hours.total)}時間${hours.unestimated ? `（未見積 ${hours.unestimated}件を含まない）` : ""}`,
    );
  }
  return parts.length
    ? {
        parts,
        label: `表示中の PBI 全体: ${labels.join("、")}`,
      }
    : null;
}
// 担当者で絞り込んでいる間の見出し（#138）: A で送った人の担当分の残り h と完了件数。
// デイリーで話す人の負荷を、閉じた選択肢を開かずに見るため。計算は候補の横の数字（#52/#78）と
// 同じで、確かめられない人・対象の無い人は出さない（0 と断定しない）。SP は PBI 単位なので出さない。
function assigneeTotals(login) {
  const value = assigneeHours().get(login);
  if (!value) return null;
  const option = $("#assignee-filter").selectedOptions[0],
    who =
      login === UNASSIGNED
        ? "未割り当て"
        : `${option?.textContent?.trim() || login}の担当分`;
  const remaining = `残り ${hoursText(value.remaining)}h${value.unestimated ? `（未見積 ${value.unestimated}件）` : ""}`;
  return {
    // 棚を開いた 1920 の見出し（約 145px）で「残り 850h（未見積 12件）」まで省略せず収めるため、
    // 誰の分かは 2 行目に短く置き、名前は aria-label / title とツールバーの選択に任せる。
    parts: [
      remaining,
      `${login === UNASSIGNED ? "未割り当て" : "担当分"} 完了 ${value.done}/${value.tasks}件`,
    ],
    label: `${who}（表示中の PBI 全体）: 見積時間 残り${hoursText(value.remaining)}時間${value.unestimated ? `（未見積 ${value.unestimated}件を含まない）` : ""}、完了 ${value.done}/${value.tasks}件`,
  };
}
// PBI 列の見出しに置く。デイリーの集計を出している間は同じ場所をそちらへ譲る
// （見出しは 44px で 2 つを並べると切れる。デイリーは明示的に ON にしたときだけ）。
// スプリントの進み具合（2026-12-07）。右下の「進捗」ボタンに、経過（学校日）と消化（見積時間）の
// 細いバーを 2 本並べ、消化が経過より 15 ポイント以上遅れたら消化のバーを橙にする。新しい入力・読み取りは
// 足さない: 経過は学校のカレンダー（デイリーと同じ /api/daily/calendar、無ければ Sprint の期間の平日）、
// 消化はボードの PBI 見出しと同じ見積時間に、見送りの見積を足して数える（バーンダウンと同じく、見送りは
// 終わったのではない）。確かめられない方は出さない（0 と断定しない）。
let sprintCalendar = null,
  sprintCalendarLoading = null;
function loadSprintCalendar() {
  sprintCalendarLoading ||= import("./daily-school-days.js")
    .then(async (m) => ({ m, cal: await m.loadSchoolCalendar() }))
    .catch(() => ({ m: null, cal: null }))
    .then((loaded) => {
      sprintCalendar = loaded;
      paintSprintBars();
      window.BoardViews?.boardChanged?.();
    });
  return sprintCalendarLoading;
}
const jstToday = () =>
  new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
function sprintElapsed() {
  const data =
    currentSprintAdapter === adapter &&
    currentSprintKey === currentSprintContext()
      ? currentSprintResult
      : null;
  const current = data?.status === "current" ? data.currentSprint : null;
  if (!current || !sprintCalendar) return null;
  const today = jstToday(),
    { m, cal } = sprintCalendar;
  // 学校のスプリントの中なら、カレンダーの「N 日目 / M」を正とする（デイリーと同じ）。
  if (m && cal && today >= cal.from && today <= cal.to) {
    const off = m.isHoliday(cal, today);
    const at = off ? m.nearSchoolDay(cal, today, -1) : today;
    const s = at && m.sprintOn(cal, at);
    if (s && (!off || s.last >= today || s.days.includes(at)))
      return {
        done: off ? s.day : s.day - 1,
        total: s.total,
        label: off
          ? `休み（${s.day}/${s.total} 日まで）`
          : `${s.day} 日目 / ${s.total}`,
      };
  }
  // カレンダーが無い・範囲外: Sprint の期間（JST、終わりは排他的）の平日を学校日とみなす。
  if (current.endAt === null) return null;
  const day = (t) => new Date(t + 9 * 3600000).toISOString().slice(0, 10);
  const days = [];
  for (
    let t = Date.parse(current.startAt);
    t < Date.parse(current.endAt) && days.length < 120;
    t += 86400000
  ) {
    const d = day(t),
      w = new Date(`${d}T00:00:00Z`).getUTCDay();
    if (w !== 0 && w !== 6 && !days.includes(d)) days.push(d);
  }
  if (!days.length) return null;
  const done = days.filter((d) => d < today).length,
    on = days.includes(today);
  return {
    done,
    total: days.length,
    label: on
      ? `${done + 1} 日目 / ${days.length}`
      : `${done}/${days.length} 日`,
  };
}
function sprintGoalLine() {
  const data =
    currentSprintAdapter === adapter &&
    currentSprintKey === currentSprintContext()
      ? currentSprintResult
      : null;
  const goal =
    data?.status === "current" && typeof data.currentSprint?.goal === "string"
      ? data.currentSprint.goal
      : "";
  const line = goal
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*(?:#+|[-*+]|\d+[.)])\s+/, "").trim())
    .find(Boolean);
  return line ? [...line].slice(0, 80).join("") : "";
}
function sprintConsumed() {
  // 現在 Sprint の PBI が読めていれば、ボードの手選びに関係なくその全件で数える（ADR 032）。
  const sprint = currentSprintNumber(),
    inSprint = sprint
      ? state.lanes.filter((l) => l.milestone?.number === sprint)
      : [];
  const lanes = new Set(
      (inSprint.length ? inSprint : selectedLanes()).map((l) => l.id),
    ),
    hours = hoursOf(lanes);
  if (!hours) return null;
  let deferred = 0;
  for (const t of state.tasks)
    if (
      lanes.has(t.lane) &&
      !(Number.isSafeInteger(t.subIssueCount) && t.subIssueCount > 0) &&
      (t.status === "見送り" ||
        (t.state === "CLOSED" && t.stateReason === "NOT_PLANNED")) &&
      typeof t.estimateHours === "number" &&
      Number.isFinite(t.estimateHours) &&
      t.estimateHours > 0
    )
      deferred += t.estimateHours;
  const total = hours.total + deferred,
    remaining = hours.remaining + deferred;
  if (!(total > 0)) return null;
  return { total, remaining, deferred, unestimated: hours.unestimated };
}
function paintSprintBars() {
  const button = $("#burndown-open");
  if (!button) return;
  let bars = button.querySelector(".sprint-bars");
  if (!bars) {
    bars = document.createElement("span");
    bars.className = "sprint-bars";
    bars.setAttribute("aria-hidden", "true");
    bars.innerHTML =
      '<span class="sprint-goal-line"></span><span class="sprint-usage-line" hidden></span>' +
      ["elapsed", "consumed"]
        .map(
          (kind) =>
            `<span class="sprint-bar" data-kind="${kind}"><span class="sprint-bar-label">${kind === "elapsed" ? "経過" : "消化"}</span><span class="sprint-bar-track"><i></i></span><span class="sprint-bar-value"></span></span>`,
        )
        .join("");
    button.append(bars);
  }
  // カレンダーは現在の Sprint があるときだけ読む（無い画面で要求を増やさない）。
  if (
    !sprintCalendarLoading &&
    adapter &&
    currentSprintResult?.status === "current"
  )
    loadSprintCalendar();
  const elapsed = adapter ? sprintElapsed() : null,
    consumed = adapter ? sprintConsumed() : null;
  const elapsedRate = elapsed ? elapsed.done / elapsed.total : null,
    consumedRate = consumed ? 1 - consumed.remaining / consumed.total : null,
    behind =
      elapsedRate !== null &&
      consumedRate !== null &&
      consumedRate + 0.15 < elapsedRate;
  const set = (kind, rate, text) => {
    const bar = bars.querySelector(`[data-kind="${kind}"]`);
    bar.hidden = rate === null;
    if (rate === null) return;
    bar.querySelector("i").style.width =
      `${Math.round(Math.max(0, Math.min(1, rate)) * 100)}%`;
    bar.querySelector(".sprint-bar-value").textContent = text;
  };
  set("elapsed", elapsedRate, elapsed?.label ?? "");
  set(
    "consumed",
    consumedRate,
    consumed ? `${Math.round(consumedRate * 100)}%` : "",
  );
  bars.dataset.behind = String(behind);
  // Sprint のゴールは milestone の説明の最初の 1 行。書かれていなければ出さない。
  const goal = sprintGoalLine();
  const goalNode = bars.querySelector(".sprint-goal-line");
  goalNode.hidden = !goal;
  goalNode.textContent = goal ? `ゴール：${goal}` : "";
  const usage = goalUsage();
  const usageNode = bars.querySelector(".sprint-usage-line");
  usageNode.hidden = !usage;
  usageNode.textContent = usage?.text ?? "";
  bars.hidden = elapsedRate === null && consumedRate === null;
  const parts = [
    goal && `Sprint のゴール ${goal}`,
    usage?.label,
    elapsed && `経過 ${elapsed.label}（学校日）`,
    consumed &&
      `消化 ${Math.round(consumedRate * 100)}%（残り ${hoursText(consumed.remaining)}h / 全体 ${hoursText(consumed.total)}h${consumed.deferred ? `、うち見送り ${hoursText(consumed.deferred)}h は残りに数える` : ""}${consumed.unestimated ? `、未見積 ${consumed.unestimated}件を含まない` : ""}）`,
    behind && "消化が経過より遅れています",
  ].filter(Boolean);
  button.setAttribute(
    "aria-label",
    parts.length
      ? `バーンダウンを開く。${parts.join("。")}`
      : "バーンダウンを開く",
  );
}
// Idea Boost の利用の数（2026-12-08、PDCA の C、ADR 030）。ゴールの下に直近 7 日の「作成・招待・完了」を 1 行で出し、
// ゴールに向けて使われ方が動いたかを、PostHog を開かずに見られるようにする。数は PostHog の送り先が Worker へ送った
// 日ごとの数（運営チームの端末と確認用の流入は除外済み）。人の操作は要らない。読めない・未設定のときは出さない。
let goalCountsData = null,
  goalCountsAdapter = null,
  goalCountsUntil = 0,
  goalCountsFlight = null;
const validGoalDay = (d) =>
  d &&
  /^\d{4}-\d{2}-\d{2}$/.test(d.day) &&
  ["start", "join", "done"].every(
    (k) => Number.isSafeInteger(d[k]) && d[k] >= 0,
  );
async function refreshGoalCounts() {
  const source = adapter;
  if (!source?.loadGoalCounts || snapshotPending) return;
  if (goalCountsAdapter !== source) {
    goalCountsAdapter = source;
    goalCountsData = null;
    goalCountsUntil = 0;
  }
  if (goalCountsFlight || Date.now() < goalCountsUntil) return;
  goalCountsFlight = (async () => {
    let data = null;
    try {
      data = await source.loadGoalCounts();
    } catch {
      data = null;
    }
    if (source !== adapter) return;
    goalCountsData =
      data?.ok === true &&
      Array.isArray(data.days) &&
      data.days.length >= 7 &&
      data.days.every(validGoalDay)
        ? data
        : null;
    goalCountsUntil = Date.now() + 10 * 60_000;
    paintSprintBars();
  })().finally(() => {
    goalCountsFlight = null;
  });
}
function goalUsage() {
  if (goalCountsAdapter !== adapter || !goalCountsData) return null;
  const week = goalCountsData.days.slice(-7);
  const sum = (k) => week.reduce((n, d) => n + d[k], 0);
  const since =
    typeof goalCountsData.since === "string" &&
    goalCountsData.since > week[0].day
      ? goalCountsData.since
      : null;
  // 記録が無い（送り先がまだ 1 件も送っていない）間は 0 と断定しない。
  if (!goalCountsData.since) return null;
  const range = since
    ? `${Number(since.slice(5, 7))}/${Number(since.slice(8))}〜`
    : "7日";
  const [s, j, d] = [sum("start"), sum("join"), sum("done")];
  return {
    text: `利用 ${range} 作成 ${s}・招待 ${j}・完了 ${d}`,
    label: `Idea Boost の利用（${since ? `${range}今日まで` : "直近 7 日"}、運営チームを除く）: ルーム作成 ${s} 回・招待を開いた ${j} 回・完了 ${d} 回`,
  };
}
function paintBoardTotals() {
  paintBoardVelocityCut();
  paintSprintBars();
  const head = $("#board").querySelector(".board-head .cell");
  if (!head) return;
  let badge = head.querySelector(".board-totals");
  const daily = head.querySelector(".daily-summary:not([hidden])");
  const value = daily ? null : boardTotals();
  if (!value) {
    if (badge) badge.hidden = true;
    return;
  }
  if (!badge) {
    badge = document.createElement("span");
    badge.className = "board-totals";
    const count = head.querySelector(":scope > span:not([class])");
    if (count) count.before(badge);
    else head.append(badge);
  }
  badge.hidden = false;
  // SP と残り h の間でだけ折り返し、数字と注記を行の途中で割らない。
  badge.replaceChildren(
    ...value.parts.flatMap((text, i) => {
      const part = document.createElement("span");
      part.textContent = text;
      return i ? [" · ", part] : [part];
    }),
  );
  badge.setAttribute("aria-label", value.label);
  badge.title = value.label;
}
// ボードの平均に収まる線（#219）: プランニングの線（#216）と同じ数え方で、表示中の PBI を上から
// 足し、目安（直近 Sprint の平均、出せなければ前回のベロシティ）に収まる最後の PBI 行の下辺に
// 点線を引く。デイリーや全画面で「いつもの量はここまで、これより下は持ち越しの恐れ」を、picker を
// 開かずに見るため。プランニングと違い Close 済みも足す（Sprint 中に終えた分も Sprint の量のうち
// で、見出しの「計 N SP」と同じ範囲にそろえる）。見送り/取消・Task 行は足さない。
// 途中に SP 未設定・確かめられない PBI がある・全部が収まる・最初の 1 件で超える・目安が断定
// できないときは線を出さない（ボードは見る場所で、断定しない理由は picker の文で読める）。
// 読み取りはレビュー用まとめ・picker と同じ /api/velocity（5 分使い回す）だけで、書き込みはない。
let boardVelocity = { adapter: null, scope: "", sprints: null, math: null },
  boardVelocityTried = { adapter: null, scope: "", until: 0 };
function loadBoardVelocity() {
  const source = adapter,
    scope = displayScope();
  if (
    boardVelocityTried.adapter === source &&
    boardVelocityTried.scope === scope &&
    Date.now() < boardVelocityTried.until
  )
    return;
  boardVelocityTried = {
    adapter: source,
    scope,
    until: Date.now() + 5 * 60000,
  };
  estimateInputModule ||= import("./estimate-input.js");
  void Promise.allSettled([estimateInputModule, loadReviewVelocity()]).then(
    ([module]) => {
      if (source !== adapter || scope !== displayScope()) return;
      if (module.status === "fulfilled" && reviewNotes.velocity.state === "ok")
        boardVelocity = {
          adapter: source,
          scope,
          sprints: reviewNotes.velocity.sprints,
          math: module.value,
        };
      paintBoardVelocityCut();
    },
  );
}
function paintBoardVelocityCut() {
  const root = $("#board");
  for (const row of root.querySelectorAll(".board-row.velocity-cut")) {
    row.classList.remove("velocity-cut");
    delete row.dataset.cutLabel;
    row.querySelector(".velocity-cut-text")?.remove();
  }
  if (
    !adapter?.loadVelocity ||
    snapshotPending ||
    pointsSnapshot !== state ||
    root.classList.contains("presenting")
  )
    return;
  // SP の数値が 1 件も無い間は線を引けないので、/api/velocity も読まない（読み取りを増やさない）。
  const lanes = selectedLanes();
  if (
    !lanes.some(
      (l) =>
        l.type === "PBI" &&
        typeof pointsValues[l.number] === "number" &&
        Number.isFinite(pointsValues[l.number]),
    )
  )
    return;
  loadBoardVelocity();
  const scope = displayScope();
  if (boardVelocity.adapter !== adapter || boardVelocity.scope !== scope)
    return;
  const { math, sprints } = boardVelocity;
  if (!math?.velocityCut || !math.velocityTarget) return;
  const target = math.velocityTarget(sprints);
  if (!target) return;
  const points = new Map();
  for (const lane of lanes)
    if (lane.type === "PBI" && Object.hasOwn(pointsValues, lane.number))
      points.set(lane.id, pointsValues[lane.number]);
  const cut = math.velocityCut(
    lanes.map((l) => ({
      id: l.id,
      skip: l.type !== "PBI" || canceledLane(l),
    })),
    points,
    target.value,
  );
  if (!cut || cut.state !== "ok" || !cut.count) return;
  const last = lanes[cut.count - 1],
    cell = last
      ? root.querySelector(`[data-pbi-row="${CSS.escape(last.id)}"]`)
      : null,
    row = cell?.closest(".board-row");
  if (!row) return;
  const label = `${target.label} ${hoursText(target.value)} SP はここまで（計 ${hoursText(cut.total)} SP）`;
  row.classList.add("velocity-cut");
  row.dataset.cutLabel = label;
  // 線と文字は CSS の擬似要素で描くので、読み上げ向けに同じ文を PBI の見出しセルへ置く。
  const text = document.createElement("span");
  text.className = "velocity-cut-text visually-hidden";
  text.textContent = `。${label}`;
  cell.append(text);
}
function paintCardEstimates() {
  const tasks = new Map(state.tasks.map((task) => [task.id, task]));
  for (const card of $("#board").querySelectorAll("[data-task]")) {
    const estimate = card.querySelector(".task-estimate");
    if (!estimate) continue;
    const value = cardEstimate(tasks.get(card.dataset.task));
    estimate.dataset.state = value.state;
    const task = tasks.get(card.dataset.task);
    estimate.removeAttribute("title");
    estimate.setAttribute("aria-label", estimateButtonLabel(task, value));
    // disabled にすると押しても付箋の詳細が開かなくなるため、aria-disabled と tabindex で止める。
    if (boardEstimateEditable("Task", task)) {
      estimate.removeAttribute("aria-disabled");
      estimate.removeAttribute("tabindex");
    } else {
      estimate.setAttribute("aria-disabled", "true");
      estimate.tabIndex = -1;
    }
    estimate.querySelector(".estimate-value").textContent = value.text;
  }
}
let currentSprintAdapter = null,
  currentSprintKey = null,
  currentSprintEpoch = 0,
  currentSprintFlight = null,
  currentSprintQueued = false,
  currentSprintResult = null,
  currentSprintUntil = 0;
const sprintDateFormat = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
function currentSprintContext() {
  return JSON.stringify([
    unestimatedScopeKey(),
    new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10),
  ]);
}
function clearCurrentSprint() {
  currentSprintEpoch++;
  currentSprintAdapter = null;
  currentSprintKey = null;
  currentSprintFlight = null;
  currentSprintQueued = false;
  currentSprintResult = null;
  currentSprintUntil = 0;
  paintCurrentSprint();
}
// 確かめた現在 Sprint の番号。分からなければ null。
function currentSprintNumber() {
  const data =
    currentSprintAdapter === adapter &&
    currentSprintKey === currentSprintContext()
      ? currentSprintResult
      : null;
  const n = data?.status === "current" ? data.currentSprint?.number : null;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}
function paintCurrentSprint() {
  const root = $("#current-sprint");
  root.hidden = !adapter?.loadCurrentSprint;
  if (root.hidden) {
    root.removeAttribute("data-state");
    root.removeAttribute("aria-busy");
    $("#current-sprint-label").textContent = "";
    $("#current-sprint-label").removeAttribute("title");
    $("#current-sprint-dates").textContent = "";
    $("#current-sprint-goal").hidden = true;
    paintSprintGoal();
    return;
  }
  const data =
    currentSprintAdapter === adapter &&
    currentSprintKey === currentSprintContext()
      ? currentSprintResult
      : null;
  const current = data?.currentSprint;
  const status =
    current &&
    (Date.now() < Date.parse(current.startAt) ||
      (current.endAt !== null && Date.now() >= Date.parse(current.endAt)))
      ? "loading"
      : data?.status || "loading";
  root.dataset.state = status;
  root.setAttribute("aria-busy", String(status === "loading"));
  const label =
    status === "current"
      ? `現在：${current.title}`
      : status === "none"
        ? "現在のSprintなし"
        : status === "unavailable"
          ? "現在のSprintを確認できません"
          : "現在のSprintを確認中…";
  const dates =
    status === "current"
      ? `${sprintDateFormat.format(new Date(current.startAt))}–${current.endAt === null ? "終了未定" : `${sprintDateFormat.format(new Date(current.endAt))}未満`} JST`
      : "";
  $("#current-sprint-label").title = label;
  if ($("#current-sprint-label").textContent !== label)
    $("#current-sprint-label").textContent = label;
  if ($("#current-sprint-dates").textContent !== dates)
    $("#current-sprint-dates").textContent = dates;
  $("#current-sprint-goal").hidden = status !== "current";
  paintSprintGoal();
  paintSprintBars();
}
// 親 PBI の無いタスク（#238）。Sprint に入っているのに PBI の祖先が無い作業は、PBI 行から子をたどる
// ボードには出ず、デイリーでもバーンダウンでも気づけなかった。サーバーが別枠（unparented）で返した
// ものを件数のボタンにし、一覧から詳細を開いて既存の親 PBI 付け替え（#65）で付ける。親は推測しない。
// 読みきれなかったときは 0 件と言わず「確認できません」。全画面（閲覧モード）は件数の文字だけ。
function validUnparentedTask(t) {
  return (
    t &&
    typeof t.id === "string" &&
    Number.isSafeInteger(t.number) &&
    t.number > 0 &&
    typeof t.title === "string" &&
    typeof t.body === "string" &&
    (t.status == null || typeof t.status === "string") &&
    t.lane == null
  );
}
function unparentedTasks() {
  const v = state?.unparented;
  return v?.complete === true && Array.isArray(v.tasks)
    ? v.tasks.filter(validUnparentedTask)
    : [];
}
function unparentedState() {
  const v = state?.unparented;
  if (!adapter || v == null) return null;
  if (v.complete !== true || !Array.isArray(v.tasks)) return { unknown: true };
  return { tasks: unparentedTasks() };
}
function paintUnparented() {
  const view = unparentedState(),
    button = $("#unparented-open"),
    note = $("#unparented-note"),
    dialog = $("#unparented-dialog");
  const count = view?.tasks?.length ?? 0;
  const label = `親 PBI の無いタスク ${count} 件`;
  const showButton = !!view && !view.unknown && count > 0 && !viewOnly();
  button.hidden = !showButton;
  note.hidden = !view || !(view.unknown || (count > 0 && viewOnly()));
  note.textContent = view?.unknown
    ? "親 PBI の無いタスク: 確認できません"
    : label;
  if (button.textContent !== label) button.textContent = label;
  // 0 件になった・閲覧モードに入ったら一覧を閉じる（古い行から書き込みへ進ませない）。
  if (dialog.open && showButton) renderUnparentedList();
  else if (dialog.open) dialog.close();
}
function renderUnparentedList() {
  const tasks = unparentedState()?.tasks ?? [];
  const focused = document.activeElement?.dataset?.unparentedTask;
  $("#unparented-heading").textContent =
    `親 PBI の無いタスク · ${tasks.length} 件`;
  const list = $("#unparented-list");
  const key = JSON.stringify(
    tasks.map((t) => [t.id, t.number, t.title, t.status]),
  );
  if (list.dataset.key !== key) {
    list.dataset.key = key;
    list.innerHTML =
      tasks
        .map(
          (t) =>
            `<button type="button" class="list-item" data-unparented-task="${esc(t.id)}"><strong>${esc(issueLabel(t))} ${esc(t.title)}</strong><span>${esc(person(t))} · ${esc(t.status || "Status未設定")}</span></button>`,
        )
        .join("") || "<p>親 PBI の無いタスクはありません。</p>";
  }
  if (focused)
    (
      document.querySelector(
        `[data-unparented-task="${CSS.escape(focused)}"]`,
      ) || $("#unparented-dialog .close-dialog")
    ).focus();
}
function openUnparented() {
  const dialog = $("#unparented-dialog");
  if (dialog.open || $("#unparented-open").hidden) return;
  renderUnparentedList();
  dialog.showModal();
  (
    $("#unparented-list [data-unparented-task]") ||
    dialog.querySelector(".close-dialog")
  ).focus();
}
$("#unparented-open").onclick = openUnparented;
$("#unparented-list").addEventListener("click", (e) => {
  const b = e.target.closest("[data-unparented-task]");
  if (!b) return;
  $("#unparented-dialog").close();
  openIssue("Task", b.dataset.unparentedTask);
  // 詳細を閉じたら一覧の入口へ戻る（ボードに付箋が無いため）。
  if ($("#details").open && !$("#unparented-open").hidden)
    returnFocus = $("#unparented-open");
});
// ↑↓ で一覧の行を移る（Tab でも移れる）。
$("#unparented-list").addEventListener("keydown", (e) => {
  if (!["ArrowDown", "ArrowUp"].includes(e.key)) return;
  const rows = [...$("#unparented-list").querySelectorAll("button")];
  const at = rows.indexOf(document.activeElement);
  if (at < 0) return;
  e.preventDefault();
  rows[
    Math.max(
      0,
      Math.min(rows.length - 1, at + (e.key === "ArrowDown" ? 1 : -1)),
    )
  ].focus();
});
// Sprint の目標（#119）: 現在 Sprint の milestone の説明（割当メタデータを除いた原文）を読むだけ。
// 要約・推測はせず、書くのは GitHub の milestone。デイリーで目標を見るために別タブを開いていたため。
function sprintGoalState() {
  if (!adapter?.loadCurrentSprint) return { status: "sample" };
  const data =
    currentSprintAdapter === adapter &&
    currentSprintKey === currentSprintContext()
      ? currentSprintResult
      : null;
  const current = data?.currentSprint;
  if (
    current &&
    (Date.now() < Date.parse(current.startAt) ||
      (current.endAt !== null && Date.now() >= Date.parse(current.endAt)))
  )
    return { status: "loading" };
  return { status: data?.status || "loading", current };
}
function paintSprintGoal() {
  const dialog = $("#sprint-goal-dialog");
  if (!dialog?.open) return;
  const { status, current } = sprintGoalState();
  const text = $("#sprint-goal-text"),
    edit = $("#sprint-goal-edit"),
    scope = state.scope || {};
  $("#sprint-goal-heading").textContent =
    status === "current" ? `${current.title} の目標` : "Sprint の目標";
  $("#sprint-goal-period").textContent =
    status === "current" ? $("#current-sprint-dates").textContent : "";
  const goal = status === "current" ? current.goal : null;
  text.dataset.state = goal ? "goal" : status === "current" ? "empty" : status;
  text.textContent =
    status === "current"
      ? goal || "この Sprint の milestone に目標が書かれていません。"
      : status === "none"
        ? "現在の Sprint がありません。"
        : status === "unavailable"
          ? "現在の Sprint を確認できません。"
          : status === "sample"
            ? "サンプル表示では Sprint の目標を読みません。"
            : "現在の Sprint を確認中…";
  const repoPart = /^[A-Za-z0-9_.-]+$/;
  const href =
    status === "current" &&
    repoPart.test(scope.owner || "") &&
    repoPart.test(scope.repo || "")
      ? `https://github.com/${scope.owner}/${scope.repo}/milestones/${current.number}/edit`
      : "";
  edit.hidden = !href;
  if (href) edit.href = href;
  else edit.removeAttribute("href");
}
function openSprintGoal() {
  const dialog = $("#sprint-goal-dialog");
  if (dialog.open) return;
  dialog.showModal();
  paintSprintGoal();
  dialog.querySelector(".close-dialog").focus();
  void refreshCurrentSprint();
}
$("#current-sprint-goal").onclick = openSprintGoal;
document.addEventListener("keydown", (e) => {
  if (
    e.key?.toLowerCase() !== "g" ||
    e.defaultPrevented ||
    e.repeat ||
    e.ctrlKey ||
    e.metaKey ||
    e.altKey ||
    e.shiftKey ||
    e.isComposing ||
    composing ||
    commentComposing ||
    dragged ||
    document.querySelector("dialog[open]")
  )
    return;
  const writing = (node) =>
    node?.closest?.(
      "input,textarea,select,[role=combobox],[contenteditable],.cm-editor",
    );
  if (writing(e.target) || writing(document.activeElement)) return;
  e.preventDefault();
  openSprintGoal();
});
// Issue に紐づかない作業中の PR（2026-12-07、計画を跡から自動で見せる第一歩）。Issue を作らずに進めている
// 仕事も「誰が何をしているか」に入るよう、固定 repo のオープンな PR のうち Issue の紐づけが無いものを
// Doing の見出しの「Issue なしの PR n」に出し、押すと一覧（GitHub へのリンク）を開く。人の入力は使わない。
// 読めない・0 件のときは出さない（読めないのに 0 件と言わない）。全画面（閲覧モード）でも件数は見える。
let openWorkData = null,
  openWorkAdapter = null,
  openWorkUntil = 0,
  openWorkFlight = null;
function validOpenWork(data) {
  return (
    data?.ok === true &&
    Array.isArray(data.prs) &&
    data.prs.every(
      (p) =>
        p &&
        Number.isSafeInteger(p.number) &&
        typeof p.title === "string" &&
        typeof p.url === "string" &&
        /^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+$/.test(p.url),
    )
  );
}
async function refreshOpenWork() {
  const source = adapter;
  if (!source?.loadOpenWork || snapshotPending) return;
  if (openWorkAdapter !== source) {
    openWorkAdapter = source;
    openWorkData = null;
    openWorkUntil = 0;
  }
  if (openWorkFlight || Date.now() < openWorkUntil) return;
  openWorkFlight = (async () => {
    let data = null;
    try {
      data = await source.loadOpenWork();
    } catch {
      data = null;
    }
    if (source !== adapter) return;
    openWorkData = validOpenWork(data) ? data : null;
    openWorkUntil = Date.now() + 5 * 60_000;
    paintOpenWork();
    void refreshWorkTrace();
  })().finally(() => {
    openWorkFlight = null;
  });
}
const openWorkAge = (iso) => {
  const days = Math.floor((Date.now() - Date.parse(iso)) / 86400000);
  return days >= 1 ? `${days} 日前に更新` : "今日更新";
};
function paintOpenWork() {
  const head = [...$("#board").querySelectorAll(".board-head .cell")].find(
    (cell) => cell.querySelector(".status-dot.doing"),
  );
  const prs = openWorkAdapter === adapter ? (openWorkData?.prs ?? []) : [];
  paintWorkGuessChips();
  let chip = head?.querySelector(".open-work-chip");
  if (!head || !prs.length) {
    chip?.remove();
    if (!prs.length && $("#open-work-dialog")?.open)
      $("#open-work-dialog").close();
    return;
  }
  if (!chip) {
    chip = document.createElement("button");
    chip.type = "button";
    chip.className = "open-work-chip";
    chip.dataset.openWork = "";
    head.querySelector(".board-status-label")?.after(chip);
  }
  const label = `Issue なしの PR ${prs.length}${openWorkData.truncated ? "+" : ""}`;
  chip.textContent = label;
  chip.setAttribute(
    "aria-label",
    `Issue に紐づかない作業中の PR ${prs.length} 件${openWorkData.truncated ? "（ほかにもある可能性）" : ""}。一覧を開く`,
  );
  // 選んでいる最中の「直す…」は描き直さない（選び途中で閉じない）。
  if (
    $("#open-work-dialog")?.open &&
    !document.activeElement?.matches?.("[data-work-link]")
  )
    renderOpenWorkList();
}
function renderOpenWorkList() {
  const prs = openWorkData?.prs ?? [];
  const guesses = workGuesses(),
    links = workLinks(),
    editable = workTraceEditable();
  const pbis = state.lanes.filter(
    (l) => l.type === "PBI" && Number.isSafeInteger(l.number) && l.number > 0,
  );
  // 描き直しても、押していた行の同じ部品（リンク・直す）にフォーカスを戻す。
  const active = document.activeElement,
    focusedRow = $("#open-work-list").contains(active)
      ? active.closest(".open-work-item")?.dataset.pr
      : null,
    focusedPart = active?.matches?.("[data-work-link]") ? "select" : "a";
  $("#open-work-list").innerHTML = prs
    .map((p) => {
      const g = guesses.get(p.number),
        lane = g && state.lanes.find((l) => l.id === g.lane),
        link = Object.hasOwn(links, String(p.number))
          ? links[String(p.number)]
          : null;
      const guess = lane
        ? `<span class="open-work-guess-text"><span class="open-work-guess-tag" data-kind="${g.reason === "human" ? "human" : "guess"}">${g.reason === "human" ? "結び付け" : "推定"}</span> #${esc(lane.number)} ${esc(lane.title)} <span class="open-work-guess-why">（${esc(WORK_GUESS_REASONS[g.reason] || "")}）</span></span>`
        : `<span class="open-work-guess-text is-none">${link?.by === "human" ? "どの PBI にも結び付けない（人が直した）" : link?.by === "ai" ? "推定なし（AI でも見つからない）" : "推定なし"}</span>`;
      const select = editable
        ? `<select class="open-work-fix" data-work-link="${esc(p.number)}" aria-label="#${esc(p.number)} の結び付け先を直す"${workLinkBusy ? " disabled" : ""}><option value="">直す…</option>${pbis
            .filter((l) => l.number !== lane?.number)
            .map(
              (l) =>
                `<option value="${esc(l.number)}">#${esc(l.number)} ${esc(l.title.slice(0, 40))}</option>`,
            )
            .join(
              "",
            )}${link?.by === "human" && link.pbi === null ? "" : '<option value="none">結び付けない</option>'}</select>`
        : "";
      return `<div class="list-item open-work-item" data-pr="${esc(p.number)}"><a class="open-work-link" href="${esc(p.url)}" target="_blank" rel="noopener noreferrer"><strong>#${esc(p.number)} ${esc(p.title)}${p.draft ? ' <span class="open-work-draft">Draft</span>' : ""}</strong><span>${p.author ? `${esc(p.author.login)} · ` : ""}${p.branch ? `${esc(p.branch)} · ` : ""}${esc(openWorkAge(p.updatedAt))}</span></a><div class="open-work-guess">${guess}${select}</div></div>`;
    })
    .join("");
  if (focusedRow)
    $("#open-work-list")
      .querySelector(
        `.open-work-item[data-pr="${CSS.escape(focusedRow)}"] ${focusedPart}`,
      )
      ?.focus();
  const ask = workGuessCandidates(),
    button = $("#open-work-ai");
  if (button) {
    button.hidden = !(editable && workTrace?.ai && ask > 0);
    button.disabled = workLinkBusy;
    button.textContent = `推定の無い ${ask} 件を AI で推定`;
  }
  const status = $("#open-work-status");
  if (status) status.textContent = workTraceMessage;
}
function openOpenWork() {
  let dialog = $("#open-work-dialog");
  if (!dialog) {
    dialog = document.createElement("dialog");
    dialog.id = "open-work-dialog";
    dialog.className = "open-work-dialog";
    dialog.setAttribute("aria-labelledby", "open-work-heading");
    dialog.innerHTML = `<div class="open-work-top"><h2 id="open-work-heading">Issue なしの PR</h2><button type="button" class="close-dialog" aria-label="閉じる">×</button></div><p class="open-work-help">Issue に紐づいていない、作業中（オープン）の PR です。GitHub から自動で集め、PR の本文・ブランチ名・コミットの番号と、作者の作業中の PBI から、どの PBI の作業かを推定して行に「推定」を出します。外れていたら「直す…」で選び直せます（ボードの中だけの記録で、GitHub の Issue は変えません）。PR の本文に「closes #番号」を書くか Development で Issue を紐づけると、ここから消えて付箋に PR の印が付きます。</p><div class="open-work-tools"><button type="button" id="open-work-ai" hidden></button><span id="open-work-status" role="status"></span></div><div id="open-work-list"></div>`;
    dialog.querySelector(".close-dialog").onclick = () => dialog.close();
    dialog.addEventListener("change", (e) => {
      const select = e.target.closest?.("[data-work-link]");
      if (select && select.value) void saveWorkLink(select);
    });
    dialog.querySelector("#open-work-ai").onclick = () =>
      void guessWorkWithAi();
    document.body.append(dialog);
  }
  workTraceMessage = "";
  renderOpenWorkList();
  dialog.showModal();
  (
    dialog.querySelector(".open-work-link") ||
    dialog.querySelector(".close-dialog")
  ).focus();
  // ほかの人の直しも見えるよう、開くたびに読み直す（書き込み中は読み直さない）。
  if (!workLinkBusy) void refreshWorkTrace(true);
}
// PR → PBI の推定（2026-12-07、PDCA の P を人の入力なしで回す）。決め方は web/work-guess.js（Worker と同じ）。
// 人が直した結び付けと、押したときだけ動く AI の推定は、ボードの中だけの記録（/api/work-trace、GitHub には書かない）。
// 規則で決まる推定は保存せず、毎回 GitHub の今の値から決め直す。公開モードでは記録を読まず、規則の推定だけ出す。
const WORK_GUESS_REASONS = {
  human: "人が直した",
  body: "PR の本文の番号",
  branch: "ブランチ名の番号",
  commit: "コミットの番号",
  chain: "本文が指す PR と同じ",
  assignee: "作者の作業中の PBI",
  ai: "AI の推定",
};
let workGuessModule = null,
  workTrace = null,
  workTraceAdapter = null,
  workTraceFlight = null,
  workLinkBusy = false,
  workTraceMessage = "";
function validWorkTrace(data) {
  return (
    data?.ok === true &&
    data.links &&
    typeof data.links === "object" &&
    !Array.isArray(data.links)
  );
}
async function refreshWorkTrace(force = false) {
  const source = adapter;
  if (!source || !(openWorkData?.prs ?? []).length) return;
  try {
    workGuessModule ||= await import("./work-guess.js");
  } catch {
    return;
  }
  if (source !== adapter) return;
  if (
    source.loadWorkTrace &&
    !workTraceFlight &&
    (force || workTraceAdapter !== source)
  ) {
    workTraceFlight = source
      .loadWorkTrace()
      .then((data) => {
        if (source !== adapter || workLinkBusy || !validWorkTrace(data)) return;
        workTrace = { links: data.links, ai: data.ai === true };
        workTraceAdapter = source;
      })
      .catch(() => {
        // 読めなければ規則の推定だけを出す（直す・AI は出さない）。
      })
      .finally(() => {
        workTraceFlight = null;
        paintOpenWork();
      });
  }
  paintOpenWork();
}
const workLinks = () =>
  workTraceAdapter === adapter && workTrace ? workTrace.links : {};
const workTraceEditable = () =>
  !!adapter?.saveWorkLink && workTraceAdapter === adapter && !!workTrace;
function workGuesses() {
  const prs = openWorkAdapter === adapter ? (openWorkData?.prs ?? []) : [];
  if (!workGuessModule || !prs.length || snapshotPending) return new Map();
  return workGuessModule.guessWork(prs, state.lanes, state.tasks, workLinks());
}
function workGuessCandidates() {
  const prs = openWorkAdapter === adapter ? (openWorkData?.prs ?? []) : [];
  if (!workGuessModule || !prs.length) return 0;
  return workGuessModule.unguessed(prs, state.lanes, state.tasks, workLinks())
    .length;
}
// 推定した PR を PBI 行に「PR n（推定）」で見せる。押すと一覧を開く。たたんだ行・発表中は出さない。
function paintWorkGuessChips() {
  for (const old of $("#board").querySelectorAll(".pr-guess-chip"))
    old.remove();
  const byLane = new Map();
  for (const [number, g] of workGuesses())
    byLane.set(g.lane, [...(byLane.get(g.lane) || []), [number, g.reason]]);
  for (const [laneId, found] of byLane) {
    const numbers = found.map(([n]) => n),
      guessed = found.some(([, reason]) => reason !== "human");
    const context = $("#board").querySelector(
      `[data-pbi-row="${CSS.escape(laneId)}"] .pbi-context`,
    );
    if (!context) continue;
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "pr-guess-chip";
    chip.dataset.openWork = "";
    chip.textContent = `PR ${numbers.length}${guessed ? "（推定）" : ""}`;
    chip.setAttribute(
      "aria-label",
      `この PBI の作業${guessed ? "と推定した" : "として結び付けた"}、Issue なしの PR ${numbers.length} 件（${numbers.map((n) => "#" + n).join("、")}）。一覧を開く`,
    );
    context.querySelector(".pbi-assignees")?.before(chip);
  }
}
async function saveWorkLink(select) {
  const source = adapter,
    pr = Number(select.dataset.workLink),
    pbi = select.value === "none" ? null : Number(select.value);
  if (!source?.saveWorkLink || workLinkBusy) return;
  workLinkBusy = true;
  workTraceMessage = "保存しています…";
  renderOpenWorkList();
  try {
    const data = await source.saveWorkLink(pr, pbi);
    if (source === adapter && validWorkTrace(data)) {
      workTrace = { links: data.links, ai: data.ai === true };
      workTraceAdapter = source;
      workTraceMessage = `#${pr} を${pbi === null ? "どの PBI にも結び付けない" : ` #${pbi} に結び付ける`}よう直しました。`;
    }
  } catch (e) {
    // 結果が分からないときも自動では送り直さない（開き直して確かめてもらう）。
    workTraceMessage = e.message;
  } finally {
    workLinkBusy = false;
    if (source === adapter) paintOpenWork();
    if ($("#open-work-dialog")?.open) renderOpenWorkList();
  }
}
async function guessWorkWithAi() {
  const source = adapter;
  if (!source?.guessWorkLinks || workLinkBusy) return;
  workLinkBusy = true;
  workTraceMessage = "AI で推定しています…";
  renderOpenWorkList();
  try {
    const data = await source.guessWorkLinks();
    if (source === adapter && validWorkTrace(data)) {
      workTrace = { links: data.links, ai: data.ai === true };
      workTraceAdapter = source;
      workTraceMessage = data.asked
        ? `${data.asked} 件を AI で推定しました。外れていたら「直す…」で選び直せます。`
        : "AI に聞く PR はありませんでした。";
    }
  } catch (e) {
    workTraceMessage = e.message;
  } finally {
    workLinkBusy = false;
    if (source === adapter) paintOpenWork();
    if ($("#open-work-dialog")?.open) renderOpenWorkList();
  }
}
async function refreshCurrentSprint(force = false) {
  // 表示の共有は現在 Sprint があるときだけ使うので、そのときだけ読む（Sprint が無い間は要求を足さない）。
  if (currentSprintNumber()) void loadSharedDisplay();
  void refreshOpenWork();
  void refreshGoalCounts();
  const source = adapter;
  if (!source?.loadCurrentSprint || snapshotPending) return;
  if (currentSprintAdapter !== source) {
    clearCurrentSprint();
    currentSprintAdapter = source;
  }
  const key = currentSprintContext();
  if (currentSprintKey !== key) {
    currentSprintEpoch++;
    currentSprintKey = key;
    currentSprintResult = null;
    currentSprintUntil = 0;
  }
  if (currentSprintFlight) {
    if (currentSprintFlight.key !== key) currentSprintQueued = true;
    paintCurrentSprint();
    return;
  }
  if (!force && currentSprintResult && Date.now() < currentSprintUntil) return;
  const token = { key, epoch: currentSprintEpoch };
  currentSprintFlight = token;
  paintCurrentSprint();
  try {
    const data = await source.loadCurrentSprint();
    if (source !== adapter || token.epoch !== currentSprintEpoch) return;
    if (key !== currentSprintContext()) {
      currentSprintQueued = true;
      return;
    }
    if (
      data?.ok !== true ||
      !["current", "none", "unavailable"].includes(data.status) ||
      !Number.isFinite(Date.parse(data.checkedAt))
    )
      throw Error("invalid_current_sprint");
    if (data.status === "current") {
      const sprint = data.currentSprint,
        start = Date.parse(sprint?.startAt),
        end = sprint?.endAt === null ? null : Date.parse(sprint?.endAt),
        now = Date.now();
      if (
        !Number.isSafeInteger(sprint?.number) ||
        sprint.number < 1 ||
        typeof sprint.title !== "string" ||
        !sprint.title.trim() ||
        sprint.policy !== "sprint-v2-exclusive-jst" ||
        !Number.isFinite(start) ||
        (start + 9 * 3600000) % 86400000 !== 0 ||
        (end !== null &&
          (!Number.isFinite(end) ||
            start >= end ||
            (end + 9 * 3600000) % 86400000 !== 0)) ||
        now < start ||
        (end !== null && now >= end) ||
        !(
          sprint.goal === null ||
          sprint.goal === undefined ||
          (typeof sprint.goal === "string" && sprint.goal.length <= 8002)
        )
      )
        throw Error("invalid_current_sprint");
    } else if (data.currentSprint !== null)
      throw Error("invalid_current_sprint");
    currentSprintResult = data;
    currentSprintUntil = Date.now() + 5 * 60000;
  } catch (error) {
    if (source !== adapter) return;
    if (
      error.code === "scope_not_public" ||
      error.httpStatus === 401 ||
      error.httpStatus === 403
    ) {
      stopPrivateScope(error.message);
      return;
    }
    if (token.epoch !== currentSprintEpoch) return;
    currentSprintResult = { status: "unavailable", currentSprint: null };
    currentSprintUntil = Date.now() + 60000;
  } finally {
    if (currentSprintFlight === token) {
      currentSprintFlight = null;
      paintCurrentSprint();
      // 現在 Sprint が分かった・変わったら、表示する PBI（共有・ADR 032 の戻し）を決め直して描く。
      const sprintNow = currentSprintNumber();
      if (sprintNow && sharedDisplay.state === "idle") void loadSharedDisplay();
      if (!loading && !pickerDraft) {
        const aligned = alignSelectionToSprint();
        if (aligned || sprintNow !== displaySprintSeen) {
          displaySprintSeen = sprintNow;
          resetBoardPage();
          render();
        }
      }
      if (currentSprintQueued) {
        currentSprintQueued = false;
        void refreshCurrentSprint(true);
      }
    }
  }
}
function unestimatedScopeKey() {
  const s = state.scope || {};
  return JSON.stringify([
    s.owner,
    s.repo,
    s.projectNumber,
    s.projectUrl,
    s.viewNumber,
    s.viewFilter,
  ]);
}
// null means target membership is unknown, not a confirmed exclusion.
function estimateTarget(t) {
  if (!t) return null;
  if (
    t.type === "PBI" ||
    t.projectItemId === null ||
    (Number.isSafeInteger(t.subIssueCount) && t.subIssueCount > 0) ||
    t.status === "見送り" ||
    (t.state === "CLOSED" &&
      ["NOT_PLANNED", "DUPLICATE"].includes(t.stateReason))
  )
    return false;
  return t.subIssueCount === 0 &&
    typeof t.projectItemId === "string" &&
    t.projectItemId.length > 0 &&
    state.lanes.some((p) => p.id === t.lane && p.type === "PBI")
    ? true
    : null;
}
function unestimatedEligible(t) {
  return (
    highlightUnestimated &&
    adapter &&
    !snapshotPending &&
    state.scope?.estimateHoursField === true &&
    estimateTarget(t) === true &&
    t.estimateHours === null
  );
}
// SP 未設定の PBI（#102）: U の強調を ON にしている間だけ、公開確認済みで Story points が
// null の PBI 行に静的な枠を付ける。リファインメントで見積もる PBI を 6 行から目で探さないため。
// 0・未取得・非公開・見送り/取消は未設定と断定しない。追加の読取はしない。
function pointsFeature() {
  return (
    !!adapter &&
    ((state.storyPoints && Object.hasOwn(state.storyPoints, "values")) ||
      typeof adapter.loadStoryPoints === "function")
  );
}
function pointsUnsetEligible(lane) {
  return (
    highlightUnestimated &&
    !!adapter &&
    !snapshotPending &&
    state.scope?.estimateHoursField === true &&
    pointsSnapshot === state &&
    lane?.type === "PBI" &&
    !canceledLane(lane) &&
    Object.hasOwn(pointsValues, lane.number) &&
    pointsValues[lane.number] === null
  );
}
function paintPointsUnset() {
  for (const cell of $("#board").querySelectorAll("[data-pbi-row]")) {
    const lane = state.lanes.find((l) => l.id === cell.dataset.pbiRow);
    const active = pointsUnsetEligible(lane);
    cell.classList.toggle("points-unset-highlight", active);
    let cue = cell.querySelector(".points-unset-cue");
    if (active && !cue) {
      cue = document.createElement("span");
      cue.className = "points-unset-cue";
      cue.textContent = "Story points 未設定";
      cell.append(cue);
    } else if (!active) cue?.remove();
  }
}
// 受け入れ条件 未記入の PBI（#132）: U の強調を ON にしている間だけ、#129 の「未記入」を出している
// Demo goal 欄に SP 未設定と同じ静的な枠を付ける。リファインメントで埋める欄を U 一つで全部見せるため。
// 対象の判定は #129 の goalMissing と同じで、サンプル・共有スナップショット・見送り/取消には付けない。
function paintGoalMissing() {
  for (const cell of $("#board").querySelectorAll(".goal-cell")) {
    const active =
      highlightUnestimated &&
      !!adapter &&
      !snapshotPending &&
      !!cell.querySelector(".goal-missing");
    cell.classList.toggle("goal-missing-highlight", active);
  }
}
// 子タスクが 0 件の PBI（#136）: U の強調を ON にしている間だけ、GitHub の sub-issue 件数が
// 0 と読めた PBI 行に「未分解」の文字を出す。プランニングで分解し忘れた PBI を Sprint 前に見つけるため。
// 件数が読めない（関係の取得失敗）・行に作業が見えている・Close 済み・見送り/取消の PBI には付けない。
// SP 未設定と同じ枠だけだと区別できないので、枠ではなく見える文字にする。追加の読取はしない。
function undecomposedEligible(lane) {
  return (
    highlightUnestimated &&
    !!adapter &&
    !snapshotPending &&
    state.scope?.estimateHoursField === true &&
    lane?.type === "PBI" &&
    lane.state !== "CLOSED" &&
    !canceledLane(lane) &&
    lane.subIssueCount === 0 &&
    !state.tasks.some((t) => t.lane === lane.id)
  );
}
function paintUndecomposed() {
  for (const cell of $("#board").querySelectorAll("[data-pbi-row]")) {
    const lane = state.lanes.find((l) => l.id === cell.dataset.pbiRow);
    const active = undecomposedEligible(lane);
    let cue = cell.querySelector(".undecomposed-cue");
    if (active && !cue) {
      cue = document.createElement("span");
      cue.className = "undecomposed-cue";
      cue.title = "子タスクがまだ 1 件もありません。＋タスクで作れます";
      cue.textContent = "未分解";
      const detail = document.createElement("span");
      detail.className = "undecomposed-detail";
      detail.textContent = "（子タスク 0 件）";
      cue.append(detail);
      const context = cell.querySelector(".pbi-context");
      context?.insertBefore(cue, context.querySelector(".pbi-assignees"));
    } else if (!active) cue?.remove();
  }
}
// 子タスクが全て終わったのに PBI が Done でない行（#311）: PBI の Status を完了へ動かし忘れると、
// その SP がベロシティ・バーンダウン・レビュー用まとめの完了に入らず、レビュー直前に慌てて直すため。
// GitHub の sub-issue 件数と、ボードに読めた直接の子（parentId がこの PBI）の件数が一致し、
// その全てが Done 列か見送り/取消のときだけ出す（1 件でも読めていない子があれば推測で出さない）。
// U の強調とは別に常に出し、全画面の閲覧モードでも読める。表示だけで Status・Issue は変えない。
function childrenDoneEligible(lane) {
  if (
    !adapter ||
    snapshotPending ||
    lane?.type !== "PBI" ||
    lane.state === "CLOSED" ||
    canceledLane(lane) ||
    statusColumn(lane.status) === "Done" ||
    !Number.isSafeInteger(lane.subIssueCount) ||
    lane.subIssueCount < 1
  )
    return false;
  const children = state.tasks.filter((t) => t.parentId === lane.id);
  return (
    children.length === lane.subIssueCount &&
    children.every((t) => statusColumn(t.status) === "Done" || canceledLane(t))
  );
}
function childrenDoneLabel(lane) {
  const checks = typeof lane.body === "string" ? goalChecks(lane.body) : null;
  const rest = !checks
    ? ""
    : !checks.total
      ? "受け入れ条件のチェック項目はありません"
      : checks.done === checks.total
        ? "受け入れ条件は全てチェック済み"
        : `未チェックの受け入れ条件 ${checks.total - checks.done} 件`;
  return `子タスクは全て完了、PBI は未完了です${rest ? `（${rest}）` : ""}。PBI の Status を完了にすると SP がベロシティに入ります`;
}
function paintChildrenDone() {
  for (const cell of $("#board").querySelectorAll("[data-pbi-row]")) {
    const lane = state.lanes.find((l) => l.id === cell.dataset.pbiRow);
    const active = childrenDoneEligible(lane);
    let cue = cell.querySelector(".children-done-cue");
    if (active) {
      if (!cue) {
        cue = document.createElement("span");
        cue.className = "children-done-cue";
        cue.textContent = "子タスク完了";
        const context = cell.querySelector(".pbi-context");
        context?.insertBefore(cue, context.querySelector(".pbi-assignees"));
      }
      const label = childrenDoneLabel(lane);
      cue.title = label;
      cue.setAttribute("role", "img");
      cue.setAttribute("aria-label", `子タスク完了: ${label}`);
    } else cue?.remove();
  }
}
// 表示中の PBI 行の受け入れ条件が全て書かれている（見送り・取消は問わない）。本文が未取得なら断定しない。
function confirmedNoGoalMissing() {
  return [...$("#board").querySelectorAll("[data-pbi-row]")].every((cell) => {
    const lane = state.lanes.find((l) => l.id === cell.dataset.pbiRow);
    if (!lane || lane.type !== "PBI") return false;
    if (canceledLane(lane)) return true;
    return typeof lane.body === "string" && !!goal(lane.body);
  });
}
// 表示中の PBI 行の SP が全て確かめられ、未設定が無い。SP を扱わないボードでは問わない。
function confirmedNoPointsUnset() {
  if (!pointsFeature()) return true;
  if (pointsSnapshot !== state) return false;
  return [...$("#board").querySelectorAll("[data-pbi-row]")].every((cell) => {
    const lane = state.lanes.find((l) => l.id === cell.dataset.pbiRow);
    if (!lane || lane.type !== "PBI") return false;
    if (canceledLane(lane)) return true;
    const value = pointsValues[lane.number];
    return (
      Object.hasOwn(pointsValues, lane.number) &&
      typeof value === "number" &&
      Number.isFinite(value)
    );
  });
}
function confirmedNoUnestimated() {
  if (
    !adapter ||
    loading ||
    snapshotPending ||
    stale ||
    !navigator.onLine ||
    state.scope?.estimateHoursField !== true
  )
    return false;
  const tasks = new Map(state.tasks.map((t) => [t.id, t]));
  // Include every card in the displayed PBI rows, even clipped overflow pages.
  return [...$("#board").querySelectorAll("[data-task]")].every((card) => {
    const task = tasks.get(card.dataset.task),
      target = estimateTarget(task);
    return (
      target === false ||
      (target === true &&
        typeof task.estimateHours === "number" &&
        Number.isFinite(task.estimateHours) &&
        task.estimateHours >= 0)
    );
  });
}
// ツールバーの「＋PBI」（#225、ADR 027）。GitHub に接続し、作成に対応した接続先でだけ出す（サンプル表示では
// 出さない）。全画面の閲覧モード（#100）では CSS で隠す。
function syncPbiCreateButton() {
  const button = $("#pbi-create-open");
  if (button) button.hidden = !(typeof adapter?.createPbi === "function");
}
function syncUnestimatedToggle() {
  syncPbiCreateButton();
  const available = !!adapter && state.scope?.estimateHoursField === true;
  if (
    !available ||
    (unestimatedScope !== null && unestimatedScope !== unestimatedScopeKey())
  ) {
    highlightUnestimated = false;
    unestimatedScope = null;
  }
  const button = $("#highlight-unestimated");
  button.hidden = !available;
  button.disabled = loading || snapshotPending;
  button.setAttribute("aria-pressed", String(highlightUnestimated));
  button.dataset.tooltip = highlightUnestimated
    ? "未見積の強調を解除（U）"
    : "未見積を強調（U）";
}
function paintUnestimatedHighlights() {
  paintDailyHighlights();
  paintDailyTimer();
  $("#board").classList.toggle("unestimated-suspended", document.hidden);
  syncUnestimatedToggle();
  paintCardEstimates();
  paintLaneHours();
  if (adapter) {
    syncAssigneeFilter();
    toolbarSelects?.sync();
  }
  unestimatedObserver?.disconnect();
  const tasks = new Map(state.tasks.map((t) => [t.id, t]));
  for (const card of $("#board").querySelectorAll("[data-task]")) {
    const active = !!unestimatedEligible(tasks.get(card.dataset.task));
    card.classList.toggle("unestimated-highlight", active);
    card.classList.remove("unestimated-visible");
    card.querySelector(".estimate-value").hidden = active;
    let cue = card.querySelector(".unestimated-cue"),
      motion = card.querySelector(".unestimated-motion");
    if (active) {
      if (!cue) {
        cue = document.createElement("span");
        cue.className = "unestimated-cue";
        cue.textContent = "未見積";
        card.querySelector(".task-estimate").append(cue);
      }
      if (!motion) {
        motion = document.createElement("span");
        motion.className = "unestimated-motion";
        motion.setAttribute("aria-hidden", "true");
        card.append(motion);
      }
      if (typeof IntersectionObserver === "function") {
        unestimatedObserver ||= new IntersectionObserver(
          (entries) => {
            for (const entry of entries)
              entry.target.classList.toggle(
                "unestimated-visible",
                entry.target.classList.contains("unestimated-highlight") &&
                  entry.isIntersecting &&
                  entry.intersectionRatio > 0,
              );
          },
          // A clipped/edge-adjacent card can intersect with zero area. A
          // positive threshold also notifies when it scrolls into real view.
          { threshold: [0, 0.001] },
        );
        unestimatedObserver.observe(card);
      } else card.classList.add("unestimated-visible");
    } else {
      cue?.remove();
      motion?.remove();
    }
  }
  paintPointsUnset();
  paintGoalMissing();
  paintUndecomposed();
  paintChildrenDone();
}
const dailyKinds = {
  added: { cue: "追加", label: "前の学校日の後に追加" },
  completed: { cue: "完了", label: "前の学校日の後に完了" },
  moved: { cue: "移動", label: "前の学校日から Status が変化" },
};
const dailyDay = (day) =>
  typeof day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day)
    ? `${Number(day.slice(5, 7))}/${Number(day.slice(8))}`
    : "";
// 停滞（#97）: Doing・Wait の列にあり、前の学校日から遡って STALE 学校日以上同じ Status の付箋。
// サーバーは未完了の作業すべてを数えて返し、列（Doing・Wait だけ）はボードの表示で決める。
const staleColumns = new Set(["Doing", "Wait"]);
function dailyStaleOf(card) {
  const stale = dailyData?.stale,
    id = card.dataset.task;
  // 前の学校日から動いた付箋は停滞と数えない（印と集計を食い違わせない）。
  if (
    !stale ||
    !dailyData.changes ||
    Object.hasOwn(dailyData.changes, id) ||
    !staleColumns.has(card.closest(".task-cell")?.dataset.status)
  )
    return null;
  return Object.hasOwn(stale, id) ? stale[id] : null;
}
function dailyAvailable() {
  return (
    !!adapter && !snapshotPending && state.scope?.estimateHoursField === true
  );
}
function syncDailyToggle() {
  const available = !!adapter && state.scope?.estimateHoursField === true;
  if (
    !available ||
    (dailyScope !== null && dailyScope !== unestimatedScopeKey())
  ) {
    highlightDaily = false;
    dailyScope = null;
    dailyData = null;
    dailyEpoch++;
  }
  const button = $("#highlight-daily");
  button.hidden = !available;
  button.disabled = loading || snapshotPending;
  button.setAttribute("aria-pressed", String(highlightDaily));
  button.dataset.tooltip = highlightDaily
    ? "前の学校日からの変化の強調を解除（Y）"
    : "前の学校日からの変化を強調（Y）";
}
function dailySummaryText() {
  if (!highlightDaily) return "";
  if (dailyData === null) return "前日の観測を読込中…";
  if (dailyData.error) return dailyData.error;
  const day = dailyDay(dailyData.day);
  if (!day) return "前日の観測なし";
  if (!dailyData.changes) return `${day} は未観測`;
  const counts = { moved: 0, completed: 0, added: 0 };
  const cards = [...$("#board").querySelectorAll("[data-task]")];
  const shown = new Set(cards.map((card) => card.dataset.task));
  const stale = cards.filter((card) => dailyStaleOf(card)).length;
  for (const [id, change] of Object.entries(dailyData.changes))
    if (shown.has(id) && Object.hasOwn(counts, change.kind))
      counts[change.kind]++;
  // コメントは Status の変化と別に数える（同じ付箋が両方に入ってよい）。
  const comments = Array.isArray(dailyData.comments)
    ? dailyData.comments.filter((id) => shown.has(id)).length
    : null;
  const parts = [
    ["移動", counts.moved],
    ["完了", counts.completed],
    ["追加", counts.added],
    ["コメント", comments],
    ["停滞", stale],
  ]
    .filter(([, n]) => n)
    .map(([word, n]) => `${word}${n}`);
  // コメントを読めなかったときは 0 件と断定しない。
  const unknown = comments === null ? "・コメントは読めません" : "";
  return parts.length
    ? `${day}→ ${parts.join("・")}${unknown}`
    : comments === null
      ? `${day}から Status の変化なし${unknown}`
      : `${day}から変化なし`;
}
function paintDailyHighlights() {
  syncDailyToggle();
  // 操作バーは折りたためるので、集計は常に見える PBI 列の見出しに出す。
  const head = $("#board").querySelector(".board-head .cell");
  let summary = $("#board").querySelector(".daily-summary");
  const text = dailySummaryText();
  if (text && head && !summary) {
    summary = document.createElement("span");
    summary.className = "daily-summary";
    summary.setAttribute("role", "status");
    const count = head.querySelector(":scope > span:not([class])");
    if (count) count.before(summary);
    else head.append(summary);
  }
  if (summary) {
    summary.textContent = text;
    summary.hidden = !text;
    summary.title = text;
  }
  paintBoardTotals();
  const changes =
    highlightDaily && dailyAvailable() && dailyData?.changes
      ? dailyData.changes
      : null;
  const commented = new Set(
    changes && Array.isArray(dailyData.comments) ? dailyData.comments : [],
  );
  const day = dailyDay(dailyData?.day);
  paintNewComments();
  const tasks = new Map(state.tasks.map((t) => [t.id, t]));
  for (const card of $("#board").querySelectorAll("[data-task]")) {
    const change =
      changes && Object.hasOwn(changes, card.dataset.task)
        ? changes[card.dataset.task]
        : null;
    const kind = change && dailyKinds[change.kind];
    const comment = commented.has(card.dataset.task);
    card.classList.toggle("daily-changed", !!kind || comment);
    // コメントの印は吹き出しを強調して「新」を添える（4 件のセルでも見える下段に収める）。
    // 吹き出しが無い（件数を読めていない）付箋だけ、語の印を置く。
    const commentLabel = `前の学校日の後に新しいコメント（${day} より後）`;
    const bubble = card.querySelector(".task-comments");
    if (bubble) {
      bubble.dataset.label ??= bubble.getAttribute("aria-label") ?? "";
      bubble.classList.toggle("daily-comment", comment);
      let mark = bubble.querySelector(".daily-comment-new");
      if (!comment) {
        mark?.remove();
        bubble.setAttribute("aria-label", bubble.dataset.label);
        bubble.removeAttribute("title");
      } else {
        if (!mark) {
          mark = document.createElement("span");
          mark.className = "daily-comment-new";
          mark.setAttribute("aria-hidden", "true");
          mark.textContent = "新";
          bubble.prepend(mark);
        }
        bubble.setAttribute(
          "aria-label",
          `${bubble.dataset.label}・${commentLabel}`,
        );
        bubble.title = commentLabel;
      }
    }
    let commentCue = card.querySelector(".daily-comment-cue");
    if (!comment || bubble) commentCue?.remove();
    else {
      if (!commentCue) {
        commentCue = document.createElement("span");
        commentCue.className = "daily-cue daily-comment-cue";
        commentCue.textContent = "コメント";
        card.querySelector(".task-bottom > .person").after(commentCue);
      }
      commentCue.setAttribute("aria-label", commentLabel);
      commentCue.title = commentLabel;
    }
    let cue = card.querySelector(".daily-cue:not(.daily-comment-cue)");
    // 停滞は「動いた」印と重ならない（前の学校日と同じ Status のものだけ）。左の帯は付けない。
    const stale = changes ? dailyStaleOf(card) : null;
    if (stale) {
      card.dataset.dailyKind = "stale";
      if (!cue) {
        cue = document.createElement("span");
        cue.className = "daily-cue";
        card.querySelector(".task-bottom > .person").after(cue);
      }
      const status = tasks.get(card.dataset.task)?.status ?? "同じ Status";
      const label = `${status} のまま ${stale.days} 学校日（${dailyDay(stale.since)} の観測から変化なし）`;
      cue.textContent = `停滞${stale.days}日`;
      cue.setAttribute("aria-label", label);
      cue.title = label;
      continue;
    }
    if (!kind) {
      delete card.dataset.dailyKind;
      cue?.remove();
      continue;
    }
    card.dataset.dailyKind = change.kind;
    if (!cue) {
      cue = document.createElement("span");
      cue.className = "daily-cue";
      card.querySelector(".task-bottom > .person").after(cue);
    }
    const label = `${kind.label}${change.from ? `（${day} は ${change.from}）` : `（${day} の観測に無し）`}`;
    cue.textContent = kind.cue;
    cue.setAttribute("aria-label", label);
    cue.title = label;
  }
}
// 停滞の形が違えば印を出さない（Status の変化の印は残す）。
function validStale(value) {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.values(value).every(
      (v) =>
        v &&
        Number.isSafeInteger(v.days) &&
        v.days > 0 &&
        typeof v.since === "string",
    )
  );
}
async function loadDaily() {
  const epoch = ++dailyEpoch;
  dailyData = null;
  paintDailyHighlights();
  let result;
  try {
    // バーンダウンと同じ読み取り（観測の記録と公開確認）。新しい GitHub 読み取り経路は作らない。
    // comments=1 のときだけ最終コメントの時刻も読む（#81）。バーンダウン表示の読み取りは変えない。
    const response = await fetch("api/burndown?comments=1", {
      cache: "no-store",
    });
    const data = await response.json().catch(() => ({}));
    if (response.status === 401 || response.status === 403)
      result = { error: "前日の観測を表示できません" };
    else if (
      !response.ok ||
      !data?.ok ||
      !data.daily ||
      (data.daily.changes !== null &&
        (typeof data.daily.changes !== "object" ||
          Array.isArray(data.daily.changes))) ||
      (data.daily.comments != null &&
        (!Array.isArray(data.daily.comments) ||
          data.daily.comments.some((id) => typeof id !== "string")))
    )
      result = { error: "前日の観測を読めません" };
    else
      result = {
        ...data.daily,
        comments: data.daily.comments ?? null,
        commentsSince:
          typeof data.daily.commentsSince === "string"
            ? data.daily.commentsSince
            : null,
        stale: validStale(data.daily.stale) ? data.daily.stale : null,
      };
  } catch {
    result = { error: "前日の観測を読めません" };
  }
  if (epoch !== dailyEpoch || !highlightDaily) return;
  dailyData = result;
  paintDailyHighlights();
  announce(`前の学校日からの変化: ${dailySummaryText()}`);
}
// 詳細のコメント一覧の「新着」（#171）。基準は付箋の強調と同じ commentsSince（サーバーの
// dailyCommentSince）だけを使い、手元で計算し直さない。強調が OFF・観測なし・読み込み中・
// 失敗のときは基準が無いので印を付けない（全件を新着にしない）。
function dailyCommentsSince() {
  const since = dailyData?.commentsSince;
  return highlightDaily &&
    dailyAvailable() &&
    dailyData?.changes &&
    typeof since === "string" &&
    Number.isFinite(Date.parse(since))
    ? Date.parse(since)
    : null;
}
function paintNewComments() {
  const since = dailyCommentsSince(),
    label = `前の学校日（${dailyDay(dailyData?.day)}）の後のコメント`;
  for (const article of $("#comments-list").querySelectorAll(
    ".issue-comment",
  )) {
    const at = Date.parse(article.dataset.createdAt ?? "");
    const fresh = since !== null && Number.isFinite(at) && at > since;
    article.classList.toggle("comment-new", fresh);
    let mark = article.querySelector(".comment-new-mark");
    if (!fresh) mark?.remove();
    else {
      if (!mark) {
        mark = document.createElement("span");
        mark.className = "comment-new-mark";
        mark.textContent = "新着";
        article.querySelector("header strong")?.before(mark);
      }
      // 文字の「新着」は見出しの一部として読み上げられる（span の aria-label は読まれないことがある）。
      mark.title = label;
    }
  }
}
function clearUnestimatedHighlights() {
  highlightUnestimated = false;
  unestimatedScope = null;
  paintUnestimatedHighlights();
}
// 返事待ち（#327）: open で担当者が 1 人以上いて、最後のコメントが担当者のだれでもない人（bot を除く）の
// Issue。新着の印（1 学校日で消える）と違い、担当者が返すまで残す。最後のコメントを読めない・
// 担当者を読めないときは出さない（返事待ちと断定しない）。日数は JST の暦日（ボードは学校日の日程を
// 読まないため。学校日にすると返事待ちのたびにバーンダウンの記録を読むことになる）。
const jstDay = (ms) => new Date(ms + 9 * 3600000).toISOString().slice(0, 10);
function awaitingReply(t) {
  const c = t?.lastComment;
  if (!c || typeof c !== "object" || t.state !== "OPEN" || c.bot !== false)
    return null;
  const at = Date.parse(c.at);
  if (!Number.isFinite(at) || (c.login !== null && typeof c.login !== "string"))
    return null;
  const people = Array.isArray(t.assignees) ? t.assignees : [];
  if (!people.length || people.some((p) => typeof p?.login !== "string"))
    return null;
  const login = c.login?.toLowerCase();
  if (login && people.some((p) => p.login.toLowerCase() === login)) return null;
  const days = Math.max(
    0,
    Math.round(
      (Date.parse(jstDay(Date.now())) - Date.parse(jstDay(at))) / 86400000,
    ),
  );
  return { login: c.login, days };
}
const replyWaitDays = (wait) => (wait.days ? `${wait.days}日` : "今日");
function replyWaitText(wait) {
  return `返事待ち（担当者以外${wait.login ? ` @${wait.login} ` : ""}の最後のコメントから${wait.days ? ` ${wait.days}日` : "今日"}）`;
}
// コメントがある作業だけ吹き出しと件数を出す（#72）。0 件・読めていないときは何も置かない。
// 返事待ち（#327）は吹き出しに注意色の点を添え、読み上げに足す（件数を読めなくても吹き出しを置く）。
function commentBubble(t) {
  const n = t.commentCount,
    counted = Number.isSafeInteger(n) && n >= 1,
    wait = awaitingReply(t);
  if (!counted && !wait) return "";
  const label = [
    counted ? `コメント ${n}件` : "",
    wait ? replyWaitText(wait) : "",
  ]
    .filter(Boolean)
    .join("・");
  return `<span class="task-comments"${wait ? ' data-awaiting-reply="true"' : ""} role="img" aria-label="${esc(label)}">${iconMarkup("comment")}${counted ? `<span aria-hidden="true">${n > 99 ? "99+" : n}</span>` : ""}</span>`;
}
// PBI 行の返事待ち（#327）。PBI 行は付箋より横幅があるので、日数まで文字で出す。
function pbiReplyWait(l) {
  const wait = awaitingReply(l);
  return wait
    ? `<span class="pbi-reply-wait" role="img" aria-label="${esc(replyWaitText(wait))}"><span aria-hidden="true">返事待ち ${replyWaitDays(wait)}</span></span>`
    : "";
}
// オープンな PR がある作業だけ PR の印を出す（#333）。デイリーで「レビュー待ちの PR」を付箋から拾うため。
// ドラフトだけならドラフトの印にする。0 件・読めていないときは何も置かない（0 と断定しない）。
function linkedPrMark(t) {
  const p = t.linkedPrs;
  if (
    !p ||
    !Number.isSafeInteger(p.open) ||
    !Number.isSafeInteger(p.draft) ||
    p.open < 0 ||
    p.draft < 0
  )
    return "";
  if (p.open + p.draft < 1) return "";
  // 件数は読み上げだけで伝え、付箋には印だけを置く（4 件のセル・3 人担当・99+ でも avatar を削らない）。
  const label = `オープンな PR ${p.open}件・ドラフト ${p.draft}件${p.more === true ? "（ほかにもある可能性）" : ""}`;
  const kind = p.open > 0 ? "open" : "draft";
  return `<span class="task-prs" data-kind="${kind}" role="img" aria-label="${label}">${iconMarkup(kind === "open" ? "git-pull-request" : "git-pull-request-draft")}</span>`;
}
// 題の主題（2026-12-09、ADR 033）。題は「主題：説明」の形で書く決まりなので、最初の「：」（半角は「: 」）の前を
// 主題として強く、後ろの説明を小さく薄く出す（文字が多いと読む負荷が大きい）。主題が長すぎる（25 文字以上）・
// 説明が空・「：」が無い題は分けない（長い題はカードの行数で切れ、全文は開いたときに読める）。
// 題そのもの（GitHub の Issue の題）は変えない。読み元が変わっても題の文字列だけで決まる。
function titleParts(title) {
  const text = String(title ?? "");
  const match = /^(.+?)(：|:\s)(.*)$/su.exec(text);
  if (!match) return null;
  const topic = match[1].trim(),
    rest = match[3].trim();
  if (!topic || !rest || [...topic].length > 24) return null;
  return { topic, rest };
}
function titleMarkup(title, cls) {
  const parts = titleParts(title);
  if (!parts) return `<span class="${cls}">${esc(title)}</span>`;
  return `<span class="${cls}" data-topic="true"><span class="title-topic">${esc(parts.topic)}</span><span class="title-rest"><span class="title-sep">：</span>${esc(parts.rest)}</span></span>`;
}
const OPEN_IN_DONE_TEXT = "Issue は Open のまま（Status は完了）";
// Sprint 違いのタスク（#292）。ボードは選んだ Sprint の PBI の子なら、タスク自身の milestone が空・別でも
// PBI 行に出すが、バーンダウンとまとめはタスク自身の milestone で数える（ADR 022）。そのずれを付箋で示し、
// 詳細の Sprint の付け替え（#186）の初期値を PBI の Sprint にする。書き換えは人が「変更する」で行う。
// 「すべての Sprint」・PBI に milestone が無い・タスクの milestone が読めない形のときは断定しない。
function sprintMismatch(t) {
  const selected = state.scope?.selectedMilestone;
  if (!t || !Number.isSafeInteger(selected) || selected <= 0) return null;
  const pbi = state.lanes.find((l) => l.id === t.lane)?.milestone;
  if (!pbi || pbi.number !== selected) return null;
  const m = t.milestone;
  if (m === null) return { pbi, task: null };
  if (!m || !Number.isSafeInteger(m.number) || m.number === selected)
    return null;
  return { pbi, task: m };
}
const sprintName = (m) => (m ? m.title || `#${m.number}` : "Sprint なし");
function sprintMismatchText(mismatch) {
  return `親 PBI と Sprint が違う（タスクは ${sprintName(mismatch.task)}、PBI は ${sprintName(mismatch.pbi)}）`;
}
// 滞留（2026-12-07）。Doing・Wait の付箋が今の Status になってからの経過を、GitHub の Project の
// Status 値の更新時刻（statusSince）から出す。人には入力させない。土日（JST）は数えない（月曜の朝に
// 全部が赤くならないように）。24 時間で「1d」、48 時間以上で枠を強い色に。保存中・読めない時刻は出さない。
const STALE_COLUMNS = new Set(["Doing", "Wait"]);
function weekdayHoursSince(since, now = Date.now()) {
  const start = Date.parse(since);
  if (!Number.isFinite(start) || start > now) return null;
  const HOUR = 3600000,
    JST = 9 * HOUR;
  let hours = 0;
  // 日単位で足す（1 日の中は時間で）。99 日を超えたら打ち切る。
  for (let t = start; t < now;) {
    const local = new Date(t + JST),
      dayEnd =
        Date.UTC(
          local.getUTCFullYear(),
          local.getUTCMonth(),
          local.getUTCDate() + 1,
        ) - JST,
      until = Math.min(dayEnd, now),
      weekday = local.getUTCDay();
    if (weekday !== 0 && weekday !== 6) hours += (until - t) / HOUR;
    t = until;
    if (hours > 24 * 99) break;
  }
  return hours;
}
function staleAge(t) {
  if (
    !STALE_COLUMNS.has(statusColumn(t.status)) ||
    typeof t.statusSince !== "string" ||
    issueSaves.has(t.id)
  )
    return null;
  const hours = weekdayHoursSince(t.statusSince);
  if (hours === null || hours < 24) return null;
  return { days: Math.floor(hours / 24), strong: hours >= 48 };
}
function staleAgeMark(t, age) {
  if (!age) return "";
  const label = `${t.status} のまま ${age.days} 日（土日を除く。GitHub の Status の更新から）`;
  return `<span class="stale-age" role="img" aria-label="${esc(label)}">${age.days}d</span>`;
}
function card(t) {
  const { kind } = issueTypeStyle(t.type);
  const label = typeof t.type === "string" && t.type ? t.type : "未設定";
  const estimate = cardEstimate(t),
    job = issueSaves.get(t.id),
    saving = job?.phase === "posting",
    saveMessage = saving ? "保存中…" : job ? "保存結果の確認が必要です" : "",
    // Done 列なのに Issue が Open（#259）。再開（#253）や GitHub 側の操作で残った付箋を、
    // 詳細を開かなくても気づけるようにする。枠を破線にするだけで配置は変えず、読み上げと
    // 使い方の説明で同じことを文字でも伝える（付箋に title は付けない契約）。Status は推測で変えない。
    openInDone = t.state === "OPEN" && statusColumn(t.status) === "Done",
    mismatch = sprintMismatch(t),
    wait = awaitingReply(t),
    age = staleAge(t);
  return `<article class="task type-${kind}${age?.strong ? " is-stale" : ""}" data-issue-type="${esc(label)}" aria-label="Issue type: ${esc(label)}${openInDone ? ` / ${OPEN_IN_DONE_TEXT}` : ""}${mismatch ? ` / ${esc(sprintMismatchText(mismatch))}` : ""}${wait ? ` / ${esc(replyWaitText(wait))}` : ""}${saveMessage ? ` / ${esc(saveMessage)}` : ""}"${openInDone ? ` data-open-in-done="true"` : ""} aria-busy="${saving}" data-save-state="${job ? (saving ? "posting" : "failed") : "idle"}" draggable="${canDragTask(t)}" data-task="${esc(t.id)}"><div class="task-top"><span class="task-issue-number">${esc(issueLabel(t))}</span></div><button class="task-title" data-open="${esc(t.id)}">${titleMarkup(t.title, "task-title-text")}</button><div class="task-bottom"><span class="person" aria-label="担当者: ${esc(person(t))}">${assigneeAvatars(t, false)}</span>${staleAgeMark(t, age)}${mismatch ? '<span class="sprint-mismatch-cue" aria-hidden="true">Sprint違い</span>' : ""}${linkedPrMark(t)}${commentBubble(t)}<button type="button" class="task-estimate" data-edit-hours="${esc(t.id)}" data-state="${estimate.state}" aria-label="${esc(estimateButtonLabel(t, estimate))}"${boardEstimateEditable("Task", t) ? "" : ' aria-disabled="true" tabindex="-1"'}><span class="estimate-value">${esc(estimate.text)}</span></button></div></article>`;
}
// Fit only the presentation, never the Issue title. If the available area is
// genuinely too small at 11px, expose whole scrollable lines (and the drawer).
function fitCardTitles() {
  for (const button of document.querySelectorAll(".goal-text")) {
    const parent = button.parentElement;
    const css = getComputedStyle(parent);
    const line = parseFloat(getComputedStyle(button).lineHeight);
    // 受け入れ条件のチェックの行（#191）を除いた高さで、本文を整数行にそろえる。
    const checks = parent.querySelector(".goal-checks");
    const checksHeight = checks
      ? checks.getBoundingClientRect().height +
        parseFloat(getComputedStyle(checks).marginBottom)
      : 0;
    const available =
      parent.clientHeight -
      parseFloat(css.paddingTop) -
      parseFloat(css.paddingBottom) -
      checksHeight;
    button.style.maxHeight = `${Math.max(0, Math.floor(available / line)) * line}px`;
  }
  for (const button of document.querySelectorAll(".pbi-title")) {
    const text = button.querySelector(".pbi-title-text");
    if (!text) continue;
    text.style.maxHeight = "none";
    const css = getComputedStyle(button);
    const line = parseFloat(css.lineHeight);
    const available =
      button.getBoundingClientRect().height -
      parseFloat(css.paddingTop) -
      parseFloat(css.paddingBottom);
    text.style.maxHeight = `${Math.max(0, Math.floor((available + 0.05) / line)) * line}px`;
  }
  // Batch geometry reads and font writes: one layout per size, not per card.
  const entries = [...document.querySelectorAll(".task-title")]
    .map((button) => ({
      button,
      text: button.querySelector(".task-title-text"),
    }))
    .filter(
      ({ button, text }) => text && button.clientHeight && button.clientWidth,
    );
  // Done の付箋は脇役なので 1px 小さく始める（Doing・Wait を目に入りやすくする）。下限 11px は同じ。
  const base = window.innerWidth >= 2300 ? 14 : 12;
  for (const entry of entries) {
    entry.size = entry.button.closest('.task-cell[data-status="Done"]')
      ? base - 1
      : base;
    entry.text.style.maxHeight = "none";
    entry.button.style.fontSize = `${entry.size}px`;
  }
  let shrinking = entries;
  while (shrinking.length) {
    shrinking = shrinking.filter(
      ({ button, text, size }) =>
        size > 11 && text.scrollHeight > button.clientHeight + 0.5,
    );
    for (const entry of shrinking) {
      entry.size -= 0.5;
      entry.button.style.fontSize = `${entry.size}px`;
    }
  }
  const dimensions = entries.map(({ button, text }) => {
    const lineHeight = parseFloat(getComputedStyle(button).lineHeight);
    return {
      button,
      text,
      height:
        Math.max(0, Math.floor((button.clientHeight + 0.01) / lineHeight)) *
        lineHeight,
    };
  });
  for (const { text, height } of dimensions)
    text.style.maxHeight = `${height}px`;
  const overflow = dimensions.map(({ button, text, height }) => ({
    button,
    overflow: text.scrollHeight > height + 1,
  }));
  for (const item of overflow)
    item.button.classList.toggle("title-overflow", item.overflow);
}
// 検索が「123」「#123」だけなら Issue 番号として読む（#178）。デイリーやリファインメントでは番号で
// 話が出るため。その番号のタスクと、その番号の PBI の作業に絞る。番号に当たる作業が無ければ
// 従来の文字一致へ戻す（「2026」のように題名の数字を探す使い方を壊さない）。
function issueNumberQuery(q) {
  const m = /^#?(\d{1,9})$/.exec(q);
  return m ? Number(m[1]) : null;
}
function matching() {
  const q = $("#search").value.trim().toLocaleLowerCase(),
    a = $("#assignee-filter").value;
  const lanes = selectedLanes(),
    ids = new Set(lanes.map((l) => l.id));
  const inView = state.tasks.filter(
    (t) =>
      ids.has(t.lane) &&
      (!a ||
        (a === UNASSIGNED
          ? unassignedTask(t)
          : t.assignees
            ? t.assignees.some((p) => p.login === a)
            : t.assignee === a)),
  );
  if (!q) return inView;
  const number = issueNumberQuery(q);
  if (number !== null) {
    const lane = lanes.find((l) => l.number === number);
    const byNumber = inView.filter(
      (t) => t.number === number || (lane && t.lane === lane.id),
    );
    if (byNumber.length) return byNumber;
  }
  // ラベル名（#334）にも当てる。`claimed` や `bug` で付箋を絞れるようにする。
  return inView.filter((t) =>
    `${t.title} ${t.body} ${state.lanes.find((l) => l.id === t.lane)?.title} ${(Array.isArray(t.labels) ? t.labels : []).map((l) => l.name).join(" ")}`
      .toLocaleLowerCase()
      .includes(q),
  );
}
function markFresh() {
  lastReadError = "";
  snapshotPending = state.readState?.kind === "snapshot";
  saveBlocked = snapshotPending;
  if (!editorOutcome) $("#detail-error").hidden = true;
  stale = snapshotPending;
  lastReceivedAt = new Date().toISOString();
}
function focusSelector(element) {
  if (element?.matches?.("[data-cell-step]")) {
    const key = element.closest(".task-cell").querySelector(".cell-viewport")
      .dataset.cellKey;
    return `[data-cell-key="${CSS.escape(key)}"] + .cell-navigation [data-cell-step="${element.dataset.cellStep}"]`;
  }
  if (element?.matches?.("[data-lane-move]"))
    return `[data-lane-move="${element.dataset.laneMove}"][data-lane-id="${CSS.escape(element.dataset.laneId)}"]`;
  for (const key of [
    "data-open",
    "data-pbi",
    "data-cell-key",
    "data-edit-hours",
    "data-edit-points",
  ]) {
    const value = element?.getAttribute?.(key);
    if (value) return `[${key}="${CSS.escape(value)}"]`;
  }
  return null;
}
function renderInitial() {
  delete $("#board").dataset.displayScope;
  $("#choose-pbis").textContent = "▦ PBI";
  $("#board").classList.remove("overview");
  $("#board").style.height = "100%";
  $("#board-scroll").classList.remove("overview-scroll");
  $("#assignee-filter").innerHTML = '<option value="">担当者：全員</option>';
  $("#assignee-filter").disabled = true;
  $("#milestone-filter").replaceChildren();
  $("#milestone-filter").hidden = true;
  toolbarSelects?.close();
  toolbarSelects?.sync();
  $("#sync-warning").hidden = true;
  const height = $("#board-scroll").clientHeight;
  $("#board").style.setProperty("--rows", 6);
  $("#board").style.setProperty("--row-height", `${(height - 44) / 6}px`);
  $("#board").setAttribute("aria-busy", String(initialLoading));
  $("#board").classList.toggle("is-loading", initialLoading);
  $("#board").innerHTML =
    `<div class="board-row board-head" role="row">${["PBI", ...columns, "Demo goal"].map((name) => `<div class="cell" role="columnheader">${name}</div>`).join("")}</div>` +
    Array.from(
      { length: 6 },
      () =>
        `<div class="board-row skeleton-row" aria-hidden="true">${Array.from({ length: 6 }, (_, col) => `<div class="cell">${col === 0 || col === 5 ? '<div class="skeleton-line"></div><div class="skeleton-line short"></div>' : '<div class="skeleton-grid"><div class="skeleton-note"></div><div class="skeleton-note"></div></div>'}</div>`).join("")}</div>`,
    ).join("");
  $("#empty").hidden = false;
  $("#empty-message").textContent = initialLoading
    ? initialSlow
      ? "GitHubの応答を待っています。通常より時間がかかっています…"
      : "GitHubから読み込み中…"
    : connectionError || "GitHubに接続できません。もう一度読み込んでください。";
  $("#retry-load").hidden = initialLoading;
  $("#connection").textContent = initialLoading
    ? "GitHubから読み込み中…"
    : "接続できません · 再試行できます";
  $("#choose-pbis").disabled = true;
  $("#pagination").hidden = true;
}
function beginConnection() {
  initialLoading = true;
  initialSlow = false;
  connectionError = "";
  clearTimeout(initialTimer);
  initialTimer = setTimeout(() => {
    initialSlow = true;
    if (!adapter && initialLoading) render();
  }, 7000);
  render();
}
function syncAssigneeFilter() {
  const select = $("#assignee-filter");
  // D で計っている間は、再読み込み・接続し直しで絞り込みが「全員」に戻っても話している人を
  // 選び直す（#148）。戻さないと、話している途中の人が送られた（話し終えた）扱いになる。
  let chosen = select.value;
  if (dailySpeakerToRestore !== null) {
    chosen = dailySpeakerToRestore;
    dailySpeakerToRestore = null;
  } else if (select.disabled && dailyTimer?.speaker)
    chosen = dailyTimer.speaker;
  select.disabled = false;
  const users = new Map(
    [
      ...(state.assigneeOptions || []),
      ...[...state.lanes, ...state.tasks].flatMap((i) => i.assignees || []),
    ].map((a) => [a.login, a]),
  );
  if (chosen && chosen !== UNASSIGNED && !users.has(chosen))
    users.set(chosen, { login: chosen, name: chosen + "（現在の候補外）" });
  const hours = assigneeHours();
  const html =
    '<option value="">担当者：全員</option>' +
    [...users.values()]
      .map((a) => {
        const h = assigneeHoursText(hours.get(a.login));
        return `<option value="${esc(a.login)}" data-login="${esc(a.login)}" data-avatar="${esc(a.avatarUrl || "")}"${h ? ` data-hours="${esc(h)}"` : ""}>${esc(a.name || a.login)}</option>`;
      })
      .join("") +
    // 表示中の PBI に担当者の居ない作業があるときだけ出す（選んでいる間は残す、#127）。
    (chosen === UNASSIGNED || unassignedOnBoard()
      ? (() => {
          const h = assigneeHoursText(hours.get(UNASSIGNED));
          return `<option value="${UNASSIGNED}" data-symbol="○"${h ? ` data-hours="${esc(h)}"` : ""}>未割り当て</option>`;
        })()
      : "");
  if (select.innerHTML !== html) select.innerHTML = html;
  if (select.value !== chosen) select.value = chosen;
}
// Session-only viewport state. Keys are stamped on rendered DOM, so a scope
// change cannot accidentally save the old cell position under the new scope.
const cellPositions = new Map();
const cellDimensions = new WeakMap();
function cellKey(lane, column) {
  return JSON.stringify([
    displayScope(),
    $("#search").value.trim(),
    $("#assignee-filter").value,
    lane,
    column,
  ]);
}
function rememberCell(port, explicit = false) {
  if (!port.isConnected || !port.clientHeight) return;
  const dimensions = cellDimensions.get(port);
  // Resize changes the old DOM before ResizeObserver calls render. Keep the
  // last pre-resize anchor instead of recapturing it in already changed geometry.
  if (
    !explicit &&
    dimensions &&
    (dimensions.height !== port.clientHeight ||
      dimensions.width !== port.clientWidth)
  )
    return;
  const bounds = port.getBoundingClientRect();
  const anchors = [...port.querySelectorAll("[data-task]")]
    .map((card) => ({
      id: card.dataset.task,
      rect: card.getBoundingClientRect(),
    }))
    .filter(
      ({ rect }) =>
        rect.bottom > bounds.top + 1 && rect.top < bounds.bottom - 1,
    )
    .map(({ id, rect }) => ({
      id,
      offset: (rect.top - bounds.top) / port.clientHeight,
    }));
  cellPositions.delete(port.dataset.cellKey);
  cellPositions.set(port.dataset.cellKey, {
    anchors,
    position: port.scrollTop / port.clientHeight,
  });
  if (cellPositions.size > 200)
    cellPositions.delete(cellPositions.keys().next().value);
}
function updateCellRange(port) {
  const cell = port.closest(".task-cell"),
    total = Number(port.dataset.total);
  const columns = 2,
    rows = Number(port.dataset.capacity || 4) / columns,
    half = port.clientHeight / rows;
  const first = Math.min(
    total,
    Math.floor((port.scrollTop + 1) / half) * 2 + 1,
  );
  const last = Math.min(
    total,
    Math.ceil((port.scrollTop + port.clientHeight - 1) / half) * 2,
  );
  cell.querySelector(".cell-range").textContent = `${first}–${last} / ${total}`;
  cell.querySelector('[data-cell-step="-1"]').disabled = port.scrollTop < 1;
  cell.querySelector('[data-cell-step="1"]').disabled =
    port.scrollTop + port.clientHeight >= port.scrollHeight - 1;
}
function restoreCells() {
  for (const port of document.querySelectorAll(".cell-viewport")) {
    const saved = cellPositions.get(port.dataset.cellKey);
    if (saved) {
      const bounds = port.getBoundingClientRect();
      const anchor = saved.anchors.find(({ id }) =>
        port.querySelector(`[data-task="${CSS.escape(id)}"]`),
      );
      if (anchor) {
        const card = port.querySelector(
          `[data-task="${CSS.escape(anchor.id)}"]`,
        );
        port.scrollTop +=
          card.getBoundingClientRect().top -
          bounds.top -
          anchor.offset * port.clientHeight;
      } else port.scrollTop = saved.position * port.clientHeight;
    }
    cellDimensions.set(port, {
      height: port.clientHeight,
      width: port.clientWidth,
    });
    rememberCell(port);
    updateCellRange(port);
    port.addEventListener(
      "scroll",
      () => {
        rememberCell(port);
        updateCellRange(port);
      },
      { passive: true },
    );
  }
}
function stepCell(port, step) {
  if (!port) return;
  port.scrollTop =
    (Math.round(port.scrollTop / port.clientHeight) + step) * port.clientHeight;
  rememberCell(port, true);
  updateCellRange(port);
}
function focusCellStart(port) {
  const index = Math.min(
    port.children.length - 1,
    Math.floor((port.scrollTop + 1) / port.clientHeight),
  );
  (port.children[index]?.querySelector("[data-open]") || port).focus({
    preventScroll: true,
  });
}
function revealCard(target) {
  const port = target?.closest(".cell-viewport");
  if (!port) return;
  const page = target.closest(".cell-page");
  const index = [...port.children].indexOf(page);
  const bounds = port.getBoundingClientRect(),
    rect = (target.closest("[data-task]") || target).getBoundingClientRect();
  if (rect.bottom > bounds.top + 1 && rect.top < bounds.bottom - 1) return;
  port.scrollTop = index * port.clientHeight;
  rememberCell(port, true);
  updateCellRange(port);
}
function renderAfterAsyncChange() {
  if (dragged) {
    boardRenderQueued = true;
    return;
  }
  render();
}
// Doing の目安（2026-12-07）。表示中の作業の担当者数 × WIP_PER_PERSON を上限の目安とし、
// 超えたら見出しだけを警告の色にする。誰が多いかは出さない（人ではなく、チームの仕掛かりの量を見る）。
const WIP_PER_PERSON = 2;
function wipGuide(tasks) {
  const people = new Set();
  for (const t of tasks)
    if (statusColumn(t.status))
      for (const p of t.assignees || []) if (p?.login) people.add(p.login);
  const doing = tasks.filter((t) => statusColumn(t.status) === "Doing").length,
    limit = people.size * WIP_PER_PERSON,
    over = limit > 0 && doing > limit;
  return {
    limit,
    over,
    label: `Doing ${doing} 件 · 目安 ${limit} 件（1 人 ${WIP_PER_PERSON} 件 × 担当者 ${people.size} 人）${over ? " · 目安を超えています" : ""}`,
  };
}
function render() {
  boardRenderQueued = false;
  // 読み込み・再取得の終わり（pending など）で押せる状態が変わるので、詳細の欄も合わせる（#195）。
  if ($("#details").open) renderGoalCheckEditor();
  // 一括持ち越し（#272）の対象と押せる状態も、再取得・保存・全画面の出入りに合わせる。
  if ($("#sprint-review-dialog").open) renderSprintCarry();
  if (estimateEditor) queueMicrotask(placeEstimateEditor);
  // 付箋の棚が PBI の題を引き直せるよう知らせる（棚は題が変わったときだけ描き直す）。
  queueMicrotask(() => window.TeamNotes?.boardChanged?.());
  // 上のタブの画面（今・PBI など）も同じ記録から描き直す。
  queueMicrotask(() => window.BoardViews?.boardChanged?.());
  if (dragged) clearDrag();
  syncUnestimatedToggle();
  renderTypeLegend();
  paintCurrentSprint();
  paintUnparented();
  if (!adapter) {
    renderInitial();
    return;
  }
  if (!loading && !pickerDraft) alignSelectionToSprint();
  syncAssigneeFilter();
  if ($("#list-dialog").open) renderIssueList();
  $("#sync-warning").hidden = !stale || !lastReadError || loading;
  $("#sync-warning-message").textContent = lastReadError
    ? `同期できませんでした。前回の表示を保持しています。${lastReadError}`
    : "";
  $("#board").setAttribute("aria-busy", String(loading));
  $("#board").classList.remove("is-loading");
  $("#retry-load").hidden = true;
  const focused = focusSelector(document.activeElement);
  document
    .querySelectorAll(".cell-viewport")
    .forEach((port) => rememberCell(port));
  const milestones = state.scope?.milestones || [];
  $("#milestone-filter").hidden = !adapter || !milestones.length;
  const milestoneOptions =
    '<option value="">既定のビュー範囲</option>' +
    milestones
      .map(
        (m) =>
          `<option value="${esc(m.number)}">${esc(m.title || m.name || m.number)}</option>`,
      )
      .join("");
  if ($("#milestone-filter").innerHTML !== milestoneOptions)
    $("#milestone-filter").innerHTML = milestoneOptions;
  $("#milestone-filter").value = selectedMilestone;
  toolbarSelects?.sync();
  const displayed = selectedLanes(),
    layout = displayLayout();
  // 発表中（#101）は、発表している PBI のあるページを映す。PBI が表示から外れたら発表をやめる。
  if (
    presentLane &&
    (!viewOnly() || !displayed.some((l) => l.id === presentLane))
  )
    stopPresenting(false);
  const present = presentLane;
  if (present) layout.anchorId = present;
  syncPresentToggle();
  $("#choose-pbis").textContent = `▦ ${displayed.length} PBI`;
  $("#choose-pbis").disabled = pending || loading || editMode;
  syncRowsControl(layout);
  const tasks = matching(),
    wip = wipGuide(tasks),
    height = $("#board-scroll").clientHeight,
    paging = boardPage(displayed, layout),
    maxRows = paging.rows,
    pages = Math.max(1, Math.ceil(displayed.length / maxRows));
  page = paging.currentPage;
  const lanes = displayed.slice(page * maxRows, (page + 1) * maxRows),
    overview =
      !present && layout.value === "all" && displayed.length > DEFAULT_ROWS,
    // 検索中・発表中・一覧（すべて）では畳まない（探している付箋が隠れないように）。
    folded = new Set(
      present || overview || $("#search").value.trim()
        ? []
        : lanes
            .filter((l) => !unfoldedLanes.has(l.id) && laneFinished(l.id))
            .map((l) => l.id),
    ),
    boardHeight = overview ? Math.max(height, 44 + lanes.length * 80) : height,
    // 発表中は、ほかの行を題だけの細い帯にし、残りの高さを発表している 1 行へ渡す。
    rowHeight = present
      ? Math.max(80, boardHeight - 44 - (lanes.length - 1) * PRESENT_STRIP)
      : (boardHeight - 44 - folded.size * FOLD_STRIP) /
        Math.max(1, lanes.length - folded.size),
    capacity = overview ? 2 : 4;
  const board = $("#board"),
    scroll = $("#board-scroll");
  board.dataset.displayScope = displayScope();
  board.style.height = overview ? `${boardHeight}px` : "100%";
  board.classList.toggle("overview", overview);
  scroll.classList.toggle("overview-scroll", overview && boardHeight > height);
  if (!overview) scroll.scrollTop = 0;
  board.style.setProperty("--rows", Math.max(1, lanes.length));
  board.style.setProperty("--row-height", `${rowHeight}px`);
  board.classList.toggle("presenting", !!present);
  board.style.gridTemplateRows = present
    ? `44px ${lanes.map((l) => (l.id === present ? "minmax(0, 1fr)" : `${PRESENT_STRIP}px`)).join(" ")}`
    : folded.size
      ? `44px ${lanes.map((l) => (folded.has(l.id) ? `${FOLD_STRIP}px` : "minmax(0, 1fr)")).join(" ")}`
      : "";
  board.classList.toggle("has-folded", folded.size > 0);
  board.classList.toggle("compact", rowHeight < 190);
  board.classList.toggle("dense", rowHeight < 80);
  $("#page-info").textContent =
    `PBI ${displayed.length ? page * maxRows + 1 : 0}–${Math.min((page + 1) * maxRows, displayed.length)} / ${displayed.length}`;
  $("#prev-page").disabled = page === 0;
  $("#next-page").disabled = page === pages - 1;
  $("#pagination").hidden = pages === 1;
  $("#scope-note").textContent = adapter
    ? [
        state.scope?.filterApplied === false || state.filterApplied === false
          ? "注意：GitHubビューの絞り込みは未適用"
          : "",
        ...(state.warnings || []).filter(
          (message) =>
            !message.startsWith(
              "view 16 のフィルターはPBI行に適用しています。",
            ),
        ),
      ]
        .filter(Boolean)
        .join(" · ")
    : "GitHubからの読み込みを待っています。";
  $("#scope-note").hidden = !$("#scope-note").textContent;
  const connectionMessage = !navigator.onLine
    ? "オフライン · 表示は最新未確認"
    : lastReadError
      ? "接続エラー · 表示は最新未確認"
      : state.scope?.filterApplied === false || state.filterApplied === false
        ? "注意：GitHubビューの絞り込みは未適用"
        : "";
  $("#connection").hidden = !connectionMessage;
  $("#connection").textContent = connectionMessage;
  $("#connection").removeAttribute("title");
  const fetched = state.fetchedAt || lastReceivedAt;
  if (connectionMessage && fetched && !Number.isNaN(Date.parse(fetched)))
    $("#connection").textContent +=
      ` · 最終取得 ${new Date(fetched).toLocaleTimeString("ja-JP")}`;
  $("#visible-count").textContent =
    `${tasks.filter((t) => statusColumn(t.status)).length} タスク · 見送り ${tasks.filter((t) => t.status === "見送り").length}`;
  $("#board").innerHTML =
    `<div class="board-row board-head" role="row"><div class="cell" role="columnheader">PBI <span>${displayed.length}</span></div>${columns.map((s) => `<div class="cell${s === "Doing" && wip.over ? " wip-over" : ""}" role="columnheader"><b class="status-chip board-status-label"><i aria-hidden="true" class="status-dot ${s.toLowerCase()}" style="--status-color:${statusColor(targetStatus[s])}"></i>${s}</b><span>${tasks.filter((t) => statusColumn(t.status) === s).length}</span>${s === "Doing" && wip.limit ? `<span class="wip-limit" title="${esc(wip.label)}" aria-label="${esc(wip.label)}">/ 目安 ${wip.limit}</span>` : ""}</div>`).join("")}<div class="cell" role="columnheader">Demo goal</div></div>` +
    lanes
      .map((l) => {
        const own = tasks.filter((t) => t.lane === l.id),
          all = state.tasks.filter(
            (t) => t.lane === l.id && t.status !== "見送り",
          ),
          done = all.filter((t) => t.status === "完了").length;
        const presentClass = folded.has(l.id)
          ? " is-folded"
          : !present
            ? ""
            : l.id === present
              ? ' is-presented" aria-current="true'
              : " is-collapsed";
        const finished = !present && !overview && laneFinished(l.id);
        return `<div class="board-row${presentClass}" role="row"><div class="cell pbi-cell${l.state === "CLOSED" ? " is-closed" : ""}" role="rowheader" data-pbi-row="${esc(l.id)}"><button class="pbi-title" data-pbi="${esc(l.id)}">${titleMarkup(l.title, "pbi-title-text")}</button><div class="pbi-context">${l.state === "CLOSED" ? '<span class="pbi-closed-label">Close済み</span>' : ""}${pbiReplyWait(l)}<div class="pbi-assignees person" aria-label="PBI担当者: ${esc(person(l))}" title="${esc(person(l))}">${assigneeAvatars(l)}<span class="person-name">${esc(person(l))}</span></div><span class="story-points" data-story-points="${esc(l.id)}" hidden></span><button type="button" class="pbi-points-edit" data-edit-points="${esc(l.id)}" hidden>SP</button>${laneMoveButtons(l)}${finished && !folded.has(l.id) ? `<button type="button" class="lane-fold" data-fold-lane="${esc(l.id)}" aria-label="${esc(l.title)} をたたむ（タスクはすべて完了）">たたむ</button>` : ""}${l.state !== "CLOSED" && Number.isSafeInteger(l.number) && l.number > 0 ? `<button type="button" class="pbi-note-add" data-note-for-pbi="${l.number}" aria-label="この PBI の付箋を貼る（#${l.number}）" title="この PBI の付箋を貼る">＋付箋</button>` : ""}${l.state !== "CLOSED" && Number.isSafeInteger(l.number) && l.number > 0 ? `<button type="button" class="pbi-task-add" data-task-for-pbi="${l.number}" aria-label="この PBI の子タスクを作る（#${l.number}）" title="この PBI の子タスクを作る">＋タスク</button>` : ""}</div>${progressMarkup(done, all.length, l.id)}</div>${
          folded.has(l.id)
            ? `<div class="cell fold-cell" role="cell"><button type="button" class="lane-unfold" data-unfold-lane="${esc(l.id)}" aria-expanded="false" aria-label="${esc(l.title)} を開く（タスク ${done} 件すべて完了）"><span class="fold-done">すべて完了 · ${done} 件</span><span class="fold-open" aria-hidden="true">開く ▾</span></button></div>`
            : `${columns
                .map((s) => {
                  const list = own.filter((t) => statusColumn(t.status) === s);
                  const overflow = list.length > capacity;
                  const pages = [];
                  for (let i = 0; i < list.length; i += capacity)
                    pages.push(list.slice(i, i + capacity));
                  const content = overflow
                    ? `<div class="cell-viewport" tabindex="0" aria-label="${esc(l.title)} / ${s} の付箋" data-cell-key="${esc(cellKey(l.id, s))}" data-total="${list.length}" data-capacity="${capacity}">${pages.map((items) => `<div class="task-grid cell-page" data-count="${capacity}">${items.map(card).join("")}</div>`).join("")}</div><div class="cell-navigation"><span class="cell-range"></span><button data-cell-step="-1" aria-label="前の${capacity}件" data-tooltip="前の${capacity}件 · Page Up">↑</button><button data-cell-step="1" aria-label="次の${capacity}件" data-tooltip="次の${capacity}件 · Page Down">↓</button></div>`
                    : `<div class="task-grid" data-count="${list.length}">${list.map(card).join("")}</div>`;
                  return `<div class="cell task-cell" role="cell" data-lane="${esc(l.id)}" data-status="${s}">${content}</div>`;
                })
                .join(
                  "",
                )}<div class="cell goal-cell" role="cell">${l.id === present ? presentedGoalButton(l) : goalButton(l)}</div>`
        }</div>`;
      })
      .join("");
  restoreCells();
  paintOpenWork();
  paintUnestimatedHighlights();
  // 同梱 SP は管理中の PBI 全部の値を持つので、ページ外も写す（まとめ・見出しの合計がページ送りに
  // 左右されない）。個別読み取りは読み取り量を増やさないよう表示中ページだけ。
  loadStoryPoints(
    state.storyPoints && Object.hasOwn(state.storyPoints, "values")
      ? displayed
      : lanes,
  );
  $("#burndown-open").hidden = state.scope?.estimateHoursField !== true;
  renderHoursInput();
  fitCardTitles();
  paintBoardVelocityCut();
  if (focused) document.querySelector(focused)?.focus({ preventScroll: true });
  $("#empty").hidden = !connectionError && tasks.length !== 0;
  $("#empty-message").textContent =
    connectionError ||
    (displayed.length
      ? "一致するタスクはありません。操作から検索条件を変更できます。"
      : "表示するPBIがありません。操作 →「管理するPBI」で選択できます。");
  $("#deferred-count").textContent = tasks.filter(
    (t) => t.status === "見送り",
  ).length;
  $("#unmapped-count").textContent = tasks.filter(
    (t) =>
      (!statusColumn(t.status) || !state.lanes.some((l) => l.id === t.lane)) &&
      t.status !== "見送り",
  ).length;
}
// Adapter contract: load() -> snapshot; saveIssue({kind,id,patch,expectedRevision})
// -> canonical issue (with revision). Reject with code CONFLICT on stale revisions.
// A real adapter owns authentication/server validation; this demo never stores tokens.
let saveBlocked = false,
  confirmedSaveEpoch = 0,
  mutationEpoch = 0;
// 全画面（F）は閲覧モード（#100）。デイリーで画面を映している間の誤操作で Status・見積・本文を
// 書き換えないよう、ドラッグ・ボード上の数値入力・詳細の書き込みを止め、読むだけにする。
// 下書きは捨てずに隠すだけで、全画面を抜ければ同じ下書きのまま編集を続けられる。
function viewOnly() {
  return !!document.fullscreenElement;
}
function canDragTask(t) {
  return !!(
    adapter &&
    !viewOnly() &&
    t &&
    !pending &&
    !scopeSwitchPending &&
    !snapshotPending &&
    !saveBlocked &&
    t.projectItemId !== null &&
    !issueSaves.has(t.id)
  );
}
async function move(id, column) {
  const t = issue("Task", id);
  if (
    !canDragTask(t) ||
    !columns.includes(column) ||
    statusColumn(t.status) === column
  )
    return;
  const baseline = clone(t),
    patch = { status: targetStatus[column] },
    draft = Object.fromEntries(
      editorFields.map((key) => [key, fieldValue(baseline, key)]),
    );
  Object.assign(draft, patch);
  await startIssueSave(
    { kind: "Task", id },
    baseline,
    draft,
    patch,
    adapter,
    false,
    true,
  );
}
// ボード上の数値入力（#64）。PBI 行の Story points と作業付箋の見積時間を、詳細を開かずに書く。
// 保存は詳細と同じ Issue 別の保存 job（startIssueSave）を通す。サーバーは Issue ごとの Durable
// Object の queue と request 記録を経由し、revision・Status・値の前提で競合を検出する。
// 結果不明・部分保存・競合は自動再送せず、ボード外の「保存を確認」から詳細で判断してもらう。
let estimateEditor = null,
  estimateInputModule = null;
const estimateFieldNames = {
  storyPoints: "Story points",
  estimateHours: "見積時間",
};
function boardEstimateEditable(kind, item) {
  if (
    !adapter ||
    viewOnly() ||
    typeof adapter.saveIssue !== "function" ||
    !item ||
    pending ||
    scopeSwitchPending ||
    snapshotPending ||
    saveBlocked ||
    issueSaves.has(item.id) ||
    !Number.isSafeInteger(item.number) ||
    item.number < 1
  )
    return false;
  if (kind === "PBI") {
    const value = pointsValues[item.number];
    return (
      item.type === "PBI" &&
      pointsSnapshot === state &&
      Object.hasOwn(pointsValues, item.number) &&
      (value === null || (typeof value === "number" && Number.isFinite(value)))
    );
  }
  return (
    kind === "Task" &&
    state.scope?.estimateHoursField === true &&
    estimateTarget(item) === true &&
    Object.hasOwn(item, "estimateHours") &&
    cardEstimate(item).state !== "unavailable"
  );
}
function estimateButtonLabel(t, estimate) {
  return boardEstimateEditable("Task", t)
    ? `${estimate.label}。押すと見積時間を書けます`
    : estimate.label;
}
function boardEstimateValue(field, item) {
  return field === "storyPoints"
    ? pointsValues[item.number]
    : item.estimateHours;
}
function estimateAnchor(editor) {
  return editor.field === "storyPoints"
    ? document.querySelector(
        `#board [data-edit-points="${CSS.escape(editor.id)}"]:not([hidden])`,
      ) ||
        document.querySelector(
          `#board .pbi-context [data-story-points="${CSS.escape(editor.id)}"]`,
        )
    : document.querySelector(
        `#board [data-edit-hours="${CSS.escape(editor.id)}"]`,
      );
}
function placeEstimateEditor() {
  const root = $("#estimate-popover");
  if (!estimateEditor || root.hidden) return;
  const anchor = estimateAnchor(estimateEditor);
  if (!anchor) {
    // ページ送り・公開失効・接続切替で入力元が消えた。打ちかけの値は保存しない。
    closeEstimateEditor();
    return;
  }
  const rect = anchor.getClientRects().length
    ? anchor.getBoundingClientRect()
    : estimateEditor.rect;
  if (!rect) return;
  estimateEditor.rect = rect;
  const width = root.offsetWidth,
    height = root.offsetHeight;
  const below = rect.bottom + 4 + height <= window.innerHeight - 8;
  root.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))}px`;
  root.style.top = `${Math.max(8, below ? rect.bottom + 4 : rect.top - height - 4)}px`;
}
function showEstimateError(message) {
  const error = $("#estimate-popover-error");
  error.textContent = message;
  error.hidden = !message;
  $("#estimate-popover-input").setAttribute(
    "aria-invalid",
    message ? "true" : "false",
  );
}
function openEstimateEditor(field, kind, id) {
  const item = issue(kind, id);
  if (!boardEstimateEditable(kind, item)) return;
  closeEstimateEditor();
  const base = boardEstimateValue(field, item);
  estimateEditor = { field, kind, id, base, number: item.number, rect: null };
  estimateInputModule ||= import("./estimate-input.js");
  const root = $("#estimate-popover"),
    input = $("#estimate-popover-input");
  $("#estimate-popover-label").textContent =
    `${issueLabel(item)} の${estimateFieldNames[field]}`;
  $("#estimate-popover-hint").textContent =
    field === "storyPoints"
      ? "0.1・1・2・3・5・8・13。Enter で保存、Esc で取消、空欄で未設定"
      : "時間（0〜1000）。Enter で保存、Esc で取消、空欄で未設定";
  input.value = base === null || base === undefined ? "" : String(base);
  showEstimateError("");
  root.dataset.field = field;
  root.hidden = false;
  placeEstimateEditor();
  input.focus();
  input.select();
  if (field === "storyPoints") void loadPointExamples(estimateEditor);
  else showPointExamples(null);
}
// SP の見本（#167）。前回のベロシティと同じ /api/velocity（5 分は使い回す）から読むだけ。
// 読めないときは値を断定しない。入力・保存は見本の有無に関わらず今までどおり使える。
// ボードの入力欄と詳細の SP 選択（#172）で同じ読み方・同じ見た目を使う。
async function readPointExamples(exclude) {
  estimateInputModule ||= import("./estimate-input.js");
  let module = null;
  try {
    [module] = await Promise.all([estimateInputModule, loadReviewVelocity()]);
  } catch {
    module = null;
  }
  const velocity = reviewNotes.velocity;
  return module && velocity.state === "ok"
    ? {
        state: "ok",
        module,
        ...module.pointExamples(velocity.sprints, exclude),
      }
    : { state: "unavailable" };
}
function renderPointExamples(box, view) {
  const status = box.querySelector(".estimate-examples-status"),
    list = box.querySelector(".estimate-examples-list");
  list.replaceChildren();
  if (!view) {
    box.hidden = true;
    status.textContent = "";
    return;
  }
  box.hidden = false;
  if (view.state === "loading") status.textContent = "見本を読み込み中…";
  else if (view.state !== "ok") status.textContent = "見本を読めません";
  else if (!view.groups.length)
    status.textContent = view.partial
      ? "見本を読めない Sprint があります"
      : "終わった Sprint に SP 付きの完了 PBI がありません";
  else
    status.textContent = view.partial ? "一部の Sprint は読めませんでした" : "";
  status.hidden = !status.textContent;
  for (const group of view.groups ?? []) {
    const row = document.createElement("li"),
      value = document.createElement("span"),
      items = document.createElement("span");
    row.dataset.points = String(group.points);
    value.className = "estimate-example-points";
    value.textContent = `${group.points}`;
    items.className = "estimate-example-items";
    for (const item of group.items) {
      const line = document.createElement("span"),
        text = `#${item.number} ${item.title}${item.sprint ? `（${item.sprint}）` : ""}`;
      line.className = "estimate-example";
      line.textContent = text;
      line.title = text;
      items.append(line);
    }
    row.append(value, items);
    list.append(row);
  }
}
// 選んでいる（打っている）値が SP の目盛りと一致すれば、その見本の行に印を付ける。
function markPointExamples(box, value) {
  for (const row of box.querySelectorAll("li")) {
    const current =
      typeof value === "number" && Number(row.dataset.points) === value;
    row.classList.toggle("is-current", current);
    if (current) row.setAttribute("aria-current", "true");
    else row.removeAttribute("aria-current");
  }
}
let pointExampleView = null;
async function loadPointExamples(editor) {
  showPointExamples({ state: "loading" });
  const view = await readPointExamples(editor.number);
  if (estimateEditor !== editor) return;
  showPointExamples(view);
}
function showPointExamples(view) {
  pointExampleView = view;
  renderPointExamples($("#estimate-popover-examples"), view);
  if (!view) return;
  markPointExample();
  placeEstimateEditor();
}
function markPointExample() {
  if (pointExampleView?.state !== "ok") return;
  const parsed = pointExampleView.module.parseEstimateInput(
    $("#estimate-popover-input").value,
    "storyPoints",
  );
  markPointExamples(
    $("#estimate-popover-examples"),
    parsed?.ok ? parsed.value : null,
  );
}
function closeEstimateEditor(focusAnchor = false) {
  const editor = estimateEditor;
  if (!editor) return;
  estimateEditor = null;
  $("#estimate-popover").hidden = true;
  showPointExamples(null);
  showEstimateError("");
  if (focusAnchor) estimateAnchor(editor)?.focus({ preventScroll: true });
}
async function commitEstimateEditor() {
  const editor = estimateEditor;
  if (!editor || editor.busy) return;
  editor.busy = true;
  let module;
  try {
    module = await estimateInputModule;
  } catch {
    module = null;
  }
  editor.busy = false;
  if (estimateEditor !== editor) return;
  if (!module) {
    showEstimateError("入力の確認を読み込めません。再読み込みしてください。");
    return;
  }
  const parsed = module.parseEstimateInput(
    $("#estimate-popover-input").value,
    editor.field,
  );
  if (!parsed.ok) {
    showEstimateError(parsed.message);
    return;
  }
  const item = issue(editor.kind, editor.id);
  if (!boardEstimateEditable(editor.kind, item)) {
    showEstimateError(
      "いまは保存できません。読み込みや保存が終わってからやり直してください。",
    );
    return;
  }
  const current = boardEstimateValue(editor.field, item);
  if (current !== editor.base) {
    // 開いている間に GitHub 側の値が変わった。打った値で黙って上書きしない。
    editor.base = current;
    showEstimateError(
      `開いている間に値が変わりました（いまは ${current ?? "未設定"}）。確かめてからもう一度 Enter を押してください。`,
    );
    return;
  }
  if (parsed.value === current) {
    closeEstimateEditor(true);
    return;
  }
  const { field, kind, id } = editor,
    label = `${issueLabel(item)} の${estimateFieldNames[field]}`,
    shown =
      parsed.value === null
        ? "未設定"
        : `${parsed.value}${field === "estimateHours" ? "h" : ""}`;
  closeEstimateEditor(true);
  const baseline = clone(item);
  if (field === "storyPoints") baseline.storyPoints = current;
  const draft = Object.fromEntries(
    editorFields.map((key) => [key, fieldValue(baseline, key)]),
  );
  draft[field] = parsed.value;
  announce(`${label}を保存しています`);
  const confirmed = await startIssueSave(
    { kind, id },
    baseline,
    draft,
    { [field]: parsed.value },
    adapter,
  );
  announce(
    confirmed
      ? `${label}を${shown}にしました`
      : `${label}の保存結果を確認してください。自動再送はしません。`,
  );
  if (!document.activeElement || document.activeElement === document.body)
    estimateAnchor({ field, kind, id })?.focus({ preventScroll: true });
}
$("#estimate-popover-input").addEventListener("keydown", (event) => {
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key === "Enter") {
    event.preventDefault();
    event.stopPropagation();
    void commitEstimateEditor();
  } else if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    closeEstimateEditor(true);
  }
});
$("#estimate-popover-input").addEventListener("input", () => {
  showEstimateError("");
  markPointExample();
});
$("#estimate-popover").addEventListener("focusout", (event) => {
  // 外へ移ったら取り消す。打ちかけの値を黙って保存しない。
  if (!$("#estimate-popover").contains(event.relatedTarget))
    closeEstimateEditor();
});
// ラベルや余白を押しても入力欄からフォーカスを外さない（外れると取消になるため）。
$("#estimate-popover").addEventListener("mousedown", (event) => {
  if (event.target !== $("#estimate-popover-input")) event.preventDefault();
});
window.addEventListener("resize", placeEstimateEditor);
// ボードやセルのスクロール・再描画の後も、入力元の付箋・PBI 行の隣に置き直す。
document.addEventListener("scroll", () => placeEstimateEditor(), {
  capture: true,
  passive: true,
});
let composer = null,
  composerModule = null,
  composerPromise = null;
let editorLatest = null,
  editorConflicts = {},
  editorOutcome = null;
let editorBusy = false,
  editorPosting = false,
  composing = false;
let editorSession = 0;
let editorBody = "",
  fillingDetail = false;
let titleEditing = false,
  titleCancelAnchor = null;
let pendingEditorRemote = undefined,
  editorSaved = false,
  refreshFlight = null;
// 保存はdrawerではなくIssue IDに所属する。送信後の下書きは別に扱う。
const issueSaves = new Map();
function hasOptimisticDragSave() {
  return [...issueSaves.values()].some(
    (job) => job.phase === "posting" && Object.hasOwn(job, "optimisticStatus"),
  );
}
function activeSave() {
  return editing && issueSaves.get(editing.id);
}
function showSaveProblems() {
  const root = $("#save-problems");
  root.replaceChildren();
  for (const job of issueSaves.values()) {
    if (!job.error) continue;
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = `#${job.baseline.number} 保存を確認`;
    button.setAttribute(
      "aria-label",
      `#${job.baseline.number} ${job.baseline.title} の保存エラーと下書きを確認`,
    );
    button.onclick = () => {
      if (issue(job.target.kind, job.target.id)) {
        openIssue(job.target.kind, job.target.id);
      } else {
        job.showDraft = !job.showDraft;
        showSaveProblems();
      }
    };
    root.append(button);
    if (job.showDraft) {
      const panel = document.createElement("section");
      panel.className = "saved-draft-recovery";
      const message = document.createElement("p");
      message.textContent =
        "現在の表示範囲にないIssueです。下書きを選択してコピーできます。";
      const error = document.createElement("p");
      error.textContent = job.error;
      const fields = document.createElement("p");
      fields.textContent = `担当者: ${(job.draft.assignees || []).join(", ") || "未割当"} / Status: ${job.draft.status ?? "未設定"}${job.draft.storyPoints !== undefined ? ` / Story points: ${job.draft.storyPoints ?? "未設定"}` : ""}`;
      panel.append(message, error, fields);
      for (const [key, label] of [
        ["title", "タイトル"],
        ["body", "本文"],
      ]) {
        const field = document.createElement("textarea");
        field.readOnly = true;
        field.value = job.draft[key] || "";
        field.setAttribute("aria-label", `保存できなかった${label}`);
        panel.append(field);
      }
      root.append(panel);
    }
  }
  root.hidden = !root.childElementCount;
}
function restoreSave(job) {
  if (!job) return;
  editorBaseline = clone(job.viewBaseline || job.baseline);
  editorLatest = clone(job.baseline);
  for (const key of editorFields)
    writeField(key, (job.viewDraft || job.draft)[key]);
  editorOutcome = job.outcome || null;
  editorPosting = job.phase === "posting";
  editorBusy = editorPosting;
  if (job.error) {
    $("#detail-error").textContent = job.error;
    $("#detail-error").hidden = false;
  }
  updateDirty();
}
const editorFields = [
  "title",
  "body",
  "assignees",
  "status",
  "storyPoints",
  "estimateHours",
];
let editorHours,
  hoursEpoch = 0;
let editorPoints;
const fieldNames = {
  title: "タイトル",
  body: "本文",
  assignees: "担当者",
  status: "ステータス",
  storyPoints: "Story points",
  estimateHours: "見積時間",
};
function fieldValue(item, key) {
  if (key === "storyPoints" || key === "estimateHours") return item?.[key];
  return key === "assignees"
    ? (item.assignees || []).map((a) => a.login).sort()
    : (item[key] ?? null);
}
function equalField(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}
function editorDraft() {
  return {
    storyPoints: editorPoints,
    estimateHours: editorHours,
    title: $("#detail-title").value,
    body: editorBody,
    assignees: [...$("#detail-assignee").selectedOptions]
      .map((o) => o.value)
      .sort(),
    status: $("#detail-status").value || fieldValue(editorBaseline, "status"),
  };
}
function writeField(key, value) {
  if (key === "estimateHours") {
    editorHours = value;
    renderHoursInput();
  } else if (key === "storyPoints") {
    editorPoints = value;
    renderPointsChoices();
  } else if (key === "body") {
    editorBody = value || "";
    $("#detail-body").value = value || "";
    composer?.set(value || "");
  } else if (key === "assignees") {
    for (const login of value || [])
      if (![...$("#detail-assignee").options].some((o) => o.value === login))
        $("#detail-assignee").add(new Option(login, login));
    for (const option of $("#detail-assignee").options)
      option.selected = (value || []).includes(option.value);
  } else if (key === "status") {
    const optionValue = value || "";
    if (![...$("#detail-status").options].some((o) => o.value === optionValue))
      $("#detail-status").add(new Option(value || "未設定", optionValue));
    $("#detail-status").value = optionValue;
  } else $("#detail-title").value = value || "";
}
function setBaseField(key, value) {
  if (key === "assignees")
    editorBaseline.assignees = (value || []).map((login) => ({ login }));
  else editorBaseline[key] = value;
}
function updateDirty() {
  if (!editorBaseline) return;
  const draft = editorDraft();
  editMode = editorFields.some(
    (key) =>
      !equalField(
        draft[key],
        activeSave()?.phase === "posting"
          ? Object.hasOwn(activeSave().queued || {}, key)
            ? activeSave().queued[key]
            : Object.hasOwn(activeSave().patch, key)
              ? activeSave().draft[key]
              : fieldValue(editorBaseline, key)
          : fieldValue(editorBaseline, key),
      ),
  );
  if (!fillingDetail && activeSave()?.phase === "posting")
    activeSave().viewDraft = clone(draft);
  if (editMode) editorSaved = false;
  syncEditorControls();
}
function setEdit() {
  updateDirty();
}
// Close と再開（#253）は Issue の state だけを送る操作。本文・Status の保存と取り違えない。
const stateChangeJob = (job) =>
  job?.patch.close === true || job?.patch.reopen === true;
function syncEditorControls() {
  const retryCompletion =
    activeSave()?.retryReady === true &&
    !stateChangeJob(activeSave()) &&
    editorDraft().status === "完了";
  const dirty = editMode || composing || retryCompletion;
  $("#save-issue").disabled =
    !dirty ||
    stateChangeJob(activeSave()) ||
    editorBusy ||
    composing ||
    detailUnavailable ||
    !!editorOutcome ||
    Object.keys(editorConflicts).length > 0;
  const saveContent =
    editorPosting && !activeSave()?.automatic
      ? "保存中…"
      : editorBusy && !activeSave()?.automatic
        ? "確認中…"
        : retryCompletion
          ? "完了処理を再試行"
          : `保存 ${saveKeys}`;
  if ($("#save-issue").innerHTML !== saveContent)
    $("#save-issue").innerHTML = saveContent;
  $("#save-issue").setAttribute(
    "aria-label",
    `保存（${isMacKeyboard ? "Command Return" : "Ctrl Enter"}）`,
  );
  $("#cancel-edit").hidden = !dirty;
  $("#cancel-edit").disabled = editorPosting;
  $("#detail-fields").disabled = false;
  $("#detail-title").disabled = false;
  $("#details").classList.toggle("view-only", viewOnly());
  $("#detail-body").readOnly = viewOnly();
  composer?.disabled(viewOnly());
  $("#recover-edit").hidden = !editorOutcome && !lastReadError;
  $("#recover-edit").disabled = editorBusy || loading;
  $("#recover-edit").textContent = editorOutcome?.durable
    ? "管理者による確認が必要"
    : editorOutcome
      ? "保存結果を確認"
      : "接続を再確認";
  if (editorOutcome?.durable) $("#recover-edit").disabled = true;
  updateDetailSync();
  syncCommentControls();
  renderDetailChoices();
  renderPointsChoices();
  renderHoursInput();
  renderParentEditor();
  renderMilestoneEditor();
  renderGoalCheckEditor();
  renderIssueState();
}
// 親 PBI の付け替え（#65）。タスクの詳細で、表示中の Sprint の PBI から親を選び直す。
// 正本は GitHub の sub-issue。前提は画面で見ていた直接の親（番号）で、サーバーが送る直前にも
// 照合する。保存は他の項目と同じ Issue 別の保存 job（DO 経由・自動再送なし）を通す。
// 直接の親が表示中の PBI でない（サブタスクの下など）ときは、階層を崩さないよう付け替えさせない。
function parentChoices() {
  return (state.lanes || []).filter(
    (lane) =>
      lane.type === "PBI" &&
      lane.state !== "CLOSED" &&
      // Project 外の PBI 親も行に出るが、付け替え先にはできない（サーバーが断る）。
      !!lane.projectItemId &&
      Number.isSafeInteger(lane.number) &&
      lane.number > 0,
  );
}
function parentEditorState() {
  if (
    editing?.kind !== "Task" ||
    !adapter ||
    typeof adapter.saveIssue !== "function"
  )
    return null;
  const t = issue(editing.kind, editing.id);
  if (!t || !Number.isSafeInteger(t.number)) return null;
  const lanes = state.lanes || [];
  const current = t.parentId
    ? lanes.find((lane) => lane.id === t.parentId) || null
    : null;
  return {
    task: t,
    current,
    // 直接の親がある（未取得を含む）のに表示中の PBI ではない。
    foreign: t.parentId !== undefined && !!t.parentId && !current,
    unknown: t.parentId === undefined,
  };
}
function parentMoveBlocked(view) {
  return (
    !view ||
    view.foreign ||
    view.unknown ||
    pending ||
    scopeSwitchPending ||
    snapshotPending ||
    saveBlocked ||
    issueSaves.has(view.task.id) ||
    editMode ||
    composing ||
    editorBusy ||
    !!editorOutcome ||
    detailUnavailable
  );
}
function renderParentEditor() {
  const view = parentEditorState();
  const root = $("#parent-editor");
  root.hidden = !view;
  if (!view) return;
  const select = $("#parent-select"),
    note = $("#parent-note");
  const choices = parentChoices();
  const currentValue = view.current ? String(view.current.number) : "";
  const key = JSON.stringify([
    view.task.id,
    currentValue,
    choices.map((lane) => [lane.number, lane.title]),
  ]);
  if (select.dataset.key !== key) {
    // 候補か今の親が変わったときだけ作り直す（選びかけの値を描き直しで消さない）。
    const chosen = select.dataset.key ? select.value : currentValue;
    select.dataset.key = key;
    const options = choices.map(
      (lane) =>
        new Option(
          `${issueLabel(lane)} ${lane.title}${lane.number === view.current?.number ? "（いまの親）" : ""}`,
          String(lane.number),
        ),
    );
    if (!view.current) {
      const none = new Option(
        view.foreign ? "表示中にない Issue（変更不可）" : "親 PBI なし",
        "",
      );
      none.disabled = true;
      options.unshift(none);
    }
    select.replaceChildren(...options);
    select.value = [...select.options].some(
      (o) => o.value === chosen && !o.disabled,
    )
      ? chosen
      : currentValue;
  }
  const blocked = parentMoveBlocked(view);
  // 欄の幅で切れた PBI の題を、hover で全文確かめられるようにする。
  select.title = select.selectedOptions[0]?.textContent || "";
  select.disabled = view.foreign || view.unknown || choices.length === 0;
  $("#parent-move").disabled =
    blocked || !select.value || select.value === currentValue;
  note.textContent = view.foreign
    ? "直接の親が表示中の PBI ではない（サブタスクの下など）ため、ここでは付け替えられません。GitHub で変更してください。"
    : view.unknown
      ? "親を確認できません。「最新を取得」で読み直してください。"
      : choices.length === 0
        ? "表示中の Sprint に、付け替えられる PBI がありません。"
        : editMode || composing
          ? "本文・タイトルなどの変更を保存または取消してから付け替えてください。"
          : issueSaves.has(view.task.id)
            ? activeSave()?.phase === "posting"
              ? "保存中です。"
              : "前の保存の結果を確認してから付け替えてください。"
            : "表示中の Sprint の PBI から選びます。GitHub の sub-issue を書き換えます。";
}
async function moveParent() {
  const view = parentEditorState();
  if (parentMoveBlocked(view)) return;
  const target = Number($("#parent-select").value);
  const lane = parentChoices().find((l) => l.number === target);
  if (!lane || lane.number === view.current?.number) return;
  const source = adapter,
    item = { kind: editing.kind, id: editing.id };
  const baseline = clone(view.task);
  baseline.parentNumber = view.current?.number ?? null;
  const draft = Object.fromEntries(
    editorFields.map((key) => [key, fieldValue(baseline, key)]),
  );
  const label = `${issueLabel(view.task)} の親`;
  announce(`${label}を ${issueLabel(lane)} へ付け替えています`);
  const confirmed = await startIssueSave(
    item,
    baseline,
    draft,
    { parent: lane.number },
    source,
  );
  if (source !== adapter) return;
  if (confirmed) {
    // 行の割り当ては次の再取得で正本から作り直す。それまでも新しい親の行に置く。
    const current = issue(item.kind, item.id);
    if (current && current.parentId === lane.id) {
      current.lane = lane.id;
      // 親 PBI の無いタスク（#238）は、付けたらその PBI の行へ移し、一覧から外す。
      const orphans = state.unparented?.tasks;
      const at = Array.isArray(orphans) ? orphans.indexOf(current) : -1;
      if (at >= 0) {
        orphans.splice(at, 1);
        state.tasks.push(current);
      }
    }
    renderAfterAsyncChange();
  }
  announce(
    confirmed
      ? `${label}を ${issueLabel(lane)} にしました`
      : `${label}の付け替え結果を確認してください。自動再送はしません。`,
  );
}
// 受け入れ条件のチェックの付け外し（#195）。スプリントレビューでデモしながら 1 つずつ確かめるとき、
// 本文の `- [ ]` を手で書き換えて保存する手間をなくす。押す・Space でその 1 行の印だけを書き換え、
// 本文保存と同じ Issue 別の保存 job（DO 経由・revision で競合検出・自動再送なし）で送る。
// 数える範囲はボードの済み数（#191）と同じ GOAL_HEADINGS の節。書きかけの本文があるときは止める
// （黙って上書きしない）。全画面の閲覧モードでは隠し、書けない接続（サンプル・共有スナップショット）では出さない。
let goalCheckModule = null;
void import("./goal-checks.js")
  .then((m) => {
    goalCheckModule = m;
    if ($("#details").open) renderGoalCheckEditor();
  })
  .catch(() => {});
function goalCheckEditorState() {
  if (
    !goalCheckModule ||
    editing?.kind !== "PBI" ||
    !adapter ||
    typeof adapter.saveIssue !== "function" ||
    snapshotPending ||
    detailUnavailable ||
    typeof editorLatest?.body !== "string"
  )
    return null;
  const t = issue(editing.kind, editing.id);
  if (!t) return null;
  return {
    task: t,
    items: goalCheckModule.goalCheckItems(editorBody, GOAL_HEADINGS),
  };
}
function goalCheckBlocked(view) {
  return (
    !view ||
    viewOnly() ||
    pending ||
    scopeSwitchPending ||
    saveBlocked ||
    issueSaves.has(view.task.id) ||
    editMode ||
    composing ||
    editorBusy ||
    !!editorOutcome ||
    Object.keys(editorConflicts).length > 0 ||
    editorBody !== editorLatest.body
  );
}
function renderGoalCheckEditor() {
  const view = goalCheckEditorState();
  const root = $("#goal-check-editor");
  root.hidden = !view || !view.items.length;
  if (root.hidden) return;
  const list = $("#goal-check-list"),
    blocked = goalCheckBlocked(view);
  // 項目の文言が同じなら DOM を作り直さず状態だけ更新する（押した直後もフォーカスを保つ）。
  const key = JSON.stringify([editing.id, view.items.map((i) => i.text)]);
  if (list.dataset.key !== key) {
    list.dataset.key = key;
    list.replaceChildren(
      ...view.items.map((item) => {
        const li = document.createElement("li"),
          label = document.createElement("label"),
          input = document.createElement("input"),
          text = document.createElement("span");
        input.type = "checkbox";
        input.dataset.goalCheck = String(item.index);
        text.textContent = item.text || "（空の項目）";
        label.append(input, text);
        li.append(label);
        return li;
      }),
    );
  }
  for (const input of list.querySelectorAll("input")) {
    const item = view.items[Number(input.dataset.goalCheck)];
    input.checked = !!item?.checked;
    // disabled にすると押した直後（保存中）にフォーカスが外れ、Space で続けて操作できないため、
    // aria-disabled で示して click を止める。
    input.setAttribute("aria-disabled", String(blocked));
  }
  $("#goal-check-note").textContent =
    editMode || composing
      ? "本文の書きかけを保存または取消してから付け外ししてください。"
      : activeSave()?.phase === "posting"
        ? "保存中です。"
        : issueSaves.has(view.task.id) || editorOutcome
          ? "前の保存の結果を確認してから付け外ししてください。"
          : blocked
            ? "最新を取得してから付け外ししてください。"
            : "押すと、その 1 行だけを本文に保存します。";
}
async function toggleGoalCheckItem(input) {
  const view = goalCheckEditorState();
  const index = Number(input.dataset.goalCheck);
  const item = view?.items[index];
  // 閉じかけのダイアログでは送らない（通常の本文保存と同じ）。描画の条件に入れないのは、
  // 開ききる前に描いた「押せない」が残らないようにするため。
  if (
    !item ||
    goalCheckBlocked(view) ||
    !$("#details").open ||
    $("#details").classList.contains("closing")
  ) {
    renderGoalCheckEditor();
    return;
  }
  const next = goalCheckModule.toggleGoalCheck(
    editorLatest.body,
    GOAL_HEADINGS,
    index,
    item,
  );
  if (next === null) {
    renderGoalCheckEditor();
    announce("本文が変わっています。最新を取得してから付け外ししてください。");
    return;
  }
  const source = adapter,
    target = { kind: editing.kind, id: editing.id },
    baseline = clone(editorLatest);
  // 画面の本文も同じ 1 行だけ変えて送る（失敗したら下書きとして残り、通常の本文保存と同じく読み直しを求める）。
  writeField("body", next);
  const draft = clone(editorDraft());
  const label = `受け入れ条件「${item.text}」`,
    done = !item.checked;
  announce(`${label}を${done ? "済み" : "未"}にしています`);
  const confirmed = await startIssueSave(
    target,
    baseline,
    draft,
    { body: next },
    source,
  );
  // 保存中に別の Issue へ移ったら、前の PBI の結果を読み上げない（失敗は保存の確認ボタンに残る）。
  if (source !== adapter || editing?.id !== target.id) return;
  announce(
    confirmed
      ? `${label}を${done ? "済み" : "未"}にしました`
      : `${label}の保存結果を確認してください。自動再送はしません。`,
  );
}
$("#goal-check-list").addEventListener("click", (event) => {
  const input = event.target.closest?.("input[data-goal-check]");
  if (input?.getAttribute("aria-disabled") === "true") event.preventDefault();
});
$("#goal-check-list").addEventListener("change", (event) => {
  const input = event.target.closest?.("input[data-goal-check]");
  if (input) void toggleGoalCheckItem(input);
});
$("#parent-select").addEventListener("change", renderParentEditor);
$("#parent-move").addEventListener("click", () => void moveParent());
// Sprint（milestone）の付け替え（#186）。PBI・タスクの詳細で、開いた milestone か「なし」を選ぶ。
// 正本は GitHub の milestone。前提は開いたときの milestone 番号で、サーバーが送る直前にも照合する。
// 保存は他の項目と同じ Issue 別の保存 job（DO 経由・自動再送なし）を通す。候補は詳細を開いたときに
// 後読みし、5 分使い回す（ボードの読み取りに足さない）。表示範囲・バーンダウン・まとめは次の再取得で変わる。
function loadMilestoneOptions(force = false) {
  const source = adapter;
  if (!source || typeof source.loadMilestones !== "function") return;
  if (milestoneOptionsLoading) return;
  const age = Date.now() - milestoneOptionsAt;
  // 成功は 5 分、失敗は 1 分使い回す。失敗の直後に描き直しから読み直しを重ねない
  // （公開モードでは共有の読み取り枠を使い切り、他の人のボードまで 429 にするため）。
  if (!force && age < (milestoneOptions ? 300000 : 60000)) return;
  const run = {};
  milestoneOptionsLoading = run;
  void (async () => {
    try {
      const list = await source.loadMilestones();
      if (source !== adapter || milestoneOptionsLoading !== run) return;
      milestoneOptions = list;
      milestoneOptionsError = "";
    } catch (error) {
      if (source !== adapter || milestoneOptionsLoading !== run) return;
      milestoneOptions = null;
      milestoneOptionsError =
        error?.message || "Sprint の一覧を読み込めません。";
    } finally {
      if (milestoneOptionsLoading === run) {
        milestoneOptionsAt = Date.now();
        milestoneOptionsLoading = null;
        if (source === adapter) {
          renderMilestoneEditor();
          renderSprintCarry();
          // ツールバーの「＋PBI」の Sprint 候補も同じ読み取りを使う（#225）。
          window.PbiCreate?.milestonesChanged?.();
        }
      }
    }
  })();
}
function milestoneEditorState() {
  if (
    !editing ||
    !adapter ||
    typeof adapter.saveIssue !== "function" ||
    typeof adapter.loadMilestones !== "function"
  )
    return null;
  const t = issue(editing.kind, editing.id);
  if (!t || !Number.isSafeInteger(t.number)) return null;
  const m = t.milestone;
  return {
    item: t,
    current: m && Number.isSafeInteger(m.number) && m.number > 0 ? m : null,
    // 読めた形でなければ、なしと決めつけない（送らない）。
    unknown: m !== null && !(m && Number.isSafeInteger(m.number)),
  };
}
// 子タスクの持ち越し中（#200）は Sprint の変更をもう一度押させない（2 回の持ち越しが混ざると
// 子タスクが 2 つの Sprint に分かれ、保存中の Issue に当たった側が失敗と誤って知らせるため）。
let milestoneCarrying = false;
function milestoneMoveBlocked(view) {
  return (
    !view ||
    milestoneCarrying ||
    view.unknown ||
    viewOnly() ||
    pending ||
    scopeSwitchPending ||
    snapshotPending ||
    saveBlocked ||
    issueSaves.has(view.item.id) ||
    editMode ||
    composing ||
    editorBusy ||
    !!editorOutcome ||
    detailUnavailable ||
    !milestoneOptions
  );
}
// Sprint の持ち越し（#200）。バーンダウンとまとめはタスク自身の milestone で数える（ADR 022）ので、
// PBI だけ移すと未完了の子タスクが古い Sprint に残る。PBI と同じ Sprint にいる、Done・見送り以外の
// Open な子タスクだけを一緒に移す（完了した作業は終わった Sprint の実績として残す）。
const sameMilestone = (m, current) =>
  current
    ? Number.isSafeInteger(m?.number) && m.number === current.number
    : m === null;
const carryableTask = (t, from) =>
  t.state === "OPEN" &&
  ["ToDo", "Doing", "Wait"].includes(statusColumn(t.status)) &&
  Number.isSafeInteger(t.number) &&
  sameMilestone(t.milestone, from);
function openChildTasks(pbiId, from) {
  return state.tasks.filter((t) => t.lane === pbiId && carryableTask(t, from));
}
function carryTasks(view) {
  if (!view || editing?.kind !== "PBI") return [];
  return openChildTasks(view.item.id, view.current);
}
function renderMilestoneCarry(view) {
  const root = $("#milestone-carry"),
    input = $("#milestone-carry-input");
  const tasks = carryTasks(view);
  // 別の PBI を開いたら既定（一緒に移す）へ戻す。描き直し・再取得・閲覧モードの往復では選択を保つ。
  if (view && root.dataset.item !== view.item.id) {
    root.dataset.item = view.item.id;
    input.checked = true;
  }
  root.hidden = !tasks.length;
  if (root.hidden) return;
  $("#milestone-carry-label").textContent =
    `未完了の子タスク ${tasks.length} 件も一緒に移す`;
  root.title = tasks.map((t) => `#${t.number}`).join(" ");
  input.disabled = milestoneMoveBlocked(view);
}
function renderMilestoneEditor() {
  const view = milestoneEditorState();
  const root = $("#milestone-editor");
  root.hidden = !view || viewOnly();
  renderMilestoneCarry(root.hidden ? null : view);
  if (root.hidden) return;
  loadMilestoneOptions();
  const select = $("#milestone-select"),
    note = $("#milestone-note");
  const choices = milestoneOptions || [];
  const currentValue = view.current ? String(view.current.number) : "";
  // Sprint 違いのタスク（#292）は、PBI の Sprint が開いた候補にあればそれを初期値にする（送るのは人が押したとき）。
  const mismatch = sprintMismatch(view.item);
  const suggested =
    mismatch && choices.some((m) => m.number === mismatch.pbi.number)
      ? String(mismatch.pbi.number)
      : currentValue;
  if (select.dataset.item !== view.item.id) {
    select.dataset.item = view.item.id;
    delete select.dataset.picked;
  }
  const key = JSON.stringify([
    view.item.id,
    currentValue,
    suggested,
    view.current?.title ?? null,
    !!milestoneOptions,
    choices.map((m) => [m.number, m.title]),
  ]);
  if (select.dataset.key !== key) {
    // 候補か今の Sprint が変わったときだけ作り直す（選びかけの値を描き直しで消さない）。
    // 別の Issue を開いた・人がまだ選んでいないときは初期値に戻す。
    const chosen = select.dataset.picked ? select.value : suggested;
    select.dataset.key = key;
    const here = (n) => (n === view.current?.number ? "（いま）" : "");
    const options = [
      new Option(`Sprint なし${view.current ? "" : "（いま）"}`, ""),
      ...choices.map(
        (m) => new Option(`${m.title}${here(m.number)}`, String(m.number)),
      ),
    ];
    // いまの milestone が閉じている（候補に無い）ときは、見えるように出すが選べない。
    if (
      view.current &&
      !choices.some((m) => m.number === view.current.number)
    ) {
      const closed = new Option(
        `${view.current.title || "#" + view.current.number}（いま・閉じた Sprint）`,
        currentValue,
      );
      closed.disabled = true;
      options.splice(1, 0, closed);
    }
    select.replaceChildren(...options);
    select.value = [...select.options].some(
      (o) => o.value === chosen && !o.disabled,
    )
      ? chosen
      : currentValue;
  }
  select.title = select.selectedOptions[0]?.textContent || "";
  select.disabled = view.unknown || !milestoneOptions;
  $("#milestone-move").disabled =
    milestoneMoveBlocked(view) || select.value === currentValue;
  note.textContent = view.unknown
    ? "Sprint を確認できません。「最新を取得」で読み直してください。"
    : !milestoneOptions
      ? milestoneOptionsError ||
        (milestoneOptionsLoading ? "Sprint の一覧を読み込み中です。" : "")
      : editMode || composing
        ? "本文・タイトルなどの変更を保存または取消してから変更してください。"
        : issueSaves.has(view.item.id)
          ? activeSave()?.phase === "posting"
            ? "保存中です。"
            : "前の保存の結果を確認してから変更してください。"
          : mismatch
            ? `親 PBI は ${sprintName(mismatch.pbi)} です。揃えると、このタスクがバーンダウンとまとめに入ります。`
            : "開いている Sprint から選びます。GitHub の milestone を書き換えます。";
}
async function moveMilestone() {
  const view = milestoneEditorState();
  if (milestoneMoveBlocked(view)) return;
  const raw = $("#milestone-select").value;
  const target = raw === "" ? null : Number(raw);
  const chosen =
    target === null
      ? null
      : (milestoneOptions || []).find((m) => m.number === target);
  if (target !== null && !chosen) return;
  if (target === (view.current?.number ?? null)) return;
  const source = adapter,
    item = { kind: editing.kind, id: editing.id };
  // 一緒に移す子タスクは押したときに決める（PBI の保存後の再取得で集合を変えない）。
  const carry =
    !$("#milestone-carry").hidden && $("#milestone-carry-input").checked
      ? carryTasks(view).map((t) => t.id)
      : [];
  const baseline = clone(view.item);
  baseline.milestone = view.current ? clone(view.current) : null;
  const draft = Object.fromEntries(
    editorFields.map((key) => [key, fieldValue(baseline, key)]),
  );
  const label = `${issueLabel(view.item)} の Sprint`;
  const name = chosen ? chosen.title : "Sprint なし";
  announce(`${label}を ${name} へ変えています`);
  const confirmed = await startIssueSave(
    item,
    baseline,
    draft,
    { milestone: target },
    source,
  );
  if (source !== adapter) return;
  // 失敗したら候補を読み直す（閉じた・消えた milestone を候補に残さない。自動再送ではない）。
  if (!confirmed) loadMilestoneOptions(true);
  if (!confirmed || !carry.length) {
    announce(
      confirmed
        ? `${label}を ${name} にしました。ボードの表示範囲は次の再取得で変わります`
        : `${label}の変更結果を確認してください。自動再送はしません。`,
    );
    return;
  }
  announce(`${label}を ${name} にしました。子タスクも移しています`);
  milestoneCarrying = true;
  renderMilestoneEditor();
  let result;
  try {
    result = await carryMilestone(carry, view.current, target, source);
  } finally {
    milestoneCarrying = false;
    renderMilestoneEditor();
  }
  if (!result) return;
  const { moved, skipped, stopped } = result;
  // 止まった 1 件（送って失敗した・保存中だった）の後ろの、送っていない件数。
  const rest = stopped ? carry.length - carry.indexOf(stopped.id) - 1 : 0;
  announce(
    stopped
      ? `${label}を ${name} にし、子タスク ${carry.length} 件のうち ${moved} 件を移しました。${issueLabel(stopped)} で止まり、その後の ${rest} 件は送っていません。${issueLabel(stopped)} の保存を確認してください。自動再送はしません。`
      : `${label}を ${name} にし、未完了の子タスク ${moved} 件も移しました${
          skipped ? `（その間に変わった ${skipped} 件は動かしていません）` : ""
        }。ボードの表示範囲は次の再取得で変わります`,
  );
}
// 子タスクを 1 件ずつ、前の 1 件の成功を確かめてから送る（Issue 別の保存 job・DO 経由）。
// 失敗・結果不明・保存中の Issue に当たったらそこで止め、残りは送らない（自動再送しない）。
// 送る直前の手元の値で前提を作り、その間に Sprint・Status が変わった子タスクは動かさない。
async function carryMilestone(ids, from, target, source) {
  let moved = 0,
    skipped = 0;
  for (const id of ids) {
    if (source !== adapter) return null;
    const task = issue("Task", id);
    if (!task || !carryableTask(task, from)) {
      // 既に付け替え先にいるもの・その間に完了や別 Sprint へ移ったものは送らない。
      skipped++;
      continue;
    }
    if (issueSaves.has(id)) return { moved, skipped, stopped: task };
    const baseline = clone(task);
    const draft = Object.fromEntries(
      editorFields.map((key) => [key, fieldValue(baseline, key)]),
    );
    const ok = await startIssueSave(
      { kind: "Task", id },
      baseline,
      draft,
      { milestone: target },
      source,
    );
    if (source !== adapter) return null;
    if (!ok) return { moved, skipped, stopped: baseline };
    moved++;
  }
  return { moved, skipped, stopped: null };
}
// 終わらなかった PBI の一括持ち越し（#272）。スプリントの切り替えのたびに PBI の詳細を 1 件ずつ開いて
// Sprint を変えていたため、レビュー用まとめの下に、現在 Sprint の Open で完了・見送りでない PBI を並べ、
// 選んだものを移す先の開いた Sprint へまとめて移す。サーバーの経路は増やさず、PBI ごとに詳細と同じ
// 付け替え（#186）と子タスクの持ち越し（#200）を、前の 1 件の成功（読み直しで一致）を確かめてから送る。
// 1 件でも失敗・競合・結果不明・保存中に当たればそこで止め、後ろは送らない。自動再送しない。
const sprintCarry = {
  unchecked: new Set(),
  target: "",
  message: "",
  error: false,
};
const carryablePbi = (p, from) =>
  p.state === "OPEN" &&
  Number.isSafeInteger(p.number) &&
  !["完了", "見送り"].includes(p.status) &&
  sameMilestone(p.milestone, from);
function sprintCarryView() {
  if (
    !adapter ||
    typeof adapter.saveIssue !== "function" ||
    typeof adapter.loadMilestones !== "function" ||
    viewOnly() ||
    !$("#sprint-review-dialog").open
  )
    return null;
  const sprint = reviewSprint();
  if (!Number.isSafeInteger(sprint.milestone) || sprint.milestone <= 0)
    return null;
  const from = { number: sprint.milestone, title: sprint.sprint };
  return {
    from,
    pbis: state.lanes.filter((p) => carryablePbi(p, from)),
  };
}
// 詳細の Sprint 変更（#186）は PBI を送っている間は milestoneCarrying を立てないので、Sprint を送っている
// 保存 job が残っていれば始めない（2 回の持ち越しを混ぜず、同時に 2 件送らない）。
const milestoneSaving = () =>
  [...issueSaves.values()].some(
    (job) =>
      job.phase === "posting" && Object.hasOwn(job.patch || {}, "milestone"),
  );
function sprintCarryBlocked() {
  return (
    milestoneCarrying ||
    milestoneSaving() ||
    viewOnly() ||
    pending ||
    scopeSwitchPending ||
    snapshotPending ||
    saveBlocked ||
    !milestoneOptions
  );
}
function renderSprintCarry() {
  const root = $("#sprint-carry");
  const view = sprintCarryView();
  // 移している途中は、対象が減っても欄を消さない（何件移してどこで止まったかを見せ続ける）。
  root.hidden =
    !view || (!view.pbis.length && !milestoneCarrying && !sprintCarry.message);
  if (root.hidden) return;
  loadMilestoneOptions();
  const blocked = sprintCarryBlocked();
  const list = $("#sprint-carry-list");
  const key = JSON.stringify(
    view.pbis.map((p) => [
      p.id,
      p.number,
      p.title,
      openChildTasks(p.id, view.from).length,
    ]),
  );
  if (list.dataset.key !== key) {
    list.dataset.key = key;
    list.replaceChildren(
      ...view.pbis.map((p) => {
        const tasks = openChildTasks(p.id, view.from).length;
        const input = document.createElement("input");
        input.type = "checkbox";
        input.dataset.carryPbi = p.id;
        input.checked = !sprintCarry.unchecked.has(p.id);
        const label = document.createElement("label");
        const text = document.createElement("span");
        text.textContent = `#${p.number} ${p.title}`;
        const count = document.createElement("span");
        count.className = "review-carry-count";
        count.textContent = tasks
          ? `未完了の子タスク ${tasks} 件も一緒に`
          : "子タスクなし";
        label.append(input, text, count);
        const li = document.createElement("li");
        li.append(label);
        return li;
      }),
    );
  }
  for (const input of list.querySelectorAll("input[data-carry-pbi]"))
    input.disabled = blocked;
  const select = $("#sprint-carry-target");
  const choices = (milestoneOptions || []).filter(
    (m) => m.number !== view.from.number,
  );
  const optionKey = JSON.stringify(choices.map((m) => [m.number, m.title]));
  if (select.dataset.key !== optionKey) {
    select.dataset.key = optionKey;
    // 選んだだけでは送らない。移す先は既定で選ばず、利用者が決める（取り違えで実 Issue を動かさない）。
    select.replaceChildren(
      new Option("移す先を選ぶ", ""),
      ...choices.map((m) => new Option(m.title, String(m.number))),
    );
  }
  select.value = choices.some((m) => String(m.number) === sprintCarry.target)
    ? sprintCarry.target
    : "";
  select.disabled = blocked;
  const chosen = view.pbis.filter((p) => !sprintCarry.unchecked.has(p.id));
  $("#sprint-carry-move").disabled = blocked || !chosen.length || !select.value;
  $("#sprint-carry-note").textContent = !milestoneOptions
    ? milestoneOptionsError ||
      (milestoneOptionsLoading ? "Sprint の一覧を読み込み中です。" : "")
    : `${view.from.title || "この Sprint"} の Open で完了・見送りでない PBI ${view.pbis.length} 件。外した PBI は送りません。GitHub の milestone を 1 件ずつ書き換えます。${
        blocked && !milestoneCarrying
          ? "保存・読み込みの途中か、保存の確認が残っているため、いまは移せません。"
          : ""
      }`;
  const status = $("#sprint-carry-status");
  status.textContent = milestoneCarrying
    ? "移しています…"
    : sprintCarry.message;
  status.dataset.state = sprintCarry.error ? "error" : "";
}
async function moveSprintCarry() {
  const view = sprintCarryView();
  if (!view || sprintCarryBlocked()) return;
  const raw = $("#sprint-carry-target").value;
  const chosen = (milestoneOptions || []).find(
    (m) => String(m.number) === raw && m.number !== view.from.number,
  );
  if (!chosen) return;
  const target = chosen.number,
    from = view.from,
    source = adapter;
  // 送る PBI と子タスクは押したときに決める（途中の再取得で集合を変えない）。
  const plan = view.pbis
    .filter((p) => !sprintCarry.unchecked.has(p.id))
    .map((p) => ({
      id: p.id,
      tasks: openChildTasks(p.id, from).map((t) => t.id),
    }));
  if (!plan.length) return;
  milestoneCarrying = true;
  sprintCarry.message = "";
  sprintCarry.error = false;
  renderSprintCarry();
  announce(`${plan.length} 件の PBI を ${chosen.title} へ移しています`);
  let movedPbis = 0,
    movedTasks = 0,
    skipped = 0,
    stopped = null,
    rest = 0,
    restTasks = 0;
  try {
    for (let index = 0; index < plan.length; index++) {
      if (source !== adapter) return;
      const { id, tasks } = plan[index];
      const pbi = issue("PBI", id);
      if (!pbi || !carryablePbi(pbi, from)) {
        // その間に完了・別 Sprint へ移った PBI は送らない。
        skipped++;
        continue;
      }
      if (issueSaves.has(id)) {
        stopped = pbi;
        rest = plan.length - index - 1;
        break;
      }
      const baseline = clone(pbi);
      const draft = Object.fromEntries(
        editorFields.map((key) => [key, fieldValue(baseline, key)]),
      );
      const ok = await startIssueSave(
        { kind: "PBI", id },
        baseline,
        draft,
        { milestone: target },
        source,
      );
      if (source !== adapter) return;
      if (!ok) {
        stopped = baseline;
        rest = plan.length - index - 1;
        break;
      }
      movedPbis++;
      renderSprintCarry();
      const result = await carryMilestone(tasks, from, target, source);
      if (!result) return;
      movedTasks += result.moved;
      skipped += result.skipped;
      if (result.stopped) {
        // この PBI 自体は移した。止まった子タスクの後ろの PBI を数える。
        stopped = result.stopped;
        rest = plan.length - index - 1;
        // 同じ PBI の、止まった子タスクより後ろの子タスクも送っていない（旧 Sprint に残る）。
        restTasks = Math.max(0, tasks.length - tasks.indexOf(stopped.id) - 1);
        break;
      }
    }
  } finally {
    milestoneCarrying = false;
    if (source === adapter) {
      if (stopped) loadMilestoneOptions(true);
      sprintCarry.error = !!stopped;
      sprintCarry.message = stopped
        ? `PBI ${plan.length} 件のうち ${movedPbis} 件（子タスク ${movedTasks} 件）を ${chosen.title} へ移しました。${issueLabel(stopped)} で止まり、その後の${restTasks ? `子タスク ${restTasks} 件と` : ""} PBI ${rest} 件は送っていません${
            skipped
              ? `（その間に変わった ${skipped} 件は動かしていません）`
              : ""
          }。${issueLabel(stopped)} の保存を確認してください。自動再送はしません。`
        : `PBI ${movedPbis} 件と未完了の子タスク ${movedTasks} 件を ${chosen.title} へ移しました${
            skipped
              ? `（その間に変わった ${skipped} 件は動かしていません）`
              : ""
          }。バーンダウンとまとめは次の再取得で変わります。`;
      announce(sprintCarry.message);
      renderSprintCarry();
    }
  }
}
$("#sprint-carry-list").addEventListener("change", (event) => {
  const input = event.target.closest?.("input[data-carry-pbi]");
  if (!input) return;
  if (input.checked) sprintCarry.unchecked.delete(input.dataset.carryPbi);
  else sprintCarry.unchecked.add(input.dataset.carryPbi);
  renderSprintCarry();
});
$("#sprint-carry-target").addEventListener("change", (event) => {
  sprintCarry.target = event.target.value;
  renderSprintCarry();
});
$("#sprint-carry-move").addEventListener("click", () => void moveSprintCarry());
$("#milestone-select").addEventListener("change", (event) => {
  event.target.dataset.picked = "true";
  renderMilestoneEditor();
});
$("#milestone-move").addEventListener("click", () => void moveMilestone());
function canCloseIssue() {
  const job = activeSave();
  return !!(
    editing &&
    adapter &&
    !viewOnly() &&
    editorLatest?.state === "OPEN" &&
    !editorBusy &&
    !composing &&
    !snapshotPending &&
    !detailUnavailable &&
    !editorOutcome &&
    !Object.keys(editorConflicts).length &&
    (!job || (job.retryReady && job.patch.close === true))
  );
}
// 閉じた Issue の再開（#253）。誤って完了にした付箋・PBI を GitHub へ行かずに開き直す。
// 同じ Issue の保存が残っている間・閲覧モード・競合や結果不明の停止中は押せない。
// 理由が REOPENED などの想定外の Closed には出さない（前提をサーバーが確かめられないため）。
function canReopenIssue() {
  return !!(
    editing &&
    adapter &&
    !viewOnly() &&
    editorLatest?.state === "CLOSED" &&
    [null, undefined, "COMPLETED", "NOT_PLANNED", "DUPLICATE"].includes(
      editorLatest.stateReason,
    ) &&
    !editorBusy &&
    !composing &&
    !snapshotPending &&
    !detailUnavailable &&
    !editorOutcome &&
    !Object.keys(editorConflicts).length &&
    !activeSave()
  );
}
// PBI を閉じる前の残り（#244）。完了で閉じた PBI は SP がベロシティに入り（バーンダウン・まとめと
// 同じ完了の定義）、残った子タスクは親が閉じたまま Sprint に残る。スプリントレビューで気づかずに
// 閉じないよう、ボードにある Open の子タスク（Done・見送り以外、Sprint の持ち越し #200 と同じ数え方）と、
// 受け入れ条件の節の未チェック（ボードの済み数 #191 と同じ数え方）を Close の上に出し、押したら確かめる。
// 取得済みの本文（保存前の下書きではなく editorLatest）とボードの状態だけを読み、送信は増やさない。
function closeReadiness() {
  if (
    editing?.kind !== "PBI" ||
    editorLatest?.state !== "OPEN" ||
    !adapter ||
    viewOnly()
  )
    return null;
  const tasks = state.tasks.filter(
    (t) =>
      t.lane === editing.id &&
      t.state === "OPEN" &&
      ["ToDo", "Doing", "Wait"].includes(statusColumn(t.status)),
  );
  const checks =
    typeof editorLatest.body === "string"
      ? goalChecks(editorLatest.body)
      : { done: 0, total: 0 };
  const unchecked = checks.total - checks.done;
  return tasks.length || unchecked ? { tasks, unchecked } : null;
}
const CLOSE_READINESS_NUMBERS = 5;
function closeReadinessTasksText(tasks) {
  const numbers = tasks
    .filter((t) => Number.isSafeInteger(t.number))
    .map((t) => `#${t.number}`);
  const shown = numbers.slice(0, CLOSE_READINESS_NUMBERS).join(" "),
    rest = numbers.length - CLOSE_READINESS_NUMBERS;
  return `未完了の子タスク ${tasks.length} 件${shown ? `（${shown}${rest > 0 ? ` ほか ${rest} 件` : ""}）` : ""}`;
}
function closeReadinessText(r) {
  const parts = [];
  if (r.tasks.length) parts.push(closeReadinessTasksText(r.tasks));
  if (r.unchecked) parts.push(`未チェックの受け入れ条件 ${r.unchecked} 件`);
  return `${parts.join("と")}が残っています。`;
}
function renderCloseReadiness() {
  const note = $("#close-readiness"),
    r = $("#close-issue").hidden ? null : closeReadiness();
  note.hidden = !r;
  note.textContent = r
    ? `${closeReadinessText(r)}完了で Close すると、この PBI の SP がベロシティに入ります。`
    : "";
}
function confirmCloseReadiness(reason) {
  const job = activeSave();
  // 確かめて押した Close の再試行では、同じことを聞き直さない。
  if (job?.retryReady && job.patch.close === true) return true;
  const r = closeReadiness();
  if (!r) return true;
  if (reason === "completed")
    return confirm(
      `${closeReadinessText(r)}\n完了で Close すると、この PBI の SP がベロシティに入ります。\n\nそれでも完了として Close しますか？`,
    );
  if (!r.tasks.length) return true;
  const label = reason === "duplicate" ? "重複" : "見送り";
  return confirm(
    `${closeReadinessTasksText(r.tasks)}が、親の PBI を閉じた後も Sprint に残ります。\n\nそれでも${label}として Close しますか？`,
  );
}
// 再開した Issue の Status の選び直し（#257）。再開は Project Status を推測で変えない（#253）ため、
// 再開後の付箋は Open なのに完了列に残る。詳細で Open なのに選んでいる Status が完了のとき、
// ステータスの直下で選び直しを促す。選んでいる値（下書き）で判定し、選び直せばその場で消える。
// 表示だけで送信は増やさない。閲覧モード・Project 外（Status を変えられない）では出さない。
let reopenFocusFor = null;
function statusReselect() {
  return !!(
    editing &&
    adapter &&
    !viewOnly() &&
    editorLatest?.state === "OPEN" &&
    editorLatest.projectItemId !== null &&
    statusColumn(editorDraft().status) === "Done"
  );
}
function renderStatusReselect() {
  const note = $("#status-reselect"),
    show = statusReselect();
  note.hidden = !show;
  note.textContent = show
    ? `Issue は Open ですが、Status は「${editorDraft().status}」のままです。続ける作業に合わせて選び直してください。`
    : "";
}
function dismissCloseMenu(returnFocus = false) {
  $("#close-issue-menu").hidden = true;
  $("#close-issue-options").setAttribute("aria-expanded", "false");
  if (returnFocus) $("#close-issue-options").focus();
}
function renderIssueState() {
  renderDetailIssueNumber();
  const badge = $("#issue-state"),
    button = $("#close-issue"),
    item = editorLatest,
    job = activeSave();
  const options = $("#close-issue-options");
  options.hidden = item?.state !== "OPEN";
  options.disabled = !canCloseIssue();
  if (options.hidden || options.disabled) dismissCloseMenu();
  if (!button.querySelector(".issue-close-label"))
    button.innerHTML = `${iconMarkup("issue-closed")}<span class="issue-close-label"></span>`;
  const buttonLabel = button.querySelector(".issue-close-label");
  if (!item) {
    badge.replaceChildren();
    delete badge.dataset.stateKey;
    badge.className = "issue-state";
    badge.setAttribute("aria-label", "GitHub Issueの状態");
    button.hidden = true;
    button.disabled = true;
    $("#reopen-issue").hidden = true;
    renderStatusReselect();
    buttonLabel.textContent = "IssueをClose";
    button.setAttribute("aria-busy", "false");
    renderCloseReadiness();
    return;
  }
  const open = item?.state === "OPEN",
    closed = item?.state === "CLOSED",
    completed = closed && item.stateReason === "COMPLETED";
  const reason = {
    COMPLETED: "完了",
    NOT_PLANNED: "見送り",
    DUPLICATE: "重複",
  }[item?.stateReason];
  const label = open
    ? "Open"
    : closed
      ? `Closed${reason ? ` · ${reason}` : ""}`
      : "状態未確認";
  const icon = open ? "issue-opened" : completed ? "issue-closed" : "skip";
  const key = `${item?.state}:${item?.stateReason}`;
  if (badge.dataset.stateKey !== key) {
    badge.dataset.stateKey = key;
    badge.className = `issue-state ${open ? "issue-state-open" : completed ? "issue-state-completed" : "issue-state-closed"}`;
    badge.innerHTML = `${open || closed ? iconMarkup(icon) : ""}<span>${esc(label)}</span>`;
    badge.setAttribute("aria-label", `GitHub Issue: ${label}`);
  }
  button.hidden = !open;
  button.disabled = !canCloseIssue();
  const reopen = $("#reopen-issue");
  if (!reopen.querySelector(".issue-reopen-label"))
    reopen.innerHTML = `${iconMarkup("issue-opened")}<span class="issue-reopen-label"></span>`;
  const reopening = job?.patch.reopen === true && job.phase === "posting";
  reopen.hidden = !closed || viewOnly();
  reopen.disabled = !canReopenIssue();
  reopen.querySelector(".issue-reopen-label").textContent = reopening
    ? "再開中…"
    : "Issueを再開";
  reopen.title = "IssueをOpenに戻します。Project Statusは変更しません。";
  reopen.setAttribute("aria-busy", String(reopening));
  renderStatusReselect();
  // 再開を押した後、Open と確かめられたら、送信中に押せなくなって body へ落ちたフォーカスを
  // 選び直す Status へ移す（#257）。利用者がほかの欄へ移っていれば奪わない。
  if (reopenFocusFor !== null && reopenFocusFor === editing?.id && open) {
    reopenFocusFor = null;
    const active = document.activeElement;
    if (!active || active === document.body || active === reopen)
      $('#status-choices [aria-pressed="true"]')?.focus();
  }
  buttonLabel.textContent =
    job?.patch.close && job.phase === "posting"
      ? "Close中…"
      : job?.patch.close && job.retryReady
        ? "Closeを再試行"
        : "IssueをClose";
  button.title = "完了としてCloseします。Project Statusは変更しません。";
  renderCloseReadiness();
  button.setAttribute(
    "aria-busy",
    String(job?.patch.close === true && job.phase === "posting"),
  );
}
function setComposition(value) {
  composing = value;
  if (!value && pendingEditorRemote !== undefined) {
    const incoming = pendingEditorRemote;
    pendingEditorRemote = undefined;
    reconcileEditor(incoming);
  }
  updateDirty();
}
async function ensureComposer() {
  try {
    composerModule ||= await (composerPromise ||= import("./editor-bundle.js"));

    renderComments();
    if (!$("#details").open || composer || composing) return;
    // Do not replace a native editor while it owns caret/history or a draft.
    if (document.activeElement === $("#detail-body") || editMode) return;
    composer = composerModule.createEditor(
      $("#markdown-editor"),
      editorBody,
      (value) => {
        editorBody = value;
        $("#detail-body").value = value;
        updateDirty();
      },
      setComposition,
      () => $("#detail-form").requestSubmit(),
    );

    composer.source(sourceVisible);
    composer.disabled(viewOnly());
    $("#detail-body").hidden = true;
  } catch {
    composerPromise = null;

    $(".editor-hint").hidden = false;
    $(".editor-hint").textContent =
      "本文はこの入力欄で編集できます。⌘/Ctrl + Enterで保存";
  }
}
function canonicalIssueUrl(t) {
  try {
    const u = new URL(t.url);
    return u.origin === "https://github.com" &&
      /^\/engineer-first\/idea-boost\/issues\/[1-9]\d*$/.test(u.pathname)
      ? u.href
      : null;
  } catch {
    return null;
  }
}
function detailIssueCopyUrl() {
  const item = editorLatest;
  if (!adapter || !Number.isSafeInteger(item?.number) || item.number < 1)
    return null;
  const url = canonicalIssueUrl(item);
  return url ===
    `https://github.com/engineer-first/idea-boost/issues/${item.number}`
    ? url
    : null;
}
function renderDetailIssueNumber() {
  const button = $("#detail-meta"),
    label = editorLatest ? issueLabel(editorLatest) : "Issue",
    url = detailIssueCopyUrl();
  button.textContent = label;
  button.disabled = !url;
  button.setAttribute(
    "aria-label",
    url
      ? `${label} のリンクをコピー`
      : `${label}（リンク未確認のためコピーできません）`,
  );
}
let detailCopySequence = 0,
  detailCopyTimer;
function clearDetailCopyFeedback() {
  detailCopySequence++;
  clearTimeout(detailCopyTimer);
  detailCopyTimer = undefined;
  const feedback = $("#detail-copy-feedback");
  feedback.replaceChildren();
  delete feedback.dataset.state;
}
function showDetailCopyFeedback(success) {
  const feedback = $("#detail-copy-feedback"),
    text = document.createElement("span"),
    sequence = detailCopySequence;
  feedback.replaceChildren();
  feedback.dataset.state = success ? "success" : "failure";
  if (success) {
    const check = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    check.setAttribute("viewBox", "0 0 16 16");
    check.setAttribute("aria-hidden", "true");
    check.setAttribute("focusable", "false");
    check.innerHTML = '<path d="M3 8.5 6.5 12 13 4"/>';
    feedback.append(check);
  }
  text.textContent = success ? "コピーしました" : "コピーできませんでした";
  feedback.append(text);
  detailCopyTimer = setTimeout(() => {
    if (sequence === detailCopySequence) clearDetailCopyFeedback();
  }, 2000);
}
$("#detail-meta").onclick = async () => {
  if (!$("#details").open || $("#details").classList.contains("closing"))
    return;
  const url = detailIssueCopyUrl();
  clearDetailCopyFeedback();
  if (!url) {
    showDetailCopyFeedback(false);
    return;
  }
  const source = adapter,
    session = editorSession,
    sequence = detailCopySequence;
  const current = () =>
    source === adapter &&
    session === editorSession &&
    sequence === detailCopySequence &&
    $("#details").open &&
    !$("#details").classList.contains("closing") &&
    detailIssueCopyUrl() === url;
  try {
    await navigator.clipboard.writeText(url);
    if (current()) showDetailCopyFeedback(true);
  } catch {
    if (current()) showDetailCopyFeedback(false);
  }
};
const statusPalette = {
  GRAY: "var(--status-gray)",
  BLUE: "var(--status-blue)",
  GREEN: "var(--status-green)",
  YELLOW: "var(--status-yellow)",
  ORANGE: "var(--status-orange)",
  RED: "var(--status-red)",
  PURPLE: "var(--status-purple)",
  PINK: "var(--status-pink)",
};
function statusColor(name) {
  const color = state.scope?.statusColors?.find((o) => o.name === name)?.color;
  return statusPalette[color] || statusPalette.GRAY;
}
function avatarNode(person) {
  const fallback = document.createElement("span");
  fallback.className = "person-avatar";
  fallback.textContent = (person?.login || "?").slice(0, 1).toUpperCase();
  try {
    const u = new URL(person?.avatarUrl);
    if (
      u.protocol === "https:" &&
      u.hostname === "avatars.githubusercontent.com" &&
      !u.username &&
      !u.password &&
      !u.port
    ) {
      const image = document.createElement("img");
      image.src = u.href;
      image.alt = "";
      image.decoding = "async";
      image.referrerPolicy = "no-referrer";
      image.onerror = () => image.remove();
      fallback.append(image);
    }
  } catch {}
  return fallback;
}
// Optional late-read capability. Production adapter does not enable it until
// the canonical field ID, public approval and server reader are configured.
let pointsSnapshot = null,
  pointsAdapter = null,
  pointsKey = "",
  pointsEpoch = 0;
let pointsValues = {},
  pointsScope = "",
  pointsFlight = null,
  pointsSkipSnapshot = null;
const pointsGenerations = new Map(),
  pointsVerifiedAt = new Map();
let pointsIdentities = new Map();
function paintStoryPoints() {
  for (const badge of document.querySelectorAll("[data-story-points]")) {
    const lane = state.lanes.find((l) => l.id === badge.dataset.storyPoints);
    const value =
      pointsSnapshot === state && lane?.type === "PBI"
        ? pointsValues[lane.number]
        : undefined;
    const available = typeof value === "number" && Number.isFinite(value);
    badge.hidden = !available;
    badge.textContent = available
      ? badge.id === "detail-story-points"
        ? `SP ${value}`
        : String(value)
      : "";
    if (available) badge.setAttribute("aria-label", `Story points ${value}`);
    else badge.removeAttribute("aria-label");
  }
  for (const button of document.querySelectorAll("[data-edit-points]")) {
    const lane = state.lanes.find((l) => l.id === button.dataset.editPoints);
    const editable = boardEstimateEditable("PBI", lane);
    button.hidden = !editable;
    if (editable)
      button.setAttribute(
        "aria-label",
        `${issueLabel(lane)} の Story points を書く（いまは ${pointsValues[lane.number] ?? "未設定"}）`,
      );
  }
  reconcilePointValue();
  paintBoardTotals();
  paintPointsUnset();
}
function hoursAvailable() {
  return (
    editing?.kind === "Task" &&
    state.scope?.estimateHoursField === true &&
    Object.hasOwn(issue(editing.kind, editing.id) || {}, "estimateHours")
  );
}
function renderHoursInput() {
  const ready = hoursAvailable();
  $("#estimate-hours-editor").hidden = !ready;
  if (!ready) return;
  const values = [0.5, 1, 2, 3, 4, 5, 6, 8, 12];
  // Preserve canonical arbitrary values without rounding or expanding the field schema.
  if (
    typeof editorHours === "number" &&
    Number.isFinite(editorHours) &&
    !values.includes(editorHours)
  )
    values.push(editorHours);
  values.sort((a, b) => a - b);
  renderNumberChoices(
    $("#estimate-hours-choices"),
    [...values, null],
    editorHours,
    (value) => (value === null ? "未設定" : `${value}h`),
    (value) => {
      editorHours = value;
      updateDirty();
      autoSaveField("estimateHours");
    },
  );
}
function invalidateHours() {
  hoursEpoch++;
  editorHours = undefined;
  if (editorBaseline) delete editorBaseline.estimateHours;
  if (editorLatest) delete editorLatest.estimateHours;
  $("#estimate-hours-choices").replaceChildren();
  delete $("#estimate-hours-choices").dataset.value;
  delete editorConflicts.estimateHours;
  renderConflicts();
  for (const task of state.tasks || []) delete task.estimateHours;
  if (state.scope) state.scope.estimateHoursField = false;
  clearUnestimatedHighlights();
  $("#burndown-open").hidden = true;
  burnPanel?.invalidate();
  renderHoursInput();
}
function renderNumberChoices(root, values, selected, label, choose) {
  const key = JSON.stringify([values, selected]);
  if (root.dataset.value === key) return;
  const focused = root.contains(document.activeElement)
    ? document.activeElement.dataset.value
    : null;
  root.dataset.value = key;
  root.replaceChildren(
    ...values.map((value) => {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.value = value === null ? "" : String(value);
      button.textContent = label(value);
      button.setAttribute("aria-pressed", String(selected === value));
      button.onclick = () => {
        if (!composing) choose(value);
      };
      return button;
    }),
  );
  if (focused !== null)
    [...root.children]
      .find((b) => b.dataset.value === focused)
      ?.focus({ preventScroll: true });
}
function pointsAvailable() {
  return (
    editing?.kind === "PBI" &&
    pointsSnapshot === state &&
    Object.hasOwn(pointsValues, editorLatest?.number)
  );
}
// 詳細の SP 選択の見本（#172）。開いた PBI ごとに 1 回読み、選び直しでは印だけ動かす。
let detailPointExamples = null;
async function loadDetailPointExamples(number) {
  const token = (detailPointExamples = {
    number,
    view: { state: "loading" },
  });
  renderPointExamples($("#detail-point-examples"), token.view);
  const view = await readPointExamples(number);
  if (detailPointExamples !== token) return;
  token.view = view;
  const box = $("#detail-point-examples");
  renderPointExamples(box, view);
  markPointExamples(box, editorPoints);
}
function renderPointsChoices() {
  const group = $("#story-point-editor");
  const ready = pointsAvailable();
  group.hidden = !ready;
  if (!ready) return;
  const number = editorLatest.number;
  if (detailPointExamples?.number !== number)
    void loadDetailPointExamples(number);
  else markPointExamples($("#detail-point-examples"), editorPoints);
  renderNumberChoices(
    $("#story-point-choices"),
    [0.1, 1, 2, 3, 5, 8, 13, null],
    editorPoints,
    (value) => (value === null ? "解除" : String(value)),
    (value) => {
      editorPoints = value;
      updateDirty();
      autoSaveField("storyPoints");
    },
  );
}
function reconcilePointValue() {
  if (!$("#details").open || !editorBaseline || !pointsAvailable()) {
    renderPointsChoices();
    return;
  }
  if (activeSave()?.phase === "posting") return;
  const remote = pointsValues[editorLatest.number],
    base = editorBaseline.storyPoints;
  if (
    editorPoints === base ||
    editorPoints === remote ||
    editorPoints === undefined
  ) {
    editorPoints = remote;
    editorBaseline.storyPoints = remote;
    delete editorConflicts.storyPoints;
  } else if (remote !== base) editorConflicts.storyPoints = { remote };
  editorLatest.storyPoints = remote;
  renderConflicts();
  updateDirty();
}
// Keep the existing six-number endpoint contract. The per-source pool also
// bounds stale requests after page/selection changes; no API is added for projection data.
const pointsReadPools = new WeakMap();
async function readStoryPointBatch(source, pbis, current) {
  let pool = pointsReadPools.get(source);
  if (!pool) pointsReadPools.set(source, (pool = new Set()));
  while (current() && pool.size >= 2) await Promise.race(pool);
  if (!current()) return null;
  const pending = Promise.resolve().then(() =>
    current() ? source.loadStoryPoints(pbis) : null,
  );
  const settled = pending.then(
    () => {},
    () => {},
  );
  pool.add(settled);
  try {
    return await pending;
  } catch (error) {
    // Public revocation belongs to this source, even if the old page disappeared.
    if (adapter === source && error.code === "scope_not_public")
      stopPrivateScope(error.message);
    throw error;
  } finally {
    pool.delete(settled);
  }
}
async function readStoryPointBatches(source, pbis, current) {
  let offset = 0,
    failed = false;
  const values = {};
  const worker = async () => {
    while (current() && !failed && offset < pbis.length) {
      const batch = pbis.slice(offset, offset + 6);
      offset += 6;
      let result;
      try {
        result = await readStoryPointBatch(
          source,
          batch,
          () => current() && !failed,
        );
      } catch (error) {
        failed = true;
        throw error;
      }
      if (!current() || failed) return;
      const data = result?.values;
      if (
        !data ||
        typeof data !== "object" ||
        Array.isArray(data) ||
        !Object.keys(data).length
      ) {
        pointsValues = {};
        pointsVerifiedAt.clear();
        pointsEpoch++;
        paintStoryPoints();
        return;
      }
      for (const { number } of batch)
        if (Object.hasOwn(data, number)) values[number] = data[number];
    }
  };
  const results = await Promise.allSettled(
    Array.from({ length: Math.min(2, Math.ceil(pbis.length / 6)) }, worker),
  );
  const failure = results.find((result) => result.status === "rejected");
  if (failure) throw failure.reason;
  return { values };
}
function loadStoryPoints(lanes) {
  const source = adapter;
  const pbis = lanes
    .filter((l) => l.type === "PBI")
    .map((l) => ({ id: l.id, number: l.number }));
  const key = pbis
    .map((l) => `${l.id}:${l.number}`)
    .sort()
    .join("|");
  const scope = JSON.stringify([
    displayScope(),
    state.scope?.viewFilter ?? null,
    state.scope?.filterApplied ?? null,
  ]);
  if (pointsAdapter !== source || pointsScope !== scope) {
    pointsEpoch++;
    pointsValues = {};
    pointsGenerations.clear();
    pointsVerifiedAt.clear();
    pointsIdentities.clear();
    pointsFlight = null;
    pointsKey = "";
    pointsSnapshot = null;
    pointsAdapter = source;
    pointsScope = scope;
  }
  const changed = pointsSnapshot !== state,
    selectionChanged = pointsKey !== key;
  if (selectionChanged) {
    pointsEpoch++;
    pointsFlight = null;
    const identities = new Map(pbis.map((p) => [p.number, p.id]));
    for (const number of Object.keys(pointsValues))
      if (
        pointsIdentities.get(Number(number)) !==
          identities.get(Number(number)) ||
        !identities.has(Number(number))
      )
        delete pointsValues[number];
    for (const number of pointsGenerations.keys())
      if (!identities.has(number)) pointsGenerations.delete(number);
    for (const number of pointsVerifiedAt.keys())
      if (!identities.has(number)) pointsVerifiedAt.delete(number);
    pointsIdentities = identities;
  }
  pointsSnapshot = state;
  pointsKey = key;
  if (state.storyPoints && Object.hasOwn(state.storyPoints, "values")) {
    // Board projection has already passed live field/type/scope checks. No N+1 late read.
    if (changed || selectionChanged) {
      pointsFlight = null;
      const values = state.storyPoints.values;
      const valid =
        values && typeof values === "object" && !Array.isArray(values);
      pointsValues = {};
      if (!valid || !Object.keys(values).length) {
        pointsEpoch++;
        pointsVerifiedAt.clear();
      } else
        for (const { number } of pbis) {
          const value = values[number];
          if (
            Object.hasOwn(values, number) &&
            (value === null ||
              (typeof value === "number" && Number.isFinite(value)))
          ) {
            pointsValues[number] = value;
            pointsVerifiedAt.set(number, Date.now());
          }
        }
    }
    paintStoryPoints();
    return;
  }
  if (typeof source?.loadStoryPoints !== "function") {
    pointsValues = {};
    paintStoryPoints();
    return;
  }
  if (
    (selectionChanged ||
      (changed &&
        (pointsSkipSnapshot !== state ||
          pbis.some(
            (p) =>
              !Object.hasOwn(pointsValues, p.number) ||
              Date.now() - (pointsVerifiedAt.get(p.number) || 0) >= 45000,
          )))) &&
    !pointsFlight &&
    pbis.length
  ) {
    const epoch = pointsEpoch;
    const generations = new Map(
      pbis.map((p) => [p.number, pointsGenerations.get(p.number) || 0]),
    );
    const current = () =>
      epoch === pointsEpoch && adapter === source && pointsFlight === flight;
    const unchanged = (number) =>
      generations.get(number) === (pointsGenerations.get(number) || 0);
    const flight = {};
    pointsFlight = flight;
    // Keep verified values during an in-flight refresh, not after a failed result.
    Promise.resolve()
      .then(() => readStoryPointBatches(source, pbis, current))
      .then((result) => {
        if (!current()) return;
        const values = result?.values;
        const validObject =
          values && typeof values === "object" && !Array.isArray(values);
        // Empty projection can mean the public field definition has been revoked.
        if (!validObject || !Object.keys(values).length) {
          pointsValues = {};
          pointsVerifiedAt.clear();
          pointsEpoch++; // An older mutation readback cannot revive a revoked field.
        } else
          for (const { number } of pbis) {
            if (!unchanged(number)) continue;
            const value = values[number];
            if (
              Object.hasOwn(values, number) &&
              (value === null ||
                (typeof value === "number" && Number.isFinite(value)))
            ) {
              pointsValues[number] = value;
              pointsVerifiedAt.set(number, Date.now());
            } else delete pointsValues[number];
          }
        paintStoryPoints();
      })
      .catch((error) => {
        if (!current()) return;
        if (error.code === "scope_not_public") {
          stopPrivateScope(error.message);
          return;
        }
        for (const { number } of pbis)
          if (unchanged(number)) delete pointsValues[number];
        paintStoryPoints();
      })
      .finally(() => {
        if (pointsFlight === flight) pointsFlight = null;
      });
  }
  paintStoryPoints();
}
function detailStoryPoints(t) {
  const badge = $("#detail-story-points");
  badge.dataset.storyPoints = editing?.kind === "PBI" ? t.id : "";
  paintStoryPoints();
}
const authorRenderKeys = new WeakMap();
function renderAuthor(t) {
  const root = $("#issue-author"),
    a = t?.author;
  const key = JSON.stringify(a || null);
  if (root.childElementCount && authorRenderKeys.get(root) === key) return;
  authorRenderKeys.set(root, key);
  root.replaceChildren(avatarNode(a));
  const text = document.createElement("span");
  text.textContent = "作成者";
  root.append(text);
  const label = a?.name
    ? `${a.name} (@${a.login})`
    : a?.login || "削除済み・不明";
  let name = document.createElement("span");
  try {
    const u = new URL(a?.url);
    if (
      u.origin === "https://github.com" &&
      !u.username &&
      !u.password &&
      /^\/(?:apps\/)?[a-z\d-]+\/?$/i.test(u.pathname) &&
      !u.search &&
      !u.hash
    ) {
      name = document.createElement("a");
      name.href = u.href;
      name.target = "_blank";
      name.rel = "noopener noreferrer";
    }
  } catch {}
  name.textContent = label;
  name.title = label;
  root.append(name);
  if (a?.type === "Bot") {
    const bot = document.createElement("span");
    bot.textContent = "Bot";
    root.append(bot);
  }
}
function renderDetailChoices() {
  const select = $("#detail-assignee"),
    root = $("#assignee-tiles");
  const people = new Map(
    [
      ...(editorBaseline?.assignees || []),
      ...(editorLatest?.assignees || []),
      ...(state.assigneeOptions || []),
    ].map((a) => [a.login, a]),
  );
  const existing = new Map([...root.children].map((b) => [b.dataset.login, b]));
  const wanted = new Set();
  for (const option of select.options) {
    const login = option.value,
      person = people.get(login) || { login },
      key = JSON.stringify(person);
    wanted.add(login);
    let button = existing.get(login);
    if (!button) {
      button = document.createElement("button");
      button.type = "button";
      button.dataset.login = login;
      button.className = "assignee-tile";
      root.append(button);
    }
    button.onclick = () => {
      option.selected = !option.selected;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    };
    if (button.dataset.person !== key) {
      const label = document.createElement("span");
      label.textContent = person.name || login;
      button.replaceChildren(avatarNode(person), label);
      button.dataset.person = key;
    }
    button.title = person.name ? `${person.name} (@${login})` : login;
    button.setAttribute("aria-label", `担当者 ${button.title}`);
    button.setAttribute("aria-pressed", String(option.selected));
  }
  for (const [login, button] of existing)
    if (!wanted.has(login)) button.remove();
  const status = $("#detail-status"),
    choices = $("#status-choices");
  const old = new Map([...choices.children].map((b) => [b.dataset.status, b]));
  const names = new Set();
  for (const option of status.options) {
    const value = option.value;
    names.add(value);
    let button = old.get(value);
    if (!button) {
      button = document.createElement("button");
      button.type = "button";
      button.dataset.status = value;
      button.className = "status-choice status-chip";
      const dot = document.createElement("i"),
        label = document.createElement("span");
      dot.className = "status-dot";
      label.textContent = option.textContent;
      button.append(dot, label);
      choices.append(button);
      button.onclick = () => {
        if (status.disabled) return;
        status.value = value;
        status.dispatchEvent(new Event("change", { bubbles: true }));
      };
    }
    button
      .querySelector("i")
      .style.setProperty("--status-color", statusColor(value));
    button.setAttribute("aria-pressed", String(value === status.value));
    button.disabled = status.disabled;
  }
  for (const [value, b] of old) if (!names.has(value)) b.remove();
}
function progressMarkup(done, total, laneId) {
  const dense = total > 40;
  const explanation = dense
    ? `${done}/${total}件完了（多数のため連続表示）`
    : `${done}/${total}件完了`;
  const marks =
    total === 0
      ? ""
      : dense
        ? `<b style="width:${(done / total) * 100}%"></b>`
        : Array.from(
            { length: total },
            (_, i) =>
              `<span class="progress-segment${i < done ? " complete" : ""}"></span>`,
          ).join("");
  return `<div class="lane-progress"><div class="progress-track${dense ? " dense-progress" : ""}" role="progressbar" aria-label="タスク完了数" aria-valuemin="0" aria-valuemax="${total || 1}" aria-valuenow="${done}" aria-valuetext="${explanation}" title="${explanation}">${marks}</div><span class="progress-count">${done}/${total}</span>${laneId === undefined ? "" : `<span class="lane-hours" data-lane-hours="${esc(laneId)}" hidden></span>`}</div>`;
}

// Issue のラベル（#334）。読み取り専用で並べる。ラベルを読めなかった・1 件も無い Issue では欄ごと出さない。
function renderLabels(t) {
  const root = $("#detail-labels"),
    list = root.querySelector(".detail-label-list");
  const labels = Array.isArray(t?.labels) ? t.labels : [];
  list.replaceChildren(
    ...labels.map((l) => {
      const item = document.createElement("li");
      item.textContent = l.name;
      if (/^[0-9a-f]{6}$/i.test(l.color))
        item.style.setProperty("--label-color", `#${l.color}`);
      return item;
    }),
  );
  if (labels.length && t.labelsMore) {
    const more = document.createElement("li");
    more.className = "detail-label-more";
    more.textContent = "ほかにもあり（GitHub で確認）";
    list.append(more);
  }
  root.hidden = !labels.length;
}
function fillDetail() {
  fillingDetail = true;
  try {
    fillDetailFields();
  } finally {
    fillingDetail = false;
  }
}
function fillDetailFields() {
  sourceVisible = false;
  $("#markdown-source").setAttribute("aria-pressed", "false");
  $("#markdown-source").innerHTML = "原文を確認 <kbd>F8</kbd>";
  $("#editor-options").dataset.tooltip = "本文の補助操作（原文切替: F8）";
  composer?.source(false);
  const original = issue(editing.kind, editing.id);
  if (!original) return;
  const t = clone(original);
  if (
    pointsSnapshot === state &&
    Object.hasOwn(pointsValues, t.number) &&
    editing.kind === "PBI"
  )
    t.storyPoints = pointsValues[t.number];
  renderAuthor(t);
  renderLabels(t);
  detailStoryPoints(t);
  editorBaseline = clone(t);
  editorLatest = clone(t);
  editorConflicts = {};
  pendingEditorRemote = undefined;
  $("#detail-heading").textContent = t.title;
  const url = canonicalIssueUrl(t);
  if (url) $("#detail-heading").href = url;
  else $("#detail-heading").removeAttribute("href");
  $("#detail-status").innerHTML = rawStatuses
    .map((s) => `<option>${esc(s)}</option>`)
    .join("");
  const users = new Map(
    [...(state.assigneeOptions || []), ...(t.assignees || [])].map((a) => [
      a.login,
      a,
    ]),
  );
  $("#detail-assignee").multiple = true;
  $("#detail-assignee").size = Math.min(7, Math.max(3, users.size));
  $("#detail-assignee").innerHTML = [...users.values()]
    .map(
      (a) =>
        `<option value="${esc(a.login)}">${esc(a.name || a.login)}</option>`,
    )
    .join("");
  for (const key of editorFields) writeField(key, fieldValue(t, key));
  $("#detail-status").disabled = t.projectItemId === null;
  $("#detail-note").hidden = t.projectItemId !== null;
  $("#detail-note").textContent =
    "このIssueはProject外のため、ステータスは変更できません。";
  $("#body-hint").hidden = editing.kind !== "PBI";
  finishTitle(false);
  $("#detail-error").hidden = !editorOutcome;
  renderConflicts();
  updateDirty();
}
function updateDetailSync() {
  const indicator = $("#detail-sync");
  const message = editorOutcome
    ? "入力を保持しています。保存結果の確認が必要です。"
    : detailUnavailable
      ? "現在の表示範囲から外れています。入力は保持しています。"
      : Object.keys(editorConflicts).length
        ? "同じ項目にGitHub側の変更があります。内容を選んでください。"
        : lastReadError
          ? editorSaved
            ? "保存は完了しましたが、最新データを取得できません。接続を再確認してください。"
            : "同期できませんでした。入力は続けられます。"
          : "";
  indicator.hidden = !message;
  indicator.textContent = message;
  indicator.title = message;
  if (message) indicator.setAttribute("aria-label", message);
  else indicator.removeAttribute("aria-label");
}
function reconcileEditor(current) {
  if (!$("#details").open) return;
  if (activeSave()?.phase === "posting") return;
  if (composing) {
    pendingEditorRemote = current;
    return;
  }
  detailUnavailable = !current;
  if (!current) {
    syncEditorControls();
    return;
  }
  editorLatest = {
    ...clone(current),
    ...(!Object.hasOwn(current, "estimateHours") &&
    Object.hasOwn(editorBaseline, "estimateHours")
      ? { estimateHours: editorBaseline.estimateHours }
      : {}),
    ...(Object.hasOwn(editorBaseline, "storyPoints")
      ? { storyPoints: editorBaseline.storyPoints }
      : {}),
  };
  renderAuthor(current);
  renderLabels(current);
  for (const person of [
    ...(state.assigneeOptions || []),
    ...(current.assignees || []),
  ]) {
    const option = [...$("#detail-assignee").options].find(
      (o) => o.value === person.login,
    );
    if (option) option.textContent = person.name || person.login;
    else
      $("#detail-assignee").add(
        new Option(person.name || person.login, person.login),
      );
  }
  const draft = editorDraft();
  for (const key of editorFields) {
    if (
      ["storyPoints", "estimateHours"].includes(key) &&
      !Object.hasOwn(current, key)
    )
      continue;
    const base = fieldValue(editorBaseline, key),
      remote = fieldValue(current, key),
      local = draft[key];
    if (equalField(local, base) || equalField(local, remote)) {
      if (!equalField(local, remote)) writeField(key, remote);
      setBaseField(key, remote);
      delete editorConflicts[key];
    } else if (!equalField(remote, base)) editorConflicts[key] = { remote };
    else delete editorConflicts[key];
  }
  $("#detail-heading").textContent = $("#detail-title").value || current.title;
  renderConflicts();
  updateDirty();
}
function renderConflicts() {
  const root = $("#editor-conflicts");
  root.replaceChildren();
  root.hidden = !Object.keys(editorConflicts).length;
  for (const [key, { remote }] of Object.entries(editorConflicts)) {
    const section = document.createElement("section");
    section.className = "field-conflict";
    const title = document.createElement("strong");
    title.textContent = fieldNames[key] + "がGitHubでも更新されました";
    section.append(title);
    const details = document.createElement("details"),
      summary = document.createElement("summary"),
      pre = document.createElement("pre");
    summary.textContent = "GitHubの変更を確認";
    pre.textContent = Array.isArray(remote)
      ? remote.join(", ")
      : (remote ?? "未設定");
    details.append(summary, pre);
    section.append(details);
    for (const [choice, label] of [
      ["mine", "自分の変更を残す"],
      ["remote", "GitHubの変更を使う"],
    ]) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = label;
      b.dataset.resolve = key;
      b.dataset.choice = choice;
      b.onclick = () => {
        if (choice === "remote") writeField(key, remote);
        setBaseField(key, remote);
        delete editorConflicts[key];
        renderConflicts();
        updateDirty();
      };
      section.append(b);
    }
    root.append(section);
  }
}
function reconcileDetail() {
  if (!$("#details").open) return;
  const current = issue(editing.kind, editing.id);
  reconcileEditor(current);
}
let linkedPrFlight = null,
  linkedPrItems = [],
  linkedPrCursor = null;
function clearLinkedPrs() {
  linkedPrFlight = null;
  linkedPrItems = [];
  linkedPrCursor = null;
  $("#linked-prs").replaceChildren();
  $("#linked-prs").hidden = true;
}
async function loadLinkedPrs(more = false) {
  if (!adapter?.loadPullRequests || !$("#details").open || linkedPrFlight)
    return;
  const session = editorSession,
    source = adapter,
    root = $("#linked-prs"),
    token = {};
  linkedPrFlight = token;
  if (!linkedPrItems.length) {
    root.hidden = false;
    root.textContent = "PR…";
  }
  try {
    const data = await source.loadPullRequests(
      editorLatest.number,
      more ? linkedPrCursor : null,
    );
    if (
      source !== adapter ||
      session !== editorSession ||
      linkedPrFlight !== token
    )
      return;
    if (!Array.isArray(data.prs)) throw Error("invalid_pr_response");
    const safe = data.prs.filter(
      (p) =>
        Number.isSafeInteger(p.number) &&
        p.number > 0 &&
        p.url ===
          `https://github.com/engineer-first/idea-boost/pull/${p.number}` &&
        typeof p.title === "string" &&
        ["OPEN", "CLOSED", "MERGED"].includes(p.state),
    );
    linkedPrItems = [
      ...new Map(
        [...(more ? linkedPrItems : []), ...safe].map((p) => [p.number, p]),
      ).values(),
    ];
    linkedPrCursor = data.nextCursor || null;
    root.replaceChildren();
    for (const p of linkedPrItems) {
      const a = document.createElement("a"),
        label = document.createElement("span");
      const kind =
        p.state === "MERGED"
          ? "merged"
          : p.state === "CLOSED"
            ? "closed"
            : p.isDraft
              ? "draft"
              : "open";
      const names = {
        merged: "マージ済み",
        closed: "未マージでクローズ",
        draft: "ドラフト",
        open: "オープン",
      };
      a.className = "linked-pr pr-" + kind;
      a.href = p.url;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.title = `${names[kind]} · #${p.number} ${p.title}`;
      a.setAttribute("aria-label", a.title + "（新しいタブ）");
      const icons = {
        open: "git-pull-request",
        draft: "git-pull-request-draft",
        closed: "git-pull-request-closed",
        merged: "git-merge",
      };
      a.innerHTML = iconMarkup(icons[kind]);
      label.textContent = `#${p.number} ${p.title}`;
      a.append(label);
      root.append(a);
    }
    if (linkedPrCursor) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = "ほかのPR";
      b.onclick = () => loadLinkedPrs(true);
      root.append(b);
    }
    root.hidden = !linkedPrItems.length && !linkedPrCursor;
  } catch (error) {
    if (source !== adapter) return;
    // Revocation belongs to the connection, not to the drawer that requested it.
    if (error.code === "scope_not_public") {
      stopPrivateScope(error.message);
      return;
    }
    if (session !== editorSession || linkedPrFlight !== token) return;
    root.hidden = false;
    root.replaceChildren();
    const text = document.createElement("span"),
      retry = document.createElement("button");
    text.textContent = "関連PRを取得できません。";
    retry.type = "button";
    retry.textContent = "再試行";
    retry.onclick = () => loadLinkedPrs();
    root.append(text, retry);
  } finally {
    if (linkedPrFlight === token) linkedPrFlight = null;
  }
}
const commentDrafts = new Map();
let commentPreview = false; // コメントの「書く / プレビュー」（#226）
const commentReadPools = new WeakMap();
async function readCommentPage(source, number, page, current) {
  let pool = commentReadPools.get(source);
  if (!pool) commentReadPools.set(source, (pool = new Set()));
  while (current() && pool.size >= 2) await Promise.race(pool);
  if (!current()) return null;
  const pending = Promise.resolve().then(() =>
    current() ? source.loadComments(number, page) : null,
  );
  const settled = pending.then(
    () => {},
    () => {},
  );
  pool.add(settled);
  try {
    return await pending;
  } finally {
    pool.delete(settled);
  }
}
let commentConfirmed = new Map();
let commentItems = [],
  commentNext = null,
  commentLoadedPages = 0,
  commentsLoading = false,
  commentRead = null,
  commentRefreshQueued = null,
  commentComposing = false;
// コメントのリアクションの選択（#232）。
let reactionPicker = null; // { id, trigger }
// 選択の要素は 1 つだけで、開いたコメントの見出しの下へ動かす。一覧の描き直しで外れても参照で持つ。
const reactionPickerEl = $("#reaction-picker");
function commentEntry() {
  const n = editorLatest?.number;
  const entry = n ? commentDrafts.get(n) : null;
  return entry?.source === adapter ? entry : null;
}
function protectedComment(entry) {
  return !!(entry?.posting || entry?.outcome || entry?.error);
}
function commentDirty() {
  const entry = commentEntry();
  return !!entry?.body.trim() && !protectedComment(entry);
}
function hasCommentWork() {
  return [...commentDrafts.values()].some(
    (entry) =>
      entry.source === adapter &&
      (protectedComment(entry) || entry.body.trim()),
  );
}
function discardUnsubmittedComment() {
  const entry = commentEntry();
  if (entry && !protectedComment(entry)) {
    entry.body = "";
    entry.editing = null;
  }
}
function currentCommentView(entry) {
  return (
    entry.source === adapter &&
    commentEntry() === entry &&
    $("#details").open &&
    !$("#details").classList.contains("closing")
  );
}
function clearComments() {
  commentDrafts.clear();
  commentConfirmed = new Map();
  commentItems = [];
  commentNext = null;
  commentLoadedPages = 0;
  commentsLoading = false;
  commentRead = null;
  commentRefreshQueued = null;
  commentComposing = false;
  $("#comments-list")
    .querySelectorAll(".comment-content")
    .forEach((n) => composerModule?.clearPreview(n));
  closeReactionPicker(false);
  $("#comment-reaction-state").textContent = "";
  $("#comments-list").replaceChildren();
  $("#comments-list").setAttribute("aria-busy", "false");
  $("#comments-status").textContent = "";
  $("#comments-status").removeAttribute("title");
  $("#comments-skeleton").hidden = true;
  $("#comment-body").value = "";
  $("#comment-body").disabled = false;
  closeMention();
  setCommentPreview(false);
  $("#post-comment").disabled = true;
  $("#post-comment").textContent = "コメントを投稿";
  $("#comment-state").textContent = "";
  $("#comment-error").textContent = "";
  $("#comment-error").hidden = true;
  $("#comments-more").hidden = true;
  $("#comments-refresh").disabled = false;
  $("#comments-refresh").setAttribute("aria-busy", "false");
}
function setupComments() {
  const n = editorLatest.number;
  if (commentDrafts.get(n)?.source !== adapter)
    commentDrafts.set(n, {
      source: adapter,
      body: "",
      requestId: null,
      outcome: null,
      error: "",
      posting: false,
      confirmed: new Map(),
      confirmedEpoch: 0,
      // 自分がボードから投稿したコメント id（サーバーの mine）と、編集中のコメント（#184）。
      mine: new Set(),
      editing: null,
      // ボードから付けたリアクション（#232）。コメント id → 種類 → { count（ボードで付けている人数）, mine }。
      boardReactions: new Map(),
      // 送信中のリアクション（"id:種類"）と、結果不明で止めている間の文言。
      reacting: new Set(),
      reactionOutcome: null,
    });
  commentItems = [];
  commentConfirmed = commentEntry().confirmed;
  commentNext = null;
  commentLoadedPages = 0;
  commentsLoading = false;
  commentRead = null;
  commentRefreshQueued = null;
  commentComposing = false;
  $("#comment-body").value = commentEntry().body;
  closeMention();
  setCommentPreview(false);
  $("#comments-list")
    .querySelectorAll(".comment-content")
    .forEach((n) => composerModule?.clearPreview(n));
  closeReactionPicker(false);
  $("#comment-reaction-state").textContent =
    commentEntry().reactionOutcome || "";
  $("#comments-list").replaceChildren();
  $("#comments-status").textContent = "コメントを読み込み中…";
  $("#comments-status").removeAttribute("title");
  renderComments(); // Same-source ACK evidence stays visible even if the new GET fails.
  syncCommentControls();
}
function syncCommentControls() {
  const entry = commentEntry();
  if (!entry) return;
  $("#comment-body").disabled = !!entry.posting;
  $("#post-comment").disabled =
    !entry.body.trim() ||
    !!entry.posting ||
    editorPosting ||
    !!entry.outcome ||
    commentComposing ||
    detailUnavailable ||
    $("#details").classList.contains("closing");
  const editing = entry.editing;
  $("#post-comment").textContent = editing
    ? entry.posting
      ? "保存中…"
      : "コメントを保存"
    : entry.posting
      ? "投稿中…"
      : "コメントを投稿";
  $("#comment-body-label").textContent = editing
    ? "コメントを編集"
    : "コメントを追加";
  $("#cancel-comment-edit").hidden = !editing;
  $("#cancel-comment-edit").disabled = !!entry.posting || !!entry.outcome;
  for (const article of $("#comments-list").children)
    article.classList.toggle(
      "comment-editing",
      Number(article.dataset.commentId) === editing?.id,
    );
  $("#comment-error").hidden = !entry.outcome;
  $("#comment-error").textContent = entry.outcome || "";
  $("#comment-state").textContent = entry.error || "";
  $("#comments-refresh").disabled = commentsLoading;
  $("#comments-refresh").setAttribute("aria-busy", String(commentsLoading));
  $("#comments-more").hidden = !commentNext;
  $("#comments-more").disabled = commentsLoading;
  syncQuoteButtons();
  renderCommentPreview();
}
const commentRenderKeys = new WeakMap();
// GitHub で付いたリアクションの数（#231）。サーバーが 8 種・1 以上だけに絞った集計を、
// 本文の下に絵文字と数で並べる。数は読むだけで、ここからは付け外ししない。
const REACTION_EMOJI = [
  ["+1", "👍", "いいね"],
  ["-1", "👎", "よくない"],
  ["laugh", "😄", "笑い"],
  ["hooray", "🎉", "祝い"],
  ["confused", "😕", "困惑"],
  ["heart", "❤️", "ハート"],
  ["rocket", "🚀", "ロケット"],
  ["eyes", "👀", "見ている"],
];
// ボードから付けた分（#232）は GitHub 上では GitHub App 名義の 1 件にまとまる。札の数は「付けた人数」
// として、GitHub の数から App の 1 件を除き、ボードで付けている人数を足して出す。
function commentReactions(c, board = null) {
  const raw = c?.reactions;
  const r = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  return REACTION_EMOJI.flatMap(([key, emoji, name]) => {
    const github = Number.isSafeInteger(r[key]) && r[key] > 0 ? r[key] : 0;
    const b = board?.[key];
    const boardCount =
      Number.isSafeInteger(b?.count) && b.count > 0 ? b.count : 0;
    const count = boardCount ? Math.max(github, 1) - 1 + boardCount : github;
    return count > 0
      ? [{ key, emoji, name, count, github, boardCount, mine: !!b?.mine }]
      : [];
  });
}
function reactionTitle({ name, count, github, boardCount, mine }) {
  let text = `${name} ${count} 件`;
  if (boardCount)
    text += `（ボードから ${boardCount} 人。GitHub 上は App の名前で 1 件にまとめて付き、GitHub では ${github} 件）`;
  if (mine) text += "。自分も付けています";
  return text;
}
function renderCommentReactions(article, body, c, board, interactive) {
  const list = commentReactions(c, board);
  let row = article.querySelector(".comment-reactions");
  if (!list.length) {
    row?.remove();
    return;
  }
  if (!row) {
    row = document.createElement("ul");
    row.className = "comment-reactions";
    row.setAttribute("aria-label", "リアクション");
  }
  if (body.nextSibling !== row) body.after(row);
  row.replaceChildren(
    ...list.map((item) => {
      const { key, emoji, name, count, mine } = item;
      const li = document.createElement("li"),
        icon = document.createElement("span"),
        num = document.createElement("span"),
        label = document.createElement("span");
      li.dataset.reaction = key;
      li.title = reactionTitle(item);
      icon.textContent = emoji;
      icon.setAttribute("aria-hidden", "true");
      num.textContent = String(count);
      num.setAttribute("aria-hidden", "true");
      label.className = "visually-hidden";
      label.textContent = `${emoji} ${name} ${count} 件`;
      // 付け外しできる接続では札を押せるボタンにする（#232）。押すと自分の分を付け外しする。
      if (interactive) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "comment-reaction-toggle";
        button.setAttribute("aria-pressed", String(mine));
        button.append(icon, num, label);
        li.append(button);
      } else li.append(icon, num, label);
      if (mine) li.classList.add("is-mine");
      return li;
    }),
  );
}
function renderComments() {
  const root = $("#comments-list");
  const existing = new Map(
    [...root.children].map((n) => [Number(n.dataset.commentId), n]),
  );
  const kept = new Set();
  let position = 0;
  const loadedIds = new Set(commentItems.map((c) => c.id));
  const displayed = [
    ...commentItems,
    ...[...commentConfirmed.values()].filter((c) => !loadedIds.has(c.id)),
  ].sort((a, b) => a.id - b.id);
  const wanted = new Set(displayed.map((c) => c.id));
  for (const [id, article] of existing) {
    if (!wanted.has(id)) {
      composerModule?.clearPreview(article.querySelector(".comment-content"));
      article.remove();
      existing.delete(id);
    }
  }
  for (const c of displayed) {
    const bodyKey = JSON.stringify([c.body, !!composerModule]);
    // 編集は一覧（GET）で読んだ版だけ。開いたときの updated_at を前提に送るため（#184）。
    const editable =
      loadedIds.has(c.id) &&
      !!commentEntry()?.mine.has(c.id) &&
      typeof c.updatedAt === "string" &&
      !!adapter?.editComment;
    // リアクションの付け外し（#232）は一覧（GET）で読んだコメントだけ。
    const reactable = loadedIds.has(c.id) && !!adapter?.reactComment;
    const metaKey = JSON.stringify([
      c.author,
      c.url,
      c.createdAt,
      loadedIds.has(c.id),
      editable,
      reactable,
    ]);
    const previous = existing.get(c.id);
    const oldKeys = previous && commentRenderKeys.get(previous);
    const article = previous || document.createElement("article");
    const body =
      previous?.querySelector(".comment-content") ||
      document.createElement("div");
    article.className = "issue-comment";
    article.dataset.commentId = String(c.id);
    if (typeof c.createdAt === "string")
      article.dataset.createdAt = c.createdAt;
    else delete article.dataset.createdAt;
    if (oldKeys?.body !== bodyKey) {
      if (composerModule) composerModule.preview(c.body, body);
      else body.textContent = c.body;
    }
    if (oldKeys?.meta !== metaKey) {
      const header = document.createElement("header"),
        author = document.createElement("strong"),
        link = document.createElement("a");
      body.className = "markdown-preview comment-content";
      author.textContent = c.author?.login || "削除されたユーザー";
      const avatar = c.author?.avatarUrl;
      if (
        typeof avatar === "string" &&
        /^https:\/\/avatars\.githubusercontent\.com\//.test(avatar)
      ) {
        const img = document.createElement("img");
        img.src = avatar;
        img.alt = "";
        img.width = 24;
        img.height = 24;
        header.append(img);
      }
      link.textContent = Number.isFinite(Date.parse(c.createdAt))
        ? new Date(c.createdAt).toLocaleString("ja-JP")
        : "GitHub";
      if (
        typeof c.url === "string" &&
        /^https:\/\/github\.com\/engineer-first\/idea-boost\/issues\/[1-9]\d*#issuecomment-\d+$/.test(
          c.url,
        )
      ) {
        link.href = c.url;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
      }
      header.append(author, link);
      if (!loadedIds.has(c.id)) {
        const note = document.createElement("span");
        note.textContent = "投稿したコメント（投稿時の内容）";
        header.append(note);
      }
      if (c.author?.type === "Bot") {
        const bot = document.createElement("span");
        bot.textContent = "GitHub App / Bot";
        header.append(bot);
      }
      const quote = document.createElement("button");
      quote.type = "button";
      quote.className = "quiet-button comment-quote";
      quote.textContent = "引用して返信";
      quote.setAttribute(
        "aria-label",
        `${c.author?.login || "削除されたユーザー"}のコメントを引用して返信`,
      );
      header.append(quote);
      if (reactable) {
        const react = document.createElement("button");
        react.type = "button";
        react.className = "quiet-button comment-react";
        react.textContent = "リアクション";
        react.setAttribute("aria-haspopup", "true");
        react.setAttribute("aria-expanded", "false");
        react.setAttribute(
          "aria-label",
          `${c.author?.login || "削除されたユーザー"}のコメントにリアクションを付ける`,
        );
        header.append(react);
      }
      if (editable) {
        const edit = document.createElement("button");
        edit.type = "button";
        edit.className = "quiet-button comment-edit";
        edit.textContent = "編集";
        edit.setAttribute("aria-label", "自分のコメントを編集");
        header.append(edit);
      }
      const oldHeader = article.querySelector("header");
      if (oldHeader) oldHeader.replaceWith(header);
      else article.append(header, body);
    }
    const board = commentEntry()?.boardReactions.get(c.id) || null;
    const reactionsKey = JSON.stringify([
      commentReactions(c, board),
      reactable,
    ]);
    if (oldKeys?.reactions !== reactionsKey)
      renderCommentReactions(article, body, c, board, reactable);
    commentRenderKeys.set(article, {
      body: bodyKey,
      meta: metaKey,
      reactions: reactionsKey,
    });
    if (root.children[position] !== article)
      root.insertBefore(article, root.children[position] || null);
    kept.add(article);
    position++;
  }
  for (const article of [...root.children])
    if (!kept.has(article)) {
      const body = article.querySelector(".comment-content");
      if (body) composerModule?.clearPreview(body);
      article.remove();
    }
  // 「さらに読み込む」で足したコメントにも同じ基準で付ける（#171）。
  paintNewComments();
  // 見出しの描き直し・コメントの削除で開いていた選択の元が消えたら閉じる（#232）。
  if (reactionPicker && !reactionPicker.trigger.isConnected)
    closeReactionPicker(false);
  syncQuoteButtons();
}
// 引用して返信（#181）: Issue コメントの議論で、どの発言に答えるかを手で写さずに示す。
// 元の原文（選択があれば選んだ部分だけ）を各行 "> " で引用し、人の投稿者なら "@login " を続けて
// 入力欄の末尾に足す。書きかけは消さない。送信は人が押すまで行わず、下書きの扱いは通常の入力と
// 同じ（input イベントを通す）。投稿中・結果不明・閲覧モードでは入力欄と同じく押せない。
function quoteBlocked() {
  const entry = commentEntry();
  return (
    !entry ||
    !!entry.posting ||
    !!entry.outcome ||
    detailUnavailable ||
    viewOnly() ||
    $("#details").classList.contains("closing")
  );
}
function syncQuoteButtons() {
  const blocked = quoteBlocked();
  for (const b of $("#comments-list").querySelectorAll(".comment-quote"))
    b.disabled = blocked;
  const editing = !!commentEntry()?.editing;
  for (const b of $("#comments-list").querySelectorAll(".comment-edit"))
    b.disabled = blocked || editing;
  syncReactionButtons();
}
function commentQuoteText(article, comment) {
  const content = article.querySelector(".comment-content");
  const sel = window.getSelection();
  const picked =
    sel &&
    !sel.isCollapsed &&
    content?.contains(sel.anchorNode) &&
    content.contains(sel.focusNode)
      ? sel.toString()
      : "";
  return (picked.trim() ? picked : comment.body || "").trim();
}
function quoteReply(article) {
  if (quoteBlocked()) return;
  const id = Number(article.dataset.commentId);
  const comment =
    commentItems.find((c) => c.id === id) || commentConfirmed.get(id);
  if (!comment) return;
  const text = commentQuoteText(article, comment);
  const login = comment.author?.login;
  const quoted = text
    .split(/\r?\n/)
    .map((line) => (line.trim() ? `> ${line}` : ">"))
    .join("\n");
  const insert =
    (quoted ? `${quoted}\n\n` : "") +
    (login && comment.author?.type !== "Bot" ? `@${login} ` : "");
  if (!insert) return;
  const box = $("#comment-body");
  const before = box.value;
  const gap = !before
    ? ""
    : before.endsWith("\n\n")
      ? ""
      : before.endsWith("\n")
        ? "\n"
        : "\n\n";
  if (
    before.length + gap.length + insert.length >
    Number(box.maxLength || 20000)
  ) {
    $("#comment-state").textContent =
      "引用が長すぎます。コメントの中の文字を選んでから押すと、その部分だけを引用します。";
    return;
  }
  setCommentPreview(false);
  box.focus();
  box.setRangeText(gap + insert, before.length, before.length, "end");
  box.scrollTop = box.scrollHeight;
  box.dispatchEvent(new Event("input", { bubbles: true }));
}
// 選択を保ったまま押せるよう、ボタンの mousedown で選択を崩さない。
// 選択を開いたまま「リアクション」へ焦点を戻して Escape を押したときも、選択だけを閉じる（詳細は閉じない）。
$("#comments-list").addEventListener("keydown", (e) => {
  if (
    e.key !== "Escape" ||
    !reactionPicker ||
    e.target !== reactionPicker.trigger
  )
    return;
  e.preventDefault();
  e.stopPropagation();
  closeReactionPicker(false);
});
$("#comments-list").addEventListener("mousedown", (e) => {
  if (e.target.closest(".comment-quote")) e.preventDefault();
});
$("#comments-list").addEventListener("click", (e) => {
  const button = e.target.closest(".comment-quote");
  const article = button?.closest(".issue-comment");
  if (article && !button.disabled) quoteReply(article);
  const toggle = e.target.closest(".comment-reaction-toggle");
  if (toggle && !toggle.disabled)
    void toggleReaction(
      Number(toggle.closest(".issue-comment").dataset.commentId),
      toggle.closest("li").dataset.reaction,
    );
  const react = e.target.closest(".comment-react");
  if (react && !react.disabled) {
    if (reactionPicker?.trigger === react) closeReactionPicker();
    else openReactionPicker(react);
  }
  const edit = e.target.closest(".comment-edit");
  if (edit && !edit.disabled)
    startCommentEdit(Number(edit.closest(".issue-comment").dataset.commentId));
});
// コメントのリアクションの付け外し（#232）。札を押すと自分の分を付け外しし、見出しの「リアクション」で
// 8 種から選ぶ。GitHub 上は GitHub App 名義の 1 件にまとまるので、誰が付けたかは Issue の DO が
// ログイン利用者ごとに残す。書き込みは DO の queue・request 記録を通り、結果不明は止めて自動再送しない。
function reactionBlocked(entry) {
  return (
    !entry ||
    !adapter?.reactComment ||
    !!entry.reactionOutcome ||
    detailUnavailable ||
    viewOnly() ||
    $("#details").classList.contains("closing")
  );
}
function syncReactionButtons() {
  const entry = commentEntry();
  const blocked = reactionBlocked(entry);
  for (const b of $("#comments-list").querySelectorAll(
    ".comment-reaction-toggle",
  )) {
    const id = Number(b.closest(".issue-comment")?.dataset.commentId);
    b.disabled =
      blocked ||
      !!entry?.reacting.has(`${id}:${b.closest("li").dataset.reaction}`);
  }
  for (const b of $("#comments-list").querySelectorAll(".comment-react"))
    b.disabled = blocked;
  if (blocked) closeReactionPicker(false);
  else syncReactionPicker();
}
function showReactionState(entry, text) {
  if (!currentCommentView(entry)) return;
  $("#comment-reaction-state").textContent = text;
}
function syncReactionPicker() {
  if (!reactionPicker) return;
  const entry = commentEntry();
  const board = entry?.boardReactions.get(reactionPicker.id) || {};
  for (const b of reactionPickerEl.querySelectorAll("button")) {
    const key = b.dataset.reaction;
    b.setAttribute("aria-pressed", String(!!board[key]?.mine));
    b.disabled = !!entry?.reacting.has(`${reactionPicker.id}:${key}`);
  }
}
function openReactionPicker(trigger) {
  const article = trigger.closest(".issue-comment");
  const id = Number(article?.dataset.commentId);
  if (!article || reactionBlocked(commentEntry())) return;
  closeReactionPicker(false);
  const picker = reactionPickerEl;
  reactionPicker = { id, trigger };
  article.querySelector("header").after(picker);
  picker.hidden = false;
  trigger.setAttribute("aria-expanded", "true");
  syncReactionPicker();
  (
    picker.querySelector('button[aria-pressed="true"]:not(:disabled)') ||
    picker.querySelector("button:not(:disabled)")
  )?.focus();
}
function closeReactionPicker(focus = true) {
  if (!reactionPicker) return;
  const { trigger } = reactionPicker;
  reactionPicker = null;
  const picker = reactionPickerEl;
  const hadFocus = picker.contains(document.activeElement);
  picker.hidden = true;
  // 一覧の描き直しで消えないよう、使っていない間は一覧の外へ戻す。
  $("#comments-list").after(picker);
  trigger.setAttribute("aria-expanded", "false");
  if (focus && hadFocus && trigger.isConnected) trigger.focus();
}
(function buildReactionPicker() {
  const picker = reactionPickerEl;
  const buttons = picker.querySelector(".reaction-picker-options");
  buttons.replaceChildren(
    ...REACTION_EMOJI.map(([key, emoji, name]) => {
      const b = document.createElement("button");
      b.type = "button";
      b.dataset.reaction = key;
      b.textContent = emoji;
      b.title = name;
      b.setAttribute("aria-label", name);
      b.setAttribute("aria-pressed", "false");
      return b;
    }),
  );
  picker.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-reaction]");
    if (!b || b.disabled || !reactionPicker) return;
    const { id } = reactionPicker;
    closeReactionPicker();
    void toggleReaction(id, b.dataset.reaction);
  });
  picker.addEventListener("keydown", (e) => {
    const all = [...buttons.querySelectorAll("button")];
    const at = all.indexOf(document.activeElement);
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeReactionPicker();
      return;
    }
    if (at < 0) return;
    const next =
      e.key === "ArrowRight"
        ? (at + 1) % all.length
        : e.key === "ArrowLeft"
          ? (at - 1 + all.length) % all.length
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? all.length - 1
              : -1;
    if (next < 0) return;
    e.preventDefault();
    all[next].focus();
  });
  // 選択の外へ焦点が出たら閉じる（Tab で抜けたとき）。
  picker.addEventListener("focusout", (e) => {
    if (
      reactionPicker &&
      !picker.contains(e.relatedTarget) &&
      e.relatedTarget !== reactionPicker.trigger
    )
      closeReactionPicker(false);
  });
})();
document.addEventListener("pointerdown", (e) => {
  if (
    reactionPicker &&
    !reactionPickerEl.contains(e.target) &&
    e.target !== reactionPicker.trigger
  )
    closeReactionPicker(false);
});
async function toggleReaction(id, key) {
  const entry = commentEntry();
  const slot = `${id}:${key}`;
  if (reactionBlocked(entry) || entry.reacting.has(slot)) return;
  const number = editorLatest.number,
    source = adapter,
    session = editorSession;
  const before = entry.boardReactions.get(id)?.[key];
  const on = !before?.mine;
  const requestId = crypto.randomUUID();
  entry.reacting.add(slot);
  showReactionState(entry, "");
  syncReactionButtons();
  const owns = () => source === adapter && commentDrafts.get(number) === entry;
  try {
    const result = await source.reactComment(number, id, key, on, requestId);
    if (!owns()) return;
    if (!result?.ok) throw Error("リアクションの結果を確認できません。");
    // 手元の数を先に合わせ、続けて一覧を読み直して GitHub の数で確かめる。
    const row = { ...(entry.boardReactions.get(id) || {}) };
    const count = Math.max(0, (row[key]?.count || 0) + (on ? 1 : -1));
    const appChanged = on ? !row[key]?.count : count === 0;
    if (count) row[key] = { count, mine: on };
    else delete row[key];
    if (Object.keys(row).length) entry.boardReactions.set(id, row);
    else entry.boardReactions.delete(id);
    if (appChanged)
      commentItems = commentItems.map((c) => {
        if (c.id !== id) return c;
        const reactions = { ...(c.reactions || {}) };
        const next = Math.max(0, (reactions[key] || 0) + (on ? 1 : -1));
        if (next) reactions[key] = next;
        else delete reactions[key];
        return { ...c, reactions };
      });
    if (currentCommentView(entry)) {
      renderComments();
      refreshCommentsAfterPost(session);
    }
  } catch (error) {
    if (!owns()) return;
    if (error.code === "scope_not_public") {
      stopPrivateScope(error.message);
      return;
    }
    const uncertain =
      error.ambiguous ||
      !error.httpStatus ||
      error.serverError === "mutation_outcome_unresolved" ||
      error.serverError === "request_already_processed";
    if (uncertain) {
      entry.reactionOutcome =
        "リアクションの結果を確定できません。付け外しを止めました。「更新」・GitHubで数を確認してください。自動再送はしません。確認が済むまで、このIssueへの書き込みは止まったままのことがあります。";
      showReactionState(entry, entry.reactionOutcome);
    } else {
      if (error.serverError === "reaction_not_owned") {
        const row = { ...(entry.boardReactions.get(id) || {}) };
        if (row[key]) row[key] = { ...row[key], mine: false };
        entry.boardReactions.set(id, row);
        if (currentCommentView(entry)) renderComments();
      }
      showReactionState(entry, error.message);
    }
  } finally {
    if (owns()) {
      entry.reacting.delete(slot);
      if (currentCommentView(entry)) syncReactionButtons();
    }
  }
}
// 自分のコメントの編集（#184）。投稿と同じ入力欄（@ 補完・引用・⌘↵）で直す。書きかけの新しい
// コメントは退避し、保存・やめるで戻す。開いたときの updated_at を前提に送り、GitHub 上で
// 先に直されていれば 409 で止めて最新を一覧に出す。結果不明は投稿と同じく止めて自動再送しない。
function startCommentEdit(id) {
  const entry = commentEntry();
  if (quoteBlocked() || !entry || entry.editing || !entry.mine.has(id)) return;
  const comment = commentItems.find((c) => c.id === id);
  if (!comment || typeof comment.updatedAt !== "string") return;
  closeMention();
  entry.editing = { id, updatedAt: comment.updatedAt, stash: entry.body };
  setCommentPreview(false);
  entry.body = comment.body;
  entry.error = "";
  const box = $("#comment-body");
  box.value = entry.body;
  syncCommentControls();
  box.focus();
  box.setSelectionRange(box.value.length, box.value.length);
  box.scrollIntoView({ block: "nearest" });
}
function cancelCommentEdit() {
  const entry = commentEntry();
  // 結果不明の間は、GitHub と見比べる手元の文を残すため、やめさせない。
  if (!entry?.editing || entry.posting || entry.outcome) return;
  const id = entry.editing.id;
  entry.body = entry.editing.stash;
  entry.editing = null;
  if (!entry.outcome) entry.error = "";
  closeMention();
  setCommentPreview(false);
  $("#comment-body").value = entry.body;
  syncCommentControls();
  $(`#comments-list [data-comment-id="${id}"] .comment-edit`)?.focus();
}
$("#cancel-comment-edit").onclick = cancelCommentEdit;
// コメントの「書く / プレビュー」（#226）。表・チェックリスト・コードを含むコメントを、送る前に
// 一覧と同じ描画（editor の preview。同じ DOMPurify の許可リスト）で確かめる。手元で描くだけで
// GitHub の Markdown API は呼ばない。入力欄は消さずに隠すだけなので、下書き・選択・undo は残る。
// 切替はタブ（←→・Home・End）と ⌘/Ctrl+Shift+P（GitHub と同じ）。引用・編集の開始/終了・
// 別 Issue では「書く」へ戻す（入力欄へ焦点を移す操作のため）。
function renderCommentPreview() {
  const panel = $("#comment-preview");
  if (!commentPreview) return;
  const body = commentEntry()?.body ?? $("#comment-body").value;
  if (!body.trim()) {
    composerModule?.clearPreview(panel);
    panel.className = "comment-preview-empty";
    panel.textContent = "プレビューする内容がありません";
    return;
  }
  panel.className = "markdown-preview comment-content";
  if (composerModule) composerModule.preview(body, panel);
  else {
    panel.textContent = body;
    void ensureComposer().then(() => composerModule && renderCommentPreview());
  }
}
function setCommentPreview(on, focus = false) {
  on = !!on;
  if (on) closeMention();
  commentPreview = on;
  const box = $("#comment-body"),
    panel = $("#comment-preview");
  box.hidden = on;
  panel.hidden = !on;
  for (const [tab, selected] of [
    [$("#comment-tab-write"), !on],
    [$("#comment-tab-preview"), on],
  ]) {
    tab.setAttribute("aria-selected", String(selected));
    tab.tabIndex = selected ? 0 : -1;
  }
  if (on) renderCommentPreview();
  else {
    composerModule?.clearPreview(panel);
    panel.replaceChildren();
  }
  if (focus) (on ? panel : box).focus();
}
$("#comment-tab-write").onclick = () => setCommentPreview(false, true);
$("#comment-tab-preview").onclick = () => setCommentPreview(true);
$(".comment-tabs").addEventListener("keydown", (e) => {
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
  e.preventDefault();
  const on =
    e.key === "Home" ? false : e.key === "End" ? true : !commentPreview;
  setCommentPreview(on);
  $(on ? "#comment-tab-preview" : "#comment-tab-write").focus();
});
$("#comment-form").addEventListener("keydown", (e) => {
  if (e.isComposing || commentComposing) return;
  if (
    (e.metaKey || e.ctrlKey) &&
    e.shiftKey &&
    !e.altKey &&
    (e.code === "KeyP" || e.key.toLowerCase() === "p")
  ) {
    e.preventDefault();
    e.stopPropagation();
    setCommentPreview(!commentPreview, true);
  } else if (
    (e.metaKey || e.ctrlKey) &&
    e.key === "Enter" &&
    e.target === $("#comment-preview")
  ) {
    e.preventDefault();
    $("#comment-form").requestSubmit();
  }
});
$("#comment-body").addEventListener("keydown", (e) => {
  // 候補が開いていれば候補だけを閉じる（上の補完の処理が先に preventDefault する）。編集中の Escape は編集をやめる。
  if (
    e.key !== "Escape" ||
    e.defaultPrevented ||
    e.isComposing ||
    commentComposing
  )
    return;
  if (
    !commentEntry()?.editing ||
    commentEntry().posting ||
    commentEntry().outcome
  )
    return;
  e.preventDefault();
  e.stopPropagation();
  cancelCommentEdit();
});
async function saveCommentEdit(entry) {
  const editing = entry.editing,
    number = editorLatest.number,
    source = adapter,
    body = entry.body;
  entry.posting = true;
  entry.error = "";
  entry.requestId ||= crypto.randomUUID();
  const requestId = entry.requestId;
  const owns = () =>
    source === adapter &&
    commentDrafts.get(number) === entry &&
    entry.requestId === requestId;
  syncCommentControls();
  let refresh = false;
  try {
    const result = await source.editComment(
      number,
      editing.id,
      body,
      editing.updatedAt,
      requestId,
    );
    if (!owns()) return;
    if (!result.ok || result.comment?.id !== editing.id)
      throw Error("保存結果を確認できません。");
    entry.body = editing.stash;
    entry.editing = null;
    entry.outcome = null;
    commentItems = commentItems.map((c) =>
      c.id === editing.id ? result.comment : c,
    );
    if (currentCommentView(entry)) {
      $("#comment-body").value = entry.body;
      renderComments();
      refresh = true;
    }
  } catch (error) {
    if (!owns()) return;
    if (error.code === "scope_not_public") {
      stopPrivateScope(error.message);
      return;
    }
    const uncertain =
      error.ambiguous ||
      !error.httpStatus ||
      error.serverError === "mutation_outcome_unresolved" ||
      error.serverError === "request_already_processed";
    if (uncertain)
      entry.outcome =
        "保存結果を確定できません。編集中の文は保持し、保存を停止しました。「更新」でコメント一覧・GitHubを確認してください。自動再送はしません。";
    else if (
      error.serverError === "comment_conflict" &&
      error.latestComment?.id === editing.id &&
      typeof error.latestComment.updatedAt === "string"
    ) {
      // 最新を一覧に出し、編集中の文は残す。見比べたうえで押し直したときだけ上書きする。
      commentItems = commentItems.map((c) =>
        c.id === editing.id ? error.latestComment : c,
      );
      editing.updatedAt = error.latestComment.updatedAt;
      entry.error =
        "GitHub上でこのコメントが先に直されていました。一覧に最新の本文を出しました。見比べて、上書きするならもう一度「コメントを保存」を押してください。";
      if (currentCommentView(entry)) renderComments();
    } else {
      if (error.serverError === "comment_not_owned")
        entry.mine.delete(editing.id);
      entry.error = `${error.message} 編集中の文は保持しています。`;
    }
  } finally {
    if (owns()) {
      entry.posting = false;
      if (!entry.outcome) entry.requestId = null;
      if (currentCommentView(entry)) syncCommentControls();
    }
  }
  if (refresh && currentCommentView(entry))
    refreshCommentsAfterPost(editorSession);
}
function stopPrivateScope(message) {
  clearPicker();
  clearTitleEdit();
  clearDetailCopyFeedback();
  burnPanel?.close();
  invalidateHours();
  cellPositions.clear();
  state = clone(initial);
  issueSaves.clear();
  showSaveProblems();
  pointsEpoch++;
  pointsValues = {};
  paintStoryPoints();
  adapter = null;
  clearCurrentSprint();
  connectionError = message;
  initialLoading = false;
  saveBlocked = true;
  pending = false;
  loading = false;
  scopeSwitchPending = false;
  $("#refresh").disabled = false;
  $("#milestone-filter").disabled = false;
  editorSession++;
  clearLinkedPrs();
  composerModule?.clearPreview($("#detail-body-view"));
  clearComments();
  editorBody = "";
  editorBaseline = null;
  editorLatest = null;
  renderIssueState();
  editMode = false;
  composing = false;
  commentComposing = false;
  composer?.destroy();
  composer = null;
  $("#markdown-editor").replaceChildren();
  $("#detail-body").value = "";
  $("#detail-title").value = "";
  $("#comment-body").value = "";
  $("#details").close();
  $("#list-dialog").close();
  clearSprintReview();
  render();
}
function refreshCommentsAfterPost(session) {
  if (
    session !== editorSession ||
    !$("#details").open ||
    $("#details").classList.contains("closing") ||
    !adapter?.loadComments
  )
    return;
  if (commentsLoading) {
    commentRefreshQueued = session;
    return;
  }
  void loadComments();
}
async function loadComments(more = false) {
  if (commentsLoading || !adapter?.loadComments || !$("#details").open) return;
  if (more && !commentNext) return;
  const entry = commentEntry();
  if (!entry) return;
  const session = editorSession,
    number = editorLatest.number,
    source = adapter,
    firstPage = more ? commentNext : 1,
    lastPage = more ? commentNext : Math.max(1, commentLoadedPages),
    confirmedEpoch = entry.confirmedEpoch,
    read = {};
  commentRead = read;
  const current = () =>
    source === adapter &&
    session === editorSession &&
    commentRead === read &&
    currentCommentView(entry);
  commentsLoading = true;
  $("#comments-skeleton").hidden = commentItems.length > 0;
  $("#comments-list").setAttribute("aria-busy", "true");
  $("#comments-status").textContent = commentItems.length
    ? ""
    : "コメントを読み込み中…";
  syncCommentControls();
  try {
    // Revalidate only the pages already opened, with at most two reads active.
    // A partial result must never replace the visible range or its pagination.
    const pages = new Map();
    let nextPage = firstPage,
      failed = false;
    const worker = async () => {
      while (!failed && nextPage <= lastPage && current()) {
        const page = nextPage++;
        try {
          const result = await readCommentPage(source, number, page, current);
          if (!current()) return;
          if (
            !Array.isArray(result.comments) ||
            result.comments.length > 50 ||
            result.comments.some(
              (c) =>
                !Number.isSafeInteger(c?.id) ||
                c.id < 1 ||
                typeof c.body !== "string",
            ) ||
            (result.nextPage != null && result.nextPage !== page + 1)
          )
            throw Error("コメントを確認できません。");
          pages.set(page, result);
        } catch (error) {
          failed = true;
          // Even after another page failed, a late same-source 403 revokes all
          // views. An old source may never clear a newly connected board.
          if (source === adapter && error.code === "scope_not_public")
            stopPrivateScope(error.message);
          throw error;
        }
      }
    };
    const settled = await Promise.allSettled(
      Array.from({ length: Math.min(2, lastPage - firstPage + 1) }, worker),
    );
    if (!current()) return;
    if (settled.some((result) => result.status === "rejected"))
      throw Error("コメントを確認できません。");
    const refreshed = [];
    let result,
      loadedThrough = firstPage;
    for (let page = firstPage; page <= lastPage; page++) {
      result = pages.get(page);
      if (!result) throw Error("コメントを確認できません。");
      refreshed.push(...result.comments);
      // 自分がボードから投稿したコメント（#184）。サーバーが返したものだけ編集を出す。
      if (Array.isArray(result.mine))
        for (const id of result.mine)
          if (Number.isSafeInteger(id)) entry.mine.add(id);
      // ボードから付けたリアクション（#232）。読んだページのコメントは、返らなければ「無し」に置き換える。
      const board =
        result.boardReactions &&
        typeof result.boardReactions === "object" &&
        !Array.isArray(result.boardReactions)
          ? result.boardReactions
          : {};
      for (const c of result.comments) {
        const row = board[c.id];
        if (row && typeof row === "object" && !Array.isArray(row))
          entry.boardReactions.set(c.id, row);
        else entry.boardReactions.delete(c.id);
      }
      loadedThrough = page;
      if (result.nextPage == null) break;
    }
    commentItems = [
      ...new Map(
        [...(more ? commentItems : []), ...refreshed].map((c) => [c.id, c]),
      ).values(),
    ];
    commentNext = result.nextPage ?? null;
    commentLoadedPages = loadedThrough;
    const loaded = new Set(commentItems.map((c) => c.id));
    for (const [id, confirmed] of entry.confirmed) {
      // A GET begun before an ACK cannot retire that newly confirmed overlay.
      // Once canonical data covers it, later edits/deletions must win.
      if (confirmed.confirmedEpoch <= confirmedEpoch && loaded.has(id))
        entry.confirmed.delete(id);
    }
    renderComments();
    $("#comments-status").textContent = commentItems.length
      ? `${commentItems.length}件のコメント`
      : "まだコメントはありません。";
    $("#comments-status").title = `取得: ${result.fetchedAt || "現在"}`;
  } catch (error) {
    if (current())
      $("#comments-status").textContent =
        "コメントを取得できませんでした。「更新」で再確認できます。";
  } finally {
    if (current()) {
      commentRead = null;
      commentsLoading = false;
      $("#comments-skeleton").hidden = true;
      $("#comments-list").setAttribute("aria-busy", "false");
      syncCommentControls();
      if (commentRefreshQueued === session) {
        commentRefreshQueued = null;
        refreshCommentsAfterPost(session);
      }
    }
  }
}
$("#comment-body").addEventListener("input", (e) => {
  const entry = commentEntry();
  if (!entry || entry.posting) return;
  entry.body = $("#comment-body").value;
  if (!entry.body.trim() && !entry.outcome) entry.error = "";
  syncCommentControls();
  if (!e.isComposing && !commentComposing) updateMention();
});
$("#comment-body").addEventListener("compositionstart", () => {
  commentComposing = true;
  closeMention();
  syncCommentControls();
});
$("#comment-body").addEventListener("compositionend", () => {
  commentComposing = false;
  syncCommentControls();
  updateMention();
});
// コメントの @ 補完（#170）と # 補完（#210）。候補はボードが既に持つもの（担当者候補と付箋の
// 担当者、読み込み済みの PBI・タスク）だけで、新しい読み取りはしない。挿入は入力欄の文字列を
// 「@login 」「#番号 」へ置き換えるだけで、送信経路・下書きの扱いは通常の入力と同じ（input イベントを通す）。
const MENTION_LIMIT = 6;
let mention = null; // { start, end, items: [{insert, label, kind?, name}], active }
let issueRef = null; // web/issue-ref.js。読めなければ # 補完だけが出ない。
void import("./issue-ref.js")
  .then((module) => {
    issueRef = module;
  })
  .catch(() => {});
function mentionQuery() {
  const box = $("#comment-body");
  if (box.disabled || box.selectionStart !== box.selectionEnd) return null;
  const before = box.value.slice(0, box.selectionStart);
  // GitHub の login は英数字とハイフン。メールアドレス等の途中の @ では出さない。
  const m = /(?:^|[^\w@`/.-])@([A-Za-z0-9-]{1,39})$/.exec(before);
  if (m)
    return {
      type: "@",
      start: box.selectionStart - m[1].length - 1,
      query: m[1],
    };
  const ref = issueRef?.issueRefQuery(box.value, box.selectionStart);
  return ref ? { type: "#", ...ref } : null;
}
function mentionItems(found) {
  if (found.type === "#")
    return issueRef
      .issueRefCandidates(
        [
          ...state.lanes.map((l) => ({ ...l, kind: "PBI" })),
          ...state.tasks.map((t) => ({ ...t, kind: "Task" })),
        ],
        found.query,
        MENTION_LIMIT,
      )
      .map((item) => ({
        insert: `#${item.number}`,
        label: `#${item.number}`,
        kind: item.kind,
        name: item.title || "",
      }));
  const q = found.query.toLowerCase();
  return [...assigneeDisplayNames()]
    .filter(([login]) => login.toLowerCase().startsWith(q))
    .sort(([a], [b]) => a.localeCompare(b, "en", { sensitivity: "base" }))
    .slice(0, MENTION_LIMIT)
    .map(([login, name]) => ({
      insert: `@${login}`,
      label: `@${login}`,
      name: name !== login ? name : "",
    }));
}
function updateMention() {
  const found = viewOnly() || !$("#details").open ? null : mentionQuery();
  if (!found) return closeMention();
  const items = mentionItems(found);
  if (!items.length) return closeMention();
  const previous = mention?.items[mention.active]?.insert;
  const kept = items.findIndex((i) => i.insert === previous);
  mention = {
    type: found.type,
    start: found.start,
    end: $("#comment-body").selectionStart,
    items,
    active: kept < 0 ? 0 : kept,
  };
  renderMention();
}
function renderMention() {
  const list = $("#comment-mention");
  list.setAttribute(
    "aria-label",
    mention.type === "#"
      ? "参照する PBI・タスクの候補"
      : "メンションする担当者の候補",
  );
  list.replaceChildren(
    ...mention.items.map((item, index) => {
      const li = document.createElement("li");
      li.id = `comment-mention-${index}`;
      li.setAttribute("role", "option");
      li.setAttribute("aria-selected", String(index === mention.active));
      li.dataset.index = String(index);
      const label = document.createElement("span");
      label.className = "mention-login";
      label.textContent = item.label;
      li.append(label);
      if (item.kind) {
        const kind = document.createElement("span");
        kind.className = "mention-kind";
        kind.dataset.kind = item.kind;
        kind.textContent = item.kind;
        li.append(kind);
      }
      if (item.name) {
        const name = document.createElement("span");
        name.className = "mention-name";
        name.textContent = item.name;
        li.append(name);
      }
      return li;
    }),
  );
  const opening = list.hidden;
  list.hidden = false;
  $("#comment-body").setAttribute(
    "aria-activedescendant",
    `comment-mention-${mention.active}`,
  );
  // 入力欄が詳細の下端にあると候補が画面外へ出るので、開いたときだけ全体を見える位置へ送る。
  if (opening) list.scrollIntoView({ block: "nearest" });
}
function closeMention() {
  mention = null;
  const list = $("#comment-mention");
  list.hidden = true;
  list.replaceChildren();
  $("#comment-body").removeAttribute("aria-activedescendant");
}
function acceptMention(index = mention?.active) {
  const item = mention?.items[index];
  if (!item) return;
  const box = $("#comment-body");
  box.setRangeText(`${item.insert} `, mention.start, mention.end, "end");
  closeMention();
  box.dispatchEvent(new Event("input", { bubbles: true }));
}
$("#comment-mention").addEventListener("mousedown", (e) => {
  // 入力欄のフォーカスと caret を保ったまま選ぶ。
  e.preventDefault();
  const option = e.target.closest("[role=option]");
  if (option) acceptMention(Number(option.dataset.index));
});
$("#comment-body").addEventListener("blur", closeMention);
$("#comment-body").addEventListener("click", updateMention);
$("#comment-body").addEventListener("keyup", (e) => {
  if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key))
    updateMention();
});
$("#comment-body").addEventListener("keydown", (e) => {
  if (!mention || e.isComposing || commentComposing) return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const size = mention.items.length;
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    mention.active =
      (mention.active + (e.key === "ArrowDown" ? 1 : size - 1)) % size;
    renderMention();
  } else if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey) {
    e.preventDefault();
    acceptMention();
  } else if (e.key === "Escape") {
    // 詳細を閉じる Escape（dialog の cancel）より先に、候補だけを閉じる。
    e.preventDefault();
    e.stopPropagation();
    closeMention();
  }
});
$("#comment-body").addEventListener("keydown", (e) => {
  if (
    (e.metaKey || e.ctrlKey) &&
    e.key === "Enter" &&
    !e.isComposing &&
    !commentComposing
  ) {
    e.preventDefault();
    $("#comment-form").requestSubmit();
  }
});
$("#comments-refresh").onclick = () => {
  // 結果不明で止めたリアクションは、利用者が「更新」で確かめた後に押し直せるようにする（自動再送はしない）。
  const entry = commentEntry();
  if (entry?.reactionOutcome && !entry.reacting.size) {
    entry.reactionOutcome = null;
    showReactionState(entry, "");
  }
  loadComments();
};
$("#comments-more").onclick = () => loadComments(true);
$("#comment-form").onsubmit = async (e) => {
  e.preventDefault();
  const entry = commentEntry();
  if (
    viewOnly() ||
    !$("#details").open ||
    $("#details").classList.contains("closing") ||
    !entry?.body.trim() ||
    entry.posting ||
    entry.outcome ||
    commentComposing ||
    detailUnavailable ||
    editorPosting
  )
    return;
  if (entry.editing) return saveCommentEdit(entry);
  const number = editorLatest.number,
    source = adapter,
    body = entry.body;
  let refreshAfterPost = false;
  entry.posting = true;
  entry.error = "";
  entry.requestId ||= crypto.randomUUID();
  const requestId = entry.requestId;
  const owns = () =>
    source === adapter &&
    commentDrafts.get(number) === entry &&
    entry.requestId === requestId;
  syncCommentControls();
  try {
    const result = await source.postComment(number, body, requestId);
    if (!owns()) return;
    if (!result.ok || !(result.comment?.id || result.commentReceipt?.id))
      throw Error("投稿結果を確認できません。");
    entry.body = "";
    entry.outcome = null;
    if (result.comment) {
      entry.confirmed.set(result.comment.id, {
        ...result.comment,
        confirmedEpoch: ++entry.confirmedEpoch,
      });
      while (entry.confirmed.size > 10)
        entry.confirmed.delete(entry.confirmed.keys().next().value);
    }
    if (currentCommentView(entry)) {
      $("#comment-body").value = "";
      setCommentPreview(false);
      if (result.comment) {
        renderComments();
      }
      refreshAfterPost = true;
    }
  } catch (error) {
    if (!owns()) return;
    if (error.code === "scope_not_public") {
      stopPrivateScope(error.message);
      return;
    }
    const uncertain =
      error.ambiguous ||
      !error.httpStatus ||
      error.serverError === "mutation_outcome_unresolved" ||
      error.serverError === "request_already_processed";
    if (uncertain)
      entry.outcome =
        "投稿結果を確定できません。下書きを保持し、再投稿を停止しました。コメント一覧・GitHubで確認し、管理者へ確認してください。自動再送はしません。";
    else {
      entry.error =
        "投稿できませんでした。下書きは保持しています。内容・接続を確認して再度操作してください。";
    }
    if (
      error.serverError === "estimate_hours_not_public" ||
      error.code === "estimate_hours_not_public"
    )
      invalidateHours();
  } finally {
    if (owns()) {
      entry.posting = false;
      if (!entry.outcome) entry.requestId = null;
      if (currentCommentView(entry)) syncCommentControls();
    }
  }
  // An old list read must never own or release a subsequent comment POST lock.
  if (refreshAfterPost && currentCommentView(entry))
    refreshCommentsAfterPost(editorSession);
};
let returnFocusSelector = null,
  returnCell = null;
function openIssue(kind, id) {
  if ((pending && !loading) || !adapter || !issue(kind, id)) return;
  if (
    $("#details").open &&
    (editMode || composing || commentDirty()) &&
    !confirm("未保存の変更を破棄して別のIssueを開きますか？")
  )
    return;
  if ($("#details").open) discardUnsubmittedComment();
  clearDetailCopyFeedback();
  dismissCloseMenu();
  editorSession++;
  composer?.destroy();
  composer = null;
  $("#markdown-editor").replaceChildren();
  editorOutcome = null;
  editorSaved = false;
  editorBusy = false;
  editorPosting = false;
  composing = false;
  detailUnavailable = false;
  editing = { kind, id };
  returnFocusSelector = `[${kind === "PBI" ? "data-pbi" : "data-open"}="${CSS.escape(id)}"]`;
  returnFocus =
    document.querySelector(returnFocusSelector) || document.activeElement;
  returnCell = returnFocus.closest(".task-cell")
    ? {
        lane: returnFocus.closest(".task-cell").dataset.lane,
        column: returnFocus.closest(".task-cell").dataset.status,
      }
    : null;
  fillDetail();
  restoreSave(activeSave());
  setupComments();
  setEdit(false);
  $("#details").classList.toggle("view-only", viewOnly());
  $("#details").showModal();
  $("#markdown-editor").hidden = false;
  $("#detail-body").hidden = !!composer;
  ensureComposer();
  loadComments();
  clearLinkedPrs();
  loadLinkedPrs();
  updateDetailSync();
  $("#close-detail").focus();
}
function closeDetail() {
  if (composing || commentComposing) return;
  if (
    (editMode || commentDirty()) &&
    !confirm("未保存の変更・コメントを破棄して閉じますか？")
  )
    return;
  const d = $("#details");
  if (d.classList.contains("closing")) return;
  clearTitleEdit();
  clearDetailCopyFeedback();
  dismissCloseMenu();
  discardUnsubmittedComment();
  const job = activeSave();
  if (job?.phase === "posting" && job.viewDraft) {
    for (const key of editorFields)
      job.viewDraft[key] = Object.hasOwn(job.queued || {}, key)
        ? job.queued[key]
        : Object.hasOwn(job.patch, key)
          ? job.draft[key]
          : fieldValue(job.baseline, key);
  }
  composerModule?.clearPreview($("#detail-body-view"));
  $("#comments-list")
    .querySelectorAll(".comment-content")
    .forEach((n) => composerModule?.clearPreview(n));
  setCommentPreview(false);
  editorSession++; // Drawer cleanup never cancels an explicitly submitted Issue save.
  commentRead = null;
  commentsLoading = false;
  commentRefreshQueued = null;
  clearLinkedPrs();
  $("#editor-tools").hidePopover();
  d.classList.add("closing");
  {
    d.close();
    editMode = false;
    editorBusy = false;
    editorOutcome = null;
    composing = false;
    composer?.destroy();
    composer = null;
    $("#markdown-editor").replaceChildren();
    resumeAutoRefresh();
    d.classList.remove("closing");
    const target = returnFocus?.isConnected
      ? returnFocus
      : returnFocusSelector && document.querySelector(returnFocusSelector);
    const originCell =
      returnCell &&
      document.querySelector(
        `[data-lane="${CSS.escape(returnCell.lane)}"][data-status="${returnCell.column}"]`,
      );
    const fallback =
      originCell?.querySelector(".cell-viewport, [data-open]") ||
      (returnCell &&
        document.querySelector(`[data-pbi="${CSS.escape(returnCell.lane)}"]`));
    revealCard(target);
    (target || fallback || $("#operations")).focus({ preventScroll: true });
  }
}
function openList(lane, column) {
  listContext = { lane, column };
  renderIssueList();
  $("#list-dialog").showModal();
}
function renderIssueList() {
  if (!listContext) return;
  const { lane, column } = listContext;
  const focused = document.activeElement?.dataset?.listTask;
  const root = state.lanes.find((l) => l.id === lane);
  if (!["見送り", "未分類"].includes(column) && !root) {
    $("#list-heading").textContent = "対象のPBIは表示範囲から外れました";
    $("#issue-list").innerHTML =
      "<p>最新のボードで対象PBIを選び直してください。</p>";
    if (focused) $("#list-dialog .close-dialog").focus();
    return;
  }
  const list = matching().filter((t) =>
    column === "未分類"
      ? (!statusColumn(t.status) ||
          !state.lanes.some((l) => l.id === t.lane)) &&
        t.status !== "見送り"
      : column === "見送り"
        ? t.status === "見送り"
        : t.lane === lane && statusColumn(t.status) === column,
  );
  $("#list-heading").textContent = ["見送り", "未分類"].includes(column)
    ? `${column} · ${list.length} 件`
    : `${root.title} / ${column} · ${list.length} 件`;
  $("#issue-list").innerHTML =
    list
      .map(
        (t) =>
          `<button class="list-item" data-list-task="${esc(t.id)}"><strong>${esc(t.title)}</strong><span>${esc(person(t))} · ${esc(t.status || "Status未設定")}</span></button>`,
      )
      .join("") || "<p>該当するIssueはありません。</p>";
  if (focused)
    (
      document.querySelector(`[data-list-task="${CSS.escape(focused)}"]`) ||
      $("#list-dialog .close-dialog")
    ).focus();
}
$("#board").addEventListener("click", (e) => {
  dismissControls();
  // PBI 行の ▲▼ は詳細を開かず、優先順だけを動かす（ADR 023）。
  const laneMoveButton = e.target.closest("[data-lane-move]");
  if (laneMoveButton) {
    void moveLane(
      laneMoveButton.dataset.laneId,
      laneMoveButton.dataset.laneMove,
    );
    return;
  }
  // ボード上の数値入力（#64）。詳細を開かず、その場の入力欄で SP・見積時間を書く。
  const pointsEdit =
    e.target.closest("[data-edit-points]") ||
    e.target.closest(".pbi-context [data-story-points]");
  if (pointsEdit && !document.fullscreenElement) {
    const id = pointsEdit.dataset.editPoints || pointsEdit.dataset.storyPoints;
    if (boardEstimateEditable("PBI", issue("PBI", id))) {
      openEstimateEditor("storyPoints", "PBI", id);
      return;
    }
  }
  const hoursEdit = e.target.closest("[data-edit-hours]");
  if (
    hoursEdit &&
    boardEstimateEditable("Task", issue("Task", hoursEdit.dataset.editHours))
  ) {
    openEstimateEditor("estimateHours", "Task", hoursEdit.dataset.editHours);
    return;
  }
  // Issue なしの PR の一覧（2026-12-07）。
  if (e.target.closest("[data-open-work]")) {
    openOpenWork();
    return;
  }
  // 終わった PBI の行を開く・たたむ（2026-12-07）。詳細は開かない。
  const unfold = e.target.closest("[data-unfold-lane]"),
    fold = e.target.closest("[data-fold-lane]");
  if (unfold || fold) {
    if (unfold) unfoldedLanes.add(unfold.dataset.unfoldLane);
    else unfoldedLanes.delete(fold.dataset.foldLane);
    const id = (unfold || fold).dataset[unfold ? "unfoldLane" : "foldLane"];
    render();
    document
      .querySelector(
        unfold
          ? `[data-fold-lane="${CSS.escape(id)}"]`
          : `[data-unfold-lane="${CSS.escape(id)}"]`,
      )
      ?.focus({ preventScroll: true });
    return;
  }
  // PBI 行の「＋タスク」は詳細を開かず、その PBI を親にしたタスクの作成画面を開く（ADR 025）。
  const taskFor = e.target.closest("[data-task-for-pbi]");
  if (taskFor) {
    window.PbiTask?.open?.(Number(taskFor.dataset.taskForPbi));
    return;
  }
  // PBI 行の「＋付箋」は詳細を開かず、その PBI を選んだ状態で棚の一言入力へ移る（ADR 020）。
  const noteFor = e.target.closest("[data-note-for-pbi]");
  if (noteFor) {
    window.TeamNotes?.composeFor?.(Number(noteFor.dataset.noteForPbi));
    return;
  }
  const task =
      e.target.closest("[data-open]") || e.target.closest("[data-task]"),
    pbi = e.target.closest("[data-pbi]") || e.target.closest("[data-pbi-row]"),
    more = e.target.closest("[data-cell-step]");
  if (task) openIssue("Task", task.dataset.open || task.dataset.task);
  if (pbi) openIssue("PBI", pbi.dataset.pbi || pbi.dataset.pbiRow);
  if (more) {
    const port = more.closest(".task-cell").querySelector(".cell-viewport");
    stepCell(port, Number(more.dataset.cellStep));
    if (e.detail === 0) focusCellStart(port);
  }
});
// PBI の優先順（Project の共有手動順）の並べ替え（ADR 023）。見えている PBI 行の隣と 1 つずつ
// 入れ替える（▲▼）か、表示中の先頭の PBI の前へ一度に移す（⤒、#189。リファインメントで新しい
// PBI を最優先にするとき、▲ を何度も押して GitHub の読み直しを待たないため）。
// 表示中の順を前提として送り、Project の順と違えば GitHub は動かさず競合を返す。
// 送信中は次の移動を受け付けず、失敗・結果不明でも自動で送り直さない。
let laneMove = null;
function laneMoveTarget(id, direction) {
  // Project 外の親 PBI（projectItemId なし）には共有手動順が無いので、前提にも隣にも使わない。
  const ordered = selectedLanes().filter(
    (l) => l.projectItemId && Number.isSafeInteger(l.number) && l.number > 0,
  );
  const at = ordered.findIndex((l) => l.id === id);
  const neighbor =
    direction === "top"
      ? at > 0
        ? ordered[0]
        : undefined
      : ordered[direction === "up" ? at - 1 : at + 1];
  if (at < 0 || !neighbor || ordered.length > 200) return null;
  return {
    lane: ordered[at],
    neighbor,
    expectedOrder: ordered.map((l) => l.id),
  };
}
function canMoveLane(id, direction) {
  return (
    typeof adapter?.moveLane === "function" &&
    !laneMove &&
    !pending &&
    !loading &&
    !editMode &&
    !pickerDraft &&
    !!laneMoveTarget(id, direction)
  );
}
function laneMoveButtons(l) {
  if (typeof adapter?.moveLane !== "function" || !l.projectItemId) return "";
  const busy = laneMove?.id === l.id;
  return `<span class="pbi-move" role="group" aria-label="優先順（GitHub Project の共有手動順）"${busy ? ' aria-busy="true"' : ""}>${[
    ["top", "⤒", "表示中の先頭へ（Alt+Shift+↑）"],
    ["up", "▲", "優先順を上げる（Alt+↑）"],
    ["down", "▼", "優先順を下げる（Alt+↓）"],
  ]
    .map(
      ([direction, mark, label]) =>
        `<button type="button" class="pbi-move-button" data-lane-move="${direction}" data-lane-id="${esc(l.id)}" aria-label="${label}" title="${label}"${canMoveLane(l.id, direction) ? "" : " disabled"}>${mark}</button>`,
    )
    .join("")}</span>`;
}
function applyLaneOrder(ids) {
  const wanted = new Set(ids);
  const slots = [];
  state.lanes.forEach((l, i) => {
    if (wanted.has(l.id)) slots.push(i);
  });
  if (slots.length !== ids.length) return false;
  const byId = new Map(state.lanes.map((l) => [l.id, l]));
  slots.forEach((slot, i) => {
    state.lanes[slot] = byId.get(ids[i]);
  });
  return true;
}
async function moveLane(id, direction) {
  if (!canMoveLane(id, direction)) return;
  const target = laneMoveTarget(id, direction),
    source = adapter,
    // 成功文「…を先頭へ移しました」と失敗文「…を先頭へ移せませんでした」で活用が違う。
    [done, failed] = {
      top: ["先頭へ移しました", "先頭へ移せませんでした"],
      up: ["上げました", "上げられませんでした"],
      down: ["下げました", "下げられませんでした"],
    }[direction];
  const focused =
    focusSelector(document.activeElement) ||
    `.pbi-title[data-pbi="${CSS.escape(id)}"]`;
  const layout = displayLayout();
  laneMove = { id, direction };
  // 動かした PBI を表示中のページに残す（ページ境界をまたいでも追いかける）。
  layout.anchorId = id;
  render();
  try {
    const result = await source.moveLane({
      number: target.lane.number,
      direction,
      expectedOrder: target.expectedOrder,
      requestId: crypto.randomUUID(),
    });
    if (source !== adapter) return;
    // 返る順はサーバーが GitHub を読み直して確かめたもの。続けて押せるよう、ここでは再取得しない
    // （他の人の変更は通常の自動更新で入る）。
    const moved = applyLaneOrder(result.lanes);
    announce(
      moved
        ? `「${target.lane.title}」の優先順を${done}（GitHub Project に反映済み）`
        : "優先順は GitHub Project に反映しました。「最新を取得」で表示を確認してください。",
    );
  } catch (e) {
    if (source !== adapter) return;
    if (e.code === "scope_not_public") stopPrivateScope(e.message);
    announce(`優先順を${failed}：${e.message}`);
  } finally {
    // 接続し直した後も ▲▼ が押せないまま残らないよう、自分の移動の印は必ず外す。
    if (laneMove?.id === id) laneMove = null;
    if (source === adapter) {
      // 送信中に N/P やページ送りで動いていなければ、動かした PBI のページを保つ。
      const stayed = layout === displayLayout() && layout.anchorId === id;
      render();
      // 押した場所（題・▲▼）に焦点を戻す。端に着いて押せなくなった ▲▼ からは題へ。
      // 送信中に検索欄や付箋へ移っていたら、その焦点を奪わない。
      const active = document.activeElement;
      const focus =
        stayed &&
        (!active || active === document.body || $("#board").contains(active))
          ? document.querySelector(focused)
          : null;
      if (focus)
        (!focus.disabled
          ? focus
          : document.querySelector(`.pbi-title[data-pbi="${CSS.escape(id)}"]`)
        )?.focus({ preventScroll: false });
    }
  }
}
// PBI 行（題・⤒▲▼）で Alt+↑/↓、Alt+Shift+↑ で表示中の先頭へ。付箋のセルや入力欄では何もしない。
$("#board").addEventListener("keydown", (e) => {
  if (
    !e.altKey ||
    e.ctrlKey ||
    e.metaKey ||
    e.isComposing ||
    !["ArrowUp", "ArrowDown"].includes(e.key) ||
    (e.shiftKey && e.key !== "ArrowUp")
  )
    return;
  const row = e.target.closest?.("[data-pbi-row]");
  if (!row) return;
  e.preventDefault();
  const direction = e.shiftKey ? "top" : e.key === "ArrowUp" ? "up" : "down";
  if (!canMoveLane(row.dataset.pbiRow, direction)) {
    if (!laneMove && typeof adapter?.moveLane === "function")
      announce(
        laneMoveTarget(row.dataset.pbiRow, direction)
          ? "いまは並べ替えできません。読み込みや編集が終わってから操作してください。"
          : `表示中の PBI で${direction === "down" ? "いちばん下" : "いちばん上"}です。`,
      );
    return;
  }
  void moveLane(row.dataset.pbiRow, direction);
});
$("#board").addEventListener("keydown", (e) => {
  const port = e.target.closest(".task-cell")?.querySelector(".cell-viewport");
  if (!port || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
  if (["PageDown", "PageUp", "Home", "End"].includes(e.key)) {
    e.preventDefault();
    if (e.key === "PageDown" || e.key === "PageUp")
      stepCell(port, e.key === "PageDown" ? 1 : -1);
    if (e.key === "Home" || e.key === "End") {
      port.scrollTop = e.key === "Home" ? 0 : port.scrollHeight;
      rememberCell(port, true);
      updateCellRange(port);
    }
    focusCellStart(port);
  }
});
// Image errors do not bubble, so listen in capture phase across board rerenders.
$("#board").addEventListener("error", handleAvatarError, true);
$("#issue-list").addEventListener("click", (e) => {
  const b = e.target.closest("[data-list-task]");
  if (b) {
    $("#list-dialog").close();
    openIssue("Task", b.dataset.listTask);
  }
});
$("#board").addEventListener("dragstart", (e) => {
  const c = e.target.closest("[data-task]");
  if (!c || !canDragTask(issue("Task", c.dataset.task))) {
    e.preventDefault();
    return;
  }
  dragged = c.dataset.task;
  e.dataTransfer.effectAllowed = "move";
  e.dataTransfer.setData("text/plain", dragged);
  c.classList.add("dragging");
});
let dragScrollFrame = 0,
  dragScrollPort = null,
  dragScrollSpeed = 0;
function stopDragScroll() {
  cancelAnimationFrame(dragScrollFrame);
  dragScrollFrame = 0;
  dragScrollPort = null;
}
function tickDragScroll() {
  if (!dragged || !dragScrollPort?.isConnected) return stopDragScroll();
  dragScrollPort.scrollTop += dragScrollSpeed;
  dragScrollFrame = requestAnimationFrame(tickDragScroll);
}
$("#board").addEventListener("dragover", (e) => {
  const c = e.target.closest("[data-status]"),
    t = issue("Task", dragged);
  if (c && t && c.dataset.lane === t.lane) {
    e.preventDefault();
    document
      .querySelectorAll(".drag-over")
      .forEach((c) => c.classList.remove("drag-over"));
    c.classList.add("drag-over");
    const port = c.querySelector(".cell-viewport");
    const rect = port?.getBoundingClientRect();
    const speed = rect
      ? e.clientY < rect.top + 22
        ? -4
        : e.clientY > rect.bottom - 22
          ? 4
          : 0
      : 0;
    if (speed) {
      dragScrollPort = port;
      dragScrollSpeed = speed;
      if (!dragScrollFrame)
        dragScrollFrame = requestAnimationFrame(tickDragScroll);
    } else stopDragScroll();
  } else stopDragScroll();
});
function clearDrag() {
  stopDragScroll();
  dragged = null;
  if (boardRenderQueued)
    queueMicrotask(() => {
      if (!dragged && boardRenderQueued) render();
    });
  resumeAutoRefresh();
  document
    .querySelectorAll(".drag-over,.dragging")
    .forEach((c) => c.classList.remove("drag-over", "dragging"));
}
$("#board").addEventListener("dragleave", (e) => {
  const c = e.target.closest("[data-status]");
  if (c && !c.contains(e.relatedTarget)) {
    c.classList.remove("drag-over");
    stopDragScroll();
  }
});
$("#board").addEventListener("drop", (e) => {
  e.preventDefault();
  const c = e.target.closest("[data-status]"),
    t = issue("Task", dragged);
  const target =
    c && t && c.dataset.lane === t.lane
      ? { id: t.id, column: c.dataset.status }
      : null;
  clearDrag();
  if (target) void move(target.id, target.column);
});
window.addEventListener("dragend", clearDrag);
window.addEventListener("blur", () => {
  if (dragged) clearDrag();
});
function sizeTitle() {
  const input = $("#detail-title");
  input.style.height = "auto";
  input.style.height = `${input.scrollHeight}px`;
}
function clearTitleEdit() {
  titleEditing = false;
  titleCancelAnchor = null;
}
function finishTitle(cancel = false, focus = false) {
  const anchor = titleCancelAnchor;
  if (
    cancel &&
    titleEditing &&
    anchor?.source === adapter &&
    anchor.session === editorSession &&
    anchor.id === editing?.id &&
    anchor.kind === editing?.kind &&
    editorLatest &&
    editorBaseline
  ) {
    const remote = fieldValue(editorLatest, "title");
    const value = anchor.canonical ? remote : anchor.value;
    writeField("title", value);
    if (equalField(value, remote)) {
      setBaseField("title", remote);
      delete editorConflicts.title;
    } else if (!equalField(remote, fieldValue(editorBaseline, "title"))) {
      editorConflicts.title = { remote };
    } else delete editorConflicts.title;
    renderConflicts();
  }
  clearTitleEdit();
  $("#title-editor").hidden = true;
  $("#detail-heading").closest("h2").hidden = false;
  $("#rename-issue").hidden = false;
  $("#detail-heading").textContent =
    $("#detail-title").value || editorLatest?.title || "";
  updateDirty();
  if (focus) $("#rename-issue").focus();
}
$("#rename-issue").onclick = () => {
  const value = $("#detail-title").value;
  titleCancelAnchor = {
    value,
    canonical: equalField(value, fieldValue(editorLatest, "title")),
    source: adapter,
    session: editorSession,
    id: editing.id,
    kind: editing.kind,
  };
  titleEditing = true;
  $("#title-editor").hidden = false;
  $("#detail-heading").closest("h2").hidden = true;
  $("#rename-issue").hidden = true;
  sizeTitle();
  $("#detail-title").focus();
};
$("#detail-title").addEventListener("keydown", (e) => {
  if (e.isComposing || composing) return;
  if (e.key === "Escape" || (e.key === "Enter" && !e.metaKey && !e.ctrlKey)) {
    e.preventDefault();
    e.stopPropagation();
    finishTitle(e.key === "Escape", true);
  }
});
$("#detail-title").addEventListener("blur", () => {
  if (titleEditing && !composing) finishTitle();
});
$("#detail-title").addEventListener("input", sizeTitle);
for (const id of ["#detail-title", "#detail-body"]) {
  $(id).addEventListener("compositionstart", () => setComposition(true));
  $(id).addEventListener("compositionend", () => {
    setComposition(false);
    ensureComposer();
  });
}
$("#detail-body").addEventListener("blur", () => ensureComposer());
$("#detail-body").addEventListener("input", () => {
  editorBody = $("#detail-body").value;
});
$("#detail-fields").addEventListener("input", updateDirty);
$("#detail-fields").addEventListener("change", (event) => {
  updateDirty();
  const field = { "detail-assignee": "assignees", "detail-status": "status" }[
    event.target.id
  ];
  if (field) autoSaveField(field);
});
$("#detail-title").addEventListener("input", updateDirty);
let sourceVisible = false;
$("#markdown-source").onclick = () => {
  sourceVisible = !sourceVisible;
  $("#markdown-editor").hidden = false;
  $("#detail-body").hidden = !!composer;
  composer?.source(sourceVisible);
  $("#markdown-source").setAttribute("aria-pressed", String(sourceVisible));
  $("#markdown-source").innerHTML =
    `${sourceVisible ? "ライブ表示へ戻る" : "原文を確認"} <kbd>F8</kbd>`;
  $("#editor-tools").hidePopover();
  $("#editor-options").dataset.tooltip = sourceVisible
    ? "本文の補助操作（原文表示中・F8で戻る）"
    : "本文の補助操作（原文切替: F8）";
  composer?.focus();
};
document.addEventListener("keydown", (event) => {
  if (
    event.key !== "F8" ||
    event.repeat ||
    event.isComposing ||
    composing ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    event.shiftKey ||
    !$("#details").open ||
    $("#details").classList.contains("closing") ||
    !event.target.closest(
      "#markdown-editor, #detail-body, #editor-options, #editor-tools",
    )
  )
    return;
  event.preventDefault();
  $("#markdown-source").click();
});

$("#cancel-edit").onclick = () => {
  if (!confirm("未保存の変更を破棄しますか？")) return;
  const outcome = editorOutcome;
  fillDetail();
  editorOutcome = outcome;
  syncEditorControls();
};
$("#close-detail").onclick = closeDetail;
function submitIssueClose(reason = "completed") {
  if (
    !$("#details").open ||
    $("#details").classList.contains("closing") ||
    !canCloseIssue()
  )
    return;
  if (!confirmCloseReadiness(reason) || !canCloseIssue()) return;
  void startIssueSave(
    { ...editing },
    clone(editorLatest),
    clone(editorDraft()),
    { close: true, ...(reason !== "completed" ? { closeReason: reason } : {}) },
    adapter,
  );
}
$("#close-issue").onclick = () => submitIssueClose();
$("#reopen-issue").onclick = () => {
  if (
    !$("#details").open ||
    $("#details").classList.contains("closing") ||
    !canReopenIssue()
  )
    return;
  reopenFocusFor = editing.id;
  void startIssueSave(
    { ...editing },
    clone(editorLatest),
    clone(editorDraft()),
    { reopen: true },
    adapter,
  );
};
const closeMenu = $("#close-issue-menu"),
  closeOptions = $("#close-issue-options"),
  closeMenuItems = [...closeMenu.querySelectorAll("[role=menuitem]")];
for (const item of closeMenuItems) {
  item.insertAdjacentHTML("afterbegin", iconMarkup("skip"));
  item.onclick = () => {
    dismissCloseMenu(true);
    submitIssueClose(item.dataset.closeReason);
  };
}
function openCloseMenu(last = false) {
  if (!canCloseIssue() || !$("#details").open) return;
  closeMenu.hidden = false;
  closeOptions.setAttribute("aria-expanded", "true");
  closeMenuItems[last ? closeMenuItems.length - 1 : 0].focus();
}
closeOptions.onclick = () => {
  if (closeMenu.hidden) openCloseMenu();
  else dismissCloseMenu();
};
closeOptions.addEventListener("keydown", (event) => {
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    openCloseMenu(event.key === "ArrowUp");
  }
});
closeMenu.addEventListener("keydown", (event) => {
  if (event.key === "Tab") {
    dismissCloseMenu(true);
    return;
  }
  const index = closeMenuItems.indexOf(document.activeElement);
  const next = {
    ArrowDown: (index + 1) % closeMenuItems.length,
    ArrowUp: (index + closeMenuItems.length - 1) % closeMenuItems.length,
    Home: 0,
    End: closeMenuItems.length - 1,
  }[event.key];
  if (next !== undefined) {
    event.preventDefault();
    closeMenuItems[next].focus();
  }
});
document.addEventListener(
  "keydown",
  (event) => {
    if (closeMenu.hidden || event.key !== "Escape" || event.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    dismissCloseMenu(true);
  },
  true,
);
document.addEventListener("pointerdown", (event) => {
  if (!event.target.closest(".issue-close-split")) dismissCloseMenu();
});
document.addEventListener("focusin", (event) => {
  if (!event.target.closest(".issue-close-split")) dismissCloseMenu();
});
$("#details").addEventListener("close", () => {
  dismissCloseMenu();
  // 次に開いたときに読み直す（Sprint が終わった直後の見本を取りこぼさない。5 分のキャッシュは共通）。
  detailPointExamples = null;
});
$("#details").addEventListener("click", (e) => {
  if (e.target !== $("#details")) return;
  const bounds = $("#details").getBoundingClientRect();
  if (
    e.clientX < bounds.left ||
    e.clientX > bounds.right ||
    e.clientY < bounds.top ||
    e.clientY > bounds.bottom
  )
    closeDetail();
});
$("#details").addEventListener("cancel", (e) => {
  e.preventDefault();
  closeDetail();
});
$("#detail-form").addEventListener("keydown", (e) => {
  if (
    (e.metaKey || e.ctrlKey) &&
    e.key === "Enter" &&
    !e.isComposing &&
    !composing
  ) {
    e.preventDefault();
    $("#detail-form").requestSubmit();
  }
});
$("#detail-form").onsubmit = async (e) => {
  e.preventDefault();
  if (
    viewOnly() ||
    !$("#details").open ||
    $("#details").classList.contains("closing") ||
    (!editMode && !activeSave()?.retryReady) ||
    composing ||
    editorBusy ||
    editorOutcome ||
    stateChangeJob(activeSave()) ||
    detailUnavailable ||
    Object.keys(editorConflicts).length ||
    (issueSaves.has(editing.id) && !activeSave()?.retryReady)
  )
    return;
  const target = { ...editing },
    source = adapter;
  const baseline = clone(editorLatest),
    draft = clone(editorDraft()),
    patch = {};
  for (const key of editorFields)
    if (!equalField(draft[key], fieldValue(baseline, key)))
      patch[key] = draft[key];
  if (activeSave()?.retryReady && draft.status === "完了")
    patch.status = "完了";
  if (!Object.keys(patch).length) return;
  if (Object.hasOwn(patch, "storyPoints") && !pointsAvailable()) {
    $("#detail-error").textContent =
      "Story pointsの公開状態を確認できません。再取得してから保存してください。";
    $("#detail-error").hidden = false;
    return;
  }
  if (!draft.title.trim()) {
    $("#detail-error").textContent = "タイトルを入力してください。";
    $("#detail-error").hidden = false;
    return;
  }
  void startIssueSave(target, baseline, draft, patch, source);
};
function autoSaveField(key) {
  if (
    !editing ||
    !$("#details").open ||
    composing ||
    detailUnavailable ||
    editorOutcome ||
    Object.keys(editorConflicts).length
  )
    return;
  if (key === "storyPoints" && !pointsAvailable()) return;
  if (key === "estimateHours" && !hoursAvailable()) return;
  const draft = clone(editorDraft()),
    job = activeSave();
  if (job) {
    if (job.phase !== "posting") return;
    // Even a return to the original value is a new intent after a sent change.
    job.queued ||= {};
    job.queued[key] = draft[key];
    job.viewDraft = draft;
    updateDirty();
    return;
  }
  if (equalField(draft[key], fieldValue(editorLatest, key))) return;
  void startIssueSave(
    { ...editing },
    clone(editorLatest),
    draft,
    { [key]: draft[key] },
    adapter,
    true,
  );
}
async function startIssueSave(
  target,
  baseline,
  draft,
  patch,
  source,
  automatic = false,
  dragOrigin = false,
) {
  const job = {
    target,
    baseline,
    draft,
    patch,
    automatic,
    ...(dragOrigin ? { optimisticStatus: patch.status } : {}),
    viewBaseline: clone(
      editing?.id === target.id && $("#details").open
        ? editorBaseline
        : baseline,
    ),
    phase: "posting",
    closeIntent: patch.status === "完了" || patch.close === true,
    requestId: crypto.randomUUID(),
  };
  // 呼び出し側（ボード上の数値入力）が、正規の保存結果を確かめたときだけ成功を知らせるため。
  let confirmed = false;
  mutationEpoch++;
  issueSaves.set(target.id, job);
  if (dragOrigin) {
    const current = issue(target.kind, target.id);
    if (current) current.status = job.optimisticStatus;
  }
  if (editing?.id === target.id && $("#details").open) {
    editorPosting = true;
    editorBusy = true;
    updateDirty();
  }
  renderAfterAsyncChange();
  const isCurrent = () =>
    adapter === source &&
    $("#details").open &&
    !$("#details").classList.contains("closing") &&
    editing?.id === target.id;
  try {
    if (automatic) {
      // Short local batching, not network retry. Sent side effects are never undone.
      await new Promise((resolve) => setTimeout(resolve, 200));
      if (issueSaves.get(target.id) !== job || adapter !== source) return;
      Object.assign(patch, job.queued || {});
      Object.assign(draft, patch);
      job.queued = null;
      for (const key of Object.keys(patch))
        if (equalField(patch[key], fieldValue(baseline, key)))
          delete patch[key];
      job.closeIntent = patch.status === "完了" || patch.close === true;
      if (!Object.keys(patch).length) {
        issueSaves.delete(target.id);
        if (isCurrent()) updateDirty();
        return;
      }
    }
    // The server performs uncached preflight and canonical readback; do not fetch
    // the entire board first or tie this operation to the drawer session.
    if (
      Object.hasOwn(patch, "storyPoints") &&
      !Object.hasOwn(pointsValues, baseline.number)
    )
      throw new Error(
        "Story pointsの公開状態を確認できません。再取得してください。",
      );
    if (
      Object.hasOwn(patch, "estimateHours") &&
      (state.scope?.estimateHoursField !== true ||
        !Object.hasOwn(issue(target.kind, target.id) || {}, "estimateHours"))
    )
      throw new Error(
        "見積時間の公開状態を確認できません。再取得してください。",
      );
    const hourReadEpoch = hoursEpoch;
    const pointReadEpoch = pointsEpoch;
    const result = await source.saveIssue({
      kind: target.kind,
      id: target.id,
      patch,
      baseline,
      expectedRevision: baseline.revision,
      expectedStatus: baseline.status ?? null,
      requestId: job.requestId,
    });
    if (issueSaves.get(target.id) !== job || adapter !== source) return;
    if (!result || result.id !== target.id)
      throw Object.assign(new Error("保存結果を確認できません。"), {
        ambiguous: true,
      });
    confirmedSaveEpoch++;
    confirmed = true;
    if (hourReadEpoch !== hoursEpoch) delete result.estimateHours;
    if (Object.hasOwn(result, "storyPoints"))
      pointsGenerations.set(
        result.number,
        (pointsGenerations.get(result.number) || 0) + 1,
      );
    const current = issue(target.kind, target.id);
    if (current) Object.assign(current, result);
    if (dragOrigin) announce("接続先の保存結果を確認しました");
    if (
      Object.hasOwn(patch, "estimateHours") ||
      Object.hasOwn(patch, "status") ||
      patch.close === true ||
      patch.reopen === true
    )
      burnPanel?.refresh();
    if (
      Object.hasOwn(result, "storyPoints") &&
      pointReadEpoch === pointsEpoch
    ) {
      pointsValues[result.number] = result.storyPoints;
      if (state.storyPoints?.values)
        state.storyPoints.values[result.number] = result.storyPoints;
      pointsVerifiedAt.set(result.number, Date.now());
    }
    issueSaves.delete(target.id);
    if (isCurrent()) {
      for (const key of Object.keys(patch))
        if (editorFields.includes(key)) setBaseField(key, draft[key]);
      editorPosting = false;
      editorBusy = false;
      editorOutcome = null;
      reconcileEditor(result);
      editorSaved = !editMode;
      $("#detail-error").hidden = true;
    }
    const nextPatch = Object.fromEntries(
      Object.entries(job.queued || {}).filter(
        ([key, value]) => !equalField(value, fieldValue(result, key)),
      ),
    );
    const queuedConflict = Object.keys(nextPatch).some(
      (key) =>
        !Object.hasOwn(patch, key) &&
        Object.hasOwn(result, key) &&
        !equalField(fieldValue(result, key), fieldValue(baseline, key)),
    );
    if (queuedConflict) {
      job.phase = "failed";
      job.draft = clone(job.viewDraft || draft);
      Object.assign(job.draft, nextPatch);
      job.patch = nextPatch;
      job.queued = null;
      job.closeIntent = false; // The pending choice has not been sent.
      job.outcome = { code: "CONFLICT", uncertain: false, durable: false };
      job.error =
        "先の保存は完了しましたが、次の選択はGitHubの変更と競合しています。下書きを確認してください。";
      issueSaves.set(target.id, job);
      if (isCurrent()) {
        editorOutcome = job.outcome;
        $("#detail-error").textContent = job.error;
        $("#detail-error").hidden = false;
      }
    } else if (Object.keys(nextPatch).length) {
      const nextDraft = isCurrent()
        ? clone(editorDraft())
        : clone(job.viewDraft || draft);
      Object.assign(nextDraft, nextPatch);
      // Only acknowledged success releases the next explicit field selection.
      const nextBaseline = clone(result);
      if (
        !Object.hasOwn(nextBaseline, "estimateHours") &&
        Object.hasOwn(baseline, "estimateHours")
      )
        nextBaseline.estimateHours = baseline.estimateHours;
      // A status/body response need not contain the separately verified field.
      // Keep its prior expected value; the server rejects any concurrent change.
      if (
        !Object.hasOwn(nextBaseline, "storyPoints") &&
        Object.hasOwn(baseline, "storyPoints")
      )
        nextBaseline.storyPoints = baseline.storyPoints;
      void startIssueSave(
        target,
        nextBaseline,
        nextDraft,
        nextPatch,
        source,
        true,
      );
    } else {
      // Canonical mutation readback confirms the edited point; don't refetch every PBI.
      void refreshBoard(undefined, { silent: true, pointsConfirmed: true });
    }
  } catch (error) {
    if (issueSaves.get(target.id) !== job || adapter !== source) return;
    if (Object.hasOwn(job, "optimisticStatus")) {
      const current = issue(target.kind, target.id);
      if (current && current.status === job.optimisticStatus)
        current.status = baseline.status;
    }
    job.phase = "failed";
    job.draft = clone(job.viewDraft || draft);
    Object.assign(job.draft, job.queued || {});
    job.queued = null;
    job.outcome = {
      durable: error.serverError === "mutation_outcome_unresolved",
      uncertain: !!error.ambiguous,
      code: error.serverError || error.code,
    };
    job.error =
      error.message +
      (job.outcome.durable
        ? " 管理者による保存結果の確認が必要です。"
        : " 下書きを保持しています。自動再送はしません。");
    if (isCurrent()) {
      // Keep edits typed after submission as well as the original intent.
      job.draft = clone(editorDraft());
      editorOutcome = job.outcome;
      editorPosting = false;
      editorBusy = false;
      $("#detail-error").textContent = job.error;
      $("#detail-error").hidden = false;
      updateDirty();
    }
    if (error.code === "scope_not_public") stopPrivateScope(error.message);
    if (
      error.serverError === "estimate_hours_not_public" ||
      error.code === "estimate_hours_not_public"
    )
      invalidateHours();
    if (dragOrigin && source === adapter)
      announce(
        `${issueLabel(baseline)} の保存結果を確認してください。自動再送はしません。`,
      );
  } finally {
    if (source === adapter) {
      if (isCurrent() && issueSaves.get(target.id)?.phase !== "posting") {
        editorPosting = false;
        editorBusy = false;
        syncEditorControls();
      }
      showSaveProblems();
      renderAfterAsyncChange();
      resumeAutoRefresh();
    }
  }
  return confirmed;
}
$("#search").oninput = () => {
  resetBoardPage();
  render();
};
// / で検索欄へ移る（#178）。番号や語をすぐ打てるよう、入っている語は選択しておく。
// ツールバーはキーボードフォーカスで出る既存の動きに任せる。入力中は / をそのまま入れる。
document.addEventListener("keydown", (e) => {
  if (
    e.key !== "/" ||
    e.defaultPrevented ||
    e.repeat ||
    e.ctrlKey ||
    e.metaKey ||
    e.altKey ||
    e.isComposing ||
    composing ||
    commentComposing ||
    dragged ||
    document.querySelector("dialog[open]")
  )
    return;
  const writing = (node) =>
    node?.closest?.(
      "input,textarea,select,[role=combobox],[contenteditable],.cm-editor",
    );
  if (writing(e.target) || writing(document.activeElement)) return;
  const search = $("#search");
  if (search.disabled || !search.getClientRects().length) return;
  e.preventDefault();
  search.focus();
  search.select();
});
$("#assignee-filter").onchange = render;
$("#fit-mode").onchange = () => setBoardRows($("#fit-mode").value);
function handleFitModeShortcut(event) {
  if (
    !["n", "p"].includes(event.key?.toLowerCase()) ||
    event.defaultPrevented ||
    event.repeat ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    event.shiftKey ||
    event.isComposing ||
    composing ||
    commentComposing ||
    dragged ||
    !adapter
  )
    return;
  const writing = (node) =>
    node?.closest?.(
      'input,textarea,select,option,[role="combobox"],[role="textbox"],[role="slider"],[role="spinbutton"],[contenteditable],.cm-editor',
    );
  if (writing(event.target) || writing(document.activeElement)) return;
  const overlays = document.querySelectorAll(
    'dialog[open],[popover]:popover-open,[data-toolbar-popover]:not([hidden]),[role="dialog"],[role="menu"],[role="listbox"]',
  );
  if ([...overlays].some((el) => !el.hidden && el.getClientRects().length))
    return;
  const select = $("#fit-mode");
  if (select.disabled) return;
  const layout = displayLayout(),
    modes = [1, 2, 3, 4, 5, 6, "all"],
    index = modes.indexOf(layout.value),
    next =
      modes[
        Math.max(
          0,
          Math.min(
            modes.length - 1,
            index + (event.key.toLowerCase() === "n" ? -1 : 1),
          ),
        )
      ];
  event.preventDefault();
  if (next === layout.value) return;
  select.value = String(next);
  select.dispatchEvent(new Event("change", { bubbles: true }));
}
document.addEventListener("keydown", handleFitModeShortcut);
function stepBoardPage(direction) {
  const button = direction < 0 ? $("#prev-page") : $("#next-page"),
    layout = displayLayout();
  if (layout.value === "all" || button.disabled) return false;
  const displayed = selectedLanes();
  page += direction < 0 ? -1 : 1;
  layout.anchorIndex = page * layout.value;
  layout.anchorId = displayed[layout.anchorIndex]?.id || null;
  render();
  return true;
}
$("#prev-page").onclick = () => stepBoardPage(-1);
$("#next-page").onclick = () => stepBoardPage(1);
void import("./page-navigation.js")
  .then(({ attachPageNavigation }) =>
    attachPageNavigation({
      board: $("#board"),
      enabled: () => displayLayout().value !== "all",
      blocked: () =>
        !!(dragged || $("#details").open || pickerDraft || pending || loading),
      step: stepBoardPage,
    }),
  )
  .catch(() => {
    // Previous/next buttons remain usable if the optional gesture module fails.
  });
$("#show-deferred").onclick = () => openList(null, "見送り");
$("#show-unmapped").onclick = () => openList(null, "未分類");
function burnScopeKey(board) {
  return JSON.stringify([
    board.scope?.viewFilter,
    board.lanes.map((p) => [p.id, p.milestone?.number]).sort(),
    board.tasks
      .map((t) => [
        t.id,
        t.parentId,
        t.lane,
        t.status,
        t.state,
        t.stateReason,
        t.estimateHours,
        t.milestone?.number,
      ])
      .sort(),
  ]);
}
function refreshBoard(options, flags = {}) {
  if (refreshFlight) return refreshFlight;
  refreshFlight = performRefresh(options, flags).finally(() => {
    refreshFlight = null;
    resumeAutoRefresh();
  });
  return refreshFlight;
}
async function performRefresh(
  options,
  {
    silent = false,
    pointsConfirmed = false,
    forceCurrentSprint = false,
    allowPicker = false,
  } = {},
) {
  if (!adapter || pending || (pickerDraft && !allowPicker)) return false;
  if (dragged || hasOptimisticDragSave()) {
    autoRefreshRequested = true;
    return false;
  }
  const source = adapter;
  autoRefreshRequested = false;
  scopeSwitchPending = !!(options && Object.hasOwn(options, "milestone"));
  loading = true;
  $("#refresh").disabled = true;
  $("#milestone-filter").disabled = true;

  updateDetailSync();
  render();
  try {
    const readEpoch = confirmedSaveEpoch;
    const writeEpoch = mutationEpoch;
    const hoursReadEpoch = hoursEpoch;
    // A discarded scope-switch response must not change the next default read.
    const next = await source.load({
      ...(options || { milestone: selectedMilestone }),
      closed: includeClosed,
    });
    if (source !== adapter) return false;
    if (!valid(next)) throw new Error("無効なIssueデータです");
    if (next.scope?.estimateHoursField === false) invalidateHours();
    if (hoursReadEpoch !== hoursEpoch) {
      for (const task of next.tasks || []) delete task.estimateHours;
      if (next.scope) next.scope.estimateHoursField = false;
    }
    if (
      readEpoch !== confirmedSaveEpoch ||
      writeEpoch !== mutationEpoch ||
      hasOptimisticDragSave() ||
      dragged
    ) {
      const points = next.storyPoints?.values;
      if (
        next.scope?.storyPointsField === false ||
        (points &&
          typeof points === "object" &&
          !Array.isArray(points) &&
          !Object.keys(points).length)
      ) {
        // Discard the stale board, but never discard confirmed field revocation.
        pointsEpoch++;
        pointsFlight = null;
        pointsValues = {};
        pointsVerifiedAt.clear();
        if (state.storyPoints) state.storyPoints = { values: {} };
        if (state.scope && Object.hasOwn(state.scope, "storyPointsField"))
          state.scope.storyPointsField = false;
        paintStoryPoints();
      }
      autoRefreshRequested = true;
      return false;
    }
    if (state.scope?.viewFilter !== next.scope?.viewFilter)
      burnPanel?.invalidate();
    const previousBurnScope = burnPanel?.visible ? burnScopeKey(state) : null;
    state = clone(next);
    if (previousBurnScope !== null && previousBurnScope !== burnScopeKey(state))
      burnPanel.refresh();
    if (pointsConfirmed) pointsSkipSnapshot = state;
    if (options && Object.hasOwn(options, "milestone"))
      selectedMilestone = String(options.milestone ?? "");
    markFresh();
    queueMicrotask(() => void refreshCurrentSprint(forceCurrentSprint));
    reconcileDetail();
    if ($("#details").open) loadLinkedPrs();
    return true;
  } catch (e) {
    if (source !== adapter) return false;
    lastReadError = e.message;
    stale = true;
    if (e.code === "scope_not_public") {
      stopPrivateScope(e.message);
    } else if (e.httpStatus === 403 || e.code === "estimate_hours_not_public") {
      invalidateHours();
    }
    if (!silent) announce(`取得できませんでした：${e.message}`);
    return false;
  } finally {
    if (source === adapter) {
      loading = false;
      scopeSwitchPending = false;
      $("#refresh").disabled = false;
      $("#milestone-filter").disabled = false;
      syncEditorControls();
      updateDetailSync();
      renderAfterAsyncChange();
      resumeAutoRefresh();
    }
  }
}
$("#refresh").onclick = () =>
  adapter
    ? refreshBoard(undefined, { forceCurrentSprint: true })
    : window.Whiteboard.connectApi().catch((e) => announce(e.message));
$("#recover-edit").onclick = async () => {
  if (editorBusy || editorOutcome?.durable) return;
  const session = editorSession;
  editorBusy = true;
  syncEditorControls();
  const ok = await refreshBoard(undefined, { silent: true });
  if (session !== editorSession) return;
  if (ok && editorOutcome && !detailUnavailable) {
    const job = activeSave();
    if (job?.closeIntent && editorOutcome.uncertain) {
      $("#detail-error").textContent =
        `${job.patch.close ? "Close" : "完了処理"}の結果が不明です。再送せず、管理者による保存結果の確認が必要です。`;
      $("#detail-error").hidden = false;
      editorBusy = false;
      syncEditorControls();
      return;
    }
    // 再開（#253）の結果不明は、取り直しても Closed のままなら届いたか分からないので止めたままにする。
    // Open と確かめられたら再開は済んでいる。既知の失敗なら、利用者が押し直せる。
    if (
      job?.patch.reopen === true &&
      editorOutcome.uncertain &&
      editorLatest.state !== "OPEN"
    ) {
      $("#detail-error").textContent =
        "再開の結果が不明です。再送せず、管理者による保存結果の確認が必要です。";
      $("#detail-error").hidden = false;
      editorBusy = false;
      syncEditorControls();
      return;
    }
    if (job?.closeIntent && editorLatest.state !== "CLOSED") {
      job.baseline = clone(editorLatest);
      job.draft = clone(editorDraft());
      job.retryReady = true;
      job.outcome = null;
      job.error = job.patch.close
        ? "IssueのCloseが完了していません。完了として再試行するか、三角から理由を選び直してください。"
        : "Statusの変更後、Issueを閉じる処理が完了していません。確認後に「完了処理を再試行」を押してください。";
      editorOutcome = null;
      $("#detail-error").textContent = job.error;
      $("#detail-error").hidden = false;
      editorBusy = false;
      showSaveProblems();
      syncEditorControls();
      return;
    }
    const same = editorFields.every((key) =>
      equalField(editorDraft()[key], fieldValue(editorLatest, key)),
    );
    if (
      same ||
      confirm(
        "GitHubの現在の内容を取得しました。入力を保持したまま保存の停止を解除しますか？\n差分を確認してから、必要な場合だけ再度保存してください。",
      )
    ) {
      editorOutcome = null;
      issueSaves.delete(editing.id);
      showSaveProblems();
      renderAfterAsyncChange();
      $("#detail-error").hidden = true;
      editorSaved = same;
    }
  }
  editorBusy = false;
  syncEditorControls();
};
$("#milestone-filter").onchange = async () => {
  const previous = selectedMilestone;
  if (!(await refreshBoard({ milestone: $("#milestone-filter").value })))
    $("#milestone-filter").value = String(previous);
  toolbarSelects?.sync();
};

$("#choose-pbis").onclick = openPicker;
$("#pbi-search").oninput = renderPicker;
$("#pbi-daily-hours").oninput = () => {
  const value = $("#pbi-daily-hours").value;
  // 空欄は目安を消す。範囲外の値は保存せず、目安も出さない（前の値で比べ続けない）。
  if (value.trim() === "") writeDisplayPreference(DAILY_HOURS_KEY, null);
  else if (validDailyHours(value))
    writeDisplayPreference(DAILY_HOURS_KEY, Number(value));
  $("#pbi-daily-hours").setAttribute(
    "aria-invalid",
    String(value.trim() !== "" && !validDailyHours(value)),
  );
  if (pickerDraft) renderPickerLoad(pickerSelectedIds());
};
$("#pbi-include-closed").onchange = (e) =>
  void toggleIncludeClosed(e.target.checked);
$("#pbi-options").addEventListener("change", (e) => {
  if (e.target.dataset.selectPbi)
    togglePbi(e.target.dataset.selectPbi, e.target.checked);
});
$("#pbi-missing").addEventListener("change", (e) => {
  if (e.target.dataset.selectPbi)
    togglePbi(e.target.dataset.selectPbi, e.target.checked);
});
for (const mode of ["manual", "top"]) {
  $("#pbi-mode-" + mode).onchange = () => {
    pickerMode = mode;
    renderPicker();
  };
}
$("#pbi-top-count").oninput = renderPicker;
$("#pbi-plan").addEventListener("click", (e) => {
  const count = e.target.closest?.("[data-plan-cut-apply]")?.dataset
    .planCutApply;
  if (!pickerDraft || !count) return;
  pickerMode = "top";
  $("#pbi-top-count").value = count;
  renderPicker();
  $("#pbi-top-count").focus();
});
$("#pbi-clear").onclick = () => {
  pickerDraft = [];
  renderPicker();
};
$("#pbi-cancel").onclick = closePicker;
$("#pbi-apply").onclick = applyPicker;
$("#pbi-picker").addEventListener("cancel", (e) => {
  e.preventDefault();
  closePicker();
});
// Keep visibility in one state machine: CSS hover/focus must not override dismissal.
let controlsPinned = false,
  controlsHovered = false,
  controlsFocused = false,
  controlsHoverBlocked = false;
function syncControls() {
  const open = controlsPinned || controlsHovered || controlsFocused;
  $("#chrome").classList.toggle("controls-open", open);
  $("#operations").setAttribute("aria-expanded", String(open));
}
function dismissControls() {
  toolbarSelects?.close();
  controlsHoverBlocked = controlsHoverBlocked || controlsHovered;
  controlsPinned = false;
  controlsHovered = false;
  controlsFocused = false;
  // Blank cells do not receive focus by default; release the old toolbar focus too.
  if ($("#chrome").contains(document.activeElement))
    document.activeElement.blur();
  syncControls();
}
$("#board").addEventListener("pointerdown", dismissControls);
let burnPanel = null,
  burnLoading = null,
  burnIntent = 0,
  burnHoverGeneration = 0,
  burnHoverBlocked = false,
  burnTimer = null;
async function openBurndown(hoverGeneration = null) {
  clearTimeout(burnTimer);
  burnTimer = null;
  if (
    (hoverGeneration !== null && burnLoading) ||
    dragged ||
    document.querySelector("dialog[open]") ||
    $("#burndown-open").hidden
  )
    return;
  const intent = ++burnIntent;
  try {
    if (!burnPanel) {
      burnLoading ||= import("./burndown.js")
        .then((module) => {
          burnPanel = module.createBurndown({
            onPrivate: () => stopPrivateScope("公開範囲を確認できません。"),
            onFieldPrivate: invalidateHours,
            onClose: () => {
              clearTimeout(burnTimer);
              burnTimer = null;
              burnHoverGeneration++;
              burnHoverBlocked = true;
            },
          });
        })
        .finally(() => {
          burnLoading = null;
        });
      await burnLoading;
    }
    if (
      intent === burnIntent &&
      (hoverGeneration === null || hoverGeneration === burnHoverGeneration) &&
      !dragged &&
      !document.querySelector("dialog[open]") &&
      !$("#burndown-open").hidden
    )
      // チャートはボードで表示中のPBIだけを集計する（Close済みを含む）。
      burnPanel.open(
        selectedMilestone,
        selectedLanes().map((l) => l.id),
      );
  } catch {
    if (
      intent === burnIntent &&
      (hoverGeneration === null || hoverGeneration === burnHoverGeneration)
    )
      announce("バーンダウンを開けませんでした。もう一度お試しください。");
  }
}
$("#burndown-open").onclick = () => openBurndown();
document.addEventListener("pointermove", (event) => {
  const near = event.clientX >= innerWidth * 0.965;
  // Toolbar actions at the right edge are not a request to open the chart.
  // Cancel a pending board-edge hover as soon as the pointer enters a control.
  if (
    !near ||
    $("#chrome").contains(event.target) ||
    $("#operations").contains(event.target)
  ) {
    burnHoverGeneration++;
    burnHoverBlocked = false;
    clearTimeout(burnTimer);
    burnTimer = null;
    return;
  }
  if (
    dragged ||
    event.buttons ||
    burnHoverBlocked ||
    document.querySelector("dialog[open]") ||
    $("#burndown-open").hidden
  )
    return;
  if (!burnTimer)
    burnTimer = setTimeout(() => {
      burnTimer = null;
      openBurndown(burnHoverGeneration);
    }, 180);
});
document.addEventListener("dragstart", () => {
  burnHoverGeneration++;
  clearTimeout(burnTimer);
  burnTimer = null;
});
// Reveal only after intentional movement at the top edge, not a stationary
// pointer at (0,0) during initial layout or a hidden overlay bounding box.
document.addEventListener("pointermove", (event) => {
  if (document.querySelector("dialog[open]")) return;
  const header = $(".board-head").getBoundingClientRect();
  const inBand =
    event.clientY <= header.top + header.height / 2 &&
    event.clientX >= header.left &&
    event.clientX <= header.right;
  const inToolbar = $("#chrome").contains(event.target);
  if (!inBand && !inToolbar) {
    controlsHoverBlocked = false;
    controlsHovered = false;
    syncControls();
    return;
  }
  if (event.clientX < 12 || (!event.movementX && !event.movementY)) return;
  if (inBand && !controlsHoverBlocked) {
    controlsHovered = true;
    syncControls();
  }
});
$("#chrome").addEventListener("focusin", () => {
  controlsFocused = true;
  syncControls();
});
$("#chrome").addEventListener("focusout", (e) => {
  controlsFocused = $("#chrome").contains(e.relatedTarget);
  syncControls();
});
$("#operations").onclick = () => {
  if (controlsPinned || controlsHovered || controlsFocused) dismissControls();
  else {
    controlsPinned = true;
    syncControls();
  }
};
$("#fullscreen").onclick = async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else if (document.documentElement.requestFullscreen) {
      try {
        await document.documentElement.requestFullscreen({
          navigationUI: "hide",
        });
      } catch (e) {
        if (e instanceof TypeError)
          await document.documentElement.requestFullscreen();
        else throw e;
      }
    } else announce("このブラウザーは全画面APIに対応していません。");
  } catch {
    announce(
      "全画面表示を開始できませんでした。ブラウザーの全画面操作を利用してください。",
    );
  }
};
$("#highlight-unestimated").onclick = () => {
  const button = $("#highlight-unestimated");
  if (button.hidden || button.disabled || dragged) return;
  highlightUnestimated = !highlightUnestimated;
  unestimatedScope = highlightUnestimated ? unestimatedScopeKey() : null;
  paintUnestimatedHighlights();
  if (
    highlightUnestimated &&
    confirmedNoUnestimated() &&
    confirmedNoPointsUnset() &&
    confirmedNoGoalMissing() &&
    !$("#board .undecomposed-cue")
  )
    announce(
      pointsFeature()
        ? "未見積もりのタスク、Story points 未設定・受け入れ条件 未記入の PBI は0件です"
        : "未見積もりのタスクと受け入れ条件 未記入の PBI は0件です",
    );
};
$("#highlight-daily").onclick = () => {
  const button = $("#highlight-daily");
  if (button.hidden || button.disabled || dragged) return;
  highlightDaily = !highlightDaily;
  dailyScope = highlightDaily ? unestimatedScopeKey() : null;
  if (highlightDaily) void loadDaily();
  else {
    dailyEpoch++;
    dailyData = null;
    paintDailyHighlights();
  }
};
document.addEventListener("keydown", (e) => {
  if (
    e.key.toLowerCase() !== "y" ||
    e.repeat ||
    e.ctrlKey ||
    e.metaKey ||
    e.altKey ||
    e.shiftKey ||
    e.isComposing ||
    composing ||
    commentComposing ||
    dragged ||
    document.querySelector("dialog[open]")
  )
    return;
  const writing = (node) =>
    node?.closest?.(
      "input,textarea,select,[role=combobox],[contenteditable],.cm-editor",
    );
  if (writing(e.target) || writing(document.activeElement)) return;
  const button = $("#highlight-daily");
  if (button.hidden || button.disabled) return;
  e.preventDefault();
  button.click();
});
document.addEventListener("keydown", (e) => {
  if (
    e.key.toLowerCase() !== "u" ||
    e.repeat ||
    e.ctrlKey ||
    e.metaKey ||
    e.altKey ||
    e.shiftKey ||
    e.isComposing ||
    composing ||
    commentComposing ||
    dragged ||
    document.querySelector("dialog[open]")
  )
    return;
  const writing = (node) =>
    node?.closest?.(
      "input,textarea,select,[role=combobox],[contenteditable],.cm-editor",
    );
  if (writing(e.target) || writing(document.activeElement)) return;
  const button = $("#highlight-unestimated");
  if (button.hidden || button.disabled) return;
  e.preventDefault();
  button.click();
});
document.addEventListener("keydown", (e) => {
  if (
    e.key.toLowerCase() !== "f" ||
    e.repeat ||
    e.ctrlKey ||
    e.metaKey ||
    e.altKey ||
    e.shiftKey ||
    e.isComposing ||
    composing ||
    commentComposing ||
    document.querySelector("dialog[open]")
  )
    return;
  const writing = (node) =>
    node?.closest?.(
      "input,textarea,select,[role=combobox],[contenteditable],.cm-editor",
    );
  if (writing(e.target) || writing(document.activeElement)) return;
  e.preventDefault();
  $("#fullscreen").click();
});
// デイリーで話す人の順に担当者の絞り込みを送る（A / Shift+A、#94）。表示だけで GitHub へは書かない。
// 送る先は表示中の PBI の作業に担当として出てくる人だけ（作業の無い候補者で空のボードを映さない）。
let cycleAssignee = null;
void import("./assignee-cycle.js")
  .then((module) => {
    cycleAssignee = module.cycleAssignee;
  })
  .catch(() => {}); // 読めなければ A は効かず、担当者の選択肢はそのまま使える。
function unassignedOnBoard() {
  const lanes = new Set(selectedLanes().map((l) => l.id));
  return state.tasks.some((t) => lanes.has(t.lane) && unassignedTask(t));
}
function assigneesOnBoard() {
  const lanes = new Set(selectedLanes().map((l) => l.id));
  const logins = new Set();
  for (const t of state.tasks) {
    if (!lanes.has(t.lane)) continue;
    if (unassignedTask(t)) logins.add(UNASSIGNED);
    if (Array.isArray(t.assignees)) {
      for (const a of t.assignees) if (a?.login) logins.add(a.login);
    } else if (t.assignee && t.assignee !== "none") logins.add(t.assignee);
  }
  return logins;
}
function handleAssigneeShortcut(e) {
  if (
    e.key?.toLowerCase() !== "a" ||
    e.defaultPrevented ||
    e.repeat ||
    e.ctrlKey ||
    e.metaKey ||
    e.altKey ||
    e.isComposing ||
    composing ||
    commentComposing ||
    dragged ||
    !adapter ||
    !cycleAssignee
  )
    return;
  const writing = (node) =>
    node?.closest?.(
      'input,textarea,select,option,[role="combobox"],[role="textbox"],[role="slider"],[role="spinbutton"],[contenteditable],.cm-editor',
    );
  if (writing(e.target) || writing(document.activeElement)) return;
  const overlays = document.querySelectorAll(
    'dialog[open],[popover]:popover-open,[data-toolbar-popover]:not([hidden]),[role="dialog"],[role="menu"],[role="listbox"]',
  );
  if ([...overlays].some((el) => !el.hidden && el.getClientRects().length))
    return;
  const select = $("#assignee-filter");
  if (select.disabled) return;
  const order = [...select.options].map((o) => o.value).filter(Boolean);
  // 「未割り当て」は選択肢の末尾にあり、人を回った後・「全員」の前に送る（#127）。
  const present = assigneesOnBoard();
  const next = cycleAssignee(order, present, select.value, e.shiftKey ? -1 : 1);
  e.preventDefault();
  if (!next) {
    announce("担当者: 表示中の PBI に作業がありません");
    return;
  }
  if (next.value !== select.value) {
    select.value = next.value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  }
  const name = next.value
    ? select.selectedOptions[0]?.textContent || next.value
    : "全員";
  announce(
    next.value === UNASSIGNED
      ? "担当者: 未割り当て"
      : next.value
        ? `担当者: ${name}（${next.index}/${next.total - (present.has(UNASSIGNED) ? 1 : 0)}人目）`
        : "担当者: 全員",
  );
}
document.addEventListener("keydown", handleAssigneeShortcut);
// デイリーの経過時間（D、#142）。共有している 1 画面の右下に、15 分の枠と話している人の時間を出す。
// 表示だけで GitHub へは書かず、読み取りも増やさない。同じタブの再読み込みで続きから計れるよう
// sessionStorage にだけ置く（使えなければタブの中だけで動く）。話している人は担当者の絞り込み
// （A / Shift+A・選択肢）の値で、変わったら 0:00 から数え直す。
const DAILY_TIMER_KEY = "ideaboost-daily-timer";
function saveDailyTimer() {
  try {
    if (dailyTimer)
      sessionStorage.setItem(DAILY_TIMER_KEY, JSON.stringify(dailyTimer));
    else sessionStorage.removeItem(DAILY_TIMER_KEY);
  } catch {
    // 保存できなくても、このタブの中では計り続ける。
  }
}
void import("./daily-timer.js")
  .then((module) => {
    dailyTimerModule = module;
    $("#daily-timer").disabled = false;
    let saved = null;
    try {
      saved = JSON.parse(sessionStorage.getItem(DAILY_TIMER_KEY) || "null");
    } catch {
      saved = null;
    }
    const now = Date.now();
    dailyTimer = module.parseTimer(saved, now);
    if (!dailyTimer) {
      saveDailyTimer();
      return;
    }
    // 読み込んだ時点で枠を超えていれば、もう一度は知らせない。
    dailyTimerOverAnnounced = now - dailyTimer.start >= module.DAILY_LIMIT_MS;
    // 話している人を絞り込みに戻す（#148）。ボードがまだなら最初の同期で、読めていれば今描き直す。
    if (dailyTimer.speaker) {
      dailySpeakerToRestore = dailyTimer.speaker;
      if (adapter) render();
    }
    startDailyTimerTick();
    paintDailyTimer();
  })
  .catch(() => {}); // 読めなければ D は効かず、ボードはそのまま使える。
function startDailyTimerTick() {
  clearInterval(dailyTimerTick);
  dailyTimerTick = setInterval(paintDailyTimer, 1000);
}
function dailySpeakerName(value) {
  if (!value) return "";
  if (value === UNASSIGNED) return "未割り当て";
  const option = [...$("#assignee-filter").options].find(
    (o) => o.value === value,
  );
  return option?.textContent?.trim() || value;
}
// 話した印を数える人（#145）: A で送る候補と同じく、表示中の PBI に作業がある人を選択肢の順に。
// 「未割り当て」は人ではないので数えない。
function dailyPeople() {
  const present = assigneesOnBoard();
  return [...$("#assignee-filter").options]
    .filter((o) => o.value && o.value !== UNASSIGNED && present.has(o.value))
    .map((o) => ({ value: o.value, name: o.textContent?.trim() || o.value }));
}
function paintDailyTimer() {
  const button = $("#daily-timer");
  button.setAttribute("aria-pressed", String(!!dailyTimer));
  button.dataset.tooltip = dailyTimer
    ? "デイリーの時間を止める（D）"
    : "デイリーの時間を計る（D）";
  // 全画面でも残る画面の右下に固定で出す（ボードの再描画・ページ送りに左右されない）。
  const display = $("#daily-timer-display");
  if (!dailyTimer || !dailyTimerModule) {
    display.hidden = true;
    return;
  }
  const now = Date.now();
  // 絞り込みが使えない間（読み込み中・接続し直し中）と、戻す前の「全員」は話す人の交代に数えない（#148）。
  const select = $("#assignee-filter"),
    settled = !select.disabled && dailySpeakerToRestore === null;
  const next = settled
    ? dailyTimerModule.withSpeaker(dailyTimer, select.value, now)
    : dailyTimer;
  if (next !== dailyTimer) {
    dailyTimer = next;
    saveDailyTimer();
  }
  const speaker = dailySpeakerName(dailyTimer.speaker),
    view = dailyTimerModule.timerView(dailyTimer, now, speaker);
  display.hidden = false;
  display.classList.toggle("over", view.over);
  display.querySelector(".daily-timer-total").textContent = view.total;
  const lap = display.querySelector(".daily-timer-lap");
  lap.hidden = !view.lap;
  display.querySelector(".daily-timer-speaker").textContent = view.lap
    ? speaker
    : "";
  display.querySelector(".daily-timer-lap-time").textContent = view.lap || "";
  const round = dailyTimerModule.roundView(dailyTimer, dailyPeople()),
    roundLine = display.querySelector(".daily-timer-round");
  roundLine.hidden = !round.text;
  roundLine.classList.toggle("complete", round.done === round.total);
  roundLine.textContent = round.text;
  // 毎秒の読み上げはしない（role=timer は既定で live でない）。開始・終了・超過は通知で知らせる。
  display.setAttribute(
    "aria-label",
    view.label + (round.text ? `。${round.text}` : ""),
  );
  if (view.over && !dailyTimerOverAnnounced) {
    dailyTimerOverAnnounced = true;
    announce("デイリー: 15 分たちました");
  }
}
function toggleDailyTimer() {
  if (!dailyTimerModule) return;
  if (dailyTimer) {
    const now = Date.now(),
      total = dailyTimerModule.clockText(now - dailyTimer.start),
      // 止めた時点で話している人の時間も足してから数える。
      round = dailyTimerModule.roundView(
        dailyTimerModule.withSpeaker(dailyTimer, "", now),
        dailyPeople(),
      );
    const record = dailyTimerModule.dailyRecord(dailyTimer, now, round);
    dailyTimer = null;
    dailySpeakerToRestore = null;
    clearInterval(dailyTimerTick);
    dailyTimerTick = null;
    saveDailyTimer();
    paintDailyTimer();
    const ended =
      `デイリー: ${total} で終了` +
      (round.total ? `（話した ${round.done}/${round.total} 人）` : "");
    announce(ended);
    // サンプル表示では残さない。1 分未満（押し間違い）も残さない。
    if (adapter && record) void recordDaily(record, ended);
    return;
  }
  const now = Date.now();
  dailyTimer = {
    start: now,
    speaker: $("#assignee-filter").value,
    speakerStart: now,
    spoken: {},
  };
  dailyTimerOverAnnounced = false;
  saveDailyTimer();
  startDailyTimerTick();
  paintDailyTimer();
  announce("デイリー: 時間を計り始めました（枠 15 分）");
}
// デイリーの時間を現在 Sprint の記録に残す（#156）。レビュー用まとめの反省に並ぶ。
// 結果が分からないときも自動で送り直さない（同じ日は長いほうが残るので、次に止めたときに残る）。
async function recordDaily(record, ended) {
  let saved = false;
  try {
    const response = await fetch("api/burndown/daily", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...record, requestId: crypto.randomUUID() }),
    });
    const data = await response.json().catch(() => ({}));
    saved = response.ok && data?.ok === true;
  } catch {
    saved = false;
  }
  // まとめが 5 分使い回す記録を捨て、次に開いたときに今の記録を読む。
  reviewEntered = { adapter: null, sprint: "", until: 0, value: null };
  announce(
    `${ended}。` +
      (saved
        ? "Sprint の記録に残しました"
        : "記録に残せませんでした（送り直しはしません）"),
  );
}
$("#daily-timer").onclick = toggleDailyTimer;
document.addEventListener("keydown", (e) => {
  if (
    e.key?.toLowerCase() !== "d" ||
    e.defaultPrevented ||
    e.repeat ||
    e.ctrlKey ||
    e.metaKey ||
    e.altKey ||
    e.shiftKey ||
    e.isComposing ||
    composing ||
    commentComposing ||
    dragged ||
    !dailyTimerModule
  )
    return;
  const writing = (node) =>
    node?.closest?.(
      'input,textarea,select,option,[role="combobox"],[role="textbox"],[role="slider"],[role="spinbutton"],[contenteditable],.cm-editor',
    );
  if (writing(e.target) || writing(document.activeElement)) return;
  const overlays = document.querySelectorAll(
    'dialog[open],[popover]:popover-open,[data-toolbar-popover]:not([hidden]),[role="dialog"],[role="menu"],[role="listbox"]',
  );
  if ([...overlays].some((el) => !el.hidden && el.getClientRects().length))
    return;
  e.preventDefault();
  toggleDailyTimer();
});
// 全画面で発表する PBI の 1 行を大きくし、↓↑ で送る（#101、#19 案 C）。表示だけで GitHub へは
// 書かず、読み取りも増やさない。全画面（閲覧モード）の間だけ使え、抜けると元の見え方に戻る。
function syncPresentToggle() {
  const button = $("#present");
  button.hidden = !viewOnly();
  button.setAttribute("aria-pressed", String(!!presentLane));
}
function presentAnnouncement() {
  const lanes = selectedLanes(),
    index = lanes.findIndex((l) => l.id === presentLane),
    lane = lanes[index];
  if (!lane) return "";
  const number = Number.isSafeInteger(lane.number) ? `#${lane.number} ` : "";
  return `発表: ${number}${lane.title}（${index + 1}/${lanes.length}）`;
}
// rerender=false は render() の中から呼ぶとき（描き直しは呼び出し元が続けて行う）。
function stopPresenting(rerender = true) {
  if (!presentLane) return;
  presentLane = null;
  const layout = displayLayout();
  if (presentAnchor) {
    layout.anchorId = presentAnchor.id;
    layout.anchorIndex = presentAnchor.index;
  }
  presentAnchor = null;
  if (rerender) render();
  else syncPresentToggle();
}
function startPresenting() {
  const lanes = selectedLanes();
  if (!viewOnly() || !adapter || !lanes.length) return false;
  const layout = displayLayout(),
    onBoard = [...document.querySelectorAll("#board [data-pbi-row]")].map(
      (row) => row.dataset.pbiRow,
    ),
    focusedRow = document.activeElement
      ?.closest?.(".board-row")
      ?.querySelector("[data-pbi-row]")?.dataset.pbiRow;
  // 話し始めの行: フォーカスのある PBI、無ければ映っているページの先頭。
  const first =
    [focusedRow, ...onBoard].find((id) => lanes.some((l) => l.id === id)) ||
    lanes[0].id;
  presentAnchor = { id: layout.anchorId, index: layout.anchorIndex };
  presentLane = first;
  render();
  announce(presentAnnouncement());
  return true;
}
function stepPresenting(direction) {
  const lanes = selectedLanes(),
    index = lanes.findIndex((l) => l.id === presentLane),
    next = index + direction;
  if (index < 0) return;
  // 最後の次・最初の前は回り込まずに止まる（話し終えたと分かるように）。
  if (next < 0 || next >= lanes.length) {
    announce(direction > 0 ? "発表: 最後の PBI です" : "発表: 最初の PBI です");
    return;
  }
  presentLane = lanes[next].id;
  const board = $("#board"),
    hadFocus = board.contains(document.activeElement);
  render();
  // 畳んだ行の中にあったフォーカスは消えるので、ボードへ戻してキー操作を続けられるようにする。
  if (hadFocus && !board.contains(document.activeElement))
    board.focus({ preventScroll: true });
  announce(presentAnnouncement());
}
$("#present").onclick = () => {
  if (presentLane) stopPresenting();
  else startPresenting();
};
function handlePresentShortcut(e) {
  const key = e.key?.toLowerCase();
  const toggle = key === "s",
    step = !!presentLane && (key === "arrowdown" || key === "arrowup");
  if (
    (!toggle && !step) ||
    e.defaultPrevented ||
    e.repeat ||
    e.ctrlKey ||
    e.metaKey ||
    e.altKey ||
    e.shiftKey ||
    e.isComposing ||
    composing ||
    commentComposing ||
    dragged ||
    !viewOnly()
  )
    return;
  const writing = (node) =>
    node?.closest?.(
      'input,textarea,select,option,[role="combobox"],[role="textbox"],[role="slider"],[role="spinbutton"],[contenteditable],.cm-editor',
    );
  if (writing(e.target) || writing(document.activeElement)) return;
  const overlays = document.querySelectorAll(
    'dialog[open],[popover]:popover-open,[data-toolbar-popover]:not([hidden]),[role="dialog"],[role="menu"],[role="listbox"]',
  );
  if ([...overlays].some((el) => !el.hidden && el.getClientRects().length))
    return;
  e.preventDefault();
  if (toggle) $("#present").click();
  else stepPresenting(key === "arrowdown" ? 1 : -1);
}
document.addEventListener("keydown", handlePresentShortcut);
document.addEventListener("fullscreenchange", () => {
  $("#fullscreen").setAttribute(
    "aria-pressed",
    String(!!document.fullscreenElement),
  );
  $("#fullscreen").title = document.fullscreenElement
    ? "全画面を終了（F）"
    : "全画面（F）";
  // 全画面を抜けたら発表もやめ、元の「6 行・4 枚/セル」の見え方とページへ戻す（#101）。
  if (!document.fullscreenElement) stopPresenting(false);
  render();
  // 詳細を開いたまま全画面を抜けた・入ったときも、閲覧モードの表示を合わせる（下書きは保つ）。
  if ($("#details").open) syncEditorControls();
});
// スプリントレビューのまとめ。ボードで表示中の PBI（バーンダウンと同じ集合）を読むだけ。
// 理由・前回のベロシティ・反省は GitHub へ保存しない。表示範囲 × Sprint ごとに、この端末の
// localStorage にも直近数件を残し、再読み込み後に戻す（公開範囲の失効で全部消す）。理由と反省は
// チームの共有（#224、下の reviewShare）が読めればそちらが正で、localStorage は空のときの下書きになる。
// 前回のベロシティはサーバーが終わった Sprint から読み（/api/velocity）、人が書き換えられる。
let reviewModule = null,
  reviewModel = null,
  reviewNotesKey = "",
  reviewSavedKey = "",
  reviewCopyTimer = null,
  velocityFlight = null,
  velocityEpoch = 0;
const reviewNotes = {
  previous: { value: "", auto: false, edited: false },
  reviewing: "",
  reasons: new Map(),
  reflection: { good: "", change: "" },
  // 前回の Sprint で書いた「次に変えること」（#115）。前回の Sprint は velocity から決まる。
  carried: null,
  velocity: { state: "unavailable", sprints: [] },
};
let velocityLoaded = { adapter: null, scope: "", until: 0 };
const REVIEW_NOTES_KEY = "ideaboost-review-notes";
// localStorage が使えない・壊れているときは、今までどおりタブの中だけで動く。
function readSavedReviewNotes() {
  try {
    return JSON.parse(localStorage.getItem(REVIEW_NOTES_KEY) || "null");
  } catch {
    return null;
  }
}
function saveReviewNotes() {
  const key = reviewSavedKey;
  if (!reviewModule || !reviewModel || !key) return;
  try {
    const next = reviewModule.storeNotes(
      readSavedReviewNotes(),
      key,
      reviewNotes,
      Date.now(),
    );
    if (next.entries.length)
      localStorage.setItem(REVIEW_NOTES_KEY, JSON.stringify(next));
    else localStorage.removeItem(REVIEW_NOTES_KEY);
  } catch {
    // 保存できなくても、タブの中の欄はそのまま使える。
  }
}
// 理由と反省をチームで共有する（#224）。観測履歴と同じ DO に Sprint（milestone 番号）ごとに置き、
// GitHub へは書かない。欄ごとに revision を付けて狭く送り、競合・結果不明・失敗は自動で送り直さず、
// 「読み直す」で利用者に判断させる。サーバーが空のときだけ、この端末の保存を下書きとして見せる（勝手に送らない）。
// 読めない（観測の読み取りが無効・サンプル表示）ときは、今までどおりこの端末にだけ残す。
const REVIEW_SHARE_DELAY = 3000;
let reviewShareEpoch = 0;
let reviewShare = newReviewShare(null);
function newReviewShare(milestone) {
  return {
    milestone,
    // off: 共有しない / loading / shared / unavailable: 読めない（この端末だけ）
    state: milestone ? "loading" : "off",
    revisions: new Map(),
    // まだ送っていない書きかけの欄。読み直しで上書きしない。
    dirty: new Set(),
    // 共有を読めない間に書き換えた欄。次に読めたとき、共有と違えば競合として扱う（黙って置き換えない）。
    offline: new Set(),
    // この端末の保存から出しただけで、まだ共有していない欄。
    drafts: new Set(),
    timers: new Map(),
    flights: new Set(),
    // conflict / unknown / failed（自動で送り直さず、読み直すまで止める）
    problem: "",
    // 長すぎて送らなかった欄（短くすれば次の入力で送る）。
    tooLong: new Set(),
    carried: null,
    epoch: ++reviewShareEpoch,
  };
}
function resetReviewShare(milestone) {
  for (const timer of reviewShare.timers.values()) clearTimeout(timer);
  reviewShare = newReviewShare(milestone);
}
function renderReviewShare() {
  const box = $("#sprint-review-shared"),
    text = $("#sprint-review-shared-text"),
    reload = $("#sprint-review-shared-reload");
  const share = reviewShare;
  let message = "",
    problem = false;
  if (share.problem === "conflict") {
    message =
      "ほかの人が先に書き換えた欄があり、保存していません。書いた内容は欄に残っています。読み直すと共有の内容に置き換わります（必要なら先にコピーしてください）。";
    problem = true;
  } else if (share.problem === "unknown") {
    message =
      "保存できたか分かりません（自動で送り直しません）。読み直すと共有の内容に置き換わります（必要なら先にコピーしてください）。";
    problem = true;
  } else if (share.problem === "failed") {
    message =
      "保存できませんでした（自動で送り直しません）。読み直すと共有の内容に置き換わります（必要なら先にコピーしてください）。";
    problem = true;
  } else if (share.tooLong.size) {
    message = `長すぎるため共有していない欄があります（理由は ${reviewModule?.SHARED_REASON_MAX} 字、反省は ${reviewModule?.SHARED_REFLECTION_MAX} 字まで。絵文字などは 1 字を多く数えます）。短くすると共有します。`;
    problem = true;
  } else if (share.state === "loading")
    message = "チームで共有している理由と反省を読み込み中…";
  else if (share.state === "unavailable")
    message =
      "チームの共有を読めないため、理由と反省はこの端末にだけ残ります。";
  else if (share.state === "shared")
    message = share.flights.size
      ? "保存中…"
      : share.drafts.size
        ? `この端末だけの下書きが ${share.drafts.size} 欄あります（まだ共有していません）。書き換えた欄からチームへ共有します。`
        : "理由と反省はチームで共有しています。";
  box.hidden = !message;
  box.dataset.state = problem ? "error" : "";
  text.textContent = message;
  // 共有を読めないときも、利用者が選んで読み直せる（自動では読み直さない）。
  reload.hidden = !share.problem && share.state !== "unavailable";
  reload.disabled = share.flights.size > 0;
}
async function loadReviewShare(share, replace = false) {
  if (share !== reviewShare || !share.milestone) return;
  const epoch = ++share.epoch;
  share.state = "loading";
  renderReviewShare();
  let response = null,
    data = null;
  try {
    response = await fetch(`api/review-notes?milestone=${share.milestone}`, {
      cache: "no-store",
    });
    data = await response.json().catch(() => null);
  } catch {
    response = null;
  }
  if (share !== reviewShare || epoch !== share.epoch) return;
  if (response?.status === 403 && data?.error === "scope_not_public") {
    stopPrivateScope("公開範囲を確認できません。表示を停止しました。");
    return;
  }
  const fields =
    response?.ok && data?.ok === true && data.milestone === share.milestone
      ? reviewModule.readSharedFields(data.fields)
      : null;
  if (!fields) {
    share.state = "unavailable";
    renderReviewShare();
    if ($("#sprint-review-dialog").open) renderReviewVelocity();
    return;
  }
  share.state = "shared";
  share.revisions = new Map([...fields].map(([k, v]) => [k, v.revision]));
  // 読み込み中・読めない間に書いた欄は、共有に違う本文があれば送らずに競合として残す
  // （開いた時点の本文を知らずに書いたので、ほかの人の本文を黙って上書きしない）。
  if (replace) share.offline.clear();
  for (const field of share.offline) share.dirty.add(field);
  share.offline.clear();
  for (const field of share.dirty) {
    const theirs = fields.get(field)?.text;
    if (theirs === undefined) continue;
    if (theirs === reviewModule.sharedText(reviewNotes, field))
      share.dirty.delete(field);
    else share.problem = "conflict";
  }
  const keep = replace ? new Set() : share.dirty;
  if (fields.size) {
    // サーバーに中身があれば、書きかけ以外の欄を共有の内容にそろえる（この端末の保存は下書きに使わない）。
    const names = new Set([
      ...reviewModule.sharedFields(reviewNotes),
      ...fields.keys(),
    ]);
    for (const field of names)
      if (!keep.has(field))
        reviewModule.applySharedText(
          reviewNotes,
          field,
          fields.get(field)?.text || "",
        );
    share.drafts.clear();
  } else
    share.drafts = new Set(
      reviewModule.sharedFields(reviewNotes).filter((f) => !keep.has(f)),
    );
  reviewModule.syncSharedInputs($("#sprint-review-body"), reviewNotes, keep);
  saveReviewNotes();
  renderReviewShare();
  if ($("#sprint-review-dialog").open) renderReviewVelocity();
  // 読み込み中に書いた欄は、revision が分かったここで送る。
  for (const field of share.dirty) scheduleReviewShare(field, 0);
}
function queueReviewShare(input, delay) {
  const share = reviewShare;
  if (!reviewModule || !share.milestone) return;
  const field = reviewModule.sharedField(input);
  if (!field) return;
  if (share.state === "unavailable") {
    share.offline.add(field);
    return;
  }
  share.dirty.add(field);
  share.drafts.delete(field);
  scheduleReviewShare(field, delay);
}
function scheduleReviewShare(field, delay) {
  const share = reviewShare;
  clearTimeout(share.timers.get(field));
  share.timers.set(
    field,
    setTimeout(() => {
      share.timers.delete(field);
      void sendReviewShare(share, field);
    }, delay),
  );
}
function flushReviewShare() {
  for (const field of reviewShare.timers.keys()) scheduleReviewShare(field, 0);
}
async function sendReviewShare(share, field) {
  if (
    share !== reviewShare ||
    share.state !== "shared" ||
    share.problem ||
    share.flights.has(field) ||
    !share.dirty.has(field)
  )
    return;
  const text = reviewModule.sharedText(reviewNotes, field);
  if (!reviewModule.sharedTextFits(field, text)) {
    share.tooLong.add(field);
    renderReviewShare();
    return;
  }
  share.tooLong.delete(field);
  share.dirty.delete(field);
  share.flights.add(field);
  renderReviewShare();
  let response = null,
    data = null;
  try {
    response = await fetch("api/review-notes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        milestone: share.milestone,
        field,
        text,
        expectedRevision: share.revisions.get(field) || "0",
        requestId: crypto.randomUUID(),
      }),
    });
    data = await response.json().catch(() => null);
  } catch {
    response = null;
  }
  share.flights.delete(field);
  if (share !== reviewShare) return;
  if (
    response?.ok &&
    data?.ok === true &&
    data.field === field &&
    typeof data.note?.revision === "string"
  ) {
    if (data.note.revision === "0") share.revisions.delete(field);
    else share.revisions.set(field, data.note.revision);
    // 送っている間に書き足した分は、新しい revision で次の変更として送る。
    if (share.dirty.has(field)) scheduleReviewShare(field, REVIEW_SHARE_DELAY);
  } else {
    share.dirty.add(field);
    if (response?.status === 403 && data?.error === "scope_not_public") {
      stopPrivateScope("公開範囲を確認できません。表示を停止しました。");
      return;
    }
    share.problem =
      response?.status === 409 && data?.error === "review_note_conflict"
        ? "conflict"
        : // 応答が無い・サーバーの失敗は、保存されたかどうか分からない。
          !response || response.status >= 500 || !data?.error
          ? "unknown"
          : "failed";
  }
  renderReviewShare();
}
// 前回決めた「次に変えること」（#115）。共有を読めるときは共有から（前回の Sprint を 1 回だけ読む）、
// 読めない・この端末だけのときは今までどおりこの端末の保存から。
function reviewCarried() {
  const share = reviewShare;
  if (!reviewModule) return null;
  if (share.state === "off" || share.state === "unavailable")
    return reviewModule.carriedChange(
      readSavedReviewNotes(),
      displayScope(),
      reviewNotes,
    );
  const previous = reviewModule.previousSprint(reviewNotes);
  if (!previous) return null;
  if (share.carried?.number === previous.number) {
    if (share.carried.local)
      return reviewModule.carriedChange(
        readSavedReviewNotes(),
        displayScope(),
        reviewNotes,
      );
    return share.carried.text
      ? { sprint: previous.title, text: share.carried.text, shared: true }
      : null;
  }
  if (share.carried?.pending !== previous.number)
    void loadReviewCarried(share, previous);
  return null;
}
async function loadReviewCarried(share, previous) {
  share.carried = { pending: previous.number };
  let response = null,
    data = null;
  try {
    response = await fetch(`api/review-notes?milestone=${previous.number}`, {
      cache: "no-store",
    });
    data = await response.json().catch(() => null);
  } catch {
    response = null;
  }
  if (share !== reviewShare || share.carried?.pending !== previous.number)
    return;
  if (response?.status === 403 && data?.error === "scope_not_public") {
    stopPrivateScope("公開範囲を確認できません。表示を停止しました。");
    return;
  }
  const fields =
    response?.ok && data?.ok === true && data.milestone === previous.number
      ? reviewModule.readSharedFields(data.fields)
      : null;
  share.carried = fields
    ? { number: previous.number, text: fields.get("change")?.text || "" }
    : // 共有を読めなければ、この端末の保存から（今までどおり）。
      { number: previous.number, local: true };
  if ($("#sprint-review-dialog").open) renderReviewVelocity();
}
// 前回の Sprint が velocity で分かってから読む。保存は読むだけで書き換えない。
function renderReviewVelocity() {
  reviewNotes.carried = reviewCarried();
  reviewModule.renderVelocity($("#sprint-review-body"), reviewNotes);
  // 平均に収まる線（#221）も同じベロシティから引く（届く前・読めないときは出さない）。
  reviewModule.renderCut($("#sprint-review-body"), reviewCut());
  // 次の Sprint の候補（#312）の平均の線も、同じベロシティが届いてから引く。
  renderReviewNext();
  // ベロシティの画像（#125）は、終わった Sprint の値が読めてから押せる（読み込み中・取得できないは押せない）。
  $("#sprint-review-copy-velocity").disabled =
    !reviewModel?.pbis.length || reviewNotes.velocity.state !== "ok";
  updateReviewSave();
}
function reviewCut(model = reviewModel) {
  return model ? reviewModule.reviewCut(model, reviewNotes) : null;
}
function velocityHistory() {
  return reviewNotes.velocity.state === "ok"
    ? reviewNotes.velocity.sprints
    : [];
}
// まとめを開くたびに読む（5 分は使い回す）。失敗は「取得できません」にして手入力を残す。
async function loadReviewVelocity() {
  const source = adapter,
    scope = displayScope();
  if (!source?.loadVelocity) {
    reviewNotes.velocity = { state: "unavailable", sprints: [] };
    return;
  }
  if (
    velocityLoaded.adapter === source &&
    velocityLoaded.scope === scope &&
    Date.now() < velocityLoaded.until
  )
    return;
  if (velocityFlight?.source === source && velocityFlight.scope === scope)
    return velocityFlight.promise;
  const epoch = ++velocityEpoch;
  reviewNotes.velocity = { state: "loading", sprints: [] };
  const promise = (async () => {
    let next;
    try {
      const data = await source.loadVelocity();
      next = Array.isArray(data?.sprints)
        ? { state: "ok", sprints: data.sprints }
        : { state: "unavailable", sprints: [] };
    } catch (error) {
      if (source === adapter && error.code === "scope_not_public") {
        stopPrivateScope(error.message);
        return;
      }
      next = { state: "unavailable", sprints: [] };
    }
    if (
      epoch !== velocityEpoch ||
      source !== adapter ||
      scope !== displayScope()
    )
      return;
    reviewNotes.velocity = next;
    velocityLoaded =
      next.state === "ok"
        ? { adapter: source, scope, until: Date.now() + 5 * 60000 }
        : { adapter: null, scope: "", until: 0 };
  })();
  velocityFlight = { source, scope, promise };
  try {
    await promise;
  } finally {
    if (velocityFlight?.promise === promise) velocityFlight = null;
  }
}
const reviewDateFormat = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  month: "numeric",
  day: "numeric",
});
// number は値、null は公開確認済みの未設定、undefined は読めていない（未取得・非公開）。
function reviewStoryPoints(lane) {
  if (
    pointsSnapshot !== state ||
    lane?.type !== "PBI" ||
    !Object.hasOwn(pointsValues, lane.number)
  )
    return undefined;
  const value = pointsValues[lane.number];
  return value === null || (typeof value === "number" && Number.isFinite(value))
    ? value
    : undefined;
}
function reviewSprint() {
  const current =
    currentSprintAdapter === adapter &&
    currentSprintKey === currentSprintContext() &&
    currentSprintResult?.status === "current"
      ? currentSprintResult.currentSprint
      : null;
  const filter = $("#milestone-filter");
  const chosen =
    !filter.hidden && filter.value
      ? filter.selectedOptions[0]?.textContent.trim() || ""
      : "";
  if (current && (!chosen || chosen === current.title)) {
    const end =
      current.endAt === null ? null : new Date(Date.parse(current.endAt) - 1);
    return {
      sprint: current.title,
      milestone: Number.isSafeInteger(current.number) ? current.number : null,
      period: `${reviewDateFormat.format(new Date(current.startAt))}–${end ? reviewDateFormat.format(end) : "終了未定"}`,
      // 途中で増えた作業（#82）の基準。開始が分かる現在 Sprint だけ渡す。
      since: current.startAt,
      // Sprint の目標（#122）。#119 と同じ milestone の説明の原文。空なら null（未記入）で渡す。
      sprintGoal: typeof current.goal === "string" ? current.goal : null,
    };
  }
  return {
    sprint: chosen,
    milestone:
      chosen && /^[1-9]\d{0,8}$/.test(filter.value)
        ? Number(filter.value)
        : null,
    period: "",
  };
}
// まとめに写す残りの見積時間。ボードの PBI 行（laneHours）と担当者候補（assigneeHours）と
// 同じ値を渡し、数え方を二重に持たない。見積が使えない間は渡さず、まとめに列も節も出さない。
// まとめの対象 PBI（2026-12-09、ADR 032）。Sprint が分かれば、ボードの手選びに関係なくその Sprint の PBI 全件。
// 古い手選び（前の Sprint の 6 件など）で計画 SP・残り・バーンダウンが狭まらないように。Sprint が分からない
// （サンプル表示・「既定のビュー範囲」で現在 Sprint も無い）・その Sprint の PBI が読めていないときは、従来どおり
// ボードで表示中の PBI。
function reviewLanes(sprint) {
  if (adapter && Number.isSafeInteger(sprint?.milestone)) {
    const lanes = state.lanes.filter(
      (l) => l.milestone?.number === sprint.milestone,
    );
    if (lanes.length) return { lanes, whole: true };
  }
  return { lanes: selectedLanes(), whole: false };
}
function reviewHours(lanes) {
  if (!adapter || snapshotPending || state.scope?.estimateHoursField !== true)
    return undefined;
  const values = assigneeHours(new Set(lanes.map((l) => l.id))),
    names = new Map();
  for (const t of state.tasks)
    for (const a of t.assignees || [])
      if (a?.login && values.has(a.login) && !names.has(a.login))
        names.set(a.login, a.name || a.login);
  return {
    lane: (lane) => laneHours(lane.id),
    people: [...values].map(([login, value]) => ({
      login,
      name: names.get(login) || login,
      value,
    })),
  };
}
// 次の Sprint の候補（#312）。共有手動順（ADR 023）の PBI と SP を読むだけで、Issue・Project は変えない。
// ボードが Sprint で絞っていなければ、表示中の読み取り（state.lanes は Project の順のまま）を使い、読み取りを増やさない。
// 絞っているときだけ、既定の読み取り（共有スナップショット）を 1 回読む。adapter.load は使わない
// （ボードの選択中の Sprint を書き換えるため）。読めないときは理由を返し、まとめの節と画像は飛ばす。
// value は { lanes, points, milestone } か { skip: 理由 }。まとめを開くたびに読み直す。
let reviewNext = { model: null, promise: null, value: null };
function reviewNextPoints(values) {
  return (lane) => {
    if (lane?.type !== "PBI" || !values || !Object.hasOwn(values, lane.number))
      return undefined;
    const value = values[lane.number];
    return value === null ||
      (typeof value === "number" && Number.isFinite(value))
      ? value
      : undefined;
  };
}
async function readReviewNext(milestone) {
  const source = adapter;
  if (!source || !String(state.scope?.selectedMilestone ?? "")) {
    // SP はピッカー（#109）と同じく、ボードの読み取りに同梱された view 全体の値と、ボードで書き換えた直後の値。
    const points = capturePickerPoints();
    return { lanes: state.lanes, points: (l) => points?.get(l.id), milestone };
  }
  let response, data;
  try {
    response = await fetch("api/board", {
      cache: "no-store",
      credentials: "same-origin",
      headers: { Accept: "application/json", "X-Board-Snapshot": "1" },
    });
    data = await response.json().catch(() => null);
  } catch {
    return { skip: "候補を読めませんでした" };
  }
  if (source !== adapter) return { skip: "公開範囲が変わりました" };
  // バーンダウンの読み取り（reviewBurndownImage）と同じく、認証切れ・公開範囲の失効はまとめごと止める。
  if (response.status === 401 || data?.error === "scope_not_public") {
    stopPrivateScope("公開範囲を確認できません。");
    return { skip: "公開範囲を確認できません" };
  }
  if (!response.ok || data?.ok === false || !Array.isArray(data?.lanes))
    return { skip: "候補を読めませんでした" };
  const values = data.storyPoints?.values;
  return {
    lanes: data.lanes,
    points: reviewNextPoints(
      values && typeof values === "object" && !Array.isArray(values)
        ? values
        : null,
    ),
    milestone,
  };
}
function loadReviewNext(model, milestone) {
  const entry = { model, promise: null, value: null };
  entry.promise = readReviewNext(milestone)
    .catch(() => ({ skip: "候補を読めませんでした" }))
    .then((value) => {
      entry.value = value;
      if (reviewNext === entry && $("#sprint-review-dialog").open)
        renderReviewNext();
      return value;
    });
  reviewNext = entry;
}
function reviewNextView(model = reviewModel) {
  const value = reviewNext.model === model ? reviewNext.value : null;
  if (!value) return { loading: true };
  if (value.skip) return value;
  return reviewModule.nextCandidates(model, value, reviewNotes);
}
function renderReviewNext() {
  if (!reviewModel) return;
  const view = reviewNextView();
  reviewModule.renderNext($("#sprint-review-body"), view);
  $("#sprint-review-copy-next").disabled = !("items" in view);
}
// 保存・スライド（#169・#223）は候補が届くのを待ってから描く。
async function reviewNextImage(model) {
  if (reviewNext.model !== model) return { skip: "まとめが変わりました" };
  const value = await reviewNext.promise;
  if (value.skip) return value;
  return reviewModule.nextImageSvg(
    model,
    reviewModule.nextCandidates(model, value, reviewNotes),
  );
}
// 途中で Sprint に入ったタスク（#85）。バーンダウンと同じ読み取り（観測の記録と公開確認）を使い、
// 新しい GitHub 読み取り経路は作らない。まとめの現在 Sprint と同じ Sprint の記録だけ使い、
// 読めない・合わないときは null（まとめは起票日時だけの数え方に戻る）。成功は 5 分だけ使い回す。
let reviewEntered = { adapter: null, sprint: "", until: 0, value: null };
async function loadReviewEntered(sprint) {
  const source = adapter;
  if (!source || !sprint.since || !sprint.sprint) return null;
  if (
    reviewEntered.adapter === source &&
    reviewEntered.sprint === sprint.sprint &&
    Date.now() < reviewEntered.until
  )
    return reviewEntered.value;
  let value = null;
  try {
    const response = await fetch("api/burndown", { cache: "no-store" });
    const data = await response.json().catch(() => ({}));
    const entered = data?.entered,
      title = Array.isArray(data?.milestones)
        ? data.milestones.find((m) => m?.number === data.milestone)?.title
        : null;
    const titles = new Map(
      (Array.isArray(data?.milestones) ? data.milestones : []).map((m) => [
        m?.number,
        m?.title,
      ]),
    );
    // 途中で抜けた作業（#91）。形が合わなければ出さないだけで、途中で増えた作業は使う。
    const left =
      data?.left &&
      Array.isArray(data.left.items) &&
      typeof data.left.planDay === "string" &&
      typeof data.left.baselineDay === "string"
        ? {
            planDay: data.left.planDay,
            baselineDay: data.left.baselineDay,
            items: data.left.items.map((i) => ({
              kind: i?.kind,
              number: i?.number ?? null,
              transient: i?.transient === true,
              to:
                i?.kind === "moved" &&
                typeof titles.get(i.milestone) === "string"
                  ? titles.get(i.milestone)
                  : "",
            })),
          }
        : null;
    // Sprint 中の停滞（#151）。形が合わなければ出さないだけ。
    const stalls =
      data?.stalls &&
      Array.isArray(data.stalls.items) &&
      typeof data.stalls.planDay === "string"
        ? { planDay: data.stalls.planDay, items: data.stalls.items }
        : null;
    // デイリーの時間（#156）。形が合わなければ出さないだけ。途中で増えた作業の記録が無くても使う。
    const dailies =
      data?.dailyLog &&
      Array.isArray(data.dailyLog.items) &&
      Number.isSafeInteger(data.dailyLog.limitMs)
        ? { limitMs: data.dailyLog.limitMs, items: data.dailyLog.items }
        : null;
    if (response.ok && data?.ok === true && title === sprint.sprint && dailies)
      value = { dailies };
    if (
      response.ok &&
      data?.ok === true &&
      title === sprint.sprint &&
      entered &&
      Array.isArray(entered.ids) &&
      entered.ids.every((id) => typeof id === "string") &&
      typeof entered.planDay === "string" &&
      typeof entered.baselineDay === "string"
    )
      value = {
        ids: entered.ids,
        planDay: entered.planDay,
        baselineDay: entered.baselineDay,
        // 途中で入れた PBI の候補（#176）。形が合わなければ null にし、PBI は起票日時だけで数える。
        baselineAt:
          typeof entered.baselineAt === "string" ? entered.baselineAt : null,
        pbis:
          Array.isArray(entered.pbis) &&
          entered.pbis.every(
            (p) =>
              typeof p?.id === "string" &&
              Array.isArray(p.tasks) &&
              p.tasks.every((id) => typeof id === "string"),
          )
            ? entered.pbis
            : null,
        left,
        stalls,
        dailies,
      };
  } catch {
    value = null;
  }
  if (source !== adapter) return null;
  if (value)
    reviewEntered = {
      adapter: source,
      sprint: sprint.sprint,
      until: Date.now() + 5 * 60000,
      value,
    };
  return value;
}
// レビュー用まとめの PR（#326）。PBI と子タスクを閉じる PR を、詳細の関連 PR と同じ読み取り
// （/api/issues/N/pull-requests。Issue ごとに公開範囲と Project の範囲を確かめ、固定 repo の公開 PR だけ返す）で読む。
// 同時に読むのは 3 件までにし、PBI ごとに届いた順で表へ描く。成功は 5 分だけ使い回す（開き直しで読み直さない）。
// 公開モード（public-temporary）は匿名全体で読み取りの上限を分け合うので、Issue ごとの読み取りを重ねず読まない。
const REVIEW_PR_PARALLEL = 3,
  REVIEW_PR_PAGES = 5,
  REVIEW_PR_TTL = 5 * 60000;
let reviewPrCache = { adapter: null, items: new Map() };
async function reviewIssuePrs(source, number) {
  if (reviewPrCache.adapter !== source)
    reviewPrCache = { adapter: source, items: new Map() };
  const hit = reviewPrCache.items.get(number);
  if (hit && Date.now() < hit.until) return hit.prs;
  const prs = [];
  let after = null;
  for (let page = 0; page < REVIEW_PR_PAGES; page++) {
    const data = await source.loadPullRequests(number, after);
    if (!Array.isArray(data?.prs)) throw Error("invalid_pr_response");
    prs.push(...data.prs);
    after = data.nextCursor || null;
    if (!after) {
      reviewPrCache.items.set(number, {
        until: Date.now() + REVIEW_PR_TTL,
        prs,
      });
      return prs;
    }
  }
  // 読み切れない量は一部だけで断定せず、読めなかった扱いにする。
  throw Error("too_many_prs");
}
async function loadReviewPrs(model) {
  const source = adapter,
    root = $("#sprint-review-body");
  const live = () =>
    source === adapter &&
    model === reviewModel &&
    $("#sprint-review-dialog").open;
  if (!source?.loadPullRequests)
    model.prsSkip = "サンプル表示では PR を読みません。";
  else if (document.documentElement.dataset.accessMode === "public-temporary")
    model.prsSkip =
      "公開モードでは PR を読みません（匿名の全員で読み取りの上限を分け合うため）。";
  if (model.prsSkip) {
    reviewModule.renderPrs(root, model);
    return;
  }
  const queue = model.pbis.slice();
  const worker = async () => {
    for (let p = queue.shift(); p; p = queue.shift()) {
      try {
        const lists = [];
        for (const number of p.prIssues) {
          if (!live()) return;
          lists.push(await reviewIssuePrs(source, number));
        }
        p.prs = reviewModule.prSummary(lists);
      } catch (error) {
        if (source !== adapter) return;
        // 公開範囲の失効は要求したまとめではなく接続のもの（詳細の関連 PR と同じ）。
        if (error.code === "scope_not_public") {
          stopPrivateScope(error.message);
          return;
        }
        p.prs = { error: true };
      }
      if (!live()) return;
      reviewModule.renderPrs(root, model);
    }
  };
  await Promise.all(Array.from({ length: REVIEW_PR_PARALLEL }, worker));
}
async function openSprintReview() {
  if (document.querySelector("dialog[open]") || dragged) return;
  const button = $("#sprint-review");
  try {
    reviewModule ||= await import("./sprint-review.js");
  } catch {
    announce("まとめを読み込めませんでした。再読み込みしてください。");
    return;
  }
  if (document.querySelector("dialog[open]") || dragged) return;
  const sprint = reviewSprint();
  const notesKey = JSON.stringify([displayScope(), sprint.sprint]);
  if (reviewNotesKey !== notesKey) {
    reviewNotesKey = notesKey;
    reviewSavedKey = reviewModule.savedNotesKey(displayScope(), sprint.sprint);
    Object.assign(
      reviewNotes,
      reviewModule.restoreNotes(readSavedReviewNotes(), reviewSavedKey),
    );
    resetReviewShare(adapter && sprint.sprint ? sprint.milestone : null);
  }
  const fetched = state.fetchedAt || lastReceivedAt;
  const target = reviewLanes(sprint);
  const reviewInput = {
    lanes: target.lanes,
    tasks: state.tasks,
    points: reviewStoryPoints,
    goal,
    goalSections,
    ...sprint,
    at: fetched || "",
    hours: reviewHours(target.lanes),
  };
  reviewModel = reviewModule.reviewModel(reviewInput);
  const lanes = reviewModel.pbis.length;
  $("#sprint-review-scope").textContent = [
    [reviewModel.sprint, reviewModel.period].filter(Boolean).join(" "),
    target.whole
      ? `${reviewModel.sprint} の PBI ${lanes}件`
      : `ボードで表示中の PBI ${lanes}件`,
    fetched ? `${sprintDateFormat.format(new Date(fetched))} 時点` : "",
    adapter ? "" : "サンプル表示",
  ]
    .filter(Boolean)
    .join("・");
  $("#sprint-review-status").textContent = "";
  reviewNotes.reviewing = reviewModel.sprint;
  reviewModule.renderReview($("#sprint-review-body"), reviewModel, reviewNotes);
  loadReviewNext(reviewModel, sprint.milestone);
  renderReviewShare();
  // チームの共有（#224）は開くたびに読み直す（書きかけ・保存中・問題があるときは読み直さない）。
  if (
    reviewShare.milestone &&
    !reviewShare.dirty.size &&
    !reviewShare.flights.size &&
    !reviewShare.problem
  )
    void loadReviewShare(reviewShare);
  const velocity = loadReviewVelocity(),
    entered = reviewModel.added ? loadReviewEntered(sprint) : null;
  renderReviewVelocity();
  $("#sprint-review-copy").disabled = !lanes;
  $("#sprint-review-copy-board").disabled = !lanes;
  $("#sprint-review-copy-pbis").disabled = !lanes;
  $("#sprint-review-copy-goals").disabled = !lanes;
  $("#sprint-review-copy-remaining").disabled = !lanes;
  $("#sprint-review-copy-reflection").disabled = !lanes;
  $("#sprint-review-dialog").showModal();
  button.setAttribute("aria-expanded", "true");
  // PR（#326）は開いた後に読む（閉じたまとめのために読み続けない）。
  void loadReviewPrs(reviewModel);
  void loadRetro(sprint.milestone);
  sprintCarry.message = "";
  sprintCarry.error = false;
  renderSprintCarry();
  const model = reviewModel;
  const [, recorded] = await Promise.all([velocity, entered]);
  if (model !== reviewModel || !$("#sprint-review-dialog").open) return;
  renderReviewVelocity();
  // 記録が届いたら、コピーの元（reviewModel）と画面の 1 行を同じ数え方に揃える。
  // 同じ model を書き換え、途中のコピーの完了表示を取り消さない。
  if (recorded) {
    const next = reviewModule.reviewModel({
      ...reviewInput,
      entered: recorded.ids ? recorded : undefined,
      left: recorded.left ?? undefined,
      stalls: recorded.stalls ?? undefined,
      dailies: recorded.dailies ?? undefined,
    });
    model.added = next.added;
    model.left = next.left;
    model.stalls = next.stalls;
    model.dailies = next.dailies;
    reviewModule.renderAdded($("#sprint-review-body"), model);
  }
}
// 跡から 3 行（2026-12-07、PDCA の A を人の入力なしで回す）。まとめ（reviewModel）の完了・残り・滞留・途中で
// 抜けたタスクの数と題だけを送り、AI が「効いたこと・効かなかったこと・次に試すこと」を 3 行で返す。
// 押したときだけ作り、Sprint ごとに保存して同じ日は作り直さない（サーバーも保存済みを返す）。名前・login・
// チームが書いた理由と反省は送らない。人は各行に「試す / 見送る」を付けるだけ。ログイン必須の時だけ出す。
const RETRO_LABELS = ["効いたこと", "効かなかったこと", "次に試すこと"];
let retroState = { milestone: null, source: null, ready: false };
function validRetro(r) {
  return (
    r &&
    typeof r.day === "string" &&
    Array.isArray(r.lines) &&
    r.lines.length === 3 &&
    r.lines.every((l) => typeof l === "string") &&
    Array.isArray(r.verdicts)
  );
}
function retroFacts(m) {
  const planned = m.pbis.filter((p) => !p.canceled);
  const left = { moved: 0, cancelled: 0, out: 0 };
  for (const i of m.left?.items ?? [])
    if (Object.hasOwn(left, i.kind)) left[i.kind]++;
  return {
    sprint: m.sprint || "",
    goal: (m.sprintGoal || "").split("\n")[0].slice(0, 200),
    pbis: planned.slice(0, 10).map((p) => ({
      title: p.title.slice(0, 120),
      done: !!p.done,
      taskDone: p.taskDone,
      taskTotal: p.taskTotal,
    })),
    completedSp: m.spKnown && m.plannedSp ? m.completedSp : null,
    plannedSp: m.spKnown && m.plannedSp ? m.plannedSp : null,
    remaining: planned
      .flatMap((p) => p.remaining)
      .slice(0, 15)
      .map((t) => ({ title: t.title.slice(0, 120), status: t.status || "" })),
    stalls: (m.stalls?.items ?? []).slice(0, 10).map((i) => ({
      title: i.title.slice(0, 120),
      status: i.status,
      days: i.days,
    })),
    left,
    added: m.added?.tasks ?? 0,
  };
}
async function loadRetro(milestone) {
  const source = adapter;
  retroState = { milestone, source, ready: false };
  renderRetro();
  if (!source?.loadRetro || !Number.isSafeInteger(milestone) || milestone < 1)
    return;
  let data = null;
  try {
    data = await source.loadRetro(milestone);
  } catch {
    data = null;
  }
  if (retroState.source !== source || retroState.milestone !== milestone)
    return;
  if (data?.ok === true)
    Object.assign(retroState, {
      ready: true,
      retro: validRetro(data.retro) ? data.retro : null,
      today: typeof data.today === "string" ? data.today : "",
      ai: data.ai === true,
      busy: false,
      message: "",
    });
  renderRetro();
}
function renderRetro() {
  const section = $("#sprint-retro"),
    r = retroState;
  section.hidden =
    !r.ready || r.source !== adapter || (!r.retro && !r.ai) || !reviewModel;
  if (section.hidden) return;
  const day = r.retro?.day ?? "";
  $("#sprint-retro-lines").innerHTML = r.retro
    ? r.retro.lines
        .map((line, i) => {
          const v = r.retro.verdicts[i] ?? null;
          return `<li class="sprint-retro-line" data-verdict="${v ?? ""}"><span class="sprint-retro-label">${RETRO_LABELS[i]}</span><span class="sprint-retro-text">${esc(line)}</span><span class="sprint-retro-verdict"><button type="button" data-retro-verdict="${i}:adopt" aria-pressed="${v === "adopt"}"${r.busy ? " disabled" : ""}>試す</button><button type="button" data-retro-verdict="${i}:reject" aria-pressed="${v === "reject"}"${r.busy ? " disabled" : ""}>見送る</button></span></li>`;
        })
        .join("")
    : "";
  const make = $("#sprint-retro-make");
  make.hidden = !r.ai || day === r.today;
  make.disabled = r.busy || !reviewModel?.pbis.length;
  make.textContent = r.retro ? "今日の跡でまとめ直す" : "3 行にまとめる";
  $("#sprint-retro-status").textContent =
    r.message ||
    (r.retro
      ? `${day.slice(5).replace("-", "/")} の跡から作成${day === r.today ? "（今日はもう作り直しません）" : ""}`
      : "");
}
async function makeRetro() {
  const r = retroState,
    source = adapter;
  if (!source?.makeRetro || r.busy || r.source !== source || !reviewModel)
    return;
  r.busy = true;
  r.message = "AI でまとめています…";
  renderRetro();
  try {
    const data = await source.makeRetro(r.milestone, retroFacts(reviewModel));
    if (retroState !== r) return;
    if (validRetro(data?.retro)) {
      r.retro = data.retro;
      r.today = data.today || r.today;
    }
    r.message = "";
  } catch (e) {
    // 結果が分からないときも自動では送り直さない。
    if (retroState === r) r.message = e.message;
  } finally {
    if (retroState === r) {
      r.busy = false;
      renderRetro();
    }
  }
}
async function setRetroVerdict(button) {
  const r = retroState,
    source = adapter;
  if (!source?.setRetroVerdict || r.busy || !r.retro) return;
  const [index, verdict] = button.dataset.retroVerdict.split(":");
  const i = Number(index),
    next = r.retro.verdicts[i] === verdict ? null : verdict;
  r.busy = true;
  r.message = "";
  renderRetro();
  try {
    const data = await source.setRetroVerdict(
      r.milestone,
      r.retro.day,
      i,
      next,
    );
    if (retroState === r && validRetro(data?.retro)) r.retro = data.retro;
  } catch (e) {
    if (retroState === r) r.message = e.message;
  } finally {
    if (retroState === r) {
      r.busy = false;
      renderRetro();
      $(`#sprint-retro [data-retro-verdict="${index}:${verdict}"]`)?.focus();
    }
  }
}
$("#sprint-retro-make").addEventListener("click", () => void makeRetro());
$("#sprint-retro-lines").addEventListener("click", (e) => {
  const button = e.target.closest("[data-retro-verdict]");
  if (button) void setRetroVerdict(button);
});
// 公開範囲の失効時は、まとめの表示も書きかけの理由・反省も残さない。
function clearSprintReview() {
  reviewModel = null;
  retroState = { milestone: null, source: null, ready: false };
  $("#sprint-retro").hidden = true;
  reviewEntered = { adapter: null, sprint: "", until: 0, value: null };
  reviewPrCache = { adapter: null, items: new Map() };
  reviewNext = { model: null, promise: null, value: null };
  reviewNotesKey = "";
  reviewSavedKey = "";
  resetReviewShare(null);
  try {
    localStorage.removeItem(REVIEW_NOTES_KEY);
  } catch {
    // 保存が使えない環境では、消すものも無い。
  }
  reviewNotes.previous.value = "";
  reviewNotes.previous.auto = false;
  reviewNotes.previous.edited = false;
  reviewNotes.reasons.clear();
  reviewNotes.reflection = { good: "", change: "" };
  reviewNotes.carried = null;
  sprintCarry.unchecked.clear();
  sprintCarry.target = "";
  sprintCarry.message = "";
  $("#sprint-carry").hidden = true;
  velocityEpoch++;
  velocityFlight = null;
  velocityLoaded = { adapter: null, scope: "", until: 0 };
  reviewNotes.velocity = { state: "unavailable", sprints: [] };
  $("#sprint-review-body").replaceChildren();
  $("#sprint-review-scope").textContent = "";
  $("#sprint-review-dialog").close();
}
$("#sprint-review").onclick = () => void openSprintReview();
// 欄の input は renderReview が notes を書き換えた後にここへ届く。
$("#sprint-review-body").addEventListener("input", saveReviewNotes);
$("#sprint-review-body").addEventListener("input", (e) =>
  queueReviewShare(e.target, REVIEW_SHARE_DELAY),
);
// 欄を離れたら待たずに送る。
$("#sprint-review-body").addEventListener("change", (e) =>
  queueReviewShare(e.target, 0),
);
$("#sprint-review-shared-reload").onclick = () => {
  if (!reviewShare.milestone || reviewShare.flights.size) return;
  // 共有を読めなかっただけなら、この端末で書いた欄は置き換えず、違えば競合として残す。
  const replace = !!reviewShare.problem;
  for (const timer of reviewShare.timers.values()) clearTimeout(timer);
  reviewShare.timers.clear();
  if (replace) reviewShare.dirty.clear();
  reviewShare.problem = "";
  reviewShare.tooLong.clear();
  void loadReviewShare(reviewShare, replace);
};
$("#sprint-review-dialog").addEventListener("close", () => {
  flushReviewShare();
  closeReviewSlides({ restoreFocus: false });
  clearTimeout(reviewCopyTimer);
  $("#sprint-review").setAttribute("aria-expanded", "false");
});
$("#sprint-review-copy").onclick = async () => {
  if (!reviewModule || !reviewModel) return;
  const model = reviewModel;
  const notes = {
    previous: reviewNotes.previous.value,
    reasons: reviewNotes.reasons,
    reflection: reviewNotes.reflection,
    carried: reviewNotes.carried,
    history: velocityHistory(),
    cut: reviewCut(model),
  };
  const markdown = reviewModule.reviewMarkdown(model, notes);
  const status = $("#sprint-review-status");
  let copied = false;
  try {
    // スライドへ貼ると表になる HTML と、Issue コメントや AI へ渡す Markdown を同時に載せる。
    await navigator.clipboard.write([
      new ClipboardItem({
        "text/html": new Blob([reviewModule.reviewHtml(model, notes)], {
          type: "text/html",
        }),
        "text/plain": new Blob([markdown], { type: "text/plain" }),
      }),
    ]);
    copied = true;
  } catch {
    try {
      await navigator.clipboard.writeText(markdown);
      copied = true;
    } catch {
      copied = false;
    }
  }
  if (model !== reviewModel || !$("#sprint-review-dialog").open) return;
  status.dataset.state = copied ? "done" : "error";
  status.textContent = copied
    ? "コピーしました。スライドには表で、テキスト欄には Markdown で貼れます。"
    : "コピーできませんでした。ブラウザのクリップボード許可を確かめてください。";
  clearTimeout(reviewCopyTimer);
  reviewCopyTimer = setTimeout(() => {
    status.textContent = "";
    delete status.dataset.state;
  }, 4000);
};
// ボード（#118）・ベロシティの推移（#125）・PBI 一覧（#137）・デモゴール（#154）・残ったタスク（#155）・反省（#160）を 1 枚の画像でコピーする。
// ClipboardItem へ Promise を渡し、クリック直後に write を呼ぶ（Safari のユーザー操作の条件）。
function copyReviewImage(model, image, done) {
  const status = $("#sprint-review-status");
  let written;
  try {
    written = navigator.clipboard.write([
      new ClipboardItem({
        "image/png": import("./burndown.js").then((m) =>
          m.svgToPng(image.markup, 2, image.width, image.height),
        ),
      }),
    ]);
  } catch (error) {
    written = Promise.reject(error);
  }
  void written
    .then(
      () => true,
      () => false,
    )
    .then((copied) => {
      if (model !== reviewModel || !$("#sprint-review-dialog").open) return;
      status.dataset.state = copied ? "done" : "error";
      status.textContent = copied
        ? done
        : "画像をコピーできませんでした。ブラウザのクリップボード許可を確かめてください。";
      clearTimeout(reviewCopyTimer);
      reviewCopyTimer = setTimeout(() => {
        status.textContent = "";
        delete status.dataset.state;
      }, 4000);
    });
}
// ボードはまとめと同じ PBI の集合を、絞り込み前の全作業から描く。
$("#sprint-review-copy-board").onclick = () => {
  if (!reviewModule || !reviewModel) return;
  copyReviewImage(
    reviewModel,
    reviewModule.boardImageSvg(reviewModel, state.tasks, {
      columns,
      column: statusColumn,
    }),
    "ボードを画像でコピーしました。スライドに貼り付けられます。",
  );
};
// ベロシティは既に読んだ終わった Sprint の値と、まとめの「今回のベロシティ」だけで描く（通信しない）。
$("#sprint-review-copy-velocity").onclick = () => {
  if (!reviewModule || !reviewModel || reviewNotes.velocity.state !== "ok")
    return;
  copyReviewImage(
    reviewModel,
    reviewModule.velocityImageSvg(reviewModel, reviewNotes),
    "ベロシティの推移を画像でコピーしました。スライドに貼り付けられます。",
  );
};
// PBI 一覧と SP（#137）は、まとめの Markdown の PBI 一覧と同じ model から描く（通信しない）。
$("#sprint-review-copy-pbis").onclick = () => {
  if (!reviewModule || !reviewModel) return;
  copyReviewImage(
    reviewModel,
    reviewModule.pbiTableImageSvg(reviewModel, reviewCut()),
    "PBI 一覧を画像でコピーしました。スライドに貼り付けられます。",
  );
};
// デモゴールと受け入れ基準（#154）も、まとめの Markdown と同じ model の体験から描く（通信しない）。
$("#sprint-review-copy-goals").onclick = () => {
  if (!reviewModule || !reviewModel) return;
  copyReviewImage(
    reviewModel,
    reviewModule.goalImageSvg(reviewModel),
    "デモゴールを画像でコピーしました。スライドに貼り付けられます。",
  );
};
// 残ったタスクと理由（#155）は、まとめの Markdown と同じ model と、画面で記入した理由から描く（通信しない）。
$("#sprint-review-copy-remaining").onclick = () => {
  if (!reviewModule || !reviewModel) return;
  copyReviewImage(
    reviewModel,
    reviewModule.remainingImageSvg(reviewModel, reviewNotes.reasons),
    "残ったタスクを画像でコピーしました。スライドに貼り付けられます。",
  );
};
// 次の Sprint の候補（#312）は、まとめを開いたときに読んだ候補と、読み終えたベロシティから描く（通信しない）。
$("#sprint-review-copy-next").onclick = () => {
  if (!reviewModule || !reviewModel) return;
  const view = reviewNextView();
  if (!("items" in view)) return;
  copyReviewImage(
    reviewModel,
    reviewModule.nextImageSvg(reviewModel, view),
    "次の Sprint の候補を画像でコピーしました。スライドに貼り付けられます。",
  );
};
// 反省（#160）は、画面で書いた良かったこと / 次に変えることと、まとめに並べた記録・前回の Try から描く（通信しない）。
$("#sprint-review-copy-reflection").onclick = () => {
  if (!reviewModule || !reviewModel) return;
  copyReviewImage(
    reviewModel,
    reviewModule.reflectionImageSvg(reviewModel, {
      reflection: reviewNotes.reflection,
      carried: reviewNotes.carried,
    }),
    "反省を画像でコピーしました。スライドに貼り付けられます。",
  );
};
// スプリントレビュー用まとめの画像 9 枚（表紙 #235 を含む）をスライドの順に PNG で保存する（#169）。
// 各画像は「画像でコピー」と同じ描画（sprint-review.js と burndown.js）から作り、見た目を二重に持たない。
// 作れない画像は飛ばして状態表示で知らせる。zip などのライブラリは足さず、1 枚ずつのダウンロードにする。
let reviewSaving = false;
// スライドで映す（#223）の状態。保存と同じ時に押せる・押せないを更新する。
let reviewSlides = null,
  reviewSlidesBusy = false;
function updateReviewSave() {
  updateReviewSlidesButton();
  $("#sprint-review-save-images").disabled =
    reviewSaving ||
    !reviewModel?.pbis.length ||
    reviewNotes.velocity.state === "loading";
}
// バーンダウンはまとめの外の図なので、保存の時だけ今の Sprint の記録を 1 回読む（GitHub へは書かない）。
// まとめと同じ Sprint の記録だけ使い、別の Sprint・読めない記録は飛ばす。
async function reviewBurndownImage(model, burn) {
  const source = adapter;
  if (!source) return { skip: "サンプル表示には記録がありません" };
  if (!model.sprint) return { skip: "Sprint が決まっていません" };
  let response, data;
  try {
    response = await fetch("api/burndown", { cache: "no-store" });
    data = await response.json().catch(() => ({}));
  } catch {
    return { skip: "記録を読めませんでした" };
  }
  if (source !== adapter) return { skip: "公開範囲が変わりました" };
  if (response.status === 401 || data?.error === "scope_not_public") {
    stopPrivateScope("公開範囲を確認できません。");
    return { skip: "公開範囲を確認できません" };
  }
  const title = Array.isArray(data?.milestones)
    ? data.milestones.find((m) => m?.number === data.milestone)?.title
    : null;
  if (
    !response.ok ||
    data?.ok !== true ||
    !Array.isArray(data.observations) ||
    !data.current ||
    typeof data.scope !== "string" ||
    title !== model.sprint
  )
    return { skip: "この Sprint の記録がありません" };
  return burn.burndownImageSvg(data) || { skip: "図がありません" };
}
// まとめの画像 9 枚を、スライドの順（表紙 → ボード → バーンダウン → ベロシティ → PBI 一覧 → デモゴール →
// 残ったタスク → 次の Sprint の候補 #312 → 反省）に [名前, 作る関数] で返す。「画像をまとめて保存」（#169）と「スライドで映す」（#223）
// が同じ並びと同じ描画を使い、順番や飛ばす条件を二重に持たない。作る関数は SVG か { skip: 理由 } を返す。
function reviewSlideImages(model, burn) {
  return [
    ["表紙", () => reviewModule.coverImageSvg(model)],
    [
      "ボード",
      () =>
        reviewModule.boardImageSvg(model, state.tasks, {
          columns,
          column: statusColumn,
        }),
    ],
    ["バーンダウン", () => reviewBurndownImage(model, burn)],
    [
      "ベロシティ",
      () =>
        reviewNotes.velocity.state === "ok"
          ? reviewModule.velocityImageSvg(model, reviewNotes)
          : { skip: "終わった Sprint の値を読めません" },
    ],
    ["PBI 一覧", () => reviewModule.pbiTableImageSvg(model, reviewCut(model))],
    ["デモゴール", () => reviewModule.goalImageSvg(model)],
    [
      "残ったタスク",
      () => reviewModule.remainingImageSvg(model, reviewNotes.reasons),
    ],
    [reviewModule.NEXT_LABEL, () => reviewNextImage(model)],
    [
      "反省",
      () =>
        reviewModule.reflectionImageSvg(model, {
          reflection: reviewNotes.reflection,
          carried: reviewNotes.carried,
        }),
    ],
  ];
}
function reviewImageName(sprint, index, label) {
  const safe = (text) =>
    String(text)
      .replace(/[\\/:*?"<>|]/g, "_")
      .replace(/\s+/g, "_")
      .slice(0, 60);
  return `${safe(sprint) || "スプリントレビュー"}-${String(index).padStart(2, "0")}-${safe(label)}.png`;
}
async function saveReviewImages() {
  if (!reviewModule || !reviewModel || reviewSaving) return;
  const model = reviewModel,
    dialog = $("#sprint-review-dialog"),
    status = $("#sprint-review-status");
  const stale = () => model !== reviewModel || !dialog.open;
  reviewSaving = true;
  updateReviewSave();
  clearTimeout(reviewCopyTimer);
  delete status.dataset.state;
  status.textContent = "画像を作っています…";
  const saved = [],
    skipped = [];
  try {
    const burn = await import("./burndown.js");
    const images = reviewSlideImages(model, burn);
    for (const [i, [label, make]] of images.entries()) {
      let image;
      try {
        image = await make();
      } catch {
        image = { skip: "作れませんでした" };
      }
      if (stale()) return;
      if (!image?.markup) {
        skipped.push(`${label}（${image?.skip || "作れませんでした"}）`);
        continue;
      }
      try {
        const png = await burn.svgToPng(
          image.markup,
          2,
          image.width,
          image.height,
        );
        saved.push({ name: reviewImageName(model.sprint, i + 1, label), png });
      } catch {
        skipped.push(`${label}（画像にできませんでした）`);
      }
      if (stale()) return;
    }
    // Chromium は同じ瞬間に続けたダウンロードを間引くので、1 枚ずつ間を空けて保存する。
    // 保存し終えるまでボタンは押せないまま（二重の保存で同じ名前のファイルを増やさない）。
    for (const [i, { name, png }] of saved.entries()) {
      if (i) await new Promise((resolve) => setTimeout(resolve, 400));
      if (stale()) return;
      status.textContent = `画像を保存しています…（${i + 1}/${saved.length}）`;
      const url = URL.createObjectURL(png),
        link = document.createElement("a");
      link.href = url;
      link.download = name;
      link.hidden = true;
      document.body.append(link);
      link.click();
      link.remove();
      // ダウンロードが始まる前に URL を消さないよう、少し待ってから片付ける。
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    }
  } catch {
    // burndown.js を読めないときは 1 枚も作れない（下で失敗と出す）。
  } finally {
    reviewSaving = false;
    updateReviewSave();
  }
  if (stale()) return;
  status.dataset.state = saved.length ? "done" : "error";
  status.textContent = !saved.length
    ? "画像を保存できませんでした。" +
      (skipped.length ? `作れなかった画像: ${skipped.join("、")}` : "")
    : `${saved.length} 枚の画像をスライドの順に保存しました。` +
      (skipped.length ? `飛ばした画像: ${skipped.join("、")}` : "");
  clearTimeout(reviewCopyTimer);
  // 飛ばした画像があるときは読み終えるまで消さない。全部保存できたときだけ他のコピーと同じく消す。
  if (!skipped.length)
    reviewCopyTimer = setTimeout(() => {
      status.textContent = "";
      delete status.dataset.state;
    }, 4000);
}
$("#sprint-review-save-images").onclick = () => void saveReviewImages();
// まとめの画像 9 枚を、保存せずにそのまま全画面のスライドとして 1 枚ずつ映す（#223）。
// 画像は「画像をまとめて保存」と同じ並び・同じ描画の SVG を <img> で映す（拡大しても文字がつぶれず、
// PNG への変換を待たない）。作れない画像は飛ばして status に理由を残す。GitHub へは書かない。
function updateReviewSlidesButton() {
  $("#sprint-review-slides-open").disabled =
    reviewSlidesBusy ||
    !!reviewSlides ||
    !reviewModel?.pbis.length ||
    reviewNotes.velocity.state === "loading";
}
async function openReviewSlides() {
  if (!reviewModule || !reviewModel || reviewSlidesBusy || reviewSlides) return;
  const model = reviewModel,
    dialog = $("#sprint-review-dialog"),
    status = $("#sprint-review-status");
  const stale = () => model !== reviewModel || !dialog.open;
  reviewSlidesBusy = true;
  updateReviewSlidesButton();
  clearTimeout(reviewCopyTimer);
  delete status.dataset.state;
  status.textContent = "スライドを作っています…";
  const slides = [],
    skipped = [];
  const release = () => slides.forEach((s) => URL.revokeObjectURL(s.url));
  try {
    const burn = await import("./burndown.js");
    for (const [label, make] of reviewSlideImages(model, burn)) {
      let image;
      try {
        image = await make();
      } catch {
        image = { skip: "作れませんでした" };
      }
      if (stale()) return release();
      if (!image?.markup) {
        skipped.push(`${label}（${image?.skip || "作れませんでした"}）`);
        continue;
      }
      slides.push({
        label,
        url: URL.createObjectURL(
          new Blob([image.markup], { type: "image/svg+xml;charset=utf-8" }),
        ),
      });
    }
  } catch {
    // burndown.js を読めないときは 1 枚も作れない（下で失敗と出す）。
  } finally {
    reviewSlidesBusy = false;
    updateReviewSlidesButton();
  }
  if (stale()) return release();
  if (!slides.length) {
    status.dataset.state = "error";
    status.textContent =
      "スライドを作れませんでした。" +
      (skipped.length ? `作れなかった画像: ${skipped.join("、")}` : "");
    return;
  }
  // 飛ばした理由はスライドを閉じた後も読めるよう、自動では消さない。
  status.dataset.state = "done";
  status.textContent =
    `${slides.length} 枚をスライドで映しています。` +
    (skipped.length ? `飛ばした画像: ${skipped.join("、")}` : "");
  reviewSlides = { slides, index: 0 };
  updateReviewSlidesButton();
  const stage = $("#sprint-review-slides");
  // 映している間は、背後のまとめにフォーカスや読み上げが移らないようにする。
  for (const child of dialog.children) if (child !== stage) child.inert = true;
  stage.hidden = false;
  showReviewSlide(0);
  stage.focus({ preventScroll: true });
  const shown = reviewSlides;
  try {
    await stage.requestFullscreen?.();
    // 全画面になる前に閉じていたら、遅れて入った全画面を抜ける。
    if (reviewSlides !== shown && document.fullscreenElement === stage)
      await document.exitFullscreen();
  } catch {
    // 全画面を許されない環境でも、画面いっぱいの表示のまま同じキーで送れる。
  }
}
function showReviewSlide(index) {
  if (!reviewSlides) return;
  const { slides } = reviewSlides;
  reviewSlides.index = Math.max(0, Math.min(slides.length - 1, index));
  const slide = slides[reviewSlides.index];
  const image = $("#sprint-review-slide-image");
  image.src = slide.url;
  image.alt = slide.label;
  $("#sprint-review-slide-count").textContent =
    `${slide.label} ${reviewSlides.index + 1} / ${slides.length}`;
}
function closeReviewSlides({ restoreFocus = true } = {}) {
  if (!reviewSlides) return;
  const { slides } = reviewSlides;
  reviewSlides = null;
  const stage = $("#sprint-review-slides"),
    dialog = $("#sprint-review-dialog");
  if (document.fullscreenElement === stage)
    void document.exitFullscreen().catch(() => {});
  stage.hidden = true;
  $("#sprint-review-slide-image").removeAttribute("src");
  for (const child of dialog.children) child.inert = false;
  slides.forEach((s) => URL.revokeObjectURL(s.url));
  updateReviewSlidesButton();
  if (restoreFocus && dialog.open)
    $("#sprint-review-slides-open").focus({ preventScroll: true });
}
$("#sprint-review-slides-open").onclick = () => void openReviewSlides();
$("#sprint-review-slides-close").onclick = () => closeReviewSlides();
$("#sprint-review-slides").addEventListener("keydown", (e) => {
  if (!reviewSlides || e.isComposing || e.ctrlKey || e.metaKey || e.altKey)
    return;
  const { index, slides } = reviewSlides;
  const to = {
    ArrowRight: index + 1,
    PageDown: index + 1,
    " ": index + 1,
    ArrowLeft: index - 1,
    PageUp: index - 1,
    Home: 0,
    End: slides.length - 1,
  }[e.key];
  if (e.key === "Escape") closeReviewSlides();
  else if (to === undefined) return;
  // 最後の次・最初の前は回り込まずに止まる（ボードの発表と同じ）。
  else showReviewSlide(to);
  e.preventDefault();
  e.stopPropagation();
});
// 全画面だけを Esc やブラウザーの操作で抜けたときも、スライドを閉じてまとめへ戻る。
document.addEventListener("fullscreenchange", () => {
  if (!reviewSlides) return;
  if (document.fullscreenElement === $("#sprint-review-slides"))
    reviewSlides.fullscreen = true;
  else if (reviewSlides.fullscreen) closeReviewSlides();
});
// 全画面にできなかったときの Esc は、まとめを閉じずにスライドだけを閉じる。
$("#sprint-review-dialog").addEventListener("cancel", (e) => {
  if (!reviewSlides) return;
  e.preventDefault();
  closeReviewSlides();
});
// まとめの中で S（入力中・修飾キー付き・リピートは除く）でもスライドを始める。ボードの発表と同じキー。
$("#sprint-review-dialog").addEventListener("keydown", (e) => {
  if (
    e.key?.toLowerCase() !== "s" ||
    reviewSlides ||
    e.defaultPrevented ||
    e.repeat ||
    e.ctrlKey ||
    e.metaKey ||
    e.altKey ||
    e.shiftKey ||
    e.isComposing ||
    e.target.closest?.(
      'input,textarea,select,[role="textbox"],[role="combobox"],[contenteditable]',
    ) ||
    $("#sprint-review-slides-open").disabled
  )
    return;
  e.preventDefault();
  void openReviewSlides();
});
$("#about").onclick = () => {
  $("#about-mode").hidden = !!adapter;
  $("#about-mode").textContent = "サンプル表示です。GitHubには反映されません。";
  $("#about-dialog").showModal();
};
document
  .querySelectorAll(".close-dialog")
  .forEach((b) => (b.onclick = () => b.closest("dialog").close()));
window.Whiteboard = {
  statusColumn,
  canceledLane,
  avatarNode,
  /** 今の Sprint の何日目か（学校日）。分からなければ null。 */
  sprintElapsed: () => sprintElapsed(),
  /** 今の Sprint（/api/current-sprint の currentSprint）。分からなければ null。 */
  currentSprint() {
    const data =
      currentSprintAdapter === adapter &&
      currentSprintKey === currentSprintContext()
        ? currentSprintResult
        : null;
    return data?.status === "current" ? clone(data.currentSprint) : null;
  },
  /** 上のタブの絞り込み（ジャンル）が変わったときに板を描き直す。 */
  render: () => render(),
  /** 板と同じ「今見ている PBI」（共有の表示と絞り込みの後）。 */
  displayedLaneIds: () => selectedLanes().map((l) => l.id),
  goal,
  goalSections,
  getSnapshot: () => clone(state),
  /** PBI の番号・題・状態だけ（付箋の棚が描くたびにボード全体を複製しないため）。 */
  pbiLanes: () =>
    (state?.lanes || []).map((l) => ({
      id: l.id,
      number: l.number,
      title: l.title,
      type: l.type,
      state: l.state,
    })),
  /**
   * 親 PBI の受け入れ条件のチェック項目（#206）。Task を作る画面で ✓ / □ を並べるため、ボードの
   * 済み数（#191）と同じ節・同じ数え方で本文の順に返す。本文を読めていない・見送り/取消の PBI・
   * ボードに無い番号は null（0 件と断定しない）。取得済みの本文だけを読む。
   * @returns {{done: boolean, text: string}[] | null}
   */
  goalCheckList(number) {
    const lane = (state?.lanes || []).find(
      (l) => l.type === "PBI" && l.number === number,
    );
    if (!lane || typeof lane.body !== "string" || canceledLane(lane))
      return null;
    const items = [];
    for (const s of goalSections(lane.body))
      for (const line of s.text.split("\n")) {
        if (!GOAL_CHECK_LINE.test(line)) continue;
        const m = line.match(GOAL_CHECK_TEXT);
        if (m)
          items.push({
            done: !!m[2].trim(),
            text: line.slice(m[0].length).trim(),
          });
      }
    return items;
  },
  /** 今ボードに出している PBI の ID（付箋の Issue 化で親 PBI の候補を並べる順に使う）。 */
  visibleLaneIds: () => [...selectedIds()],
  /** 画面下の短い通知（読み上げ対象）。 */
  announce,
  /** サンプル表示か（GitHub に接続していない）。PBI からのタスク作成はサンプルでは作らない。 */
  isSample: () => !adapter,
  /** PBI からタスクを作るときの担当者候補（#194）。ボードの担当者候補と同じ。 */
  assigneeOptions: () =>
    (state?.assigneeOptions || [])
      .filter((a) => typeof a?.login === "string" && a.login)
      .map((a) => ({ login: a.login, name: a.name || null })),
  /** 見積 h を書ける接続か（詳細の見積と同じ条件）。 */
  hoursEnabled: () => !!adapter && state?.scope?.estimateHoursField === true,
  /** PBI を作るときに SP も書けるか（#240）。ボードの SP 欄と同じく、SP を読める接続だけ。 */
  pointsEnabled: () =>
    !!adapter &&
    !viewOnly() &&
    typeof adapter.saveIssue === "function" &&
    state?.scope?.storyPointsField === true,
  /** PBI からその場で子タスクを作る（ADR 025）。接続先が作成に対応していなければ null。 */
  createTask: (pbi, body) =>
    typeof adapter?.createTask === "function"
      ? adapter.createTask(pbi, body)
      : null,
  /** ツールバーから付箋を経ずに PBI を作る（#225、ADR 027）。接続先が作成に対応していなければ null。 */
  createPbi: (draftId, body) =>
    typeof adapter?.createPbi === "function"
      ? adapter.createPbi(draftId, body)
      : null,
  /**
   * 「＋PBI」の Sprint 候補（開いた milestone、詳細の付け替えと同じ読み取りを 5 分使い回す）。
   * 読めていなければ list は null。読み終わると PbiCreate.milestonesChanged が呼ばれる。
   */
  pbiMilestones() {
    loadMilestoneOptions();
    return {
      list: milestoneOptions
        ? milestoneOptions.map((m) => ({ number: m.number, title: m.title }))
        : null,
      loading: !!milestoneOptionsLoading,
      error: milestoneOptionsError,
    };
  },
  /**
   * 「＋PBI」の Sprint の初期値。ボードを Sprint で絞り込んでいればそれ、なければ現在の Sprint。
   * どちらも分からなければ null（Sprint なし）。作った PBI が今見ている範囲に入るようにするため。
   */
  defaultPbiMilestone() {
    const filtered = Number(selectedMilestone);
    if (Number.isSafeInteger(filtered) && filtered > 0) return filtered;
    const data =
      currentSprintAdapter === adapter &&
      currentSprintKey === currentSprintContext()
        ? currentSprintResult
        : null;
    const n = data?.status === "current" ? data.currentSprint?.number : null;
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  },
  /**
   * 作った PBI をボードの表示範囲に入れて、その行の題へフォーカスする（#225）。再取得の後に呼ぶ。
   * 読み取りに無い（絞り込みの外など）なら false。表示範囲を勝手に広げすぎないよう、足すのはその 1 行だけ。
   */
  revealPbi(number) {
    const lane = (state?.lanes || []).find(
      (l) => l.type === "PBI" && l.number === number,
    );
    if (!lane) return false;
    const ids = selectedIds();
    if (!ids.includes(lane.id)) {
      const selection = displaySelection();
      // 上位 N 件の表示で外にあれば、今の N 件にこの 1 行を足した手動の選択にする。
      saveDisplay(displayScope(), {
        mode: "manual",
        ids: [...ids, lane.id],
        topN: selection.topN,
      });
    }
    displayLayout().anchorId = lane.id;
    render();
    const title = document.querySelector(
      `.pbi-title[data-pbi="${CSS.escape(lane.id)}"]`,
    );
    if (!title) return false;
    title.focus();
    title.scrollIntoView({ block: "nearest" });
    return true;
  },
  /** 付箋から Issue を作った後に、ボードへ早めに出すための静かな再取得。 */
  refreshAfterNoteIssue: () =>
    adapter ? refreshBoard(undefined, { silent: true }) : null,
  // 会議まとめのPBIチップから、ボード上と同じエディターを開く。
  openPbi(number) {
    const lane = state.lanes?.find((l) => l.number === number);
    if (!lane || document.querySelector("dialog[open]")) return false;
    openIssue("PBI", lane.id);
    return true;
  },
  beginConnection,
  setConnectionError(message) {
    initialLoading = false;
    clearTimeout(initialTimer);
    connectionError = String(message);
    render();
  },
  async setAdapter(next) {
    if (
      pending ||
      loading ||
      hasOptimisticDragSave() ||
      pickerDraft ||
      ($("#details").open && editMode)
    )
      throw new Error(
        "操作中です。保存またはキャンセル後に再接続してください。",
      );
    if (
      !next ||
      typeof next.load !== "function" ||
      typeof next.saveIssue !== "function"
    )
      throw new Error("load/saveIssueが必要です");
    // 前の接続先の Sprint 候補を使い回さない（#186）。
    milestoneOptions = null;
    milestoneOptionsAt = 0;
    milestoneOptionsError = "";
    milestoneOptionsLoading = null;
    pending = true;
    loading = true;
    let snapshot;
    const hoursReadEpoch = hoursEpoch;
    try {
      snapshot = await next.load({ closed: includeClosed });
      if (hoursReadEpoch !== hoursEpoch) {
        for (const task of snapshot.tasks || []) delete task.estimateHours;
        if (snapshot.scope) snapshot.scope.estimateHoursField = false;
      }
    } finally {
      pending = false;
      loading = false;
    }
    if (!valid(snapshot)) throw new Error("無効なIssueデータです");
    connectionError = "";
    initialLoading = false;
    clearTimeout(initialTimer);
    clearDetailCopyFeedback();
    burnPanel?.invalidate();
    clearTitleEdit();
    clearPicker();
    adapter = next;
    clearComments();
    state = clone(snapshot);
    selectedMilestone = String(
      snapshot.scope?.selectedMilestone ?? snapshot.scope?.milestone ?? "",
    );
    markFresh();
    resetBoardPage();
    if ($("#details").open) $("#details").close();
    $("#refresh").hidden = false;
    render();
    void refreshCurrentSprint();
    if (snapshotPending) autoRefresh();
  },
  applySnapshot(snapshot) {
    if (
      pending ||
      loading ||
      hasOptimisticDragSave() ||
      pickerDraft ||
      ($("#details").open && editMode)
    )
      return false;
    if (!valid(snapshot)) throw new Error("無効なIssueデータです");
    state = clone(snapshot);
    markFresh();
    render();
    void refreshCurrentSprint();
    if ($("#details").open) {
      if (issue(editing.kind, editing.id)) fillDetail();
      else closeDetail();
    }
    return true;
  },
};
$("#retry-sync").onclick = () => refreshBoard();
$("#retry-load").onclick = () =>
  window.Whiteboard.connectApi().catch((e) =>
    window.Whiteboard.setConnectionError("接続できません：" + e.message),
  );
// Coalesce wake-ups, not mutations. At most one UI read is active.
function resumeAutoRefresh() {
  if (autoRefreshRequested) queueMicrotask(drainAutoRefresh);
}
function autoRefresh() {
  autoRefreshRequested = true;
  return drainAutoRefresh();
}
async function drainAutoRefresh() {
  if (!autoRefreshRequested) return false;
  if (!adapter && !connectionError) {
    autoRefreshRequested = false;
    return false;
  }
  if (
    document.visibilityState === "hidden" ||
    !navigator.onLine ||
    pending ||
    loading ||
    refreshFlight ||
    dragged ||
    hasOptimisticDragSave() ||
    pickerDraft ||
    bootstrapAttempt
  ) {
    updateDetailSync();
    return false;
  }
  const delay = 5000 - (Date.now() - lastAutoAttempt);
  if (delay > 0) {
    clearTimeout(autoTimer);
    autoTimer = setTimeout(drainAutoRefresh, delay);
    return false;
  }
  autoRefreshRequested = false;
  lastAutoAttempt = Date.now();
  if (adapter) {
    const source = adapter;
    const refreshed = await refreshBoard(undefined, { silent: true });
    if (source === adapter)
      burnPanel?.wake(
        state.scope?.selectedMilestone ??
          state.scope?.milestone ??
          selectedMilestone,
      );
    return refreshed;
  }
  bootstrapAttempt = true;
  try {
    return await window.Whiteboard.connectApi();
  } catch {
    return false;
  } finally {
    bootstrapAttempt = false;
    resumeAutoRefresh();
  }
}
new ResizeObserver(() => render()).observe($("#board-scroll"));
render();
if (document.fonts) document.fonts.ready.then(() => fitCardTitles());
setInterval(autoRefresh, 45000);
window.addEventListener("focus", autoRefresh);
window.addEventListener("online", autoRefresh);
window.addEventListener("offline", () => {
  if (adapter) {
    stale = true;
    lastReadError = "オフラインです。接続が戻ると自動的に再確認します。";
    updateDetailSync();
    render();
  }
});
document.addEventListener("visibilitychange", () => {
  $("#board").classList.toggle("unestimated-suspended", document.hidden);
  if (document.visibilityState === "visible") autoRefresh();
});

window.addEventListener("beforeunload", (e) => {
  if (
    issueSaves.size > 0 ||
    editMode ||
    composing ||
    hasCommentWork() ||
    (pending && !loading)
  ) {
    e.preventDefault();
    e.returnValue = "";
  }
});
try {
  document.documentElement.dataset.theme =
    localStorage.getItem("ideaboost-theme") === "dark" ? "dark" : "light";
} catch {}
$("#theme").onclick = () => {
  const theme =
    document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem("ideaboost-theme", theme);
  } catch {}
};
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !document.querySelector("dialog[open]")) {
    dismissControls();
  }
});

// Small progressive enhancement: never waits for remote data or delays the board.
void import("./toolbar-select.js")
  .then(({ enhanceToolbarSelects }) => {
    toolbarSelects = enhanceToolbarSelects([
      $("#assignee-filter"),
      $("#milestone-filter"),
      $("#fit-mode"),
    ]);
  })
  .catch(() => {}); // Native selectors remain fully usable if the module fails.

// Conventional icons retain explicit names and keyboard focus, without permanent prose.
for (const [id, label, icon] of [
  ["refresh", "最新を取得", "sync"],
  ["fullscreen", "全画面切替（F）", "screen-full"],
  ["theme", "配色切替", "moon"],
  ["about", "ヘルプ", "question"],
  ["comments-refresh", "コメントを更新", "sync"],
  ["editor-options", "本文の補助操作（原文切替: F8）", "kebab-horizontal"],
  ["rename-issue", "タイトルを変更", "pencil"],
]) {
  const b = document.getElementById(id);
  if (!b) continue;
  b.innerHTML = iconMarkup(icon);
  b.dataset.tooltip = label;
  b.removeAttribute("title");
  b.setAttribute("aria-label", label);
  b.classList.add("compact-icon");
}
$("#choose-pbis").dataset.tooltip = "管理するPBI";
$("#choose-pbis").setAttribute("aria-label", "管理するPBI");
