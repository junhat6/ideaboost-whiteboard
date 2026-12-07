"use strict";
/* Same-origin authenticated API only. Never accepts, persists, or exposes GitHub tokens. */
(() => {
  const messages = {
    ai_not_configured: "AI のキーが置かれていないため、AI は使えません。",
    ai_daily_limit:
      "今日の AI の回数（チーム全体）を使い切りました。明日もう一度押してください。",
    ai_busy: "AI が混み合っています。少し待ってから押してください。",
    ai_failed:
      "AI の結果を受け取れませんでした。少し待ってから押してください。",
    ai_incomplete:
      "AI の結果が途中で切れました。少し待ってから押してください。",
    retro_conflict:
      "3 行が別の日に作り直されています。まとめを開き直してください。",
    work_trace_outcome_unresolved:
      "保存結果が不明です。再送せず、開き直して確かめてください。",
    project_items_unavailable:
      "GitHub Projectの項目と共有手動順を確認できませんでした。「最新を取得」で再取得してください。",
    pagination_error:
      "GitHub Projectの一覧を最後まで確認できませんでした。「最新を取得」で再取得してください。",
    project_order_unavailable:
      "GitHub Projectの共有手動順を確認できませんでした。旧優先順位には切り替えません。「最新を取得」で再取得してください。",
    scope_not_public: "公開範囲を確認できません。表示を停止しました。",
    sign_in_required: "許可されたチームアカウントでログインし直してください。",
    github_not_configured: "GitHub Appの接続設定がまだ完了していません。",
    github_auth_failed: "GitHub Appの認証を確認できません。",
    mutation_outcome_unresolved:
      "保存結果が未確定のため、このIssueの保存を停止しています。GitHubの状態を管理者が確認する必要があります。",
    request_already_processed:
      "この保存要求は処理済みです。最新を取得してから改めて編集してください。",
    mutation_queue_full:
      "保存要求が混み合っています。最新を取得し、時間をおいて操作してください。",
    mutation_ledger_capacity:
      "保存履歴が上限に達しました。管理者に確認してください。",
    conflict: "他の更新と競合しました。最新を取得してから編集してください。",
    lane_order_changed:
      "同じ間に別の並べ替えがあり、優先順が想定と違います。「最新を取得」で確認してください。",
    comment_not_owned:
      "このコメントはあなたがボードから投稿したものではないため、ここでは直せません。",
    comment_out_of_scope:
      "このIssueのコメントとして見つかりません（削除された可能性があります）。最新を取得してください。",
    reaction_not_owned:
      "このリアクションはあなたがボードから付けたものではないため、ここでは外せません。",
    reaction_capacity:
      "このリアクションをボードから付けられる人数の上限に達しています。",
    comment_conflict:
      "GitHub上でこのコメントが先に直されていました。一覧に最新の本文を出しました。",
    lane_at_edge: "表示中の PBI の端です。これ以上は動かせません。",
    lane_move_pbi_only: "優先順を動かせるのは PBI だけです。",
    lane_archived:
      "Project でアーカイブ済みの PBI とは入れ替えられません。GitHub Project で確認してください。",
    issue_not_in_project:
      "この PBI は GitHub Project に無いため、優先順を動かせません。",
    issue_not_in_project_status:
      "Project外の親PBIのStatusはここでは変更できません。",
    assignee_not_assignable:
      "このリポジトリに割り当てできない担当者が含まれています。",
    invalid_private_key: "GitHub Appの接続設定を確認してください。",
    parent_not_pbi:
      "付け替え先が GitHub Project にある PBI ではありません。「最新を取得」で確認してください。",
    parent_closed: "閉じた PBI の下へは付け替えられません。",
    parent_work_only: "親 PBI を付け替えられるのはタスクだけです。",
    milestone_closed:
      "閉じた Sprint（milestone）には入れられません。「最新を取得」で確認してください。",
    milestone_not_found:
      "選んだ Sprint（milestone）が GitHub にありません。「最新を取得」で確認してください。",
    invalid_milestone:
      "Sprint（milestone）を確認できません。「最新を取得」で確認してください。",
    parent_detached:
      "前の PBI から外れましたが、新しい PBI に付いていません（いまは親なし）。再送せず「最新を取得」で確かめ、GitHub で親を付けてください。",
  };
  // 前提の親が分からないまま「親なし」として送らない（fail closed）。
  function expectedParent(baseline) {
    const n = baseline?.parentNumber;
    if (n === null || (Number.isSafeInteger(n) && n > 0)) return n;
    throw new Error("親 PBI を確認できません。最新を取得してください。");
  }
  // Sprint の付け替え（#186）も、開いたときの milestone が分からないまま「なし」として送らない。
  function expectedMilestone(baseline) {
    const m = baseline?.milestone;
    if (m === null) return null;
    if (Number.isSafeInteger(m?.number) && m.number > 0) return m.number;
    throw new Error("Sprint を確認できません。最新を取得してください。");
  }
  let connecting = null,
    connected = false;
  async function request(path, options = {}) {
    let response;
    try {
      response = await fetch(
        new URL(path.replace(/^\//, ""), new URL(".", location.href)),
        {
          credentials: "same-origin",
          cache: "no-store",
          signal: AbortSignal.timeout(45000),
          ...options,
          headers: { Accept: "application/json", ...options.headers },
        },
      );
    } catch (cause) {
      const e = new Error(
        options.method === "POST"
          ? "通信が途切れ、保存結果が不明です。再送せず「最新を取得」で確認してください。"
          : cause.name === "TimeoutError"
            ? "GitHubの応答が制限時間内に届きませんでした。もう一度読み込んでください。"
            : "GitHub連携サーバーに接続できません。通信状態を確認して、もう一度読み込んでください。",
      );
      e.ambiguous = options.method === "POST";
      throw e;
    }
    let data;
    try {
      data = await response.json();
    } catch {
      const e = new Error(
        "連携サーバーの応答を確認できません。最新を取得してください。",
      );
      e.ambiguous = options.method === "POST";
      throw e;
    }
    if (!response.ok || data.ok === false || data.partial || data.ambiguous) {
      const e = new Error(
        data.error === "parent_detached"
          ? messages.parent_detached
          : data.partial
            ? "一部の変更はGitHubに反映されています。元Issueを確認し、最新を取得してください。"
            : data.error === "mutation_outcome_unresolved"
              ? messages.mutation_outcome_unresolved
              : data.ambiguous
                ? "保存結果が不明です。再送せず、最新を取得してください。"
                : messages[data.error] ||
                  `GitHub連携の処理を確認できません（${response.status}）。最新を取得してください。`,
      );
      if (data.error === "scope_not_public") connected = false;
      e.code = data.error === "conflict" ? "CONFLICT" : data.error;
      e.serverError = data.error;
      e.httpStatus = response.status;
      e.partial = !!data.partial;
      e.ambiguous = !!data.ambiguous;
      e.latestBoard = data.board || null;
      e.latestIssue = data.issue || null;
      // コメント編集の競合（#184）で GitHub 上の最新のコメント。
      e.latestComment = data.comment || null;
      // 部分保存で済んでいない段の名前（PBI からのタスク作成、ADR 025）。
      e.failed = Array.isArray(data.failed) ? data.failed : [];
      throw e;
    }
    return data;
  }
  window.Whiteboard.connectApi = async function (base = "") {
    if (base && new URL(base, location.href).origin !== location.origin)
      throw new Error("同じSite内の接続先のみ利用できます。");
    if (connected) return;
    if (connecting) return connecting;
    connecting = (async () => {
      window.Whiteboard.beginConnection();
      const [health, firstBoard] = await Promise.all([
        request("/api/health").then((health) => {
          if (!health.configured)
            throw new Error(messages.github_not_configured);
          return health;
        }),
        request("/api/board", { headers: { "X-Board-Snapshot": "1" } }),
      ]);
      // 会議まとめ等の補助機能が公開モードを判別するための表示用属性。認可には使わない。
      document.documentElement.dataset.accessMode =
        health.accessMode === "public-temporary" ? "public-temporary" : "team";
      let initialBoard = firstBoard;
      let latest = null,
        activeMilestone = "",
        activeClosed = false;
      await window.Whiteboard.setAdapter({
        label:
          health.accessMode === "public-temporary"
            ? "公開編集・GitHub接続済み"
            : "GitHub接続済み",
        async load(options) {
          let requestedMilestone = activeMilestone;
          if (options && Object.hasOwn(options, "milestone")) {
            const value = String(options.milestone ?? "");
            if (value && !/^[1-9]\d{0,8}$/.test(value))
              throw new Error("マイルストーンを確認してください。");
            requestedMilestone = value;
          }
          // The first board is the default open-only read; a recent-closed
          // preference always needs its own fresh read.
          const requestedClosed =
            options && Object.hasOwn(options, "closed")
              ? options.closed === true
              : activeClosed;
          const params = new URLSearchParams();
          if (requestedMilestone) params.set("milestone", requestedMilestone);
          if (requestedClosed) params.set("closed", "recent");
          const query = params.toString();
          const loaded =
            (!requestedClosed && initialBoard) ||
            (await request("/api/board" + (query ? "?" + query : "")));
          initialBoard = null;
          activeMilestone = requestedMilestone;
          activeClosed = requestedClosed;
          latest = loaded;
          return latest;
        },
        // 詳細の Sprint 選択（#186）の候補。開いた milestone だけ。
        async loadMilestones() {
          const data = await request("/api/milestones");
          if (
            !Array.isArray(data.milestones) ||
            data.milestones.some(
              (m) =>
                !Number.isSafeInteger(m?.number) ||
                m.number < 1 ||
                typeof m.title !== "string",
            )
          )
            throw new Error("Sprint の一覧を確認できません。");
          return data.milestones;
        },
        async loadCurrentSprint() {
          return request("/api/current-sprint");
        },
        // Issue に紐づかない作業中の PR（2026-12-07）。読み取りだけ。
        async loadOpenWork() {
          return request("/api/open-work");
        },
        // Idea Boost の利用の数（ADR 030）。PostHog の送り先が送った日ごとの数。読めなければ 503。
        async loadGoalCounts() {
          return request("/api/goal-counts");
        },
        // 前回のベロシティ（終わった Sprint の完了 PBI の SP 合計）。読めなければ 503。
        async loadVelocity() {
          return request("/api/velocity");
        },
        ...(health.storyPoints === true
          ? {
              async loadStoryPoints(pbis) {
                if (!pbis.length) return { values: {} };
                return request(
                  "/api/story-points?issues=" +
                    pbis.map((p) => p.number).join(","),
                );
              },
            }
          : {}),
        async loadPullRequests(number, after = null) {
          return request(
            `/api/issues/${number}/pull-requests` +
              (after ? "?after=" + encodeURIComponent(after) : ""),
          );
        },
        async loadComments(number, page = 1) {
          return request(`/api/issues/${number}/comments?page=${page}`);
        },
        async postComment(number, body, requestId) {
          return request(`/api/issues/${number}/comments`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ body, requestId }),
          });
        },
        // 自分がボードから投稿したコメントを直す（#184）。Issue ごとの DO を通る。updatedAt は開いたときの値。
        async editComment(number, id, body, updatedAt, requestId) {
          if (!Number.isSafeInteger(id) || id < 1)
            throw new Error(
              "コメントを確認できません。最新を取得してください。",
            );
          return request(`/api/issues/${number}/comments/${id}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ body, requestId, updatedAt }),
          });
        },
        // コメントのリアクションの付け外し（#232）。Issue ごとの DO を通り、利用者ごとに記録する。
        // 匿名（public-temporary）は全員が同じ主体なので出さない（サーバーも 401 で止める）。
        // 作業の跡（2026-12-07）。PR の推定の直し・押したときだけの AI の推定・振り返りの 3 行。
        // ログイン必須（チームモード）でだけ出す（公開モードはサーバーも 404）。GitHub には書かない。
        ...(health.accessMode === "public-temporary"
          ? {}
          : {
              async loadWorkTrace() {
                return request("/api/work-trace");
              },
              async saveWorkLink(pr, pbi) {
                return request("/api/work-trace/link", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ pr, pbi }),
                });
              },
              async guessWorkLinks() {
                return request("/api/work-trace/guess", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: "{}",
                  signal: AbortSignal.timeout(60000),
                });
              },
              async loadRetro(milestone) {
                return request(
                  `/api/work-trace/retro?milestone=${encodeURIComponent(milestone)}`,
                );
              },
              async makeRetro(milestone, facts) {
                return request("/api/work-trace/retro", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ milestone, facts }),
                  signal: AbortSignal.timeout(60000),
                });
              },
              async setRetroVerdict(milestone, day, index, verdict) {
                return request("/api/work-trace/retro/verdict", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ milestone, day, index, verdict }),
                });
              },
            }),
        ...(health.accessMode === "public-temporary"
          ? {}
          : {
              async reactComment(number, id, content, on, requestId) {
                if (!Number.isSafeInteger(id) || id < 1)
                  throw new Error(
                    "コメントを確認できません。最新を取得してください。",
                  );
                return request(
                  `/api/issues/${number}/comments/${id}/reactions`,
                  {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ content, on, requestId }),
                  },
                );
              },
            }),
        // PBI を親にした Task を作る（ADR 025）。PBI ごとの DO を通る。サーバーは GitHub を数回
        // 続けて呼ぶので長く待ち、待ちきれなければ結果不明（request が ambiguous にする）。
        async createTask(pbi, body) {
          if (!Number.isSafeInteger(pbi) || pbi < 1)
            throw new Error("PBIを確認できません。最新を取得してください。");
          return request(`/api/issues/${pbi}/tasks`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(90000),
          });
        },
        // ツールバーから付箋を経ずに PBI を作る（#225、ADR 027）。下書きごとの DO を通る。待ち方は
        // ＋タスクと同じ（GitHub を数回続けて呼ぶので長く待ち、待ちきれなければ結果不明）。
        async createPbi(draftId, body) {
          if (
            typeof draftId !== "string" ||
            !/^d_[a-z0-9]{16,32}$/.test(draftId)
          )
            throw new Error("下書きを確認できません。開き直してください。");
          return request(`/api/pbi-drafts/${draftId}/issue`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(90000),
          });
        },
        // PBI の優先順を 1 つ動かす（ADR 023）。expectedOrder は表示中の PBI の順（Project 内のものだけ）。
        async moveLane({ number, direction, expectedOrder, requestId }) {
          if (!Number.isSafeInteger(number) || number < 1)
            throw new Error("PBIを確認できません。最新を取得してください。");
          const data = await request(`/api/issues/${number}/position`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ direction, expectedOrder, requestId }),
          });
          if (
            !Array.isArray(data.lanes) ||
            data.lanes.length !== expectedOrder.length
          ) {
            const e = new Error(
              "並べ替えの結果を確認できません。再送せず、最新を取得してください。",
            );
            e.ambiguous = true;
            throw e;
          }
          return data;
        },
        async saveIssue({
          kind,
          id,
          patch,
          expectedRevision,
          expectedStatus,
          baseline,
          requestId,
        }) {
          const old =
            baseline ||
            (kind === "PBI" ? latest?.lanes : latest?.tasks)?.find(
              (i) => i.id === id,
            );
          if (
            !old ||
            !Number.isSafeInteger(old.number) ||
            old.number < 1 ||
            old.nodeId !== id
          )
            throw new Error("Issueを確認できません。最新を取得してください。");
          if (!expectedRevision || expectedRevision !== old.revision) {
            const e = new Error(
              "表示の版が変わりました。最新を取得してください。",
            );
            e.code = "CONFLICT";
            throw e;
          }
          const data = await request(`/api/issues/${old.number}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              ...patch,
              expectedRevision,
              ...(patch.status === "完了" ||
              patch.close === true ||
              patch.reopen === true
                ? {
                    expectedState: old.state,
                    expectedStateReason: old.stateReason ?? null,
                  }
                : {}),
              ...(Object.hasOwn(patch, "estimateHours")
                ? { expectedEstimateHours: baseline?.estimateHours }
                : {}),
              // 親の付け替え（#65）は、画面で見ていた直接の親（番号・親なしは null）を前提に送る。
              ...(Object.hasOwn(patch, "parent")
                ? { expectedParent: expectedParent(baseline) }
                : {}),
              // Sprint（milestone）の付け替え（#186）は、開いたときの milestone 番号（なしは null）を前提に送る。
              ...(Object.hasOwn(patch, "milestone")
                ? { expectedMilestone: expectedMilestone(baseline) }
                : {}),
              ...(Object.hasOwn(patch, "storyPoints")
                ? { expectedStoryPoints: baseline?.storyPoints }
                : {}),
              expectedFingerprint: old.fingerprint,
              expectedStatus:
                expectedStatus === undefined
                  ? (old.status ?? null)
                  : expectedStatus,
              requestId: requestId || crypto.randomUUID(),
            }),
          });
          if (
            !data.issue ||
            data.issue.id !== id ||
            data.issue.number !== old.number ||
            (patch.close === true &&
              (data.issue.state !== "CLOSED" ||
                (old.state === "OPEN" &&
                  data.issue.stateReason !==
                    (patch.closeReason ?? "completed").toUpperCase()))) ||
            (patch.reopen === true && data.issue.state !== "OPEN")
          ) {
            const e = new Error(
              "保存結果を確認できません。再送せず、最新を取得してください。",
            );
            e.ambiguous = true;
            throw e;
          }
          if (data.board) latest = data.board;
          return data.issue;
        },
      });
      connected = true;
      return true;
    })();
    try {
      return await connecting;
    } catch (e) {
      window.Whiteboard.setConnectionError("接続できません：" + e.message);
      throw e;
    } finally {
      connecting = null;
    }
  };
  async function boot() {
    try {
      await window.Whiteboard.connectApi();
    } catch (e) {
      const note = document.querySelector("#scope-note");
      if (note) note.textContent = "GitHub未接続：" + e.message;
      window.Whiteboard.setConnectionError("接続できません：" + e.message);
    }
  }
  if (document.readyState === "loading")
    document.addEventListener("DOMContentLoaded", boot, { once: true });
  else boot();
})();
