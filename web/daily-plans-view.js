// デイリーのヘッダーの「みんなのやること」（#288 の一部）。T か押して開き、全員が最後に言った「今日やること」と、
// 前の記録の日から続けて言っている項目の回数を 1 画面で見る。daily.js には触れず、/api/daily?view=plans を読むだけ
// （読み取り専用。書き込み・AI・GitHub への読み取りは無い）。基準日は画面で開いている日（#date）。
// 同じ面の「この Sprint でやったこと」（#306）は、今の Sprint の開始日の翌日から開いている日までの「昨日やったこと」を
// /api/daily?view=done で人ごとにまとめて読む。R で直接開く。Sprint は /api/current-sprint（ヘッダーの Sprint と同じ）から読み、
// 読めなければ期間を推測しない。学校のカレンダー（登校日、ADR 028 追記）があれば、Sprint はカレンダーのスプリント
// （初日の翌日から、最終日の次の登校日まで）を正とする。
import { PLANS_LOOKBACK, SPRINT_DONE_DAYS, shiftDate } from "./daily-plans.js";
import { todayJst } from "./school-calendar.js";
import {
  isSchoolDay,
  loadSchoolCalendar,
  nearSchoolDay,
  sprintOn,
} from "./daily-school-days.js";

const $ = (s) => document.querySelector(s);
const ISSUE_BASE = "https://github.com/engineer-first/idea-boost/issues/";
const root = $("#plans"),
  toggle = $("#plans-toggle"),
  panel = $("#plans-panel");
const people = new Map();
let peopleLoaded = false,
  epoch = 0,
  shown = "",
  watch = 0,
  mode = "plans",
  shownDone = "";
const TITLES = { plans: "みんなのやること", done: "この Sprint でやったこと" };

const shortDate = (date) => {
  const [, m, d] = date.split("-").map(Number);
  return `${m}/${d}`;
};
const pageDate = () => {
  const v = $("#date")?.value || "";
  return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : "";
};

function node(tag, attrs = {}, ...children) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "class") n.className = v;
    else n.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat())
    if (c != null && c !== false)
      n.append(typeof c === "string" ? document.createTextNode(c) : c);
  return n;
}

// 表示名は daily.js と同じ順: 保存した呼び名 → 既定の別名の 1 つ目 → ボードの表示名 → login。
function nameOf(login, data) {
  return (
    data.settings?.members?.[login]?.name ||
    String(data.defaultAliases?.[login] || "")
      .split(/[、,，\s]+/)
      .find(Boolean) ||
    people.get(login)?.name ||
    login
  );
}

async function loadPeople() {
  if (peopleLoaded) return;
  peopleLoaded = true;
  try {
    const r = await fetch("api/board", { cache: "no-store" });
    const data = await r.json();
    for (const p of data?.assigneeOptions || [])
      if (p?.login) people.set(String(p.login).toLowerCase(), p);
  } catch {
    peopleLoaded = false; // 名前は login のまま出す。次に開いたときに読み直す。
  }
}

