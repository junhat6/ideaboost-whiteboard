// デイリーの画面の経過時間（#280）。ボードの D（#142・#145・#156）と同じ時計を、/daily の左の進行の欄の上に出す。
// デイリーは /daily の 1 画面だけを映すようになり（ADR 028）、15 分の枠と「誰がもう話したか」を見る場所が無くなったため。
// 番の人は左の進行で選ばれている人（daily.js が描く aria-current の行）から読み、daily.js（音声・記入・保存）には触れない。
// 状態はボードと同じ sessionStorage の値で、同じタブでボードと行き来しても 1 つの時計として続く。
// 表示だけで GitHub へは書かず、止めたとき（1 分以上）にボードと同じ POST /api/burndown/daily で長さと人数だけを残す。
import {
  DAILY_LIMIT_MS,
  clockText,
  dailyRecord,
  parseTimer,
  roundView,
  spokeMarks,
  timerView,
  withSpeaker,
} from "./daily-timer.js";

const KEY = "ideaboost-daily-timer";
const $ = (s, root = document) => root.querySelector(s);
const root = $("#daily-clock"),
  toggle = $("#clock-toggle"),
  display = $("#clock-display"),
  note = $("#clock-note");

/** @type {import("./daily-timer.js").Timer | null} */
let timer = null;
let tick = 0,
  overAnnounced = false,
  // 再読み込みで続きを計るとき、話していた人を左の進行で選び直すまで人の交代に数えない（ボードの #148 と同じ）。
  restoring = "";

function store() {
  try {
    if (timer) sessionStorage.setItem(KEY, JSON.stringify(timer));
    else sessionStorage.removeItem(KEY);
  } catch {
    // 保存できなくても、このタブの中では計り続ける。
  }
}

// 左の進行で今選ばれている人。全体・先生のメモは「誰も話していない」（""）。まだ描かれていなければ null。
function currentSpeaker() {
  const current = $('#phases [aria-current="step"]');
  if (!current) return null;
  if (current.classList.contains("memo-phase")) return "";
  return current.dataset.phase || "";
}
// 話していた人の行が描かれたら、その人を選び直す（daily.js の通常の選択と同じくボタンを押す）。
function restoreSpeaker() {
  if (!restoring) return;
  const button = document.querySelector(
    `#phases [data-phase="${CSS.escape(restoring)}"]:not(.absent)`,
  );
  if (!button) return;
  restoring = "";
  if (button.getAttribute("aria-current") !== "step") button.click();
}
// 話した印を数える人: 進行に並ぶメンバーのうち、欠席でない人を進行の順に。
function people() {
  return [...document.querySelectorAll("#phases [data-phase]")]
    .filter((b) => !b.classList.contains("memo-phase"))
    .filter((b) => !b.classList.contains("absent"))
    .map((b) => ({
      value: b.dataset.phase || "",
      name: $(".name", b)?.textContent?.trim() || b.dataset.phase || "",
    }))
    .filter((p) => p.value);
}
const nameOf = (login) =>
  people().find((p) => p.value === login)?.name || login;

function say(text) {
  note.textContent = text;
  note.hidden = !text;
}

// 左の進行の各人の行に「✓ 話した 1:42」を付ける（#337）。daily.js が描く行の属性だけを触り、行は作り直さない。
// 属性は下の MutationObserver の対象外なので、付け直しで描き直しの輪にならない。計っていないときは外す。
function markRail() {
  const marks = timer
    ? spokeMarks(
        timer,
        people().map((p) => p.value),
      )
    : new Map();
  for (const row of document.querySelectorAll("#phases [data-phase]")) {
    // CSS の attr() は自分の属性しか読めないので、印は名前の要素に持たせる。
    const name = row.querySelector(".phase-name");
    if (!name) continue;
    const mark = marks.get(row.getAttribute("data-phase") || "") || "";
    if ((name.getAttribute("data-spoke") || "") === mark) continue;
    if (mark) name.setAttribute("data-spoke", mark);
    else name.removeAttribute("data-spoke");
  }
}

