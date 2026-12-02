"use strict";
/* Task を作るときに一緒に決める担当者と見積 h（#194・#196）。
   PBI の「＋タスク」と付箋の「Issue に」で、同じ入力部品・送る形・部分保存の文言を使う
   （片方だけ直して食い違わないよう、ここ 1 か所に置く）。 */
window.TaskPlan = (() => {
  // 詳細の見積時間と同じ選択肢。"" は未設定。
  const HOURS = [0.5, 1, 2, 3, 4, 5, 6, 8, 12];
  // PBI を作るときの SP（#240）。ボードの SP 入力と同じ尺度（estimate-input.js の STORY_POINT_SCALE）。
  const POINTS = [0.1, 1, 2, 3, 5, 8, 13];
  /** 部分保存で済んでいない段の名前。 */
  const STEP_NAMES = {
    assignees: "担当者",
    estimateHours: "見積 h",
    storyPoints: "SP",
  };
  const messages = {
    invalid_estimate_hours: "見積 h を選び直してください。",
    estimate_hours_unavailable:
      "この環境では見積 h を書けません。見積 h を未設定にして作ってください。",
    estimate_hours_not_public:
      "見積 h の欄が公開されていないため書けません。見積 h を未設定にして作ってください。",
    invalid_assignees: "担当者を選び直してください。",
    assignee_not_assignable:
      "選んだ人はこのリポジトリの担当者にできません。選び直してください。",
    invalid_story_points: "SP を選び直してください。",
    story_points_unavailable:
      "この環境では SP を書けません。SP を未設定にして作ってください。",
    story_points_not_public:
      "Story points の欄が公開されていないため書けません。SP を未設定にして作ってください。",
  };

  /**
   * 担当者（ボードの担当者候補、初期値は未割り当て）と見積 h（初期値は未設定）の select を埋める。
   * 見積 h を書けない接続では見積 h の欄を隠す。
   */
  function fill({ assignee, hours, hoursField }, draft) {
    const people = window.Whiteboard?.assigneeOptions?.() || [];
    assignee.replaceChildren(
      new Option("未割り当て", ""),
      ...people.map(
        (a) =>
          new Option(
            a.name && a.name !== a.login ? `${a.name}（${a.login}）` : a.login,
            a.login,
          ),
      ),
    );
    const login = draft.assignee || "";
    if (login && !people.some((a) => a.login === login))
      assignee.append(new Option(login, login));
    assignee.value = login;
    const enabled = !!window.Whiteboard?.hoursEnabled?.();
    hoursField.hidden = !enabled;
    hours.replaceChildren(
      new Option("未設定", ""),
      ...HOURS.map((h) => new Option(`${h}h`, String(h))),
    );
    hours.value =
      enabled && HOURS.map(String).includes(draft.estimateHours)
        ? draft.estimateHours
        : "";
  }

  /** 送る本文に足す欄。選んだときだけ送る（未指定は今までと同じ要求）。 */
  function body({ hoursField }, draft) {
    const out = {};
    if (draft.assignee) out.assignees = [draft.assignee];
    if (draft.estimateHours && !hoursField.hidden)
      out.estimateHours = Number(draft.estimateHours);
    return out;
  }

  /**
   * PBI を作るときの SP（#240、初期値は未設定）。SP を読めない・書けない接続では欄を隠す
   * （隠した欄の値は送らない）。ツールバーの「＋PBI」と付箋からの PBI で同じ部品を使う。
   */
  function fillPoints({ points, pointsField }, value) {
    const enabled = !!window.Whiteboard?.pointsEnabled?.();
    pointsField.hidden = !enabled;
    points.replaceChildren(
      new Option("未設定", ""),
      ...POINTS.map((p) => new Option(`${p} SP`, String(p))),
    );
    points.value =
      enabled && POINTS.map(String).includes(value ?? "") ? value : "";
  }

  /** 送る本文に足す SP。選んだときだけ送る（未設定は今までと同じ要求）。 */
  function pointsBody({ pointsField }, value) {
    return value && !pointsField.hidden ? { storyPoints: Number(value) } : {};
  }

  /** 読み直せず確かめられなかった段に足す名前（例: "・担当者・見積 h"）。 */
  function unverified(sent) {
    return (
      (sent.assignees ? "・担当者" : "") +
      (Object.hasOwn(sent, "estimateHours") ? "・見積 h" : "") +
      (Object.hasOwn(sent, "storyPoints") ? "・SP" : "")
    );
  }

  /* 親 PBI の受け入れ条件（#206）。プランニングで PBI をタスクに分解するとき、済みの条件に重ねて
     作ったり、未達の条件を取りこぼしたりしないよう、Task を作る画面に ✓ / □ で並べる。
     未の条件を押すと作業完了条件に「- 文」を書き足し、どの条件のためのタスクかを本文に残す。
     取得済みの本文だけを読み、送る要求の形・GitHub への読み書きは変えない。 */
  const criterionLine = (text) => `- ${text}`;
  const hasCriterion = (field, text) =>
    field.value.split("\n").some((l) => l.trim() === criterionLine(text));

  /**
   * box（hidden で出し入れする要素）に親 PBI の受け入れ条件を描く。親なし・本文を読めていない・
   * チェックの無い PBI では box ごと隠す。
   */
  function criteria(box, parent, acceptance) {
    const number = Number(parent);
    let items = null;
    try {
      items =
        Number.isSafeInteger(number) && number > 0
          ? window.Whiteboard?.goalCheckList?.(number)
          : null;
    } catch {
      items = null;
    }
    box.replaceChildren();
    box.hidden = !items?.length;
    if (box.hidden) return;
    const done = items.filter((c) => c.done).length;
    const head = document.createElement("p");
    head.className = "task-criteria-head";
    const label = document.createElement("span");
    label.className = "note-issue-label";
    label.textContent = `親 PBI #${number} の受け入れ条件`;
    const count = document.createElement("span");
    count.className = "task-criteria-count";
    count.dataset.state = done === items.length ? "complete" : "open";
    count.textContent = `✓ ${done}/${items.length}`;
    count.setAttribute("aria-label", `${items.length} 件中 ${done} 件済み`);
    head.append(label, count);
    const hint = document.createElement("span");
    hint.className = "note-issue-hint";
    hint.textContent = "未の条件を押すと、作業完了条件に書き足します。";
    const list = document.createElement("ul");
    list.className = "task-criteria-list";
    for (const c of items) {
      const li = document.createElement("li");
      li.dataset.check = c.done ? "done" : "open";
      const mark = document.createElement("span");
      mark.className = "task-criteria-mark";
      mark.setAttribute("aria-hidden", "true");
      mark.textContent = c.done ? "✓" : "□";
      const text = document.createElement("span");
      text.className = "task-criteria-text";
      text.textContent = c.text;
      if (c.done) {
        const sr = document.createElement("span");
        sr.className = "goal-checks-label";
        sr.textContent = "済み:";
        li.append(mark, sr, text);
      } else {
        const add = document.createElement("button");
        add.type = "button";
        add.className = "task-criteria-add";
        add.append(mark, text);
        add.onclick = () => {
          if (!hasCriterion(acceptance, c.text)) {
            const v = acceptance.value.replace(/\s+$/, "");
            acceptance.value = (v ? v + "\n" : "") + criterionLine(c.text);
            acceptance.dispatchEvent(new Event("input", { bubbles: true }));
          }
          syncCriteria(box, acceptance);
        };
        li.append(add);
      }
      list.append(li);
    }
    box.append(head, hint, list);
    syncCriteria(box, acceptance);
  }

  /** 作業完了条件を手で書き換えたとき、未の条件の「入っています」を合わせる。 */
  function syncCriteria(box, acceptance) {
    for (const add of box.querySelectorAll(".task-criteria-add")) {
      const text = add.querySelector(".task-criteria-text").textContent;
      const added = hasCriterion(acceptance, text);
      add.dataset.added = added ? "true" : "false";
      add.setAttribute(
        "aria-label",
        `未: ${text}（${added ? "作業完了条件に入っています" : "作業完了条件に足す"}）`,
      );
    }
  }

  return {
    HOURS,
    POINTS,
    STEP_NAMES,
    messages,
    fill,
    body,
    fillPoints,
    pointsBody,
    unverified,
    criteria,
    syncCriteria,
  };
})();
