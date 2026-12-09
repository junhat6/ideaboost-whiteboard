"use strict";
/* PBI からその場で子タスクを作る（ADR 025）。
   Worker が PBI ごとの MutationCoordinator を通して GitHub に作り、種類・親・Project・Status を
   読み直して確かめる。結果不明・部分保存は自動で再送しない。 */
(() => {
  const dialog = document.getElementById("pbi-task-dialog");
  const form = document.getElementById("pbi-task-form");
  if (!dialog || !form) return;
  const ISSUE_BASE = "https://github.com/engineer-first/idea-boost/issues/";
  const OPTIONAL = ["how", "acceptance", "notes"];
  const FIELD_NAMES = { title: "タイトル", why: "Why" };
  // 担当者・見積 h の部品（window.TaskPlan）は index.html で先に読む task-plan.js が前提。
  const STEP_NAMES = {
    type: "種類",
    parent: "親 PBI",
    project: "Project への追加",
    status: "Status",
    ...window.TaskPlan.STEP_NAMES,
  };
  const messages = {
    invalid_title: "タイトルは 1〜256 文字で書いてください。",
    required_why: "Why を書いてください。",
    field_too_long: "1 つの欄は 10000 文字までです。",
    parent_not_pbi:
      "親に選んだ Issue が見つからないか、PBI ではありません。「最新を取得」で確かめてください。",
    parent_closed: "親に選んだ PBI は閉じています。選び直してください。",
    status_option_missing:
      "Project にこの Status がありません。別の Status を選んでください。",
    github_writes_disabled: "この環境では GitHub へ書き込めません。",
    scope_not_public:
      "公開範囲を確認できないため作りませんでした。再読み込みしてください。",
    rate_limited: "操作が多すぎます。少し待ってから作ってください。",
    rate_limit_not_configured: "この環境ではタスクを作れません。",
    mutation_queue_full:
      "保存が混み合っています。少し待ってから作ってください。",
    github_request_failed:
      "GitHub がタスクの作成を受け付けませんでした。内容を確かめてもう一度作ってください。",
    sign_in_required: "ログインし直してください。",
    origin_mismatch:
      "このページからの操作として確認できませんでした。再読み込みしてください。",
    ...window.TaskPlan.messages,
  };
  const AMBIGUOUS =
    "タスクが作られたか確認できません。再送はしていません。二重に作らないよう、GitHub で確かめてください。";
  // PBI ごとの下書き。閉じても、この画面を開いている間は残す（破棄の確認を出さずに済むように）。
  const drafts = new Map();
  // 結果不明になった PBI。同じ画面からは作り直させない（DO 側でも止まる）。
  const blocked = new Set();
  let origin = null; // 開いた PBI の番号（下書きとフォーカスの戻り先）
  let busy = false;
  // 作った（部分保存を含む）後は、同じ画面から押し直して二重に作らない。開き直すと新しい下書き。
  let finished = false;
  // この画面（開いてから閉じるまで）で作ったタスク（#213）。閉じたら消す。
  let made = [];
  const madeBox = document.getElementById("pbi-task-made");

  const field = (name) => form.elements.namedItem(name);
  const href = (issue) =>
    Number.isSafeInteger(issue?.number) &&
    issue.number > 0 &&
    issue.url === ISSUE_BASE + issue.number
      ? issue.url
      : null;
  // 学校のスクラムの記録（SCRUM_SOURCE=board、ADR 032）で作ったものは GitHub の URL を持たない。番号だけで受け取る。
  const created = (issue) =>
    !!href(issue) ||
    (Number.isSafeInteger(issue?.number) &&
      issue.number > 0 &&
      issue.url === null &&
      issue.source === "scrum");

  function openPbis() {
    let lanes = [];
    let visible = [];
    try {
      lanes = window.Whiteboard?.pbiLanes?.() || [];
      visible = window.Whiteboard?.visibleLaneIds?.() || [];
    } catch {
      /* 読めなければ候補なし（開いた PBI だけで作る） */
    }
    const open = lanes.filter(
      (l) =>
        l.type === "PBI" &&
        Number.isSafeInteger(l.number) &&
        l.number > 0 &&
        l.state !== "CLOSED",
    );
    const shown = new Set(visible);
    return {
      shown: open.filter((l) => shown.has(l.id)),
      others: open.filter((l) => !shown.has(l.id)),
    };
  }

  function fillParents(selected) {
    const select = field("parent");
    const { shown, others } = openPbis();
    const groups = [];
    for (const [label, list] of [
      ["ボードに表示中", shown],
      ["その他の PBI", others],
    ]) {
      if (!list.length) continue;
      const group = document.createElement("optgroup");
      group.label = label;
      for (const l of list)
        group.append(new Option(`#${l.number} ${l.title}`, String(l.number)));
      groups.push(group);
    }
    select.replaceChildren(...groups);
    if (!select.querySelector(`option[value="${selected}"]`))
      select.prepend(new Option(`#${selected}`, String(selected)));
    select.value = String(selected);
  }

  // 担当者と見積 h（#194）。入力部品・送る形は付箋からの Task と共通（task-plan.js）。
  const plan = {
    assignee: field("assignee"),
    hours: field("estimateHours"),
    hoursField: document.getElementById("pbi-task-hours-field"),
  };

  function read() {
    const value = (name) => field(name)?.value ?? "";
    return {
      title: value("title"),
      parent: value("parent"),
      status: value("status"),
      assignee: value("assignee"),
      estimateHours: value("estimateHours"),
      why: value("why"),
      how: value("how"),
      acceptance: value("acceptance"),
      notes: value("notes"),
    };
  }

  function write(draft) {
    for (const name of ["title", "why", ...OPTIONAL])
      field(name).value = draft[name] ?? "";
    field("status").value = draft.status || "未整理";
    if (!field("status").value) field("status").value = "未整理";
    fillParents(Number(draft.parent) || origin);
    window.TaskPlan.fill(plan, draft);
    showCriteria();
  }

  // 親 PBI の受け入れ条件（#206）。部品は付箋からの Task と共通（task-plan.js）。
  const criteriaBox = document.getElementById("pbi-task-criteria");
  function showCriteria() {
    window.TaskPlan.criteria(
      criteriaBox,
      field("parent").value,
      field("acceptance"),
    );
  }

  function showError(text, link) {
    const box = document.getElementById("pbi-task-error");
    box.replaceChildren();
    box.hidden = !text;
    if (!text) return;
    box.append(document.createTextNode(text));
    if (link?.href) {
      const a = document.createElement("a");
      a.textContent = link.label;
      a.href = link.href;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.referrerPolicy = "no-referrer";
      box.append(" ", a);
    }
  }

  // 「作って続ける」で作ったタスクを並べる。番号は GitHub の Issue へのリンク（href で確かめた URL だけ）。
  function showMade() {
    madeBox.hidden = !made.length;
    const list = madeBox.querySelector(".task-made-list");
    list.replaceChildren(
      ...made.map(({ issue, title, parent }) => {
        const li = document.createElement("li");
        const url = href(issue);
        const a = document.createElement(url ? "a" : "span");
        a.textContent = `#${issue.number}`;
        if (url) {
          a.href = url;
          a.target = "_blank";
          a.rel = "noopener noreferrer";
          a.referrerPolicy = "no-referrer";
        }
        const text = document.createElement("span");
        text.className = "task-made-title";
        text.textContent = title;
        li.append(a, text);
        if (parent !== origin) {
          const under = document.createElement("span");
          under.className = "task-made-parent";
          under.textContent = `#${parent} の下`;
          li.append(under);
        }
        return li;
      }),
    );
    const last = made.at(-1);
    madeBox.querySelector(".task-made-head").textContent = last
      ? `タスク #${last.issue.number} を作りました。この画面で作ったタスク（${made.length} 件）`
      : "";
  }

  function sync() {
    const submit = document.getElementById("pbi-task-submit");
    const more = document.getElementById("pbi-task-continue");
    const parent = Number(field("parent").value);
    submit.disabled = more.disabled = busy || finished || blocked.has(parent);
    submit.textContent = busy ? "作成中…" : "タスクを作る";
    if (busy) dialog.setAttribute("aria-busy", "true");
    else dialog.removeAttribute("aria-busy");
  }

  function showBlocked() {
    showError(
      "前回の作成の結果を確認できていません。二重に作らないよう、この PBI からは作れません。GitHub で確かめてください。",
      { label: "GitHub の Issue 一覧", href: ISSUE_BASE },
    );
  }

  function open(number) {
    if (!Number.isSafeInteger(number) || number < 1 || dialog.open) return;
    // 作成中に開き直して書き足すと、結果が返ったときに書き足しが消える。終わるまで開かない。
    if (busy) {
      window.Whiteboard?.announce?.(
        "タスクを作成中です。終わってから開いてください。",
      );
      return;
    }
    const draft = drafts.get(number);
    origin = number;
    finished = !!draft?.ambiguous;
    write(
      draft || {
        title: "",
        parent: String(number),
        status: "未整理",
      },
    );
    for (const node of form.querySelectorAll("[aria-invalid]"))
      node.removeAttribute("aria-invalid");
    if (finished || blocked.has(number)) showBlocked();
    else if (window.Whiteboard?.isSample?.())
      showError("サンプル表示です。タスクは作られません。");
    else showError("");
    sync();
    dialog.showModal();
    field("title").focus();
  }

  function close() {
    if (!dialog.open) return;
    if (origin && !busy && !finished) drafts.set(origin, read());
    dialog.close();
  }

  // 閉じた後や別の PBI を開いている間に結果が返ったら、画面下の通知に出す。
  function report(from, text, link) {
    if (dialog.open && origin === from) return showError(text, link);
    window.Whiteboard?.announce?.(text);
  }

  // 作れた後、次のタスクを書けるよう欄を空に戻す。親 PBI と Status は同じ PBI を続けて分解するので残す。
  // 担当者・見積 h はタスクごとに決めるもの（#194）なので残さない（前の人のまま黙って作らないため）。
  // 送信中に書き足された欄は、送った値と違うので消さない。
  function resetForNext(sent) {
    for (const name of [
      "title",
      "why",
      ...OPTIONAL,
      "assignee",
      "estimateHours",
    ]) {
      const node = field(name);
      if (node && node.value === sent[name]) node.value = "";
    }
    window.TaskPlan.syncCriteria(criteriaBox, field("acceptance"));
    for (const node of form.querySelectorAll("[aria-invalid]"))
      node.removeAttribute("aria-invalid");
  }

  async function submit(keepOpen = false) {
    const parent = Number(field("parent").value);
    if (busy || finished || !origin || blocked.has(parent)) return;
    const from = origin;
    const draft = read();
    for (const node of form.querySelectorAll("[aria-invalid]"))
      node.removeAttribute("aria-invalid");
    const missing = ["title", "why"].filter((k) => !draft[k].trim());
    if (missing.length) {
      for (const k of missing) field(k).setAttribute("aria-invalid", "true");
      showError(
        "必須の欄を書いてください: " +
          missing.map((k) => FIELD_NAMES[k]).join("、"),
      );
      field(missing[0]).focus();
      return;
    }
    if (window.Whiteboard?.isSample?.()) {
      showError("サンプル表示です。タスクは作られません。");
      return;
    }
    if (!Number.isSafeInteger(parent) || parent < 1) return;
    const body = {
      requestId: crypto.randomUUID(),
      title: draft.title,
      status: draft.status,
      why: draft.why,
    };
    for (const k of OPTIONAL) if (draft[k].trim()) body[k] = draft[k];
    // 見積 h・担当者は選んだときだけ送る（未指定は今までと同じ要求）。
    Object.assign(body, window.TaskPlan.body(plan, draft));
    drafts.set(from, draft);
    busy = true;
    showError("");
    sync();
    let issue = null;
    let warning = "";
    try {
      const pending = window.Whiteboard?.createTask?.(parent, body);
      if (!pending) throw new Error("unavailable");
      issue = (await pending).issue;
      if (!created(issue)) {
        // 成功の形で番号が読めない。作れたかどうかを示せないので結果不明として止める。
        issue = null;
        throw Object.assign(new Error("invalid"), { ambiguous: true });
      }
    } catch (e) {
      if (e.latestIssue && created(e.latestIssue)) {
        issue = e.latestIssue;
        warning =
          e.serverError === "partial_issue"
            ? "ただし次が済んでいません。再送はしないので、GitHub で直してください: " +
              (e.failed || []).map((x) => STEP_NAMES[x] || x).join("、") +
              "。"
            : `ただし Project・Status・親 PBI${window.TaskPlan.unverified(body)} が反映されたか確かめられませんでした。GitHub で確かめてください。`;
      } else if (e.ambiguous) {
        blocked.add(parent);
        // 作られていれば、親を選び直して同じ内容を別の PBI の下に作ると 2 件になる。この下書きからは
        // 送らせない（文は読めるように残す）。
        drafts.set(from, { ...draft, ambiguous: true });
        if (dialog.open && origin === from) finished = true;
        report(from, AMBIGUOUS, {
          label: "GitHub の Issue 一覧",
          href: ISSUE_BASE,
        });
      } else {
        report(
          from,
          messages[e.serverError] ||
            "タスクを作れませんでした。内容を確かめてください。",
        );
      }
    } finally {
      busy = false;
      sync();
    }
    if (!issue) return;
    // 作れた（部分保存を含む）。下書きを消し、同じ画面からは押し直させない。
    drafts.delete(from);
    // 新しいタスクが早く見えるように静かに読み直す。描き直しで起点のボタンが入れ替わるので、
    // ダイアログを閉じた後でフォーカスが行き場を失っていれば起点へ戻す。
    Promise.resolve(window.Whiteboard?.refreshAfterNoteIssue?.())
      .catch(() => {})
      .then(() => {
        const active = document.activeElement;
        if (!dialog.open && (!active || active === document.body))
          document.querySelector(`[data-task-for-pbi="${from}"]`)?.focus();
      });
    if (warning) {
      const text = `タスク #${issue.number} を作りました。${warning}`;
      if (dialog.open && origin === from) {
        finished = true;
        sync();
        showError(text, { label: `#${issue.number}`, href: href(issue) });
      } else window.Whiteboard?.announce?.(text);
      return;
    }
    if (keepOpen && dialog.open && origin === from) {
      made.push({ issue, title: draft.title, parent });
      resetForNext(draft);
      showMade();
      field("title").focus();
      return;
    }
    if (dialog.open && origin === from) dialog.close();
    window.Whiteboard?.announce?.(
      `#${parent} の下にタスク #${issue.number} を作りました。`,
    );
  }

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    submit();
  });
  form.addEventListener("input", (e) => {
    if (e.target.name === "acceptance")
      window.TaskPlan.syncCriteria(criteriaBox, field("acceptance"));
  });
  form.addEventListener("change", (e) => {
    if (e.target.name !== "parent") return;
    showCriteria();
    // 親を結果不明の PBI に切り替えたら、作らない理由を示す。
    if (finished) return sync();
    if (blocked.has(Number(e.target.value))) showBlocked();
    else showError("");
    sync();
  });
  form.addEventListener("keydown", (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      submit(e.shiftKey);
    }
    // 入力欄・選択の Enter で送らない（IME の確定や暗黙の送信で作ってしまわない）。
    else if (
      e.key === "Enter" &&
      ["INPUT", "SELECT"].includes(e.target.tagName)
    )
      e.preventDefault();
  });
  dialog.addEventListener("cancel", (e) => {
    e.preventDefault();
    close();
  });
  dialog.addEventListener("close", () => {
    // close は後から届く。その間に開き直していれば、開き直した画面の状態を消さない。
    if (dialog.open) return;
    const from = origin;
    origin = null;
    finished = false;
    made = [];
    showMade();
    // 起点の「＋タスク」へ戻す。その間に人が他へ移っていれば奪わない。
    const active = document.activeElement;
    if (active && active !== document.body && !dialog.contains(active)) return;
    document.querySelector(`[data-task-for-pbi="${from}"]`)?.focus();
  });
  document.getElementById("pbi-task-continue").onclick = () => submit(true);
  document.getElementById("pbi-task-close").onclick = close;
  document.getElementById("pbi-task-cancel").onclick = close;
  // 暗幕（dialog の外）のクリックだけで閉じる。
  dialog.addEventListener("click", (e) => {
    if (e.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    if (
      e.clientX < r.left ||
      e.clientX > r.right ||
      e.clientY < r.top ||
      e.clientY > r.bottom
    )
      close();
  });
  window.PbiTask = { open };
})();