// 行の中の #123 を Issue / PR へのリンクにする（GitHub は Issue の URL から PR へも転送する）。
function lineWithRefs(text) {
  const parts = [];
  let last = 0;
  for (const m of text.matchAll(/(^|[^\w&/#])#(\d{1,7})(?!\d)/g)) {
    const at = m.index + m[1].length;
    if (at > last) parts.push(text.slice(last, at));
    parts.push(
      node(
        "a",
        {
          href: ISSUE_BASE + m[2],
          target: "_blank",
          rel: "noopener noreferrer",
        },
        "#" + m[2],
      ),
    );
    last = at + 1 + m[2].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

// 面の見出しと切り替え。どちらを見ているかは aria-pressed で示す（T / R でも切り替わる）。
function head() {
  const tab = (key, label, shortcut) =>
    node(
      "button",
      {
        type: "button",
        "data-plans-mode": key,
        "aria-pressed": String(mode === key),
        "aria-keyshortcuts": shortcut,
      },
      label,
    );
  const bar = node(
    "div",
    { class: "plans-head" },
    node("h2", { id: "plans-panel-title" }, TITLES[mode]),
    node(
      "div",
      { class: "plans-tabs", role: "group", "aria-label": "見るもの" },
      tab("plans", "いまのやること", "T"),
      tab("done", "この Sprint でやったこと", "R"),
    ),
  );
  bar.addEventListener("click", (e) => {
    const next = e.target.closest?.("[data-plans-mode]")?.dataset.plansMode;
    if (next && next !== mode) {
      // 面を描き直すと押したボタンが外れ、外側のクリックとして閉じてしまうので、ここで止める。
      e.stopPropagation();
      mode = next;
      load();
      panel.querySelector(`[data-plans-mode="${next}"]`)?.focus();
    }
  });
  return bar;
}

function message(text) {
  panel.replaceChildren(head(), node("p", { class: "plans-empty" }, text));
}

// 前の記入で言ったのに、最後の記入の「今日やること」にも「昨日やったこと」にも出てこない項目（#288 の「触れていない」）。
// 消さずに薄く残し、進行役が「あれはどうなった？」と聞けるようにする。終わったかどうかは決めつけない。
function dropped(p) {
  if (!p.dropped?.items?.length) return null;
  const when = shortDate(p.dropped.date);
  return node(
    "div",
    { class: "plans-dropped" },
    node(
      "p",
      {
        class: "plans-dropped-head",
        title: `${when} の「今日やること」のうち、${shortDate(p.date)} の「今日やること」にも「昨日やったこと」にも見つからなかった項目です（言い方と #番号の照らし合わせ）`,
      },
      `${when} に言って、その後出てこない`,
    ),
    node(
      "ul",
      { class: "plans-dropped-items" },
      ...p.dropped.items.map((it) =>
        node(
          "li",
          {},
          node("span", { class: "plans-text" }, ...lineWithRefs(it.text)),
        ),
      ),
    ),
  );
}

function render(data) {
  const base = data.date;
  const rows = data.plans.map((p) => {
    const name = nameOf(p.login, data);
    const when = !p.date
      ? null
      : p.date === base
        ? null
        : `${shortDate(p.date)} に言ったこと`;
    return node(
      "li",
      { class: "plans-person", "data-login": p.login },
      node(
        "div",
        { class: "plans-who" },
        node("strong", {}, name),
        when ? node("span", { class: "plans-when" }, when) : null,
      ),
      p.items.length
        ? node(
            "ul",
            { class: "plans-items" },
            ...p.items.map((it) =>
              node(
                "li",
                { class: it.count > 1 ? "carried" : null },
                node("span", { class: "plans-text" }, ...lineWithRefs(it.text)),
                it.count > 1
                  ? node(
                      "span",
                      {
                        class: "plans-count",
                        title: `${shortDate(it.since)} から ${it.count} 回の記録の日で続けて言っています`,
                      },
                      `${shortDate(it.since)} から ${it.count} 回目`,
                    )
                  : null,
              ),
            ),
            p.more
              ? node("li", { class: "plans-more" }, `ほか ${p.more} 行`)
              : null,
          )
        : node(
            "p",
            { class: "plans-none" },
            `直近 ${PLANS_LOOKBACK} 回の記入に「今日やること」がありません`,
          ),
      dropped(p),
    );
  });
  panel.replaceChildren(
    head(),
    node(
      "p",
      { class: "plans-note" },
      `${shortDate(base)} までにデイリーで言った「今日やること」。前の記録の日から続けて言っている項目に続いた回数を、前に言ったのにその後の話に出てこない項目を下に薄く出します（言い方と #番号で照らし合わせ、AI は使いません）。`,
    ),
    node("ol", { class: "plans-list" }, ...rows),
  );
}

// ---- この Sprint でやったこと（#306）----
const jstDay = (iso) => todayJst(Date.parse(iso));

/** 今の Sprint を読む。読めない・今の Sprint が無いときは理由の文を返す（期間を推測しない）。 */
async function currentSprint() {
  const r = await fetch("api/current-sprint", { cache: "no-store" });
  const data = await r.json().catch(() => null);
  const s = data?.currentSprint;
  if (r.ok && data?.ok === true && data.status === "none")
    return {
      error:
        "今の Sprint がありません（Sprint の milestone が読めないため、期間を決められません）。",
    };
  if (
    !r.ok ||
    data?.ok !== true ||
    data.status !== "current" ||
    !s ||
    !Number.isSafeInteger(s.number) ||
    typeof s.title !== "string" ||
    !Number.isFinite(Date.parse(s.startAt)) ||
    (s.endAt !== null && !Number.isFinite(Date.parse(s.endAt)))
  )
    return {
      error: "今の Sprint を読めませんでした。開き直すと読み直します。",
    };
  return {
    sprint: s,
    start: jstDay(s.startAt),
    // 最終日（endAt の前の日）。「今日やること」と講評はこの日まで（#339）。
    last: s.endAt === null ? null : shiftDate(jstDay(s.endAt), -1),
    // endAt は排他的な終わり。その日の「昨日やったこと」は最終日の仕事なので含める。
    end: s.endAt === null ? null : jstDay(s.endAt),
  };
}

/**
 * 学校のカレンダーでの、開いている日のスプリント。休みの日・スプリント外の日は直前の登校日のスプリント。
 * カレンダーが無い・範囲の外なら null（GitHub の milestone で決める）。
 */
async function calendarSprint(base) {
  const cal = await loadSchoolCalendar();
  if (!cal) return null;
  if (base < cal.from || base > cal.to) return null;
  let at = isSchoolDay(cal, base) ? base : nearSchoolDay(cal, base, -1);
  let s = at && sprintOn(cal, at);
  // 発表会などスプリントの外の登校日が続いても、直前のスプリントまで（5 登校日まで）戻る。
  for (let i = 0; !s && at && i < 5; i++) {
    at = nearSchoolDay(cal, at, -1);
    s = at && sprintOn(cal, at);
  }
  if (!s) return null;
  return {
    sprint: { title: s.name },
    start: s.first,
    last: s.last,
    // 最終日の仕事は次の登校日の「昨日やったこと」に出るので、そこまで含める。
    end: nearSchoolDay(cal, s.last, 1) ?? s.last,
  };
}

function doneWhen(it) {
  return it.times > 1
    ? `${shortDate(it.first)}〜${shortDate(it.last)} に ${it.times} 回`
    : shortDate(it.first);
}

function doneMarkdown(data, sprint) {
  const out = [
    `## この Sprint でやったこと（${sprint.title}、デイリー ${shortDate(data.dates[0])}〜${shortDate(data.dates.at(-1))}）`,
    "",
  ];
  for (const p of data.done) {
    out.push(`### ${nameOf(p.login, data)}`);
    if (!p.items.length) out.push("- （「昨日やったこと」の記入なし）");
    for (const it of p.items) out.push(`- ${it.text}（${doneWhen(it)}）`);
    if (p.more) out.push(`- ほか ${p.more} 項目`);
    out.push("");
  }
  const threads = data.threads || [];
  const cont = threads.flatMap((t) =>
    t.continuing.map(
      (it) =>
        `- ${nameOf(t.login, data)}: ${it.text}（${shortDate(it.since)} から ${it.count} 回）`,
    ),
  );
  if (cont.length) out.push("## 続いていること", "", ...cont, "");
  const gone = threads.flatMap((t) =>
    t.dropped.map(
      (it) =>
        `- ${nameOf(t.login, data)}: ${it.text}（${shortDate(it.date)} に言った後、出てこない）`,
    ),
  );
  if (gone.length)
    out.push("## 言ったのに出てこなくなったこと", "", ...gone, "");
  const teacher = (data.teacher || []).flatMap((d) =>
    d.items.map((t) => `- ${shortDate(d.date)}: ${t}`),
  );
  if (teacher.length) out.push("## 講評で言われたこと", "", ...teacher, "");
  return out.join("\n").trimEnd() + "\n";
}

// ---- スプリントのまとめ（#339）----
// 期間の記録から AI を使わずに出した材料（上の Markdown と同じ）を、押したときに 1 回だけ AI に読ませ、
// レビューとレトロの冒頭で読む短いまとめにする。結果は保存せず、この画面を開いている間だけ覚える
// （同じ期間で開き直しても AI を呼び直さない。1 日の上限を守るため）。失敗しても面は置き換えず、理由と「作り直す」だけを出す。
const AI_TITLES = [
  ["overview", "概要"],
  ["highlights", "進んだこと"],
  ["concerns", "続いている・止まって見えること"],
  ["retro", "レトロで話すこと"],
];
const AI_ERRORS = {
  ai_not_configured: "AI はまだ有効になっていません（管理者の設定待ち）。",
  ai_daily_limit: "今日の AI の回数の上限に達しました。明日また使えます。",
  ai_busy: "AI が混み合っています。少し待ってから作り直してください。",
  ai_incomplete: "AI の結果を受け取れませんでした。作り直してください。",
  ai_failed: "AI のまとめに失敗しました。作り直してください。",
  ai_budget_unavailable:
    "AI の利用量を確かめられませんでした。少し待ってから作り直してください。",
  entry_required: "まとめる記録がまだありません。",
  input_too_long: "記録が長すぎてまとめられません。",
  rate_limited: "続けて操作しすぎです。少し待ってください。",
};
const SPRINT_MATERIAL_MAX = 16000;
const summaries = new Map(); // 期間（from|date）→ { state: "busy"|"ok"|"error", result?, error? }

function sprintMaterial(data, sprint) {
  const text = doneMarkdown(data, sprint);
  return [...text].length > SPRINT_MATERIAL_MAX
    ? [...text].slice(0, SPRINT_MATERIAL_MAX).join("")
    : text;
}

function summaryMarkdown(result) {
  const out = ["## AI のまとめ", ""];
  for (const [key, title] of AI_TITLES) {
    const items = result?.[key] || [];
    if (!items.length) continue;
    out.push(`### ${title}`, ...items.map((t) => `- ${t}`), "");
  }
  return out.join("\n");
}

async function summarize(key, data, sprint) {
  if (summaries.get(key)?.state === "busy") return;
  summaries.set(key, { state: "busy" });
  renderDone(data, sprint);
  let entry;
  try {
    const r = await fetch("api/daily/ai", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        mode: "sprint",
        name: sprint.title,
        material: sprintMaterial(data, sprint),
      }),
    });
    const body = await r.json().catch(() => null);
    entry =
      r.ok && body?.ok === true && body.result
        ? { state: "ok", result: body.result }
        : { state: "error", error: body?.error || "ai_failed" };
  } catch {
    entry = { state: "error", error: "ai_failed" };
  }
  summaries.set(key, entry);
  // 待っている間に別の期間・別の面へ移っていれば描き直さない（覚えておき、戻ったときに出す）。
  if (mode === "done" && !panel.hidden && shownDone === key)
    renderDone(data, sprint);
}

function summaryBox(data, sprint) {
  if (!data.features?.ai) return null;
  const key = `${data.from}|${data.date}`;
  const got = summaries.get(key);
  const button = (label) => {
    const b = node(
      "button",
      { type: "button", class: "plans-copy", disabled: got?.state === "busy" },
      label,
    );
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      summarize(key, data, sprint);
    });
    return b;
  };
  const body =
    got?.state === "ok"
      ? AI_TITLES.filter(([k]) => got.result?.[k]?.length).map(([k, title]) =>
          node(
            "div",
            { class: "plans-ai-part" },
            node("h3", {}, title),
            node(
              "ul",
              { class: "plans-items" },
              ...got.result[k].map((t) =>
                node(
                  "li",
                  {},
                  node("span", { class: "plans-text" }, ...lineWithRefs(t)),
                ),
              ),
            ),
          ),
        )
      : got?.state === "error"
        ? [
            node(
              "p",
              { class: "plans-ai-error", role: "alert" },
              AI_ERRORS[got.error] ||
                `うまくいきませんでした（${got.error}）。`,
            ),
          ]
        : [];
  return node(
    "section",
    { class: "plans-ai", "aria-labelledby": "plans-ai-title" },
    node(
      "div",
      { class: "plans-ai-head" },
      node("h3", { id: "plans-ai-title" }, "AI のまとめ（レビュー・レトロ用）"),
      got?.state === "busy"
        ? node(
            "span",
            { class: "plans-copied", role: "status" },
            "まとめています…",
          )
        : button(got ? "作り直す" : "AI でまとめる"),
    ),
    ...body,
    got
      ? null
      : node(
          "p",
          { class: "plans-note" },
          "下の「やったこと」「続いていること」「出てこなくなったこと」「講評」を AI に読ませ、短いまとめにします。押したときに 1 回だけ AI を使います（デイリーの AI の 1 日の上限の中）。",
        ),
  );
}

