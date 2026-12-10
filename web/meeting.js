// 会議まとめ: 利用者が議事録・文字起こしを貼り付けて「AIで整理」を押したときだけ、
// 決定・やること・未決・話題に分けて一枚で見せる。結果は保存しない (再整理は明示操作のみ)。
(() => {
  const $ = (s) => document.querySelector(s);
  const dialog = $("#meeting-dialog");
  const openButton = $("#meeting-open");
  if (!dialog || !openButton) return;
  const form = $("#meeting-form"),
    textarea = $("#meeting-text"),
    run = $("#meeting-run"),
    status = $("#meeting-status"),
    errorBox = $("#meeting-error"),
    result = $("#meeting-result");
  const MESSAGES = {
    meeting_ai_not_configured:
      "AI整理はまだ有効になっていません。管理者の設定をお待ちください。",
    meeting_input_too_long:
      "記録が長すぎます（20万字まで）。分けて貼り付けてください。",
    meeting_digest_in_progress:
      "別の整理を実行中です。終わってからもう一度押してください。",
    meeting_ai_daily_limit:
      "今日のAIの無料枠を使い切りました。毎日9時（日本時間）に戻ります。",
    meeting_ai_budget_unavailable:
      "AIの利用量を確かめられませんでした。少し待ってからもう一度押してください。",
    meeting_ai_busy:
      "AIが混み合っています。少し待ってからもう一度押してください。",
    meeting_ai_incomplete:
      "AIの整理結果を受け取れませんでした。もう一度押すと整理し直します。",
    meeting_ai_failed: "AIの整理に失敗しました。もう一度押すと整理し直します。",
    rate_limited:
      "続けて整理しすぎです。1分ほど待ってからもう一度押してください。",
    not_found: "このモードでは会議まとめを使えません。",
    sign_in_required: "サインインが必要です。",
  };
  const STATE_LABEL = { decided: "結論あり", open: "未決", discussed: "共有" };
  let capabilities = null,
    running = null,
    lastRequest = null,
    timer = null;

  function apiUrl(path) {
    return new URL(path, new URL(".", location.href));
  }
  async function call(path, options = {}) {
    let response;
    try {
      response = await fetch(apiUrl(path), {
        credentials: "same-origin",
        cache: "no-store",
        signal: AbortSignal.timeout(options.timeout || 20000),
        ...options,
        headers: { Accept: "application/json", ...options.headers },
      });
    } catch (cause) {
      const e = new Error(
        cause?.name === "TimeoutError"
          ? "応答が制限時間内に届きませんでした。もう一度押すと整理し直します。"
          : "通信が途切れました。もう一度押すと整理し直します。",
      );
      throw e;
    }
    let data = null;
    try {
      data = await response.json();
    } catch {}
    if (!response.ok || !data || data.ok === false) {
      const code = data?.error;
      throw Object.assign(
        new Error(MESSAGES[code] || "会議まとめを利用できませんでした。"),
        { code },
      );
    }
    return data;
  }

  function syncForm() {
    run.disabled = !!running || !capabilities?.ai || !textarea.value.trim();
  }
  textarea.addEventListener("input", syncForm);

  async function loadCapabilities() {
    if (capabilities) return capabilities;
    status.textContent = "会議まとめを準備しています…";
    try {
      capabilities = await call("api/meetings");
    } catch (error) {
      status.textContent = "";
      showError(error.message, false);
      return null;
    }
    status.textContent = capabilities.ai
      ? ""
      : MESSAGES.meeting_ai_not_configured;
    return capabilities;
  }

  function open() {
    if (document.querySelector("dialog[open]")) return;
    dialog.showModal();
    syncForm();
    loadCapabilities().then(() => {
      syncForm();
      textarea.focus();
    });
  }
  // 閉じた後のフォーカスはネイティブ dialog が起点へ戻す (PBIを開く時に奪わない)。
  openButton.addEventListener("click", open);
  document.addEventListener("keydown", (e) => {
    if (
      e.key?.toLowerCase() !== "m" ||
      e.repeat ||
      e.isComposing ||
      e.metaKey ||
      e.ctrlKey ||
      e.altKey ||
      e.shiftKey ||
      document.querySelector("dialog[open]") ||
      openButton.hidden
    )
      return;
    const writing = (node) =>
      node?.closest?.(
        "input,textarea,select,[role=combobox],[contenteditable],.cm-editor",
      );
    if (writing(e.target) || writing(document.activeElement)) return;
    e.preventDefault();
    open();
  });
  new MutationObserver(() => {
    openButton.hidden =
      document.documentElement.dataset.accessMode === "public-temporary";
    // デイリースクラムの画面（ADR 028）も公開モードでは存在しない。入口も隠す。
    for (const id of ["daily-open", "view-daily"]) {
      const daily = document.getElementById(id);
      if (daily)
        daily.hidden =
          document.documentElement.dataset.accessMode === "public-temporary";
    }
  }).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-access-mode"],
  });

  function pbis() {
    const lanes = window.Whiteboard?.getSnapshot?.().lanes || [];
    return lanes
      .filter((l) => Number.isInteger(l.number))
      .slice(0, 80)
      .map((l) => ({ number: l.number, title: String(l.title || "") }));
  }

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    start();
  });
  $("#meeting-retry").addEventListener("click", () => {
    if (lastRequest) start(lastRequest);
  });

  async function start(request) {
    if (running || !capabilities?.ai) return;
    const body = request || { text: textarea.value, pbis: pbis() };
    lastRequest = body;
    errorBox.hidden = true;
    result.replaceChildren();
    result.setAttribute("aria-busy", "true");
    const began = Date.now();
    const tick = () => {
      const s = Math.round((Date.now() - began) / 1000);
      status.textContent =
        `AIが整理しています… ${s}秒` +
        (s >= 7 ? "（長い記録は1分ほどかかることがあります）" : "");
    };
    tick();
    timer = setInterval(tick, 1000);
    running = call("api/meetings/digest", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      timeout: 180000,
    });
    syncForm();
    try {
      const data = await running;
      status.textContent = "";
      render(data);
    } catch (error) {
      status.textContent = "";
      // 読み取り専用なので再実行は安全だが、AI の 1 日の枠を使うため自動では送らない。
      showError(error.message, true);
    } finally {
      clearInterval(timer);
      running = null;
      result.setAttribute("aria-busy", "false");
      syncForm();
    }
  }

  function showError(message, retry) {
    errorBox.hidden = false;
    errorBox.querySelector("p").textContent = message;
    $("#meeting-retry").hidden = !retry;
  }

  // ---- 描画 (textContent のみ。AI出力を HTML として解釈しない) ----
  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function pbiChips(numbers) {
    const lanes = new Map(
      (window.Whiteboard?.getSnapshot?.().lanes || []).map((l) => [
        l.number,
        l,
      ]),
    );
    const wrap = el("span", "meeting-pbis");
    for (const n of numbers || []) {
      const lane = lanes.get(n);
      const b = el("button", "meeting-pbi", `#${n}`);
      b.type = "button";
      b.dataset.pbi = String(n);
      b.setAttribute(
        "aria-label",
        `PBI #${n} ${lane?.title || ""} をボードで開く`,
      );
      b.title = lane?.title || "";
      wrap.append(b);
    }
    return wrap.childElementCount ? wrap : null;
  }
  function topicRef(digest, index) {
    if (index < 0 || !digest.topics[index]) return null;
    const b = el("button", "meeting-topic-ref", digest.topics[index].title);
    b.type = "button";
    b.dataset.goTopic = String(index);
    return b;
  }
  function column(title, kind, items, renderItem, empty) {
    const section = el("section", `meeting-col meeting-col-${kind}`);
    const h = el("h4", "", title);
    h.append(el("span", "meeting-count", String(items.length)));
    section.append(h);
    if (!items.length) section.append(el("p", "meeting-empty", empty));
    else {
      const ul = el("ul");
      for (const item of items) {
        const li = el("li");
        if (item.topic >= 0) li.dataset.topic = String(item.topic);
        renderItem(li, item);
        ul.append(li);
      }
      section.append(ul);
    }
    return section;
  }
  function meta(li, ...nodes) {
    const row = el("span", "meeting-meta");
    for (const n of nodes) if (n) row.append(n);
    if (row.childElementCount) li.append(row);
  }

  // ---- 「次にやること」から付箋を 1 枚貼る（#271） ----
  // 項目ごとの状態は結果を描き直すまで（=同じ整理結果の間）覚えておく。
  // idle（押せる）| sending | done | unknown（結果不明。押すと棚を読み直して確かめる）
  const noteStates = new WeakMap();
  const NOTE_LABEL = {
    idle: "付箋にする",
    sending: "貼っています…",
    done: "付箋にしました",
    unknown: "棚で確かめる",
  };
  /** 付箋の本文。担当・期限が記録にあれば添え、棚の上限（200 字）に収める。 */
  function noteText(a) {
    const extra = [
      a.owner ? `担当: ${a.owner}` : "",
      a.due ? `期限: ${a.due}` : "",
    ].filter(Boolean);
    const tail = extra.length ? `（${extra.join(" / ")}）` : "";
    const body = String(a.text).replace(/\s+/g, " ").trim();
    const room = 200 - [...tail].length;
    const chars = [...body];
    return (
      (chars.length > room ? chars.slice(0, room - 1).join("") + "…" : body) +
      tail
    );
  }
  function noteButton(a) {
    if (!window.TeamNotes?.canCreate?.()) return null;
    const b = el("button", "quiet-button meeting-to-note");
    b.type = "button";
    const text = noteText(a);
    const paint = (state) => {
      noteStates.set(a, state);
      b.dataset.state = state;
      b.textContent = NOTE_LABEL[state];
      // done・sending でもフォーカスを失わないよう disabled ではなく aria-disabled にする。
      b.setAttribute(
        "aria-disabled",
        String(state === "sending" || state === "done"),
      );
      b.setAttribute(
        "aria-label",
        state === "unknown"
          ? `「${text}」が付箋になったか、棚を読み直して確かめる`
          : `「${text}」を${state === "done" ? "付箋にしました" : "チームの付箋にする"}`,
      );
    };
    paint(noteStates.get(a) || "idle");
    b.addEventListener("click", async () => {
      const state = noteStates.get(a);
      if (state === "sending" || state === "done") return;
      if (state === "unknown") {
        paint("sending");
        b.textContent = "確かめています…";
        const found = await window.TeamNotes.reloadAndFind(text);
        if (found === true) {
          paint("done");
          status.textContent = "棚に付箋がありました。もう一度は貼りません。";
        } else if (found === false) {
          paint("idle");
          status.textContent =
            "棚に見つかりませんでした。もう一度押すと付箋にします。";
        } else {
          paint("unknown");
          status.textContent =
            "棚を読み直せませんでした。少し待ってから確かめてください。";
        }
        return;
      }
      paint("sending");
      const single = a.pbis?.length === 1 ? a.pbis[0] : undefined;
      const outcome = await window.TeamNotes.createFrom({ text, pbi: single });
      if (outcome.ok) {
        paint("done");
        status.textContent = `付箋にしました: ${text}`;
      } else {
        // 失敗・結果不明は自動で再送しない。結果不明は棚の読み直しで人が確かめる。
        paint(outcome.ambiguous ? "unknown" : "idle");
        status.textContent = outcome.message;
      }
    });
    return b;
  }

  function render(data) {
    const { digest } = data;
    errorBox.hidden = true;
    const head = el("header", "meeting-head");
    const kicker = el("p", "meeting-kicker", "貼り付けた記録 · AIによる整理");
    head.append(kicker, el("h3", "meeting-headline", digest.headline));
    if (digest.overview)
      head.append(el("p", "meeting-overview", digest.overview));
    const links = el("div", "meeting-links");
    const copy = el("button", "quiet-button", "Markdownでコピー");
    copy.type = "button";
    copy.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(toMarkdown(data));
        copy.textContent = "コピーしました";
      } catch {
        copy.textContent = "コピーできませんでした";
      }
      setTimeout(() => (copy.textContent = "Markdownでコピー"), 2000);
    });
    links.append(copy);
    head.append(links);

    const columns = el("div", "meeting-columns");
    columns.append(
      column(
        "決まったこと",
        "decided",
        digest.decisions,
        (li, d) => {
          li.append(el("span", "meeting-text", d.text));
          meta(
            li,
            d.needsConfirmation ? el("span", "meeting-flag", "要確認") : null,
            topicRef(digest, d.topic),
          );
        },
        "決まったことは記録にありません。",
      ),
      column(
        "次にやること",
        "actions",
        digest.actions,
        (li, a) => {
          li.append(el("span", "meeting-text", a.text));
          meta(
            li,
            el(
              "span",
              a.owner ? "meeting-owner" : "meeting-owner unassigned",
              a.owner ? a.owner : "担当未定",
            ),
            a.due ? el("span", "meeting-due", a.due) : null,
            pbiChips(a.pbis),
            topicRef(digest, a.topic),
            noteButton(a),
          );
        },
        "やることは記録にありません。",
      ),
      column(
        "未決・持ち越し",
        "open",
        digest.openQuestions,
        (li, q) => {
          li.append(el("span", "meeting-text", q.text));
          meta(li, topicRef(digest, q.topic));
        },
        "未決の事項は記録にありません。",
      ),
    );

    const parts = [head, columns];
    const topics = el("section", "meeting-topics");
    topics.append(el("h4", "", "話題"));
    const grid = el("div", "meeting-topic-grid");
    digest.topics.forEach((t, i) => {
      const card = el("article", "meeting-topic");
      card.dataset.state = t.state;
      card.dataset.topicIndex = String(i);
      card.tabIndex = -1;
      card.id = `meeting-topic-${i}`;
      const top = el("div", "meeting-topic-top");
      top.append(
        el(
          "span",
          `meeting-state meeting-state-${t.state}`,
          STATE_LABEL[t.state],
        ),
        el("h5", "", t.title),
      );
      card.append(top);
      if (t.summary) card.append(el("p", "meeting-summary", t.summary));
      if (t.points.length) {
        const ul = el("ul");
        for (const p of t.points) ul.append(el("li", "", p));
        card.append(ul);
      }
      const chips = pbiChips(t.pbis);
      if (chips) {
        const foot = el("div", "meeting-meta");
        foot.append(chips);
        card.append(foot);
      }
      grid.append(card);
    });
    topics.append(grid);
    parts.push(topics);
    const foot = el(
      "p",
      "meeting-foot",
      `AIが記録から整理した内容です。担当・期限・決定は原文で確認してください。` +
        ` ${data.model || ""} · ${new Date(data.generatedAt).toLocaleString("ja-JP")}`,
    );
    parts.push(foot);
    result.replaceChildren(...parts);
    result.scrollTop = 0;
  }

  // 話題とその決定・やること・未決を相互に強調し、どこから出た話かを辿れるようにする。
  function highlight(index) {
    result
      .querySelectorAll(".is-related")
      .forEach((n) => n.classList.remove("is-related"));
    if (index === null) return;
    result
      .querySelectorAll(
        `[data-topic="${index}"], [data-topic-index="${index}"]`,
      )
      .forEach((n) => n.classList.add("is-related"));
  }
  const topicOf = (node) => {
    const holder = node?.closest?.("[data-topic], [data-topic-index]");
    if (!holder) return null;
    return holder.dataset.topic ?? holder.dataset.topicIndex;
  };
  result.addEventListener("pointerover", (e) => highlight(topicOf(e.target)));
  result.addEventListener("pointerleave", () => highlight(null));
  result.addEventListener("focusin", (e) => highlight(topicOf(e.target)));
  result.addEventListener("click", (e) => {
    const pbi = e.target.closest?.("[data-pbi]");
    if (pbi) {
      dialog.close();
      if (!window.Whiteboard?.openPbi?.(Number(pbi.dataset.pbi))) {
        const toast = $("#announcement");
        if (toast)
          toast.textContent = `PBI #${pbi.dataset.pbi} は現在のボードに表示されていません。`;
      }
      return;
    }
    const go = e.target.closest?.("[data-go-topic]");
    if (go) {
      const card = $(`#meeting-topic-${go.dataset.goTopic}`);
      card?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      card?.focus({ preventScroll: true });
      highlight(go.dataset.goTopic);
    }
  });

  function toMarkdown({ digest }) {
    const lines = [`# ${digest.headline}`, ""];
    if (digest.overview) lines.push(digest.overview, "");
    const section = (title, items, fmt) => {
      if (!items.length) return;
      lines.push(`## ${title}`, "", ...items.map((i) => `- ${fmt(i)}`), "");
    };
    section("決まったこと", digest.decisions, (d) =>
      d.needsConfirmation ? `${d.text}（要確認）` : d.text,
    );
    section("次にやること", digest.actions, (a) =>
      [
        a.text,
        a.owner ? `担当: ${a.owner}` : "担当未定",
        a.due ? `期限: ${a.due}` : "",
        ...a.pbis.map((n) => `#${n}`),
      ]
        .filter(Boolean)
        .join(" / "),
    );
    section("未決・持ち越し", digest.openQuestions, (q) => q.text);
    section(
      "話題",
      digest.topics,
      (t) => `${t.title}（${STATE_LABEL[t.state]}）: ${t.summary}`,
    );
    return lines.join("\n");
  }
})();
