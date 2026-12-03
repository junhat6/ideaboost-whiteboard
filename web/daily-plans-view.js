// デイリーのヘッダーの「みんなのやること」（#288 の一部）。T か押して開き、全員が最後に言った「今日やること」と、
// 前の記録の日から続けて言っている項目の回数を 1 画面で見る。daily.js には触れず、/api/daily?view=plans を読むだけ
// （読み取り専用。書き込み・AI・GitHub への読み取りは無い）。基準日は画面で開いている日（#date）。
import { PLANS_LOOKBACK } from "./daily-plans.js";

const $ = (s) => document.querySelector(s);
const ISSUE_BASE = "https://github.com/engineer-first/idea-boost/issues/";
const root = $("#plans"),
  toggle = $("#plans-toggle"),
  panel = $("#plans-panel");
const people = new Map();
let peopleLoaded = false,
  epoch = 0,
  shown = "",
  watch = 0;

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

function message(text) {
  panel.replaceChildren(
    node("h2", { id: "plans-panel-title" }, "みんなのやること"),
    node("p", { class: "plans-empty" }, text),
  );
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
    node("h2", { id: "plans-panel-title" }, "みんなのやること"),
    node(
      "p",
      { class: "plans-note" },
      `${shortDate(base)} までにデイリーで言った「今日やること」。前の記録の日から続けて言っている項目に続いた回数を、前に言ったのにその後の話に出てこない項目を下に薄く出します（言い方と #番号で照らし合わせ、AI は使いません）。`,
    ),
    node("ol", { class: "plans-list" }, ...rows),
  );
}

async function load() {
  const mine = ++epoch;
  message("読み込み中…");
  const date = pageDate();
  shown = date;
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

function open() {
  if (!panel.hidden) return;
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
    panel.hidden ? open() : close({ focus: true }),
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
    if (e.key === "t" || e.key === "T") {
      e.preventDefault();
      if (panel.hidden) open();
      else close({ focus: true });
    }
  });
}