// 人ごとの「続いていること」と「出てこなくなったこと」（#339）。AI を使わず、持ち越しと同じ照らし合わせ。
function threadsOf(data, login) {
  const t = (data.threads || []).find((x) => x.login === login);
  if (!t || (!t.continuing.length && !t.dropped.length)) return null;
  return node(
    "div",
    { class: "plans-dropped" },
    t.continuing.length
      ? node("p", { class: "plans-dropped-head" }, "続いていること")
      : null,
    t.continuing.length
      ? node(
          "ul",
          { class: "plans-items plans-thread" },
          ...t.continuing.map((it) =>
            node(
              "li",
              {},
              node("span", { class: "plans-text" }, ...lineWithRefs(it.text)),
              node(
                "span",
                { class: "plans-count" },
                `${shortDate(it.since)} から ${it.count} 回`,
              ),
            ),
          ),
        )
      : null,
    t.dropped.length
      ? node(
          "p",
          {
            class: "plans-dropped-head",
            title:
              "「今日やること」で言った後、その人の後の記入の「今日やること」にも「昨日やったこと」にも見つからなかった項目です（言い方と #番号の照らし合わせ）。終わったのに言わなかっただけのこともあります。",
          },
          "言ったのに出てこなくなったこと",
        )
      : null,
    t.dropped.length
      ? node(
          "ul",
          { class: "plans-dropped-items" },
          ...t.dropped.map((it) =>
            node(
              "li",
              {},
              node("span", { class: "plans-text" }, ...lineWithRefs(it.text)),
              node("span", { class: "plans-day" }, shortDate(it.date)),
            ),
          ),
          t.more
            ? node("li", { class: "plans-more" }, `ほか ${t.more} 項目`)
            : null,
        )
      : null,
  );
}

