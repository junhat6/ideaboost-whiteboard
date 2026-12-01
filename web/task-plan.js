"use strict";
/* Task を作るときに一緒に決める担当者と見積 h（#194・#196）。
   PBI の「＋タスク」と付箋の「Issue に」で、同じ入力部品・送る形・部分保存の文言を使う
   （片方だけ直して食い違わないよう、ここ 1 か所に置く）。 */
window.TaskPlan = (() => {
  // 詳細の見積時間と同じ選択肢。"" は未設定。
  const HOURS = [0.5, 1, 2, 3, 4, 5, 6, 8, 12];
  /** 部分保存で済んでいない段の名前。 */
  const STEP_NAMES = { assignees: "担当者", estimateHours: "見積 h" };
  const messages = {
    invalid_estimate_hours: "見積 h を選び直してください。",
    estimate_hours_unavailable:
      "この環境では見積 h を書けません。見積 h を未設定にして作ってください。",
    estimate_hours_not_public:
      "見積 h の欄が公開されていないため書けません。見積 h を未設定にして作ってください。",
    invalid_assignees: "担当者を選び直してください。",
    assignee_not_assignable:
      "選んだ人はこのリポジトリの担当者にできません。選び直してください。",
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

  /** 読み直せず確かめられなかった段に足す名前（例: "・担当者・見積 h"）。 */
  function unverified(sent) {
    return (
      (sent.assignees ? "・担当者" : "") +
      (Object.hasOwn(sent, "estimateHours") ? "・見積 h" : "")
    );
  }

  return { HOURS, STEP_NAMES, messages, fill, body, unverified };
})();
