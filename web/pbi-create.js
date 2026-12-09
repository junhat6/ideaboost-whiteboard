"use strict";
/* ツールバーから付箋を経ずに PBI を作る（#225、ADR 027）。
   欄は付箋からの PBI（ADR 019）と同じ。Worker が下書きごとの MutationCoordinator を通して GitHub に作り、
   種類・Project・Status・Sprint を読み直して確かめる。結果不明・部分保存は自動で再送しない。 */
(() => {
  const dialog = document.getElementById("pbi-create-dialog");
  const form = document.getElementById("pbi-create-form");
  const openButton = document.getElementById("pbi-create-open");
  if (!dialog || !form || !openButton) return;
  const ISSUE_BASE = "https://github.com/engineer-first/idea-boost/issues/";
  const TEXT = ["title", "story", "why", "experience", "notes"];
  const OPTIONAL = ["experience", "notes"];
  const REQUIRED = {
    title: "タイトル",
    story: "ユーザーストーリー",
    why: "Why",
  };
  const STEP_NAMES = {
    type: "種類",
    project: "Project への追加",
    status: "Status",
    milestone: "Sprint",
    ...window.TaskPlan?.STEP_NAMES,
  };
  const messages = {
    invalid_title: "タイトルは 1〜256 文字で書いてください。",
    required_story: "ユーザーストーリーを書いてください。",
    required_why: "Why を書いてください。",
    field_too_long: "1 つの欄は 10000 文字までです。",
    milestone_not_found: "選んだ Sprint が見つかりません。選び直してください。",
    milestone_closed: "選んだ Sprint は閉じています。選び直してください。",
    status_option_missing:
      "Project にこの Status がありません。別の Status を選んでください。",
    github_writes_disabled: "この環境では GitHub へ書き込めません。",
    scope_not_public:
      "公開範囲を確認できないため作りませんでした。再読み込みしてください。",
    rate_limited: "操作が多すぎます。少し待ってから作ってください。",
    rate_limit_not_configured: "この環境では PBI を作れません。",
    mutation_queue_full:
      "保存が混み合っています。少し待ってから作ってください。",
    github_request_failed:
      "GitHub が PBI の作成を受け付けませんでした。内容を確かめてもう一度作ってください。",
    sign_in_required: "ログインし直してください。",
    origin_mismatch:
      "このページからの操作として確認できませんでした。再読み込みしてください。",
    ...window.TaskPlan?.messages,
  };
  const AMBIGUOUS =
    "PBI が作られたか確認できません。再送はしていません。二重に作らないよう GitHub で確かめ、作られていなければ再読み込みしてから作り直してください。";
  // 下書きは 1 つ。閉じても、この画面を開いている間は残す（破棄の確認を出さずに済むように）。
  // draftId はサーバーの DO の鍵で、1 つの下書きから PBI は 1 件だけ（押し直しで 2 件目を作らない）。
  let draft = null;
  let busy = false;
  // 部分保存・結果不明の後は、同じ画面から押し直させない。
  let finished = false;

  const field = (name) => form.elements.namedItem(name);
  // SP（#240）。部品・送る形は付箋からの PBI と共通（task-plan.js）。
  const plan = {
    points: field("storyPoints"),
    pointsField: document.getElementById("pbi-create-points-field"),
  };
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
  const newDraftId = () =>
    "d_" + crypto.randomUUID().replace(/-/g, "").slice(0, 24);

  function read() {
    const values = {};
    for (const name of TEXT) values[name] = field(name).value;
    values.status = field("status").value;
    values.milestone = field("milestone").value;
    values.storyPoints = field("storyPoints").value;
    return values;
  }

  // Sprint の候補。「Sprint なし」と開いた milestone。読めないうちは今の値だけを残し、理由を添える。
  function fillMilestones(selected) {
    const select = field("milestone");
    const note = document.getElementById("pbi-create-milestone-note");
    const { list, loading, error } = window.Whiteboard?.pbiMilestones?.() || {
      list: null,
    };
    const options = [new Option("Sprint なし", "")];
    for (const m of list || [])
      options.push(new Option(m.title || `#${m.number}`, String(m.number)));
    select.replaceChildren(...options);
    const want = String(selected ?? "");
    if (want && !select.querySelector(`option[value="${CSS.escape(want)}"]`)) {
      // 候補を読む前に初期値が決まっていれば、番号だけで残す（読み終われば題に置き換わる）。
      if (!list) select.append(new Option(`Sprint #${want}`, want));
    }
    select.value = select.querySelector(`option[value="${CSS.escape(want)}"]`)
      ? want
      : "";
    // 初期値の Sprint（絞り込み中の閉じた Sprint など）が候補に無ければ、黙って外さずに理由を出す。
    const dropped = !!list && !!want && select.value !== want;
    note.textContent = list
      ? dropped
        ? `Sprint #${want} は開いていないため、Sprint なしにしました。`
        : ""
      : loading || !error
        ? "Sprint の候補を読み込み中です。"
        : "Sprint の候補を読めません。Sprint なしで作るか、後で詳細から付けてください。";
  }

  function write(values) {
    for (const name of TEXT) field(name).value = values[name] ?? "";
    field("status").value = values.status || "未整理";
    if (!field("status").value) field("status").value = "未整理";
    window.TaskPlan?.fillPoints(plan, values.storyPoints);
    fillMilestones(values.milestone);
  }

  function showError(text, link) {
    const box = document.getElementById("pbi-create-error");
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

  function sync() {
    const submit = document.getElementById("pbi-create-submit");
    submit.disabled = busy || finished || !!draft?.ambiguous;
    submit.textContent = busy ? "作成中…" : "PBI を作る";
    if (busy) dialog.setAttribute("aria-busy", "true");
    else dialog.removeAttribute("aria-busy");
  }

  function open() {
    if (dialog.open || openButton.hidden || document.fullscreenElement) return;
    if (document.querySelector("dialog[open]")) return;
    // 作成中に開き直して書き足すと、結果が返ったときに書き足しが消える。終わるまで開かない。
    if (busy) {
      window.Whiteboard?.announce?.(
        "PBI を作成中です。終わってから開いてください。",
      );
      return;
    }
    if (!draft) {
      const milestone = window.Whiteboard?.defaultPbiMilestone?.();
      draft = {
        id: newDraftId(),
        values: {
          status: "未整理",
          milestone: milestone ? String(milestone) : "",
        },
      };
    }
    finished = false;
    write(draft.values);
    for (const node of form.querySelectorAll("[aria-invalid]"))
      node.removeAttribute("aria-invalid");
    if (draft.ambiguous)
      showError(AMBIGUOUS, { label: "GitHub の Issue 一覧", href: ISSUE_BASE });
    else if (window.Whiteboard?.isSample?.())
      showError("サンプル表示です。PBI は作られません。");
    else showError("");
    sync();
    dialog.showModal();
    field("title").focus();
  }

  function close() {
    if (!dialog.open) return;
    if (draft && !busy && !finished) draft.values = read();
    dialog.close();
  }

  // 閉じた後に結果が返ったら、画面下の通知に出す。
  function report(text, link) {
    if (dialog.open) return showError(text, link);
    window.Whiteboard?.announce?.(text);
  }

  async function submit() {
    if (busy || finished || !draft || draft.ambiguous) return;
    const values = read();
    for (const node of form.querySelectorAll("[aria-invalid]"))
      node.removeAttribute("aria-invalid");
    const missing = Object.keys(REQUIRED).filter((k) => !values[k].trim());
    if (missing.length) {
      for (const k of missing) field(k).setAttribute("aria-invalid", "true");
      showError(
        "必須の欄を書いてください: " +
          missing.map((k) => REQUIRED[k]).join("、"),
      );
      field(missing[0]).focus();
      return;
    }
    if (window.Whiteboard?.isSample?.()) {
      showError("サンプル表示です。PBI は作られません。");
      return;
    }
    const sent = draft;
    sent.values = values;
    const body = {
      requestId: crypto.randomUUID(),
      draftId: sent.id,
      title: values.title,
      status: values.status,
      story: values.story,
      why: values.why,
    };
    for (const k of OPTIONAL) if (values[k].trim()) body[k] = values[k];
    // Sprint は選んだときだけ送る（Sprint なしは欄ごと送らない）。
    const milestone = Number(values.milestone);
    if (Number.isSafeInteger(milestone) && milestone > 0)
      body.milestone = milestone;
    // SP は選んだときだけ送る（未設定は今までと同じ要求、#240）。
    Object.assign(body, window.TaskPlan?.pointsBody(plan, values.storyPoints));
    busy = true;
    showError("");
    sync();
    let issue = null;
    let warning = "";
    try {
      const pending = window.Whiteboard?.createPbi?.(sent.id, body);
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
          e.serverError === "draft_already_issued"
            ? "（この下書きからは前に作っていました。新しくは作っていません）"
            : e.serverError === "partial_issue"
              ? "ただし次が済んでいません。再送はしないので、GitHub で直してください: " +
                (e.failed || []).map((x) => STEP_NAMES[x] || x).join("、") +
                "。"
              : `ただし Project・Status・Sprint${window.TaskPlan?.unverified(body) ?? ""} が反映されたか確かめられませんでした。GitHub で確かめてください。`;
      } else if (e.ambiguous) {
        // 作られていれば、同じ下書きを別の requestId で送っても DO が止める。画面でも押させない。
        sent.ambiguous = true;
        report(AMBIGUOUS, { label: "GitHub の Issue 一覧", href: ISSUE_BASE });
      } else {
        report(
          messages[e.serverError] ||
            "PBI を作れませんでした。内容を確かめてください。",
        );
      }
    } finally {
      busy = false;
      sync();
      // 作成中に届いた Sprint 候補を、開いたままのダイアログへ反映する（選んでいる値は残す）。
      if (dialog.open && !issue) fillMilestones(field("milestone").value);
    }
    if (!issue) return;
    // 作れた（部分保存を含む）。下書きを消し、次に開くときは新しい下書きにする。
    if (draft === sent) draft = null;
    const label = `PBI #${issue.number} を作りました。`;
    if (warning) {
      if (dialog.open) {
        finished = true;
        sync();
        showError(label + warning, {
          label: `#${issue.number}`,
          href: href(issue),
        });
      } else window.Whiteboard?.announce?.(label + warning);
    } else if (dialog.open) dialog.close();
    // 読み直してから、作った PBI の行を表示範囲に入れてフォーカスする。
    let shown = false;
    try {
      // 作成前に始まった自動の再取得を使い回すと、まだ新しい PBI が無い。出なければ 1 回だけ読み直す。
      for (let i = 0; i < 2 && !shown; i++) {
        await window.Whiteboard?.refreshAfterNoteIssue?.();
        // 部分保存の説明を読んでいる間はフォーカスを奪わない（読み直しは 1 回だけ）。
        if (dialog.open) break;
        shown = !!window.Whiteboard?.revealPbi?.(issue.number);
      }
    } catch {
      /* 読み直しの失敗は通常の同期の表示に任せる */
    }
    if (warning) return;
    window.Whiteboard?.announce?.(
      shown
        ? label
        : `${label}まだボードに出ていないため、行には移っていません（Sprint の絞り込みの外か、読み直しの途中です）。`,
    );
    if (!shown) {
      const active = document.activeElement;
      if (!active || active === document.body) openButton.focus();
    }
  }

  // 候補を読み終えたら、開いている間だけ選び直す（選んでいる値は残す）。
  function milestonesChanged() {
    if (!dialog.open || busy) return;
    fillMilestones(field("milestone").value);
  }

  openButton.addEventListener("click", open);
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    submit();
  });
  form.addEventListener("keydown", (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      submit();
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
    if (dialog.open) return;
    finished = false;
    // 起点の「＋PBI」へ戻す。その間に人が他へ移っていれば奪わない。
    const active = document.activeElement;
    if (active && active !== document.body && !dialog.contains(active)) return;
    if (!openButton.hidden) openButton.focus();
  });
  document.getElementById("pbi-create-close").onclick = close;
  document.getElementById("pbi-create-cancel").onclick = close;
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
  // B で開く。入力中・IME 変換中・ダイアログ/一覧の表示中・全画面・修飾キー付き・リピートでは反応しない。
  document.addEventListener("keydown", (e) => {
    if (
      e.key?.toLowerCase() !== "b" ||
      e.defaultPrevented ||
      e.repeat ||
      e.isComposing ||
      e.metaKey ||
      e.ctrlKey ||
      e.altKey ||
      e.shiftKey ||
      openButton.hidden ||
      document.fullscreenElement
    )
      return;
    const writing = (node) =>
      node?.closest?.(
        'input,textarea,select,option,[role="combobox"],[role="textbox"],[contenteditable],.cm-editor',
      );
    if (writing(e.target) || writing(document.activeElement)) return;
    const overlays = document.querySelectorAll(
      'dialog[open],[popover]:popover-open,[data-toolbar-popover]:not([hidden]),[role="dialog"],[role="menu"],[role="listbox"]',
    );
    if ([...overlays].some((el) => !el.hidden && el.getClientRects().length))
      return;
    e.preventDefault();
    open();
  });
  window.PbiCreate = { open, milestonesChanged };
})();