function teacherBox(data) {
  const days = data.teacher || [];
  if (!days.length) return null;
  return node(
    "section",
    { class: "plans-teacher", "aria-labelledby": "plans-teacher-title" },
    node("h3", { id: "plans-teacher-title" }, "講評で言われたこと"),
    node(
      "ul",
      { class: "plans-items" },
      ...days.flatMap((d) =>
        d.items.map((t) =>
          node(
            "li",
            {},
            node("span", { class: "plans-text" }, ...lineWithRefs(t)),
            node("span", { class: "plans-day" }, shortDate(d.date)),
          ),
        ),
      ),
    ),
  );
}

function renderDone(data, sprint) {
  const span = `${shortDate(data.dates[0])}〜${shortDate(data.dates.at(-1))}`;
  const copy = node(
    "button",
    { type: "button", class: "plans-copy" },
    "Markdown でコピー",
  );
  const copied = node("span", { class: "plans-copied", role: "status" });
  copy.addEventListener("click", async () => {
    try {
      const ai = summaries.get(`${data.from}|${data.date}`);
      await navigator.clipboard.writeText(
        (ai?.state === "ok" ? summaryMarkdown(ai.result) + "\n" : "") +
          doneMarkdown(data, sprint),
      );
      copied.textContent = "コピーしました";
    } catch {
      copied.textContent = "コピーできませんでした";
    }
  });
  const rows = data.done.map((p) =>
    node(
      "li",
      { class: "plans-person", "data-login": p.login },
      node(
        "div",
        { class: "plans-who" },
        node("strong", {}, nameOf(p.login, data)),
        node("span", { class: "plans-when" }, `記入 ${p.days} 日`),
      ),
      p.items.length
        ? node(
            "ul",
            { class: "plans-items" },
            ...p.items.map((it) =>
              node(
                "li",
                {},
                node("span", { class: "plans-text" }, ...lineWithRefs(it.text)),
                node(
                  "span",
                  {
                    class: it.times > 1 ? "plans-count" : "plans-day",
                    title:
                      it.times > 1
                        ? `${shortDate(it.first)} から ${shortDate(it.last)} までの ${it.times} 回の記録の日で「昨日やったこと」に言っています`
                        : `${shortDate(it.first)} の「昨日やったこと」で言いました`,
                  },
                  doneWhen(it),
                ),
              ),
            ),
            p.more
              ? node("li", { class: "plans-more" }, `ほか ${p.more} 項目`)
              : null,
          )
        : node(
            "p",
            { class: "plans-none" },
            `${span} の記録に「昨日やったこと」がありません`,
          ),
      threadsOf(data, p.login),
    ),
  );
  shownDone = `${data.from}|${data.date}`;
  // 描き直しでスクロールが先頭に戻らないようにする（AI のまとめの結果を出すときなど）。
  const top = panel.scrollTop;
  panel.replaceChildren(
    head(),
    node(
      "p",
      { class: "plans-note" },
      `${sprint.title} のデイリー（${span}）で「昨日やったこと」として言った項目。同じ項目はまとめて言った日と回数を添えます（言い方と #番号で照らし合わせ、AI は使いません）。Sprint の初日の「昨日やったこと」は前の Sprint の仕事なので含めません。`,
    ),
    node("div", { class: "plans-actions" }, copy, copied),
    summaryBox(data, sprint),
    node("ol", { class: "plans-list" }, ...rows),
    teacherBox(data),
  );
  panel.scrollTop = top;
}