function paint() {
  const running = !!timer;
  markRail();
  toggle.setAttribute("aria-pressed", String(running));
  // 計っている間は「止める」1 つで、時間と音声入力をまとめて止める（2026-12-11 オーナー。始めるも止めるも 1 つ）。
  toggle.textContent = running ? "止める" : "時間を計る";
  root.classList.toggle("running", running);
  // 始める前は大きい「始める」だけを見せ、ヘッダーの音声入力の切り替えは始めた後に小さく出す（daily.css）。
  document.body.toggleAttribute("data-started", running);
  if (!timer) {
    display.hidden = true;
    root.classList.remove("over");
    return;
  }
  const now = Date.now();
  restoreSpeaker();
  const speakerNow = restoring ? null : currentSpeaker();
  const next =
    speakerNow === null ? timer : withSpeaker(timer, speakerNow, now);
  if (next !== timer) {
    timer = next;
    store();
  }
  const speaker = nameOf(timer.speaker),
    view = timerView(timer, now, speaker),
    round = roundView(timer, people());
  display.hidden = false;
  root.classList.toggle("over", view.over);
  $(".clock-total", display).textContent = view.total;
  const lap = $(".clock-lap", display);
  lap.hidden = !view.lap;
  lap.classList.toggle("long", !!view.long);
  $(".clock-speaker", display).textContent = view.lap ? speaker : "";
  $(".clock-lap-time", display).textContent = view.lap || "";
  const roundLine = $(".clock-round", display);
  roundLine.hidden = !round.text;
  roundLine.classList.toggle("complete", round.done === round.total);
  roundLine.textContent = round.text;
  // 毎秒の読み上げはしない（role=timer は既定で live でない）。開始・終了・超過は下の行で知らせる。
  display.setAttribute(
    "aria-label",
    view.label + (round.text ? `。${round.text}` : ""),
  );
  if (view.over && !overAnnounced) {
    overAnnounced = true;
    say("15 分たちました");
  }
}

function startTick() {
  clearInterval(tick);
  tick = setInterval(paint, 1000);
}

function start(note = "計り始めました（枠 15 分）") {
  const now = Date.now();
  timer = {
    start: now,
    speaker: currentSpeaker() || "",
    speakerStart: now,
    spoken: {},
  };
  overAnnounced = false;
  restoring = "";
  store();
  startTick();
  say(note);
  paint();
}

async function stop() {
  if (!timer) return;
  const now = Date.now(),
    // 止めた時点で話している人の時間も足してから数える。
    round = roundView(withSpeaker(timer, "", now), people()),
    record = dailyRecord(timer, now, round),
    ended =
      `${clockText(now - timer.start)} で終了` +
      (round.total ? `（話した ${round.done}/${round.total} 人）` : "");
  timer = null;
  restoring = "";
  clearInterval(tick);
  tick = 0;
  store();
  paint();
  // 1 分未満は押し間違いとして残さない。
  if (!record) {
    say(ended);
    return;
  }
  say(`${ended}。記録しています…`);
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
  // 失敗・結果不明でも自動では送り直さない（同じ日は長いほうが残るので、次に止めたときに残る）。
  say(
    `${ended}。` +
      (saved
        ? "Sprint の記録に残しました"
        : "記録に残せませんでした（送り直しはしません）"),
  );
}

// 止めるときは音声入力も止める（daily.js が daily-stop を受ける）。時間だけを止める操作は出さない。
function stopAll() {
  document.dispatchEvent(new CustomEvent("daily-stop"));
  void stop();
}
toggle.addEventListener("click", () => (timer ? stopAll() : start()));
// 大きい「始める」（2026-12-10）: 時間と音声入力をまとめて始める。音声は daily.js が同じ押下で始める。
$("#daily-start").addEventListener("click", () => {
  // 時計が出れば始まったと分かるので、「計り始めました」の文は出さない（文言は最小限）。
  if (!timer) start("");
});
// 進行役の画面で今日の音声入力が始まったら（#344）、止まっていれば計り始める。計っている間は何もしない。
document.addEventListener("daily-voice-started", () => {
  if (!timer) start("音声入力に合わせて計り始めました（枠 15 分）");
});
document.addEventListener("keydown", (e) => {
  if (
    e.key?.toLowerCase() !== "d" ||
    e.defaultPrevented ||
    e.repeat ||
    e.isComposing ||
    e.altKey ||
    e.ctrlKey ||
    e.metaKey ||
    e.shiftKey
  )
    return;
  if (e.target?.closest?.("textarea,input,select,[contenteditable],dialog"))
    return;
  e.preventDefault();
  if (timer) stopAll();
  else start();
});
// 人が変わったらすぐに数え直す（毎秒の更新を待たない）。描き直された行にも印を付け直す。
new MutationObserver(() => timer && paint()).observe($("#phases"), {
  childList: true,
  subtree: true,
  attributes: true,
  attributeFilter: ["aria-current", "class"],
});

{
  let saved = null;
  try {
    saved = JSON.parse(sessionStorage.getItem(KEY) || "null");
  } catch {
    saved = null;
  }
  const now = Date.now();
  timer = parseTimer(saved, now);
  // 読み込んだ時点で枠を超えていれば、もう一度は知らせない。
  overAnnounced = !!timer && now - timer.start >= DAILY_LIMIT_MS;
  if (timer) {
    restoring = timer.speaker;
    // その人が名簿から外れた・欠席になったなど、10 秒で選び直せなければ諦めて今の選択に従う。
    if (restoring) setTimeout(() => (restoring = ""), 10_000);
    startTick();
  } else store();
  root.hidden = false;
  paint();
}
