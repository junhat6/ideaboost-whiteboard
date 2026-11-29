// スプリントレビューのスライド用まとめ（読み取りだけ）。
// ボードで表示中の PBI と、その下の作業 Issue から、PBI 一覧（#番号と SP）・
// ベロシティ・デモゴール・残ったタスクをまとめ、スライドと Markdown へ貼れる形でコピーする。
// GitHub へは何も書かない。理由と前回のベロシティは人が書き、このタブの中だけに残る。

const canceled = (t) =>
  t.status === "見送り" ||
  (t.state === "CLOSED" &&
    ["NOT_PLANNED", "DUPLICATE"].includes(t.stateReason));
// バーンダウンと同じ完了の定義（Status「完了」か CLOSED/COMPLETED）。
const complete = (t) =>
  !canceled(t) &&
  (t.status === "完了" ||
    (t.state === "CLOSED" && t.stateReason === "COMPLETED"));
const finite = (n) => typeof n === "number" && Number.isFinite(n);
// 0.1 + 2 のような小数の和を 2.1 と読めるように丸める（値そのものは変えない）。
const sum = (values) =>
  Math.round(values.reduce((a, b) => a + b, 0) * 1000) / 1000;
const people = (t) =>
  (t.assignees || []).map((a) => a.name || a.login).filter(Boolean);

/**
 * @param {{lanes: any[], tasks: any[], points: (lane: any) => number|null|undefined,
 *   goal: (body: string) => string, sprint?: string, period?: string, at?: string}} input
 */
export function reviewModel({
  lanes,
  tasks,
  points,
  goal,
  sprint,
  period,
  at,
}) {
  const pbis = lanes.map((lane) => {
    const sp = points(lane);
    const children = tasks.filter((t) => t.lane === lane.id && !canceled(t));
    return {
      id: lane.id,
      number: lane.number ?? null,
      title: lane.title,
      url: lane.url || "",
      status: lane.status ?? null,
      done: complete(lane),
      canceled: canceled(lane),
      closed: lane.state === "CLOSED",
      sp: finite(sp) ? sp : null,
      goal: goal(lane.body || ""),
      taskTotal: children.length,
      taskDone: children.filter(complete).length,
      remaining: children
        .filter((t) => !complete(t))
        .map((t) => ({
          id: t.id,
          number: t.number ?? null,
          title: t.title,
          url: t.url || "",
          status: t.status ?? null,
          people: people(t),
          hours: finite(t.estimateHours) ? t.estimateHours : null,
        })),
    };
  });
  // 見送り・取消の PBI は計画にもベロシティにも数えない（表には状態付きで残す）。
  const planned = pbis.filter((p) => !p.canceled);
  const pointed = planned.filter((p) => p.sp !== null);
  return {
    sprint: sprint || "",
    period: period || "",
    at: at || "",
    pbis,
    plannedSp: sum(pointed.map((p) => p.sp)),
    completedSp: sum(pointed.filter((p) => p.done).map((p) => p.sp)),
    unpointed: planned.length - pointed.length,
    donePbis: pbis.filter((p) => p.done).length,
    remainingTasks: pbis.reduce((n, p) => n + p.remaining.length, 0),
  };
}

const ref = (n) => (n === null ? "" : `#${n}`);
const statusText = (p) =>
  p.done
    ? "完了"
    : p.canceled
      ? "見送り"
      : p.status || (p.closed ? "Close済み" : "未設定");
const spText = (sp) => (sp === null ? "未設定" : String(sp));
const taskMeta = (t) =>
  [
    t.status || "未設定",
    t.people.length ? `担当 ${t.people.join("・")}` : "未割り当て",
    t.hours === null ? "" : `${t.hours}h`,
  ]
    .filter(Boolean)
    .join("・");
const cell = (s) =>
  String(s ?? "")
    .replace(/\s*\n\s*/g, " ")
    .replace(/\|/g, "\\|");
const heading = (m) =>
  `${m.sprint || "スプリント"} レビュー${m.period ? `（${m.period}）` : ""}`;