async function loadDone(mine, date) {
  await loadPeople();
  const base = date || todayJst();
  const cur = (await calendarSprint(base)) ?? (await currentSprint());
  if (mine !== epoch || panel.hidden) return;
  if (cur.error) return message(cur.error);
  let to = cur.end && cur.end < base ? cur.end : base;
  const cap = shiftDate(cur.start, SPRINT_DONE_DAYS);
  if (to > cap) to = cap;
  if (to <= cur.start)
    return message(
      `開いている日（${shortDate(base)}）は ${cur.sprint.title}（${shortDate(cur.start)} から）の 2 日目より前なので、この Sprint の「昨日やったこと」はまだありません。`,
    );
  // 最終日より後の日（次の登校日）は「昨日やったこと」だけを読む。その日の「今日やること」・講評は次の Sprint の分。
  const last =
    cur.last && cur.last >= cur.start && cur.last < to ? cur.last : "";
  const r = await fetch(
    `api/daily?view=done&from=${cur.start}&date=${to}` +
      (last ? `&last=${last}` : ""),
    { cache: "no-store" },
  );
  const data = await r.json().catch(() => null);
  if (mine !== epoch || panel.hidden) return;
  if (
    !r.ok ||
    data?.ok !== true ||
    !Array.isArray(data.done) ||
    !Array.isArray(data.dates)
  )
    return message("読み込めませんでした。開き直すと読み直します。");
  if (!data.dates.length)
    return message(
      `${cur.sprint.title} の ${shortDate(shiftDate(cur.start, 1))}〜${shortDate(to)} にデイリーの記録がありません。`,
    );
  renderDone(data, cur.sprint);
}

