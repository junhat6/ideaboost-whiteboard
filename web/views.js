"use strict";
// 上のタブで問いごとに画面を分ける（2026-12-09、オーナー承認の見本）。
// - 「ながれ」は今までの板そのもの（app.js）。ほかの画面は板と同じ記録（Whiteboard.getSnapshot）から描く。
// - ジャンルと人の絞り込みは全画面で続く。人は板の担当者の絞り込み（#assignee-filter）を正とし、ジャンルは
//   ここで持って板の行（selectedLanes）にも効かせる。
// - 人の入力は増やさない。進み・動きは記録と PR・コミットの跡から作る。
(() => {
  const W = () => window.Whiteboard;
  const $ = (s, root = document) => root.querySelector(s);
  const esc = (v) =>
    String(v ?? "").replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c],
    );
  const f1 = (n) =>
    new Intl.NumberFormat("ja-JP", { maximumFractionDigits: 1 }).format(n);
  const GENRES = [
    ["ハッカソン", "hack"],
    ["アプリ", "app"],
    ["発信", "out"],
    ["その他", "team"],
  ];
  const TABS = [
    ["now", "今"],
    ["plan", "予定"],
    ["pbi", "PBI"],
    ["flow", "ながれ"],
    ["chart", "グラフ"],
    ["people", "ひと"],
    ["review", "レビュー用"],
  ];
  const tabKeys = () => TABS.map(([k]) => k);
  let tab = "now",
    genre = null;
  const extra = { history: null, historyRev: -1, work: null, workAt: 0 };
  // まだ決めていないこと（題が「未決：」の開いた Task）と決めたこと（「決定：」の閉じた Task）の見分け。
  // 読めなければ印を出さず、Task は元の順のまま（PBI の画面はそのまま使える）。
  let dec = null;
  void import("./decisions.js")
    .then((m) => {
      dec = m;
      paint();
    })
    .catch(() => {});

  // ---- 記録の読み方 ----
  const columnOf = (t) => W()?.statusColumn?.(t.status) ?? null;
  const dropped = (t) =>
    t.status === "見送り" ||
    (t.state === "CLOSED" &&
      ["NOT_PLANNED", "DUPLICATE"].includes(t.stateReason));
  const complete = (t) =>
    !dropped(t) &&
    (columnOf(t) === "Done" ||
      (t.state === "CLOSED" && t.stateReason === "COMPLETED"));
  const hours = (t) =>
    typeof t.estimateHours === "number" && Number.isFinite(t.estimateHours)
      ? t.estimateHours
      : 0;
  const subject = (title) => {
    const m = /^(.{1,24}?)(?:：|: )/.exec(title || "");
    return m ? m[1] : title || "";
  };
  const person = () => $("#assignee-filter")?.value || "";

  /** 今の Sprint の PBI と Task（ジャンル・人の絞り込みの後）。 */
  function model() {
    const snap = W()?.getSnapshot?.();
    if (!snap || !Array.isArray(snap.lanes)) return null;
    const sprint = W().currentSprint?.() ?? null;
    const number = sprint?.number ?? W().defaultPbiMilestone?.() ?? null;
    const inSprint = (l) =>
      l.type === "PBI" &&
      (number === null || l.milestone?.number === number) &&
      !W().canceledLane(l);
    const all = snap.lanes.filter(inSprint);
    const who = person();
    const tasksOf = new Map(all.map((l) => [l.id, []]));
    // 見送りで閉じた「決定：」の Task も、決めたこととして Task の下に出す（数・残りには入れない）。
    const decidedOf = new Map(all.map((l) => [l.id, []]));
    for (const t of snap.tasks || [])
      if (!tasksOf.has(t.lane)) continue;
      else if (!dropped(t)) tasksOf.get(t.lane).push(t);
      else if (dec?.isDecision(t)) decidedOf.get(t.lane).push(t);
    const owns = (l) =>
      !who ||
      (l.assignees || []).some((a) => a.login === who) ||
      tasksOf
        .get(l.id)
        .some((t) => (t.assignees || []).some((a) => a.login === who));
    const pbis = all
      .filter((l) => (!genre || (l.genre ?? null) === genre) && owns(l))
      .map((l) => {
        const tasks = tasksOf
          .get(l.id)
          .filter(
            (t) =>
              !who ||
              (t.assignees || []).some((a) => a.login === who) ||
              (!(t.assignees || []).length &&
                (l.assignees || []).some((a) => a.login === who)),
          );
        const total = tasks.reduce((a, t) => a + hours(t), 0);
        const left = tasks
          .filter((t) => !complete(t))
          .reduce((a, t) => a + hours(t), 0);
        const done = tasks.filter(complete).length;
        const waiting = tasks.filter(
          (t) => !complete(t) && columnOf(t) === "Wait",
        );
        const started =
          done > 0 ||
          tasks.some((t) => ["作業中", "レビュー中"].includes(t.status));
        const finished =
          (l.state === "CLOSED" && l.stateReason === "COMPLETED") ||
          (tasks.length > 0 && done === tasks.length);
        return {
          lane: l,
          tasks,
          dropDecided: decidedOf.get(l.id),
          undecided: dec ? dec.undecidedCount(tasks) : 0,
          total,
          left,
          done,
          waiting,
          started,
          finished,
        };
      });
    const people = new Map();
    for (const l of all)
      for (const p of [
        ...(l.assignees || []),
        ...tasksOf.get(l.id).flatMap((t) => t.assignees || []),
      ])
        if (p?.login && !people.has(p.login)) people.set(p.login, p);
    return {
      snap,
      sprint,
      number,
      pbis,
      people: [...people.values()].sort((a, b) =>
        a.login.localeCompare(b.login),
      ),
      points: snap.storyPoints?.values || {},
      source: snap.scope?.source || null,
    };
  }

  // ---- 履歴（記録の events）と跡（PR・コミット）。読めなければ出さない ----
  async function loadExtra(m) {
    const rev = Number(
      /scrum-store:r(\d+)/.exec(m.snap.scope?.viewFilter || "")?.[1],
    );
    if (
      m.source === "scrum" &&
      Number.isFinite(rev) &&
      rev !== extra.historyRev
    ) {
      extra.historyRev = rev;
      try {
        const r = await fetch(
          `api/scrum/history?since=${Math.max(0, rev - 1500)}&limit=1500`,
          { headers: { Accept: "application/json" } },
        );
        const d = r.ok ? await r.json() : null;
        extra.history = Array.isArray(d?.events) ? d.events : null;
      } catch {
        extra.history = null;
      }
      paint();
    }
    if (!W().isSample?.() && Date.now() - extra.workAt > 5 * 60_000) {
      extra.workAt = Date.now();
      try {
        const r = await fetch("api/recent-work", {
          headers: { Accept: "application/json" },
        });
        const d = r.ok ? await r.json() : null;
        extra.work = d?.ok ? d : null;
      } catch {
        extra.work = null;
      }
      paint();
    }
  }
  const storeId = (laneId) => Number(/^scrum-(\d+)$/.exec(laneId || "")?.[1]);
  /** Task がレビュー中（返事待ち）に入った時刻（記録の履歴から）。分からなければ null。 */
  function waitingSince(task) {
    const id = storeId(task.id);
    if (!extra.history || !Number.isFinite(id)) return null;
    let at = null;
    for (const e of extra.history)
      if (e.item === id && (e.field === "status" || e.field === "create")) {
        const v = e.field === "status" ? e.new : e.new?.status;
        at = v === "レビュー中" ? (at ?? e.at) : null;
      }
    return at;
  }
  const daysSince = (at) =>
    Math.max(0, Math.floor((Date.now() - at) / 86400_000));

  // ---- 共通の部品 ----
  const genreKey = (g) => GENRES.find(([n]) => n === g)?.[1] || "none";
  function avatar(p) {
    const node = W().avatarNode(p);
    node.classList.add("vw-av");
    node.title = p.name || p.login;
    return node.outerHTML;
  }
  const avatars = (ps) =>
    `<span class="vw-avs">${ps.slice(0, 4).map(avatar).join("")}</span>`;
  const owners = (pbi) => {
    const seen = new Map();
    for (const p of [
      ...(pbi.lane.assignees || []),
      ...pbi.tasks.flatMap((t) => t.assignees || []),
    ])
      if (p?.login && !seen.has(p.login)) seen.set(p.login, p);
    return [...seen.values()];
  };
  const names = (ps) => ps.map((p) => p.name || p.login).join("・");
  const ymd = (d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
  const jstDay = (t) => new Date(t + 9 * 3600_000).toISOString().slice(0, 10);

  /** 「順調／注意／遅れ」。残りが理想の線より 10% 以内なら順調、25% 以内なら注意、それより多ければ遅れ。 */
  function health(total, left, elapsed) {
    if (!total || !elapsed) return null;
    const ideal = total * (1 - elapsed.done / elapsed.total);
    const over = (left - ideal) / total;
    return over <= 0.1
      ? ["ok", "順調"]
      : over <= 0.25
        ? ["risk", "注意"]
        : ["off", "遅れ"];
  }

  // ---- 今 ----
  function viewNow(m) {
    const total = m.pbis.reduce((a, p) => a + p.total, 0),
      left = m.pbis.reduce((a, p) => a + p.left, 0),
      elapsed = W().sprintElapsed?.() ?? null,
      h = health(total, left, elapsed),
      restDays = elapsed ? Math.max(0, elapsed.total - elapsed.done) : null;
    const finished = m.pbis.filter((p) => p.finished).length,
      waiting = m.pbis.filter((p) => p.waiting.length && !p.finished);
    let say = "";
    if (h && elapsed) {
      const rate = elapsed.done ? (total - left) / elapsed.done : null;
      const after = rate === null ? null : Math.max(0, left - rate * restDays);
      say =
        after === 0
          ? `このままなら終わります。残り ${f1(left)}h、あと ${restDays} 日。`
          : after === null
            ? `残り ${f1(left)}h、あと ${restDays} 日。`
            : `このままだと ${f1(after)}h 分が残ります。あと ${restDays} 日。`;
    } else if (total) say = `残り ${f1(left)}h。`;
    const review = m.sprint?.endAt
      ? ymd(jstDay(Date.parse(m.sprint.endAt)))
      : null;
    const days = elapsed
      ? `<div class="vw-days" aria-hidden="true">${Array.from(
          { length: elapsed.total },
          (_, i) =>
            `<i class="${i < elapsed.done ? "d" : i === elapsed.done ? "t" : ""}"></i>`,
        ).join("")}</div>`
      : "";
    const head = `<div class="vw-panel vw-state">
      <div class="vw-head-line">${h ? `<span class="vw-health ${h[0]}">${h[1]}</span>` : ""}<span class="vw-sub">${elapsed ? esc(elapsed.label) : ""}${review ? `（レビューは ${review}）` : ""}</span></div>
      ${days}
      ${say ? `<p class="vw-say">${esc(say)}</p>` : ""}
      <div class="vw-kpis">
        <div class="vw-kpi"><b>${restDays ?? "—"}${restDays === null ? "" : " 日"}</b><span>残り日数</span></div>
        <div class="vw-kpi"><b>${f1(left)}h</b><span>残り時間（全体 ${f1(total)}h）</span></div>
        <div class="vw-kpi"><b>${finished} / ${m.pbis.length}</b><span>終わった PBI</span></div>
        <div class="vw-kpi"><b>${waiting.length}</b><span>返事待ちの PBI</span></div>
      </div></div>`;
    const groups = [...GENRES.map(([n]) => n), null]
      .map((g) => {
        const ys = m.pbis.filter((p) => (p.lane.genre ?? null) === g);
        if (!ys.length) return "";
        const t = ys.reduce((a, p) => a + p.total, 0),
          l = ys.reduce((a, p) => a + p.left, 0),
          w = ys.reduce(
            (a, p) => a + p.waiting.reduce((b, x) => b + hours(x), 0),
            0,
          );
        return `<div class="vw-area" data-genre="${genreKey(g)}"><b><span class="vw-dot"></span>${esc(g ?? "未設定")}</b><div class="vw-track" role="img" aria-label="${esc(g ?? "未設定")}: 全体 ${f1(t)}h のうち済み ${f1(t - l)}h"><i style="width:${t ? ((t - l) / t) * 100 : 0}%"></i><i class="w" style="width:${t ? (w / t) * 100 : 0}%"></i></div><span class="vw-num">残り ${f1(l)}h</span></div>`;
      })
      .join("");
    const attention = [
      ...waiting.map((p) => {
        const since = p.waiting
          .map(waitingSince)
          .filter((x) => x !== null)
          .sort((a, b) => a - b)[0];
        const days = since ? daysSince(since) : 0;
        return `<div><b>${esc(subject(p.lane.title))}</b>：返事待ち${days ? ` ${days} 日` : ""}<small>${esc(names(owners(p)))} ／ 残り ${f1(p.left)}h</small></div>`;
      }),
      ...m.pbis
        .filter((p) => !p.started && !p.finished)
        .map(
          (p) =>
            `<div class="b"><b>${esc(subject(p.lane.title))}</b>：まだ手が付いていない<small>${esc(names(owners(p)))} ／ ${f1(p.left)}h</small></div>`,
        ),
    ];
    const goal = (m.sprint?.goal || "")
      .split(/\r?\n/)
      .map((l) => l.replace(/^\s*(?:#+|[-*+]|\d+[.)])\s+/, "").trim())
      // 開始日・レビュー日の行は上の日数と重なるので出さない。
      .filter((l) => l && !/^(?:開始|レビュー(?:・デモ)?)\s*[:：]/.test(l))
      .join("\n");
    const velocity = velocityLine(m);
    return `<div class="vw-cols vw-c21">
      <div class="vw-cols">${head}
        ${groups ? `<div class="vw-panel"><h2>ジャンルごとの進み</h2>${groups}</div>` : ""}
        <div class="vw-panel"><h2>昨日からの動き</h2>${feed(m)}</div>
      </div>
      <div class="vw-cols vw-side">
        <div class="vw-panel"><h2>見てほしい物${attention.length ? `（${attention.length} 件）` : ""}</h2>${attention.length ? `<div class="vw-attn">${attention.join("")}</div>` : `<p class="vw-quiet">ありません</p>`}</div>
        ${goal ? `<div class="vw-panel"><h2>スプリントのゴール</h2><p class="vw-goal">${esc(goal)}</p></div>` : ""}
        ${velocity}
      </div></div>`;
  }

  let velocity = null,
    velocityLoading = false;
  function velocityLine(m) {
    if (!velocity && !velocityLoading && !W().isSample?.()) {
      velocityLoading = true;
      fetch("api/velocity", { headers: { Accept: "application/json" } })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          velocity = d?.ok && Array.isArray(d.sprints) ? d.sprints : [];
          paint();
        })
        .catch(() => (velocity = []));
    }
    const last = velocity
      ?.filter((s) => typeof s.velocity === "number")
      .sort((a, b) => b.number - a.number)[0];
    if (!last || genre || person()) return "";
    let acc = 0,
      reach = null;
    for (const p of m.pbis) {
      const sp = m.points[p.lane.number];
      if (typeof sp !== "number") continue;
      if (acc + sp > last.velocity) break;
      acc += sp;
      reach = p;
    }
    return `<div class="vw-panel"><h2>ベロシティの線</h2><p class="vw-text">優先の上から <b class="vw-num">${f1(last.velocity)} SP</b> 分が、前回の実績で届く範囲です。${reach ? `「${esc(subject(reach.lane.title))}」までがその中に入ります。` : ""}</p></div>`;
  }

  /** 昨日からの動き。記録の履歴（済んだ・返事待ちへ・足した）と、PR・コミットの跡から作る。 */
  function feed(m) {
    const from = Date.parse(jstDay(Date.now() - 86400_000) + "T00:00:00+09:00");
    const who = person();
    const lanes = new Map(m.snap.lanes.map((l) => [l.id, l]));
    const tasks = new Map((m.snap.tasks || []).map((t) => [t.id, t]));
    const shown = new Set(m.pbis.map((p) => p.lane.id));
    const items = [];
    if (extra.history) {
      const groups = new Map();
      for (const e of extra.history)
        if (e.at >= from && e.item !== null) {
          if (!groups.has(e.at)) groups.set(e.at, []);
          groups.get(e.at).push(e);
        }
      for (const [at, es] of groups) {
        // まとめて書いた取り込み・計画（多くの項目を一度に）は、人の動きではないので出さない。
        if (es.length > 8) continue;
        for (const e of es) {
          const id = `scrum-${e.item}`,
            t = tasks.get(id),
            l = lanes.get(t ? t.lane : id);
          if (!l || !shown.has(l.id)) continue;
          if (who && !((t || l).assignees || []).some((a) => a.login === who))
            continue;
          const head = `<b>${esc(subject(l.title))}</b>`;
          const what = t ? `「${esc(t.title)}」` : "";
          let text = null;
          if (e.field === "state" && e.new === "closed")
            text = t ? `${what}が済んだ` : "PBI を閉じた";
          else if (e.field === "status" && e.new === "レビュー中")
            text = `${what}が返事待ちに`;
          else if (e.field === "status" && e.new === "作業中" && t)
            text = `${what}に取りかかった`;
          else if (e.field === "create" && t) text = `${what}を足した`;
          else if (e.field === "create") text = "PBI を足した";
          if (text)
            items.push({
              at,
              who: (t || l).assignees || [],
              html: `${head}：${text}`,
            });
        }
      }
    }
    const work = extra.work;
    if (work) {
      for (const p of work.prs || []) {
        if (who && p.author !== who) continue;
        if (genre) continue;
        const at = Date.parse(p.mergedAt || p.createdAt || "");
        if (!(at >= from)) continue;
        const people = p.author
          ? [{ login: p.author, avatarUrl: p.avatarUrl }]
          : [];
        items.push({
          at,
          who: people,
          html: `PR <a href="${esc(p.url)}" target="_blank" rel="noopener">#${p.number}</a> ${p.mergedAt ? "をマージ" : "を作った"}：${esc(p.title)}`,
        });
      }
      const commits = new Map();
      for (const c of work.commits || []) {
        const at = Date.parse(c.at);
        if (!(at >= from) || (who && c.author !== who) || genre) continue;
        const key = `${c.author || "?"}|${jstDay(at)}`;
        const g = commits.get(key) || {
          at,
          n: 0,
          author: c.author,
          title: c.title,
        };
        g.n++;
        if (at > g.at) Object.assign(g, { at, title: c.title });
        commits.set(key, g);
      }
      for (const g of commits.values())
        items.push({
          at: g.at,
          who: g.author
            ? [
                m.people.find((p) => p.login === g.author) || {
                  login: g.author,
                  avatarUrl: `https://avatars.githubusercontent.com/${g.author}`,
                },
              ]
            : [],
          html: `コミット ${g.n} 件：${esc(g.title)}`,
        });
    }
    if (!items.length)
      return `<p class="vw-quiet">${extra.history || extra.work ? "動きはありません" : "読み込み中…"}</p>`;
    const today = jstDay(Date.now());
    return `<div class="vw-feed">${items
      .sort((a, b) => b.at - a.at)
      .slice(0, 10)
      .map((i) => {
        const d = new Date(i.at + 9 * 3600_000).toISOString();
        const time = d.slice(0, 10) === today ? d.slice(11, 16) : "昨日";
        return `<div><time>${time}</time><span>${i.who?.length ? avatars(i.who) + " " : ""}${i.html}</span></div>`;
      })
      .join("")}</div>`;
  }

  // ---- PBI ----
  const opened = new Set();
  function pbiState(p) {
    if (p.finished) return "done";
    if (p.waiting.length) return "stuck";
    return p.started ? "doing" : "";
  }
  function viewPbi(m) {
    const groups = [...GENRES.map(([n]) => n), null]
      .map((g) => {
        const ys = m.pbis.filter((p) => (p.lane.genre ?? null) === g);
        if (!ys.length) return "";
        const sp = ys.reduce((a, p) => a + (m.points[p.lane.number] ?? 0), 0);
        const left = ys.reduce((a, p) => a + p.left, 0);
        return (
          `<h2 class="vw-grp" data-genre="${genreKey(g)}"><span class="vw-dot"></span>${esc(g ?? "未設定")}<span>${f1(sp)} SP ／ 残り ${f1(left)}h</span></h2>` +
          ys
            .map((p) => {
              const id = p.lane.id,
                open = opened.has(id),
                st = pbiState(p),
                rate = p.tasks.length ? (p.done / p.tasks.length) * 100 : 0,
                sp = m.points[p.lane.number];
              const row = `<button type="button" class="vw-prow" data-pbi="${esc(id)}" aria-expanded="${open}" aria-controls="vw-tasks-${esc(id)}"><span class="vw-st ${st}" style="--p:${rate}%" aria-label="${st === "done" ? "済み" : st === "stuck" ? "返事待ち" : st === "doing" ? "作業中" : "これから"}"></span><span class="vw-ttl">${esc(subject(p.lane.title))}${p.undecided ? ` <span class="vw-pill u">未決 ${p.undecided}</span>` : ""}${p.waiting.length && !p.finished ? ' <span class="vw-pill w">返事待ち</span>' : ""}</span><span class="vw-track" aria-hidden="true"><i style="width:${rate}%"></i></span><span class="vw-cnt vw-num">${p.done}/${p.tasks.length}</span>${avatars(owners(p))}<span class="vw-sp vw-num">${typeof sp === "number" ? `${f1(sp)} SP` : ""}</span></button>`;
              const list = dec
                ? dec.decisionOrder([...p.tasks, ...p.dropDecided])
                : p.tasks;
              const tasks = open
                ? `<div class="vw-tasks" id="vw-tasks-${esc(id)}">${
                    list.length
                      ? list
                          .map(
                            (t) =>
                              // 決めたことは済みの丸にするが、打ち消し線は引かない（取り消しに見えないように）。
                              `<div${dec?.isUndecided(t) ? ' class="vw-und"' : ""}><span class="vw-st sm ${complete(t) || dec?.isDecision(t) ? "done" : columnOf(t) === "Wait" ? "stuck" : ""}"></span>${complete(t) && !dec?.isDecision(t) ? `<s>${esc(t.title)}</s>` : esc(t.title)}${columnOf(t) === "Wait" && !complete(t) ? '<span class="vw-pill w">返事待ち</span>' : ""}<span class="vw-h vw-num">${typeof t.estimateHours === "number" ? f1(t.estimateHours) + "h" : ""}</span>${t.assignees?.length ? avatars(t.assignees) : ""}</div>`,
                          )
                          .join("")
                      : '<p class="vw-quiet">Task はまだありません</p>'
                  }</div>`
                : "";
              return row + tasks;
            })
            .join("")
        );
      })
      .join("");
    return `<div class="vw-wide">${groups || '<p class="vw-quiet">PBI はありません</p>'}</div>`;
  }

  // ---- 予定 ----
  const dayNum = (d) => Date.parse(d + "T00:00:00Z") / 86400_000;
  const PLAN_END = "2027-02-08";
  function viewPlan(m) {
    const plan = Array.isArray(m.snap.plan) ? m.snap.plan : [];
    const sprints = (m.snap.scope?.milestones || [])
      .map((s) => {
        const w = s.assignmentWindow;
        if (!w) return null;
        return {
          number: s.number,
          title: s.title,
          start: jstDay(Date.parse(w.startAt)),
          end: jstDay(Date.parse(w.endAt) - 1),
          review: s.dueOn ? s.dueOn.slice(0, 10) : null,
        };
      })
      .filter(Boolean);
    const today = jstDay(Date.now());
    const current = sprints.find((s) => s.start <= today && today <= s.end);
    const from = current?.start ?? today;
    const last = [PLAN_END, ...plan.map((e) => e.end || e.start)].sort().at(-1);
    const span = Math.max(14, dayNum(last) - dayNum(from) + 3);
    const pc = (d) => ((dayNum(d) - dayNum(from)) / span) * 100;
    const visible = (d) =>
      dayNum(d) >= dayNum(from) && dayNum(d) <= dayNum(from) + span;
    const lanes = [["スプリント", "sprint"], ...GENRES].filter(
      ([n]) => !genre || n === "スプリント" || n === genre,
    );
    const months = [];
    for (
      let d = new Date(from + "T00:00:00Z");
      dayNum(d.toISOString().slice(0, 10)) <= dayNum(from) + span;
      d.setUTCDate(d.getUTCDate() + 1)
    )
      if (d.getUTCDate() === 1 || !months.length)
        months.push([d.toISOString().slice(0, 10), `${d.getUTCMonth() + 1}月`]);
    const body = lanes
      .map(([name, key]) => {
        const bands = [],
          marks = [];
        if (key === "sprint") {
          for (const s of sprints)
            if (s.end >= from)
              bands.push({
                start: s.start < from ? from : s.start,
                end: s.end,
                title: s.title.replace(/^Sprint\s*/, "S"),
                cls: s === current ? "now" : "",
              });
        } else {
          // 記録の Sprint ごとに、そのジャンルの PBI の主題を帯にする（今の Sprint で絞り込みの範囲）。
          const ys = m.pbis.filter((p) => p.lane.genre === name);
          if (current && ys.length)
            bands.push({
              start: current.start,
              end: current.end,
              // 帯には題を詰め込まない（切れるため）。件数だけを出し、主題は title（ホバー）に置く。
              label: `${ys.length} 件`,
              title: ys.map((p) => subject(p.lane.title)).join("・"),
              cls: "",
            });
        }
        for (const e of plan)
          if (e.lane === name)
            (e.end ? bands : marks).push({
              start: e.start < from ? from : e.start,
              end: e.end,
              title: e.title,
              cls: "",
            });
        const rows = [];
        for (const b of bands
          .filter((b) => b.end >= from)
          .sort((a, b) => a.start.localeCompare(b.start))) {
          let r = rows.findIndex((end) => end < b.start);
          if (r < 0) r = rows.push("") - 1;
          rows[r] = b.end;
          b.row = r;
        }
        const n = Math.max(1, rows.length);
        return `<div class="vw-gl" data-genre="${key === "sprint" ? "none" : key}" style="--rows:${n}"><span class="vw-gl-name">${key === "sprint" ? "" : '<span class="vw-dot"></span>'}${esc(name)}</span><div class="vw-gt">${bands
          .filter((b) => b.end >= from)
          .map((b) => {
            const left = pc(b.start),
              width = Math.max(0.6, pc(b.end) - pc(b.start) + 100 / span),
              label = b.label ?? b.title,
              top = 6 + b.row * 26;
            // 帯の幅（軸は 1920 幅でおよそ 1% = 15px）に字が収まらなければ、帯の右の外に出して切らない。
            const fits = width * 12 >= [...label].length * 12 + 16;
            return `<div class="vw-gb ${b.cls}" style="left:${left}%;width:${width}%;top:${top}px" title="${esc(b.title)}（${ymd(b.start)}〜${ymd(b.end)}）">${fits ? esc(label) : ""}</div>${fits ? "" : `<span class="vw-gbl" style="left:calc(${left + width}% + 6px);top:${top}px">${esc(label)}</span>`}`;
          })
          .join("")}${marks
          .filter((e) => visible(e.start))
          .map(
            (e) =>
              `<div class="vw-gm" style="left:${pc(e.start) + 50 / span}%"><i></i><span>${esc(e.title)} ${ymd(e.start)}</span></div>`,
          )
          .join(
            "",
          )}<u style="left:${pc(today) + 50 / span}%" aria-hidden="true"></u></div></div>`;
      })
      .join("");
    return `<div class="vw-panel vw-gantt" role="img" aria-label="予定 ${ymd(from)}〜${ymd(last)}"><div class="vw-gh"><span></span><div class="vw-gt">${months
      .map(([d, t]) => `<b style="left:${pc(d)}%">${t}</b>`)
      .join("")}</div></div>${body}</div>`;
  }

  // ---- グラフ ----
  // 記録の流れ（/api/scrum/flow、各日の終わりと今の点）。記録が無い（読み元が GitHub）・読めなければ出さない。
  const flow = { key: "", at: 0, data: null };
  function loadFlow(m) {
    if (m.source !== "scrum" || !m.sprint?.number) return;
    const key = `${m.sprint.number}:${m.snap.scope?.viewFilter || ""}`;
    if (key === flow.key && Date.now() - flow.at < 60_000) return;
    flow.key = key;
    flow.at = Date.now();
    fetch(`api/scrum/flow?sprint=${m.sprint.number}`, {
      headers: { Accept: "application/json" },
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        flow.data = d?.ok && Array.isArray(d.points) ? d : null;
        paint();
      })
      .catch(() => (flow.data = null));
  }
  const taskById = (m) => {
    const out = new Map();
    for (const t of m.snap.tasks || []) {
      const id = storeId(t.id);
      if (Number.isFinite(id)) out.set(id, t);
    }
    return out;
  };
  function burndown(m) {
    const el = W().sprintElapsed?.() ?? null;
    const days = el?.days;
    const pts = flow.data?.points;
    if (!days?.length || !pts?.length) return "";
    const N = days.length,
      today = jstDay(Date.now());
    // 学校日の番号（0 = 開始、i = i 日目の終わり）。休みの日の点は直前の学校日に寄せる。
    const series = new Map();
    pts.forEach((p, i) => {
      const now = i === pts.length - 1;
      const d = jstDay(now ? p.at : p.at - 1);
      let x = days.filter((s) => s <= d).length;
      if (now && days.includes(today)) x = Math.max(0, x - 0.5);
      series.set(x, p);
    });
    const T =
      pts.at(-1).totalHours || Math.max(...pts.map((p) => p.totalHours));
    if (!T) return "";
    const first = pts[0];
    const act = [
      [0, first.totalHours],
      ...[...series].map(([x, p]) => [x, p.remainingHours]),
    ]
      .filter(([x], i, a) => i === 0 || x > 0 || a.length === 1)
      .sort((a, b) => a[0] - b[0]);
    const [lx, lv] = act.at(-1);
    // 見込みは「今」の 1 文と同じ速さ（終わった学校日あたりに減った時間）で、残りの学校日へ延ばす。
    const doneDays = el.done;
    const rate = doneDays > 0 ? (act[0][1] - lv) / doneDays : null;
    const end =
      rate === null ? null : Math.max(0, lv - rate * Math.max(0, N - doneDays));
    const top = Math.max(T, ...act.map(([, v]) => v));
    const Wd = 760,
      H = 280,
      L = 48,
      R = 20,
      Tp = 16,
      B = 30;
    const x = (d) => L + ((Wd - L - R) * d) / N,
      y = (v) => Tp + (H - Tp - B) * (1 - v / top);
    const grid = [0, 0.25, 0.5, 0.75, 1]
      .map(
        (f) =>
          `<line x1="${L}" x2="${Wd - R}" y1="${y(top * f)}" y2="${y(top * f)}" class="g"/><text x="${L - 6}" y="${y(top * f) + 4}" text-anchor="end">${Math.round(top * f)}h</text>`,
      )
      .join("");
    const ticks = Array.from(
      { length: N + 1 },
      (_, d) =>
        `<text x="${x(d)}" y="${H - 10}" text-anchor="middle">${d ? ymd(days[d - 1]) : "開始"}</text>`,
    ).join("");
    const label =
      end === null
        ? ""
        : end === 0
          ? "見込みで終わる"
          : `見込み ${f1(end)}h 残る`;
    const svg = `<svg viewBox="0 0 ${Wd} ${H}" class="vw-chart" role="img" aria-label="バーンダウン: 全体 ${f1(T)}h、今の残り ${f1(lv)}h${label ? `、${label}` : ""}">${grid}${ticks}
      <line x1="${x(0)}" y1="${y(T)}" x2="${x(N)}" y2="${y(0)}" class="ideal"/>
      <polyline points="${act.map(([d, v]) => `${x(d)},${y(v)}`).join(" ")}" class="act"/>
      ${end === null ? "" : `<line x1="${x(lx)}" y1="${y(lv)}" x2="${x(N)}" y2="${y(end)}" class="fc"/><text x="${x(N) - 4}" y="${Tp + 12}" text-anchor="end" class="fcl">${label}</text>`}
      ${act.map(([d, v], i) => `<circle cx="${x(d)}" cy="${y(v)}" r="${i === act.length - 1 ? 5 : 3.5}"/>`).join("")}</svg>`;
    return `<div class="vw-panel"><h2>バーンダウン（残り時間${genre || person() ? "・Sprint 全体" : ""}）</h2>${svg}<div class="vw-legend"><span class="act">実際の残り</span><span class="ideal">理想の線</span>${end === null ? "" : '<span class="fc">今の速さでの見込み</span>'}</div></div>`;
  }
  function changes(m) {
    const pts = flow.data?.points;
    if (!pts?.length) return "";
    const tasks = taskById(m);
    const rows = [];
    pts.forEach((p, i) => {
      const day = ymd(jstDay(i === pts.length - 1 ? p.at : p.at - 1));
      for (const [ids, kind] of [
        [p.added, "足した"],
        [p.removed, "外した"],
      ])
        for (const id of ids || []) {
          const t = tasks.get(id);
          const h =
            t && typeof t.estimateHours === "number"
              ? `（${kind === "足した" ? "+" : "−"}${f1(t.estimateHours)}h）`
              : "";
          rows.push(
            `<div><time>${day}</time><span class="vw-pill ${kind === "足した" ? "b" : ""}">${kind}</span>${esc(t?.title ?? `Task ${id}`)}${h}</div>`,
          );
        }
    });
    return `<div class="vw-panel"><h2>途中で変わった分</h2>${rows.length ? `<div class="vw-feed">${rows.join("")}</div>` : '<p class="vw-quiet">ありません</p>'}</div>`;
  }
  function velocityBars(m) {
    if (!velocity?.length) return "";
    const past = velocity
      .filter(
        (s) => typeof s.velocity === "number" && s.number !== m.sprint?.number,
      )
      .sort((a, b) => a.number - b.number)
      .slice(-3);
    const planned = m.pbis.reduce(
      (a, p) => a + (m.points[p.lane.number] ?? 0),
      0,
    );
    const bars = [
      ...past.map((s) => [s.velocity, s.title.replace(/^Sprint\s*/, "S"), ""]),
      ...(m.sprint
        ? [[planned, m.sprint.title.replace(/^Sprint\s*/, "S"), "now"]]
        : []),
    ];
    const mx = Math.max(1, ...bars.map(([v]) => v));
    return `<div class="vw-panel"><h2>ベロシティ（終わった PBI の SP）</h2><div class="vw-vbars" role="img" aria-label="${esc(bars.map(([v, n, c]) => `${n} ${c ? "予定 " : ""}${f1(v)} SP`).join("、"))}">${bars
      .map(
        ([v, n, c]) =>
          `<div class="${c}"><b>${f1(v)}${c ? " 予定" : ""}</b><i style="height:${(v / mx) * 96}px"></i>${esc(n)}</div>`,
      )
      .join("")}</div></div>`;
  }
  function viewChart(m) {
    loadFlow(m);
    velocityLine(m);
    const chart = burndown(m);
    return `<div class="vw-cols vw-c21"><div class="vw-cols">${chart || `<div class="vw-panel"><h2>バーンダウン</h2><p class="vw-quiet">${m.source === "scrum" ? "読み込み中…" : "記録が無いので出せません"}</p></div>`}</div><div class="vw-cols vw-side">${velocityBars(m)}${changes(m)}</div></div>`;
  }

  // ---- ひと ----
  // 担当ごとの残りと関わっている PBI。人どうしを比べる表・順位は出さない（帯はその人の済みの割合）。
  function viewPeople(m) {
    const rows = new Map();
    const row = (p) => {
      const key = p?.login || "";
      if (!rows.has(key))
        rows.set(key, { p, total: 0, left: 0, pbis: new Map() });
      return rows.get(key);
    };
    for (const pbi of m.pbis)
      for (const t of pbi.tasks) {
        const who =
          (t.assignees?.length ? t.assignees : pbi.lane.assignees) || [];
        const share = hours(t) / Math.max(1, who.length);
        for (const p of who.length ? who : [null]) {
          if (person() && p?.login !== person()) continue;
          const r = row(p);
          r.total += share;
          if (!complete(t)) r.left += share;
          const e = r.pbis.get(pbi.lane.id) || { pbi, left: 0 };
          if (!complete(t)) e.left += share;
          r.pbis.set(pbi.lane.id, e);
        }
      }
    const list = [...rows.values()].sort((a, b) =>
      !a.p ? 1 : !b.p ? -1 : a.p.login.localeCompare(b.p.login),
    );
    if (!list.length)
      return '<p class="vw-quiet">担当のある Task はありません</p>';
    return `<div class="vw-wide vw-people">${list
      .map(
        (r) =>
          `<div class="vw-panel vw-person"><div class="vw-person-head">${r.p ? avatar(r.p) : ""}<b>${esc(r.p ? r.p.name || r.p.login : "担当なし")}</b><span class="vw-num">残り ${f1(r.left)}h</span></div><div class="vw-track" role="img" aria-label="済み ${f1(r.total - r.left)}h / ${f1(r.total)}h"><i style="width:${r.total ? ((r.total - r.left) / r.total) * 100 : 0}%"></i></div><ul>${[
            ...r.pbis.values(),
          ]
            .map(
              ({ pbi, left }) =>
                `<li data-genre="${genreKey(pbi.lane.genre ?? null)}"><span class="vw-dot"></span>${esc(subject(pbi.lane.title))}<span class="vw-num">${left ? `残り ${f1(left)}h` : "済み"}</span></li>`,
            )
            .join("")}</ul></div>`,
      )
      .join("")}</div>`;
  }

  // ---- レビュー用 ----
  // 今の PBI の状態を 1 枚にまとめ、コピー・スライド・管理簿コピーは今までの「レビュー用まとめ」を開いて使う（動きは変えない）。
  function viewReview(m) {
    const total = m.pbis.reduce((a, p) => a + p.total, 0),
      left = m.pbis.reduce((a, p) => a + p.left, 0),
      sp = m.pbis.reduce((a, p) => a + (m.points[p.lane.number] ?? 0), 0),
      done = m.pbis.filter((p) => p.finished);
    const s = m.sprint;
    const period =
      s?.startAt && s?.endAt
        ? `${ymd(jstDay(Date.parse(s.startAt)))}〜${ymd(jstDay(Date.parse(s.endAt)))}`
        : "";
    const goal = (s?.goal || "")
      .split(/\r?\n/)
      .map((l) => l.replace(/^\s*(?:#+|[-*+]|\d+[.)])\s+/, "").trim())
      .filter((l) => l && !/^(?:開始|レビュー(?:・デモ)?)\s*[:：]/.test(l))
      .join("\n");
    const state = (p) =>
      p.finished
        ? '<span class="vw-pill g">済み</span>'
        : p.waiting.length
          ? '<span class="vw-pill w">返事待ち</span>'
          : p.started
            ? '<span class="vw-pill b">作業中</span>'
            : "これから";
    return `<div class="vw-wide"><div class="vw-panel vw-review">
      <div class="vw-review-head"><div><h2>${esc(s?.title || "Sprint")} のまとめ</h2><p class="vw-sub">${[period, `予定 ${f1(sp)} SP`, `見積もり ${f1(total)}h`, `今の残り ${f1(left)}h`].filter(Boolean).join(" ／ ")}</p></div><button type="button" class="primary" data-open-review>コピー・スライド・管理簿コピー</button></div>
      ${goal ? `<p class="vw-goal">${esc(goal)}</p>` : ""}
      <table><thead><tr><th>PBI</th><th>ジャンル</th><th class="r">SP</th><th class="r">Task</th><th class="r">残り</th><th>状態</th></tr></thead><tbody>${m.pbis
        .map(
          (p) =>
            `<tr><td><b>${esc(subject(p.lane.title))}</b></td><td>${esc(p.lane.genre ?? "")}</td><td class="r">${typeof m.points[p.lane.number] === "number" ? f1(m.points[p.lane.number]) : ""}</td><td class="r">${p.done}/${p.tasks.length}</td><td class="r">${f1(p.left)}h</td><td>${state(p)}</td></tr>`,
        )
        .join("")}</tbody></table>
      <p class="vw-sub">終わった PBI は ${done.length} 件。</p></div></div>`;
  }

  const VIEWS = {
    now: viewNow,
    plan: viewPlan,
    pbi: viewPbi,
    chart: viewChart,
    people: viewPeople,
    review: viewReview,
  };

  // ---- 枠（タブと絞り込み） ----
  function paintBar(m) {
    const tabs = $("#view-tabs");
    const html = TABS.map(
      ([k, n]) =>
        `<button type="button" role="tab" id="view-tab-${k}" aria-selected="${k === tab}" aria-controls="${k === "flow" ? "board-scroll" : "view-screen"}" tabindex="${k === tab ? 0 : -1}" data-view="${k}">${n}</button>`,
    ).join("");
    if (tabs.innerHTML !== html) tabs.innerHTML = html;
    const sprint = m?.sprint?.title || "";
    $("#view-sprint").textContent = sprint;
    const who = person();
    // ハッカソンに絞っている間だけ、まだ決めていないことの合計をジャンルの絞り込みのすぐ後に出す。
    const undecided =
      genre === "ハッカソン" && m
        ? m.pbis.reduce((a, p) => a + p.undecided, 0)
        : 0;
    const filters =
      GENRES.map(
        ([n, k]) =>
          `<button type="button" class="vw-chip" data-genre="${k}" data-value="${esc(n)}" aria-pressed="${genre === n}"><span class="vw-dot"></span>${n}</button>`,
      ).join("") +
      (undecided
        ? `<span class="vw-pill u vw-undecided">未決 ${undecided}</span>`
        : "") +
      (m?.people?.length
        ? '<span class="vw-sep" aria-hidden="true"></span>' +
          m.people
            .map(
              (p) =>
                `<button type="button" class="vw-chip" data-person="${esc(p.login)}" aria-pressed="${who === p.login}">${esc(p.name || p.login)}</button>`,
            )
            .join("")
        : "");
    const box = $("#view-filters");
    if (box.innerHTML !== filters) box.innerHTML = filters;
  }

  let queued = false;
  function paint() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      const m = W() ? model() : null;
      paintBar(m);
      document.body.dataset.view = tab;
      const screen = $("#view-screen");
      screen.hidden = tab === "flow";
      if (tab === "flow" || !m) {
        if (tab !== "flow")
          screen.innerHTML = `<p class="vw-quiet">読み込み中…</p>`;
        return;
      }
      const scroll = screen.scrollTop;
      screen.innerHTML = VIEWS[tab](m);
      screen.scrollTop = scroll;
      screen.setAttribute("aria-labelledby", `view-tab-${tab}`);
      void loadExtra(m);
    });
  }

  function select(next, focus = false) {
    if (!tabKeys().includes(next)) next = "now";
    if (next !== tab) {
      tab = next;
      if (location.hash.slice(1) !== next)
        history.replaceState(
          null,
          "",
          next === "now" ? location.pathname + location.search : "#" + next,
        );
    }
    paint();
    if (focus) requestAnimationFrame(() => $(`#view-tab-${tab}`)?.focus());
  }

  function init() {
    const bar = $("#view-bar");
    if (!bar) return;
    document.body.classList.add("has-view-bar");
    tab = tabKeys().includes(location.hash.slice(1))
      ? location.hash.slice(1)
      : "now";
    const onClick = (e) => {
      const t = e.target.closest("#view-tabs [data-view]"),
        g = e.target.closest("[data-genre]"),
        p = e.target.closest("[data-person]");
      if (t) select(t.dataset.view, true);
      else if (g) {
        genre = genre === g.dataset.value ? null : g.dataset.value;
        paint();
        W()?.render?.();
      } else if (p) {
        const select = $("#assignee-filter");
        if (!select) return;
        const value = select.value === p.dataset.person ? "" : p.dataset.person;
        if (value && ![...select.options].some((o) => o.value === value)) {
          const o = document.createElement("option");
          o.value = value;
          o.textContent = value;
          select.append(o);
        }
        select.value = value;
        select.dispatchEvent(new Event("change"));
        paint();
      }
    };
    bar.addEventListener("click", onClick);
    // PBI の行を押すと Task を開く・閉じる。
    $("#view-screen").addEventListener("click", (e) => {
      if (e.target.closest("[data-open-review]")) {
        // 今までの「レビュー用まとめ」をそのまま開く（コピー・スライド・管理簿コピーの動きは変えない）。
        $("#sprint-review")?.click();
        return;
      }
      const row = e.target.closest("[data-pbi]");
      if (!row) return;
      const id = row.dataset.pbi;
      if (opened.has(id)) opened.delete(id);
      else opened.add(id);
      paint();
      requestAnimationFrame(() =>
        $(`#view-screen [data-pbi="${CSS.escape(id)}"]`)?.focus(),
      );
    });
    $("#view-tabs").addEventListener("keydown", (e) => {
      const keys = tabKeys(),
        i = keys.indexOf(tab);
      const next =
        e.key === "ArrowRight"
          ? keys[(i + 1) % keys.length]
          : e.key === "ArrowLeft"
            ? keys[(i - 1 + keys.length) % keys.length]
            : e.key === "Home"
              ? keys[0]
              : e.key === "End"
                ? keys.at(-1)
                : null;
      if (!next) return;
      e.preventDefault();
      e.stopPropagation();
      select(next, true);
    });
    // ながれ以外の画面の間は、板のキー操作（S・A・←→ など）を隠れた板へ渡さない。開いた dialog と入力欄はそのまま。
    window.addEventListener(
      "keydown",
      (e) => {
        if (
          tab === "flow" ||
          document.querySelector("dialog[open]") ||
          e.target.closest?.("#view-bar, #view-screen")
        )
          return;
        e.stopImmediatePropagation();
      },
      true,
    );
    for (const box of [bar, $("#view-screen")])
      box.addEventListener("keydown", (e) => {
        if (tab !== "flow" || box === bar) e.stopPropagation();
      });
    window.addEventListener("hashchange", () =>
      select(location.hash.slice(1) || "now"),
    );
    $("#assignee-filter")?.addEventListener("change", paint);
    setInterval(() => tab !== "flow" && paint(), 60_000);
    paint();
  }

  window.BoardViews = {
    genre: () => genre,
    boardChanged: () => paint(),
    current: () => tab,
  };
  if (document.readyState === "loading")
    document.addEventListener("DOMContentLoaded", init);
  else init();
})();