/** @param {ReturnType<typeof reviewModel>} m @param {{previous?: string, reasons?: Map<string,string>}} notes */
export function reviewMarkdown(m, { previous = "", reasons = new Map() } = {}) {
  const out = [`## ${heading(m)}`, ""];
  out.push(
    `- PBI: ${m.pbis.length}件（完了 ${m.donePbis}件）`,
    `- 計画: ${m.plannedSp} SP${m.unpointed ? `（SP 未設定 ${m.unpointed}件）` : ""}`,
    `- 今回のベロシティ（完了した PBI の SP）: ${m.completedSp} SP`,
    `- 前回のベロシティ: ${previous.trim() ? `${previous.trim()} SP` : "（記入）"}`,
    "",
    "### PBI 一覧",
    "",
    "| # | PBI | SP | 状態 | タスク完了 |",
    "| --- | --- | --- | --- | --- |",
  );
  for (const p of m.pbis)
    out.push(
      `| ${ref(p.number)} | ${cell(p.title)} | ${spText(p.sp)} | ${statusText(p)} | ${p.taskDone}/${p.taskTotal} |`,
    );
  out.push("", "### デモゴールと受け入れ基準", "");
  for (const p of m.pbis) {
    out.push(`#### ${ref(p.number)} ${p.title}（${spText(p.sp)} SP）`, "");
    out.push(
      p.goal || "（PBI 本文に「ユーザーに提供する体験」がありません）",
      "",
    );
  }
  out.push("### 残ったタスク", "");
  if (!m.remainingTasks) out.push("なし", "");
  for (const p of m.pbis) {
    if (!p.remaining.length) continue;
    out.push(`#### ${ref(p.number)} ${p.title}`, "");
    for (const t of p.remaining) {
      const reason = (reasons.get(t.id) || "").trim();
      out.push(
        `- ${ref(t.number)} ${cell(t.title)}（${taskMeta(t)}）— 理由: ${reason ? cell(reason) : "（記入）"}`,
      );
    }
    out.push("");
  }
  return out.join("\n").trimEnd() + "\n";
}

const escHtml = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const lines = (s) => escHtml(s).replace(/\n/g, "<br>");

/** スライドに貼ると表になる HTML（クリップボード用。画面には挿入しない）。 */
export function reviewHtml(m, { previous = "", reasons = new Map() } = {}) {
  const rows = m.pbis
    .map(
      (p) =>
        `<tr><td>${escHtml(ref(p.number))}</td><td>${escHtml(p.title)}</td><td>${escHtml(spText(p.sp))}</td><td>${escHtml(statusText(p))}</td><td>${p.taskDone}/${p.taskTotal}</td></tr>`,
    )
    .join("");
  const goals = m.pbis
    .map(
      (p) =>
        `<h4>${escHtml(`${ref(p.number)} ${p.title}（${spText(p.sp)} SP）`)}</h4><p>${p.goal ? lines(p.goal) : "（PBI 本文に「ユーザーに提供する体験」がありません）"}</p>`,
    )
    .join("");
  const left = m.remainingTasks
    ? `<table border="1"><thead><tr><th>PBI</th><th>タスク</th><th>状態</th><th>理由</th></tr></thead><tbody>${m.pbis
        .flatMap((p) =>
          p.remaining.map(
            (t) =>
              `<tr><td>${escHtml(ref(p.number))}</td><td>${escHtml(`${ref(t.number)} ${t.title}`)}</td><td>${escHtml(taskMeta(t))}</td><td>${lines((reasons.get(t.id) || "").trim())}</td></tr>`,
          ),
        )
        .join("")}</tbody></table>`
    : "<p>なし</p>";
  return `<h2>${escHtml(heading(m))}</h2><ul><li>PBI: ${m.pbis.length}件（完了 ${m.donePbis}件）</li><li>計画: ${m.plannedSp} SP${m.unpointed ? `（SP 未設定 ${m.unpointed}件）` : ""}</li><li>今回のベロシティ: ${m.completedSp} SP</li><li>前回のベロシティ: ${previous.trim() ? `${escHtml(previous.trim())} SP` : "（記入）"}</li></ul><h3>PBI 一覧</h3><table border="1"><thead><tr><th>#</th><th>PBI</th><th>SP</th><th>状態</th><th>タスク完了</th></tr></thead><tbody>${rows}</tbody></table><h3>デモゴールと受け入れ基準</h3>${goals}<h3>残ったタスク</h3>${left}`;
}