async function load() {
  const mine = ++epoch;
  message("読み込み中…");
  const date = pageDate();
  shown = date;
  if (mode === "done") {
    try {
      await loadDone(mine, date);
    } catch {
      if (mine === epoch && !panel.hidden)
        message("読み込めませんでした。開き直すと読み直します。");
    }
    return;
  }
  try {
    const [r] = await Promise.all([
      fetch("api/daily?view=plans" + (date ? "&date=" + date : ""), {
        cache: "no-store",
      }),
      loadPeople(),
    ]);
    const data = await r.json().catch(() => null);
    if (mine !== epoch || panel.hidden) return;
    if (!r.ok || data?.ok !== true || !Array.isArray(data.plans))
      return message("読み込めませんでした。開き直すと読み直します。");
    render(data);
  } catch {
    if (mine === epoch && !panel.hidden)
      message("読み込めませんでした。開き直すと読み直します。");
  }
}

function place() {
  // ヘッダーの右寄りでも画面からはみ出さないよう、ボタンの下・右端揃えで固定する。
  const box = toggle.getBoundingClientRect();
  panel.style.top = `${Math.round(box.bottom + 10)}px`;
}

function open(next = mode) {
  if (!panel.hidden) {
    if (next !== mode) {
      mode = next;
      load();
    }
    return;
  }
  mode = next;
  panel.hidden = false;
  toggle.setAttribute("aria-expanded", "true");
  place();
  load();
  // 開いたまま日付が変わったら（中継で進行役の日に合わせたときなど）、その日を基準に読み直す。
  watch = setInterval(() => {
    if (pageDate() !== shown) load();
  }, 1000);
}
function close({ focus = false } = {}) {
  if (panel.hidden) return;
  panel.hidden = true;
  epoch++;
  clearInterval(watch);
  toggle.setAttribute("aria-expanded", "false");
  if (focus) toggle.focus();
}

if (root && toggle && panel) {
  root.hidden = false;
  toggle.addEventListener("click", () =>
    panel.hidden ? open("plans") : close({ focus: true }),
  );
  document.addEventListener("click", (e) => {
    if (!panel.hidden && !root.contains(e.target)) close();
  });
  window.addEventListener("resize", () => !panel.hidden && place());
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !panel.hidden) {
      e.preventDefault();
      close({ focus: true });
      return;
    }
    if (
      e.defaultPrevented ||
      e.isComposing ||
      e.altKey ||
      e.ctrlKey ||
      e.metaKey ||
      e.target.closest?.("textarea,input,select,[contenteditable]")
    )
      return;
    const want =
      e.key === "t" || e.key === "T"
        ? "plans"
        : e.key === "r" || e.key === "R"
          ? "done"
          : null;
    if (want) {
      e.preventDefault();
      // 開いていて別の面なら切り替え、同じ面なら閉じる。
      if (panel.hidden || mode !== want) open(want);
      else close({ focus: true });
    }
  });
}
