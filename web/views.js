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
    ["flow", "ながれ"],
  ];
  const tabKeys = () => TABS.map(([k]) => k);
  let tab = "now",
    genre = null;
  const extra = { history: null, historyRev: -1, work: null, workAt: 0 };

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
    for (const t of snap.tasks || [])
      if (tasksOf.has(t.lane) && !dropped(t)) tasksOf.get(t.lane).push(t);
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
        h[0] === "ok" || after === 0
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

  const VIEWS = { now: viewNow };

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
    const filters =
      GENRES.map(
        ([n, k]) =>
          `<button type="button" class="vw-chip" data-genre="${k}" data-value="${esc(n)}" aria-pressed="${genre === n}"><span class="vw-dot"></span>${n}</button>`,
      ).join("") +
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
    // 「ながれ」では板の寸法を変えないよう上の帯を出さず、タブと絞り込みを操作パネルの 2 段目へ移す。
    const home = tab === "flow" ? $("#view-dock") : $("#view-bar");
    if (home && tabs.parentElement !== home) home.append(tabs, box);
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
    const dock = $("#view-dock");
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
    for (const box of [bar, dock]) box?.addEventListener("click", onClick);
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