const el = (tag, props = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props))
    if (k === "class") node.className = v;
    else if (k in node) node[k] = v;
    else node.setAttribute(k, v);
  node.append(...children.filter((c) => c !== null && c !== undefined));
  return node;
};
const link = (url, text) =>
  url
    ? el("a", { href: url, target: "_blank", rel: "noopener noreferrer" }, text)
    : document.createTextNode(text);

/**
 * まとめを dialog の中へ描く。文字はすべて textContent で入れ、本文の HTML は解釈しない。
 * @param {HTMLElement} root
 * @param {ReturnType<typeof reviewModel>} m
 * @param {{previous: {value: string}, reasons: Map<string,string>}} notes 人が書く欄（タブの中だけ）
 */
export function renderReview(root, m, notes) {
  const stat = (label, value, hint = "") =>
    el(
      "div",
      { class: "review-stat" },
      el("span", { class: "review-stat-label" }, label),
      el("strong", {}, value),
      hint ? el("span", { class: "review-stat-hint" }, hint) : null,
    );
  const previous = el("input", {
    id: "review-previous",
    type: "text",
    inputMode: "decimal",
    autocomplete: "off",
    value: notes.previous.value,
    placeholder: "例: 12",
  });
  previous.addEventListener("input", () => {
    notes.previous.value = previous.value;
  });
  const stats = el(
    "div",
    { class: "review-stats" },
    stat("PBI", `${m.pbis.length}件`, `完了 ${m.donePbis}件`),
    stat(
      "計画",
      `${m.plannedSp} SP`,
      m.unpointed ? `SP 未設定 ${m.unpointed}件` : "",
    ),
    stat("今回のベロシティ", `${m.completedSp} SP`, "完了した PBI の SP"),
    el(
      "label",
      { class: "review-stat review-previous" },
      el("span", { class: "review-stat-label" }, "前回のベロシティ"),
      el("span", { class: "review-previous-input" }, previous, " SP"),
    ),
  );
  const table = el(
    "table",
    { class: "review-table" },
    el(
      "thead",
      {},
      el(
        "tr",
        {},
        ...["#", "PBI", "SP", "状態", "タスク完了"].map((h) =>
          el("th", { scope: "col" }, h),
        ),
      ),
    ),
    el(
      "tbody",
      {},
      ...m.pbis.map((p) =>
        el(
          "tr",
          { "data-review-pbi": p.id },
          el("td", {}, link(p.url, ref(p.number))),
          el("td", {}, p.title),
          el(
            "td",
            { class: p.sp === null ? "review-unset" : "" },
            spText(p.sp),
          ),
          el("td", {}, statusText(p)),
          el("td", {}, `${p.taskDone}/${p.taskTotal}`),
        ),
      ),
    ),
  );
  const goals = el(
    "div",
    { class: "review-goals" },
    ...m.pbis.map((p) =>
      el(
        "section",
        { class: "review-goal" },
        el("h4", {}, `${ref(p.number)} ${p.title}`),
        el(
          "p",
          { class: p.goal ? "" : "review-unset" },
          p.goal || "PBI 本文に「ユーザーに提供する体験」がありません",
        ),
      ),
    ),
  );
  const remaining = m.remainingTasks
    ? el(
        "ul",
        { class: "review-remaining" },
        ...m.pbis.flatMap((p) =>
          p.remaining.map((t) => {
            const reason = el("input", {
              type: "text",
              autocomplete: "off",
              value: notes.reasons.get(t.id) || "",
              placeholder: "残った理由",
              "aria-label": `${ref(t.number)} が残った理由`,
              "data-review-reason": t.id,
            });
            reason.addEventListener("input", () => {
              if (reason.value) notes.reasons.set(t.id, reason.value);
              else notes.reasons.delete(t.id);
            });
            return el(
              "li",
              {},
              el(
                "div",
                { class: "review-task" },
                el("span", { class: "review-task-pbi" }, ref(p.number)),
                link(t.url, `${ref(t.number)} ${t.title}`),
                el("span", { class: "review-task-meta" }, taskMeta(t)),
              ),
              reason,
            );
          }),
        ),
      )
    : el("p", { class: "review-unset" }, "残ったタスクはありません");
  root.replaceChildren(
    stats,
    el("h3", {}, "PBI 一覧"),
    table,
    el("h3", {}, "デモゴールと受け入れ基準"),
    goals,
    el("h3", {}, `残ったタスク（${m.remainingTasks}件）`),
    remaining,
  );
}
