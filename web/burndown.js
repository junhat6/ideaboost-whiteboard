import {
  createSchoolCalendar,
  weekdayProposal,
  todayJst,
} from "./school-calendar.js";

const ns = "http://www.w3.org/2000/svg";
const node = (tag, text, className) => {
  const n = document.createElement(tag);
  if (text !== undefined) n.textContent = text;
  if (className) n.className = className;
  return n;
};
const svgNode = (tag, attributes, text) => {
  const n = document.createElementNS(ns, tag);
  for (const [key, value] of Object.entries(attributes))
    n.setAttribute(key, String(value));
  if (text !== undefined) n.textContent = text;
  return n;
};
const hours = (value) =>
  new Intl.NumberFormat("ja-JP", { maximumFractionDigits: 2 }).format(value);
// 見送り（2026-12-07、先生の指摘）。見送り・not planned の見積（deferredHours）は終わっていないので、
// 画面の残りと全体に足す（見送りで残りが 0 にならない）。内訳は「うち見送り」で別に示す。
// 古い記録・旧 API に deferredHours が無ければ 0 として、今までどおりの数になる。
const deferredOf = (summary) =>
  Number.isFinite(summary?.deferredHours) && summary.deferredHours > 0
    ? summary.deferredHours
    : 0;
export const withDeferred = (summary) =>
  summary && deferredOf(summary)
    ? {
        ...summary,
        remainingHours: Number.isFinite(summary.remainingHours)
          ? summary.remainingHours + deferredOf(summary)
          : summary.remainingHours,
        estimatedHours: Number.isFinite(summary.estimatedHours)
          ? summary.estimatedHours + deferredOf(summary)
          : summary.estimatedHours,
      }
    : summary;
const deferredNote = (summary) =>
  deferredOf(summary) ? `（うち見送り ${hours(deferredOf(summary))}h）` : "";
// 見積の無い、終わっていない作業（2026-12-09）。残りの時間に足せないので「＋ 見積なし n件」と件数で示し、
// 見積のある作業が全部終わっても「残り：0h」だけにしない。旧 API（openUnestimated が無い）は今までどおり。
export function remainingText(shown) {
  const open =
    Number.isSafeInteger(shown?.openUnestimated) && shown.openUnestimated > 0
      ? shown.openUnestimated
      : 0;
  if (shown?.estimated)
    return `残り：${hours(shown.remainingHours)}h${deferredNote(shown)}${open ? ` ＋ 見積なし ${open}件` : ""}`;
  return open ? `残り：見積なし ${open}件` : "残り：—";
}
const displayFor = (data) => {
  const display =
    data.display?.mode === "historical"
      ? data.display
      : { mode: "live", summary: data.current, observedAt: data.observedAt };
  return { ...display, summary: withDeferred(display.summary) };
};
const observedLabel = (display) =>
  display.observedAt
    ? `${display.mode === "historical" ? "最終記録" : "観測"}: ${new Date(display.observedAt).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" })} JST`
    : "記録なし";

// 画像は貼り先（スライドの白地）で読めるよう、テーマに関係なく明るい配色で描く。
const imagePalette = {
  background: "#ffffff",
  ink: "#182b49",
  muted: "#475569",
  line: "#c9d5e7",
  ideal: "#3159c9",
  actual: "#b42337",
};
const imageStyles = {
  "burn-grid": { stroke: imagePalette.line, "stroke-width": 1 },
  "burn-axis": {
    fill: imagePalette.muted,
    "font-size": 14,
    "font-family": "sans-serif",
  },
  "burn-ideal": { stroke: imagePalette.ideal, "stroke-width": 3 },
  "burn-actual": { stroke: imagePalette.actual, "stroke-width": 3 },
  "burn-point": { fill: imagePalette.actual },
  "burn-baseline": {
    fill: imagePalette.background,
    stroke: imagePalette.actual,
    "stroke-width": 2,
  },
};
const escapeXml = (text) =>
  String(text).replace(
    /[<>&"]/g,
    (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" })[c],
  );
// 表示中の図（SVG）を、外部の CSS・フォントに頼らない 1 枚の SVG 文字列にする。
// 見出し（スプリント名と残り）と凡例も図の中へ描き、スライドに貼っただけで読めるようにする。
export function chartImageSvg(svg, { title, remaining, legend }) {
  const copy = svg.cloneNode(true);
  for (const el of copy.querySelectorAll("[class]")) {
    const style = imageStyles[el.getAttribute("class")];
    if (style)
      for (const [key, value] of Object.entries(style))
        el.setAttribute(key, String(value));
    el.removeAttribute("class");
  }
  for (const el of copy.querySelectorAll("title")) el.remove();
  copy.removeAttribute("role");
  copy.removeAttribute("aria-label");
  copy.setAttribute("x", "0");
  copy.setAttribute("y", "64");
  copy.setAttribute("width", "720");
  copy.setAttribute("height", "380");
  const chartMarkup = new XMLSerializer().serializeToString(copy);
  const text = (x, y, size, weight, fill, value) =>
    `<text x="${x}" y="${y}" font-size="${size}" font-weight="${weight}" fill="${fill}" font-family="sans-serif">${escapeXml(value)}</text>`;
  let legendX = 60;
  const legendMarkup = legend
    .map(({ label, color }) => {
      const part = `<line x1="${legendX}" x2="${legendX + 22}" y1="466" y2="466" stroke="${color}" stroke-width="3"/>${text(legendX + 30, 471, 14, 600, imagePalette.ink, label)}`;
      legendX += 30 + label.length * 15 + 24;
      return part;
    })
    .join("");
  return `<svg xmlns="${ns}" viewBox="0 0 720 490" width="720" height="490"><rect width="720" height="490" fill="${imagePalette.background}"/>${text(24, 34, 20, 700, imagePalette.ink, title)}${text(696, 34, 20, 700, imagePalette.ink, remaining).replace("<text ", '<text text-anchor="end" ')}${chartMarkup}${legendMarkup}</svg>`;
}
// SVG 文字列を PNG にする。blob: の画像を canvas へ描くだけで、通信はしない。
// レビュー用まとめのボード画像（#118）も同じ変換を使う。
export async function svgToPng(markup, scale = 2, width = 720, height = 490) {
  const url = URL.createObjectURL(
    new Blob([markup], { type: "image/svg+xml;charset=utf-8" }),
  );
  try {
    const image = new Image();
    image.decoding = "sync";
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(new Error("image"));
      image.src = url;
    });
    const canvas = document.createElement("canvas");
    canvas.width = width * scale;
    canvas.height = height * scale;
    const context = canvas.getContext("2d");
    context.scale(scale, scale);
    context.drawImage(image, 0, 0, width, height);
    // canvas.toBlob（と convertToBlob）は Chromium では idle 時間に符号化するため、ボードの
    // アニメーションで idle が無いと開始まで 1 秒、遅い端末では完了まで 5 秒以上待つ。
    // クリック 1 回の処理なので、同期の toDataURL で符号化して待たせない。
    const png = canvas.toDataURL("image/png");
    if (!png.startsWith("data:image/png")) throw new Error("png");
    const bytes = atob(png.slice(png.indexOf(",") + 1));
    const data = new Uint8Array(bytes.length);
    for (let i = 0; i < bytes.length; i++) data[i] = bytes.charCodeAt(i);
    return new Blob([data], { type: "image/png" });
  } finally {
    URL.revokeObjectURL(url);
  }
}
// バーンダウンの図を 1 枚の画像（SVG 文字列）にする。図の「画像をコピー」と、スプリントレビュー用
// まとめの「画像をまとめて保存」（#169）が同じ描画を使い、見た目を二重に持たない。図が無ければ null。
// 図はボードの手選びに関係なく、いつも Sprint の全 PBI で描く（2026-12-09、ADR 032）。
export function burndownImageSvg(data) {
  const drawn = chart(data),
    svg = drawn.querySelector("svg");
  if (!svg) return null;
  const shown = displayFor(data).summary;
  const title =
    data.milestones.find((m) => m.number === data.milestone)?.title ||
    "バーンダウン";
  const legend = [...drawn.querySelectorAll(".burn-legend span")].map(
    (span) => ({
      label: span.textContent,
      color: span.classList.contains("burn-ideal-label")
        ? imagePalette.ideal
        : imagePalette.actual,
    }),
  );
  return {
    markup: chartImageSvg(svg, {
      title: `${title} バーンダウン`,
      remaining: remainingText(shown),
      legend,
    }),
    width: 720,
    height: 490,
  };
}
const summaryFields = [
  "remainingHours",
  "estimatedHours",
  "unestimated",
  "estimated",
  "total",
  "cancelled",
  "deferred",
  "deferredHours",
];
// ボードで表示中のPBIだけを合計した表示用データ。PBI別の内訳がない応答
// （古い記録・旧API）は推測で按分せず、元のスプリント全体のまま返す。
export function focusOnPbis(data, pbis) {
  if (!Array.isArray(pbis) || !data?.pbis || typeof data.pbis !== "object")
    return data;
  const selected = new Set(pbis);
  const sum = (values, fields) =>
    Object.fromEntries(
      fields.map((field) => [
        field,
        values.reduce((total, value) => total + (value?.[field] ?? 0), 0),
      ]),
    );
  const pick = (map) =>
    Object.entries(map)
      .filter(([pbi]) => selected.has(pbi))
      .map(([, value]) => value);
  const picked = pick(data.pbis);
  const summary = {
    ...sum(picked, summaryFields),
    excludedChildren: 0,
    // 旧 API の PBI 別集計には無い。無い PBI があれば 0 と断定しない。
    ...(picked.every((value) => Number.isSafeInteger(value?.openUnestimated))
      ? { openUnestimated: sum(picked, ["openUnestimated"]).openUnestimated }
      : {}),
  };
  return {
    ...data,
    focus: {
      pbis: pbis.length,
      inSprint: Object.keys(data.pbis).filter((pbi) => selected.has(pbi))
        .length,
    },
    current: summary,
    display:
      data.display?.mode === "historical"
        ? { ...data.display, summary }
        : data.display,
    rebase: data.rebase && {
      ...data.rebase,
      observations: (data.rebase.observations || []).map((point) =>
        point.byPbi
          ? {
              ...point,
              ...sum(pick(point.byPbi), [
                "remainingHours",
                "assumedIncompleteTasks",
                "deferredHours",
              ]),
            }
          : { ...point, remainingHours: null, reason: "pbi_unavailable" },
      ),
    },
  };
}
// ボードで手選びした PBI がこのスプリントの一部だけのときの注記（ADR 032）。上の数字と図は全 PBI のままにし、
// 手選びの分は 1 行の参考に下げる。手選びが Sprint の作業のある PBI を全部含む・PBI 別の記録が無いときは出さない。
export function focusNote(data, pbis) {
  if (!Array.isArray(pbis) || !data?.pbis || typeof data.pbis !== "object")
    return null;
  const all = Object.keys(data.pbis),
    chosen = new Set(pbis);
  const inSprint = all.filter((pbi) => chosen.has(pbi)).length;
  if (inSprint === all.length) return null;
  const shown = displayFor(focusOnPbis(data, pbis)).summary;
  const numbers = shown?.estimated
    ? `残り ${hours(shown.remainingHours)}h / 全体 ${hours(shown.estimatedHours)}h`
    : "見積のある作業なし";
  return `上の数字と図はこのスプリントの全PBI ${all.length}件です。ボードで表示中のPBIだけ（${inSprint}件）なら ${numbers}。`;
}
// デイリー用の 1 行（#103）: 残りの学校日と、今日の位置の青い理想線との差。
// 理想は図と同じ定義（最初の学校日に全体見積、最終学校日に 0、学校日 index に沿った直線。
// 学校日外の日は前後の学校日の間を暦日の比で内挿）。進行中の表示で、日程が 2 日以上あり、
// 今日が最初〜最終学校日のときだけ返す。終わった Sprint・日程なし・開始前・期間後は推測しない。
export function burnPace(data, today) {
  const display = displayFor(data),
    shown = display.summary;
  if (display.mode !== "live" || !shown?.estimated) return null;
  const remaining = shown.remainingHours,
    total = shown.estimatedHours;
  if (!Number.isFinite(remaining) || !Number.isFinite(total)) return null;
  const days = [...new Set(data.schedule?.schoolDays || [])].sort();
  if (
    days.length < 2 ||
    typeof today !== "string" ||
    today < days[0] ||
    today > days.at(-1)
  )
    return null;
  let index = days.indexOf(today);
  if (index < 0) {
    const next = days.findIndex((day) => day > today);
    const time = (date) => Date.parse(`${date}T00:00:00Z`);
    index =
      next -
      1 +
      (time(today) - time(days[next - 1])) /
        (time(days[next]) - time(days[next - 1]));
  }
  const round = (value) => Math.round(value * 10) / 10;
  const ideal = round(total * (1 - index / (days.length - 1))),
    diff = round(remaining - ideal),
    left = days.filter((day) => day >= today).length;
  const when = left === 1 ? "今日が最終学校日" : `残り ${left} 学校日`;
  const gap =
    diff === 0
      ? "理想の線どおり"
      : `理想の線より ${hours(Math.abs(diff))}h ${diff > 0 ? "多い" : "少ない"}`;
  return {
    left,
    ideal,
    diff,
    text: `${when} · ${gap}`,
    label: `${when}。今日の位置の理想の線は${hours(ideal)}時間、残りは${hours(remaining)}時間で、${diff === 0 ? "理想の線どおり" : `理想の線より${hours(Math.abs(diff))}時間${diff > 0 ? "多い" : "少ない"}`}。`,
  };
}
export function chart(data) {
  const root = node("section", undefined, "burn-chart");
  const display = displayFor(data),
    summary = display.summary,
    historical = display.mode === "historical",
    rebased = data.rebase?.policy === "latest-scope-observed-completion-v1",
    projected = new Map(
      (rebased ? data.rebase.observations || [] : []).map((p) => [p.at, p]),
    );
  const daily = new Map();
  for (const observation of data.observations)
    if (
      Date.parse(observation.at) <= Date.parse(display.observedAt) &&
      (!daily.has(observation.day) ||
        Date.parse(daily.get(observation.day).at) < Date.parse(observation.at))
    )
      daily.set(observation.day, {
        ...observation,
        estimated: summary?.estimated ?? 0,
        unestimated: summary?.unestimated ?? 0,
        remainingHours: Number.isFinite(
          projected.get(observation.at)?.remainingHours,
        )
          ? projected.get(observation.at).remainingHours +
            deferredOf(projected.get(observation.at))
          : null,
        assumedIncompleteTasks:
          projected.get(observation.at)?.assumedIncompleteTasks ?? 0,
      });
  const points = [...daily.values()].sort((a, b) => a.day.localeCompare(b.day));
  if (!summary?.estimated && !points.some((p) => p.estimated)) {
    root.append(
      node(
        "p",
        !summary
          ? "記録なし"
          : summary.total
            ? `見積時間が未設定です（${summary.unestimated}件）。`
            : "このスプリントのProject内作業Issueはありません。",
        "burn-empty",
      ),
    );
    return root;
  }
  const schoolDays = [...(data.schedule?.schoolDays || [])].sort();
  // 学校日が軸の正本。範囲外の履歴は保存したまま描画だけ除外する。
  const visiblePoints = schoolDays.length
    ? points.filter(
        (point) => point.day >= schoolDays[0] && point.day <= schoolDays.at(-1),
      )
    : points;
  const days = [
    ...new Set([...schoolDays, ...visiblePoints.map((p) => p.day)]),
  ].sort();
  const ticks = schoolDays.length ? schoolDays : days;
  if (!days.length) {
    root.append(node("p", "記録なし", "burn-empty"));
    return root;
  }
  const ideal =
    schoolDays.length >= 2 && summary?.estimated
      ? summary.estimatedHours
      : null;
  const svg = svgNode("svg", {
    viewBox: "0 0 720 380",
    role: "img",
    "aria-label": `学校日を等間隔にした残り見積時間。学校日間の観測は日付の比率で配置。青は${historical ? "最終記録の" : "現在の"}全体見積から計算した理想、赤は${rebased ? "同じ全体見積から観測時の完了分を引いた再計算。中空点は開始基準で実測ではありません" : "再計算データ未取得"}。単位は時間。`,
  });
  const max = Math.max(
    1,
    ideal || 0,
    ...visiblePoints.map((p) => p.remainingHours),
  );
  const x = (day) => {
    if (ticks.length === 1) return 60;
    let index = ticks.indexOf(day);
    if (index < 0) {
      const next = ticks.findIndex((tick) => tick > day);
      // day は保存済みJST暦日。UTC midnightは日数差の計算だけに使い、
      // 観測時刻や端末のtimezoneで日付を再解釈しない。
      const time = (date) => Date.parse(`${date}T00:00:00Z`);
      index =
        next -
        1 +
        (time(day) - time(ticks[next - 1])) /
          (time(ticks[next]) - time(ticks[next - 1]));
    }
    return 60 + (index / (ticks.length - 1)) * 620;
  };
  const y = (value) => 310 - (value / max) * 260;
  for (let i = 0; i <= 4; i++) {
    const value = (max * i) / 4;
    svg.append(
      svgNode("line", {
        x1: 60,
        x2: 680,
        y1: y(value),
        y2: y(value),
        class: "burn-grid",
      }),
      svgNode(
        "text",
        { x: 50, y: y(value) + 5, "text-anchor": "end", class: "burn-axis" },
        hours(value),
      ),
    );
  }
  svg.append(svgNode("text", { x: 12, y: 24, class: "burn-axis" }, "h"));
  if (ideal !== null) {
    // 最新の全体見積を最初から引き直す。追加見積の日にも折れ曲げない。
    const idealPath = `M ${x(schoolDays[0])} ${y(ideal)} L ${x(schoolDays.at(-1))} ${y(0)}`;
    svg.append(
      svgNode("path", {
        d: idealPath,
        class: "burn-ideal",
        fill: "none",
      }),
    );
  }
  const baseline =
    rebased &&
    ideal !== null &&
    schoolDays[0] <= todayJst(new Date(display.observedAt).getTime());
  let path = baseline ? `M ${x(schoolDays[0])} ${y(ideal)}` : "",
    previous = null;
  let marker;
  const pointMarkers = [];
  if (baseline) {
    const label = `${schoolDays[0]}: 開始基準 ${hours(ideal)}h（全体見積・実測ではありません）`;
    marker = svgNode("circle", {
      cx: x(schoolDays[0]),
      cy: y(ideal),
      r: 6,
      class: "burn-baseline",
      "aria-label": label,
    });
    marker.append(svgNode("title", {}, label));
  }
  for (const point of visiblePoints) {
    if (!point.estimated || !Number.isFinite(point.remainingHours)) {
      previous = null;
      continue;
    }
    const px = x(point.day),
      py = y(point.remainingHours);
    const adjacent =
      (previous &&
        days.indexOf(point.day) === days.indexOf(previous.day) + 1) ||
      (baseline && point === visiblePoints[0] && point.day === schoolDays[0]);
    path += adjacent ? ` L ${px} ${py}` : ` M ${px} ${py}`;
    previous = point;
    const observationLabel = `${point.day}: ${hours(point.remainingHours)}h${rebased ? "（最新見積で再計算）" : ""} / 未見積${point.unestimated}件 / ${schoolDays.includes(point.day) ? "学校日の観測" : "学校日外の観測"} / ${new Date(point.at).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" })} JST`;
    const circle = svgNode("circle", {
      "aria-label": observationLabel,
      cx: px,
      cy: py,
      r: 4,
      class: "burn-point",
    });
    circle.append(svgNode("title", {}, observationLabel));
    pointMarkers.push(circle);
  }
  svg.append(svgNode("path", { d: path, class: "burn-actual", fill: "none" }));
  if (marker) svg.append(marker);
  svg.append(...pointMarkers);
  const stride = Math.max(1, Math.ceil(ticks.length / 10));
  ticks.forEach((day, i) => {
    if (i % stride === 0 || i === ticks.length - 1) {
      const label = `${day} ${schoolDays.includes(day) ? "学校日" : "学校日外の観測日"}`;
      const tick = svgNode(
        "text",
        {
          x: x(day),
          y: 340,
          "text-anchor": "middle",
          class: "burn-axis",
          "aria-label": label,
        },
        day.slice(5).replace("-", "/"),
      );
      tick.append(svgNode("title", {}, label));
      svg.append(tick);
    }
  });
  root.append(svg);
  const legend = node("div", undefined, "burn-legend");
  if (ideal !== null)
    legend.append(
      node(
        "span",
        historical ? "理想（最終記録の全体見積）" : "理想（現在の全体見積）",
        "burn-ideal-label",
      ),
    );
  legend.append(node("span", "実際（最新見積で再計算）", "burn-actual-label"));
  root.append(legend);
  if (!rebased)
    root.append(
      node(
        "p",
        "再計算データを取得できません。最新を取得してください。",
        "burn-note",
      ),
    );
  if (baseline)
    root.append(
      node(
        "p",
        "中空点は全体見積の開始基準（実測ではありません）。",
        "burn-note",
      ),
    );
  if (rebased && visiblePoints.some((p) => !Number.isFinite(p.remainingHours)))
    root.append(
      node("p", "完了状況の記録が不足する日は空白です。", "burn-note"),
    );
  if (visiblePoints.some((p) => p.assumedIncompleteTasks > 0))
    root.append(
      node(
        "p",
        "当時の記録にない現在のIssueは未完了として再計算しています。",
        "burn-note",
      ),
    );
  if (!visiblePoints.length) root.append(node("p", "記録なし", "burn-note"));
  return root;
}
export function createBurndown({ onPrivate, onFieldPrivate, onClose }) {
  const dialog = node("dialog", undefined, "burn-panel");
  dialog.id = "burndown-panel";
  dialog.setAttribute("aria-labelledby", "burndown-heading");
  const top = node("div", undefined, "burn-top"),
    heading = node("h2", "バーンダウン"),
    actions = node("div", undefined, "burn-top-actions"),
    settingsToggle = node("button", undefined, "burn-settings-toggle"),
    close = node("button", "×", "icon-button");
  heading.id = "burndown-heading";
  close.type = "button";
  close.setAttribute("aria-label", "バーンダウンを閉じる");
  settingsToggle.id = "burn-settings-toggle";
  settingsToggle.type = "button";
  settingsToggle.setAttribute("aria-label", "学校日程");
  settingsToggle.setAttribute("aria-haspopup", "dialog");
  settingsToggle.setAttribute("aria-expanded", "false");
  settingsToggle.setAttribute("aria-controls", "burn-settings-popover");
  settingsToggle.hidden = true;
  if (window.BoardIcons?.calendar)
    settingsToggle.innerHTML = window.BoardIcons.calendar;
  settingsToggle.append(node("span", "学校日程"));
  const copyImage = node("button", undefined, "burn-settings-toggle");
  copyImage.id = "burn-copy-image";
  copyImage.type = "button";
  copyImage.hidden = true;
  if (window.BoardIcons?.copy) copyImage.innerHTML = window.BoardIcons.copy;
  copyImage.append(node("span", "画像をコピー"));
  actions.append(copyImage, settingsToggle, close);
  top.append(heading, actions);
  const select = node("select");
  select.setAttribute("aria-label", "バーンダウンのスプリント");
  const content = node("div", undefined, "burn-content"),
    notice = node("p", undefined, "burn-notice");
  notice.setAttribute("role", "status");
  notice.hidden = true;
  const copyStatus = node("p", undefined, "burn-copy-status");
  copyStatus.id = "burn-copy-status";
  copyStatus.setAttribute("role", "status");
  copyStatus.setAttribute("aria-live", "polite");
  let copyTimer;
  const showCopyStatus = (state, text) => {
    clearTimeout(copyTimer);
    copyStatus.dataset.state = state;
    copyStatus.textContent = text;
    copyTimer = setTimeout(() => {
      copyStatus.textContent = "";
      delete copyStatus.dataset.state;
    }, 4000);
  };
  const settings = node("section", undefined, "burn-settings"),
    settingsTop = node("div", undefined, "burn-settings-top"),
    settingsLabel = node("h3", "学校日程"),
    settingsClose = node("button", "×", "icon-button"),
    form = node("form"),
    proposal = node("p", undefined, "burn-note burn-calendar-proposal"),
    save = node("button", "日程を保存", "burn-settings-save"),
    error = node("p", undefined, "burn-settings-error");
  settings.id = "burn-settings-popover";
  settings.hidden = true;
  settings.setAttribute("role", "dialog");
  settings.setAttribute("aria-labelledby", "burn-settings-heading");
  settingsLabel.id = "burn-settings-heading";
  settingsClose.type = "button";
  settingsClose.setAttribute("aria-label", "学校日程を閉じる");
  settingsTop.append(settingsLabel, settingsClose);
  const calendar = createSchoolCalendar({
    onChange(days) {
      const draft = activeDraft();
      if (!draft) return;
      draft.days = days;
      draft.dirty = true;
      draft.proposal = false;
      draft.error = null;
      renderSettings(currentData);
    },
  });
  save.type = "submit";
  error.setAttribute("role", "alert");
  error.hidden = true;
  form.append(calendar.element, proposal, save, error);
  settings.append(settingsTop, form);
  top.append(settings);
  top.append(copyStatus);
  dialog.append(top, select, content, notice);
  document.body.append(dialog);
  const cache = new Map(),
    scheduleDrafts = new Map(),
    verified = new Map(),
    attempted = new Map();
  let defaultMilestone = null,
    scope = null,
    currentData = null,
    controller,
    generation = 0,
    sourceGeneration = 0,
    origin,
    selected = null,
    pbis = null,
    loading = false,
    refreshQueued = false,
    wakeQueued = null;
  const key = () => (selected === null ? defaultMilestone : selected);
  function closeSettings(restoreFocus = false) {
    settings.hidden = true;
    settingsToggle.setAttribute("aria-expanded", "false");
    if (restoreFocus && dialog.open && !settingsToggle.hidden)
      settingsToggle.focus({ preventScroll: true });
  }
  const hide = () => {
    wakeQueued = null;
    if (!dialog.open) return;
    closeSettings();
    generation++;
    refreshQueued = false;
    dialog.close();
    content.replaceChildren();
    copyImage.hidden = true;
    clearTimeout(copyTimer);
    copyStatus.textContent = "";
    delete copyStatus.dataset.state;
    notice.hidden = true;
    origin?.focus?.({ preventScroll: true });
    onClose();
  };
  const invalidate = () => {
    sourceGeneration++;
    controller?.abort();
    verified.clear();
    attempted.clear();
    cache.clear();
    scheduleDrafts.clear();
    defaultMilestone = null;
    selected = null;
    select.replaceChildren();
    delete select.dataset.options;
    content.replaceChildren();
    currentData = null;
    scope = null;
    generation++;
    calendar.setState({ days: [], month: todayJst().slice(0, 7) });
    delete form.dataset.milestone;
    delete form.dataset.revision;
    settingsToggle.hidden = true;
    hide();
  };
  close.onclick = hide;
  dialog.addEventListener("cancel", (e) => {
    e.preventDefault();
    if (!settings.hidden) closeSettings(true);
    else hide();
  });
  settingsClose.onclick = () => closeSettings(true);
  dialog.addEventListener("pointerdown", (event) => {
    if (
      !settings.hidden &&
      !settings.contains(event.target) &&
      !settingsToggle.contains(event.target)
    )
      closeSettings();
  });
  dialog.addEventListener("focusin", (event) => {
    if (
      !settings.hidden &&
      !settings.contains(event.target) &&
      !settingsToggle.contains(event.target)
    )
      closeSettings();
  });
  dialog.onclick = (e) => {
    if (e.target === dialog) {
      const r = dialog.getBoundingClientRect();
      if (
        e.clientX < r.left ||
        e.clientX > r.right ||
        e.clientY < r.top ||
        e.clientY > r.bottom
      )
        hide();
    }
  };
  function draftFor(data) {
    let draft = scheduleDrafts.get(data.milestone);
    if (!draft) {
      draft = {
        days: [],
        revision: "0",
        dirty: false,
        saving: false,
        error: null,
        initialized: false,
        proposal: false,
        month: null,
      };
      scheduleDrafts.set(data.milestone, draft);
    }
    if (!draft.dirty && !draft.saving) {
      draft.days = [...(data.schedule?.schoolDays || [])];
      draft.revision = data.schedule?.revision || "0";
    }
    return draft;
  }
  const activeDraft = () =>
    currentData && form.dataset.milestone === String(currentData.milestone)
      ? scheduleDrafts.get(currentData.milestone)
      : null;
  function renderSettings(data) {
    const previous = scheduleDrafts.get(Number(form.dataset.milestone));
    if (previous) previous.month = calendar.month;
    const changed = form.dataset.milestone !== String(data.milestone);
    const draft = draftFor(data);
    settingsToggle.hidden = !data.milestone;
    if (!data.milestone) closeSettings();
    calendar.setState({
      days: draft.days,
      ...(changed
        ? { month: draft.month || (draft.days[0] || todayJst()).slice(0, 7) }
        : {}),
    });
    proposal.hidden = !draft.proposal;
    proposal.textContent = draft.proposal ? "平日を仮選択中（未保存）" : "";
    form.dataset.milestone = String(data.milestone);
    form.dataset.revision = draft.revision;
    save.disabled = draft.saving;
    error.hidden = !draft.error;
    if (draft.error) {
      error.replaceChildren(node("span", draft.error));
      const reset = node("button", "最新の日程に戻す");
      reset.type = "button";
      reset.onclick = () => {
        if (activeDraft() !== draft) return;
        draft.dirty = false;
        draft.proposal = false;
        draft.error = null;
        renderSettings(currentData);
        void load();
      };
      error.append(reset);
    }
  }
  copyImage.onclick = () => {
    if (!content.querySelector(".burn-chart svg") || !currentData) return;
    const data = currentData,
      image = burndownImageSvg(data);
    if (!image) return;
    const markup = image.markup;
    // 同じ Sprint の再読み込み（ボードの同期など）では結果を出す。別の Sprint に切り替えた後だけ黙る。
    const viewed = data.milestone;
    // ClipboardItem へ Promise を渡し、クリック直後に write を呼ぶ（Safari のユーザー操作の条件）。
    let written;
    try {
      written = navigator.clipboard.write([
        new ClipboardItem({ "image/png": svgToPng(markup) }),
      ]);
    } catch (error) {
      written = Promise.reject(error);
    }
    written.then(
      () => {
        if (currentData?.milestone !== viewed || !dialog.open) return;
        showCopyStatus(
          "done",
          "図を画像でコピーしました。スライドに貼り付けられます。",
        );
      },
      () => {
        if (!dialog.open) return;
        showCopyStatus(
          "error",
          "画像をコピーできませんでした。ブラウザのクリップボード許可を確かめてください。",
        );
      },
    );
  };
  settingsToggle.onclick = () => {
    if (!settings.hidden) {
      closeSettings(true);
      return;
    }
    if (!currentData) return;
    const draft = activeDraft();
    if (!draft) return;
    if (
      !draft.initialized &&
      !draft.dirty &&
      !draft.saving &&
      !draft.days.length &&
      currentData.schedule?.revision === "0"
    ) {
      const due = currentData.milestones.find(
        (m) => m.number === currentData.milestone,
      )?.dueOn;
      const days = weekdayProposal(due);
      if (days.length) {
        draft.days = days;
        draft.dirty = true;
        draft.proposal = true;
      }
    }
    draft.initialized = true;
    settings.hidden = false;
    settingsToggle.setAttribute("aria-expanded", "true");
    renderSettings(currentData);
    calendar.element
      .querySelector('button[data-day][tabindex="0"]')
      ?.focus({ preventScroll: true });
  };
  function render(raw) {
    currentData = raw;
    // 数字と図は Sprint の全 PBI（ADR 032）。ボードの手選びは下の注記だけに使う。
    const data = raw;
    const display = displayFor(data),
      shown = display.summary,
      historical = display.mode === "historical";
    const today = todayJst();
    const optionsKey = JSON.stringify(data.milestones);
    if (select.dataset.options !== optionsKey) {
      select.dataset.options = optionsKey;
      select.replaceChildren(
        ...data.milestones.map((m) => {
          const o = node("option", m.title);
          o.value = m.number;
          return o;
        }),
      );
    }
    select.value = String(data.milestone);
    const renderKey = JSON.stringify([
      pbis,
      data.scope,
      data.milestone,
      data.current,
      data.display,
      data.observations,
      data.rebase,
      data.schedule?.schoolDays,
      data.recordingLimited,
      today,
    ]);
    if (
      content.dataset.renderKey !== renderKey ||
      !content.querySelector(".burn-summary")
    ) {
      content.dataset.renderKey = renderKey;
      const summary = node("div", undefined, "burn-summary");
      summary.append(
        node("strong", remainingText(shown)),
        node(
          "span",
          shown
            ? `未完了の見積合計 · 未見積 ${shown.unestimated}件`
            : "記録なし",
        ),
      );
      const pace = burnPace(data, today);
      if (pace) {
        const line = node("span", pace.text, "burn-pace");
        line.setAttribute("aria-label", pace.label);
        line.title = pace.label;
        summary.append(line);
      }
      content.replaceChildren(
        summary,
        chart(data),
        node("p", observedLabel(display), "burn-note burn-observed"),
      );
      const focus = focusNote(data, pbis);
      if (focus) content.append(node("p", focus, "burn-note burn-focus"));
      if (shown?.excludedChildren)
        content.append(
          node(
            "p",
            `Projectの対象外と確認した直接の子Issue ${shown.excludedChildren}件は含みません。`,
            "burn-note",
          ),
        );
      if (data.recordingLimited && !historical)
        content.append(
          node(
            "p",
            "本日の記録上限に達しました。上の数値は現在値、図は直近の保存済み観測です。",
            "burn-note",
          ),
        );
    } else {
      content.querySelector(".burn-observed").textContent =
        observedLabel(display);
    }
    copyImage.hidden = !content.querySelector(".burn-chart svg");
    renderSettings(data);
  }
  function showPrevious() {
    const old = cache.get(key());
    if (old) {
      render(old);
      return true;
    }
    currentData = null;
    settingsToggle.hidden = true;
    copyImage.hidden = true;
    closeSettings();
    content.replaceChildren(node("p", "記録を読み込んでいます…", "burn-empty"));
    return false;
  }
  function remember(data) {
    if (scope !== null && scope !== data.scope) {
      cache.clear();
      scheduleDrafts.clear();
      verified.clear();
      attempted.clear();
    }
    scope = data.scope;
    cache.delete(data.milestone);
    cache.set(data.milestone, data);
    while (cache.size > 12) {
      const oldest = cache.keys().next().value;
      cache.delete(oldest);
      verified.delete(oldest);
      attempted.delete(oldest);
      // Unsaved choices and the once-only proposal decision survive cache eviction.
    }
  }
  async function load() {
    if (loading || scheduleDrafts.get(key())?.saving) {
      refreshQueued = true;
      generation++;
      return;
    }
    refreshQueued = false;
    loading = true;
    controller?.abort();
    controller = new AbortController();
    const session = ++generation,
      source = sourceGeneration,
      requested = selected,
      attempt = { at: Date.now(), day: todayJst() };
    attempted.set(key(), attempt);
    notice.hidden = true;
    if (!currentData || currentData.milestone !== key()) showPrevious();
    try {
      const response = await fetch(
          `api/burndown${requested ? `?milestone=${requested}` : ""}`,
          { signal: controller.signal, cache: "no-store" },
        ),
        data = await response.json();
      if (source !== sourceGeneration) return;
      if (response.status === 403 || response.status === 401) {
        invalidate();
        if (response.status === 401 || data.error === "scope_not_public")
          onPrivate();
        else onFieldPrivate();
        return;
      }
      if (session !== generation || !dialog.open) return;
      if (response.status === 404) {
        cache.delete(key());
        currentData = null;
        content.replaceChildren();
        settingsToggle.hidden = true;
        copyImage.hidden = true;
        closeSettings();
        throw new Error("このスプリントは現在の対象にありません。");
      }
      if (!response.ok)
        throw new Error("更新できませんでした。前回の観測を表示しています。");
      if (
        !data.ok ||
        !Array.isArray(data.milestones) ||
        !Array.isArray(data.observations) ||
        !data.current ||
        typeof data.scope !== "string"
      )
        throw new Error("記録を確認できませんでした。");
      remember(data);
      // A read begun yesterday may finish after midnight with yesterday's
      // observation. Do not count that flight as today's verification.
      verified.set(data.milestone, { at: Date.now(), day: attempt.day });
      attempted.set(data.milestone, attempt);
      if (requested === null) defaultMilestone = data.milestone;
      selected = data.milestone;
      render(data);
    } catch (e) {
      if (
        source !== sourceGeneration ||
        session !== generation ||
        e.name === "AbortError"
      )
        return;
      notice.replaceChildren(
        node("span", currentData ? e.message : "記録を取得できませんでした。"),
      );
      const retry = node("button", "再試行");
      retry.type = "button";
      retry.onclick = load;
      notice.append(retry);
      notice.hidden = false;
      if (!currentData) {
        content.replaceChildren();
        settingsToggle.hidden = true;
        copyImage.hidden = true;
        closeSettings();
      }
    } finally {
      loading = false;
      if (refreshQueued && dialog.open) {
        refreshQueued = false;
        wakeQueued = null;
        void load();
      } else if (wakeQueued) {
        const queued = wakeQueued;
        wakeQueued = null;
        wake(queued.boardMilestone);
      }
    }
  }
  form.onsubmit = async (event) => {
    event.preventDefault();
    const draft = activeDraft();
    if (!draft || draft.saving) return;
    const days = [...draft.days].sort(),
      submittedDraft = JSON.stringify(days);
    if (
      days.length > 60 ||
      new Set(days).size !== days.length ||
      days.some(
        (d) =>
          !/^20\d{2}-\d{2}-\d{2}$/.test(d) ||
          !Number.isFinite(Date.parse(d + "T00:00:00Z")) ||
          new Date(d + "T00:00:00Z").toISOString().slice(0, 10) !== d,
      ) ||
      (days.length > 1 &&
        Date.parse(days.at(-1)) - Date.parse(days[0]) > 180 * 86400000)
    ) {
      error.textContent =
        "実在する日付を重複なく60日以内・期間180日以内で指定してください。";
      error.hidden = false;
      return;
    }
    if (
      !(days.length === 0 && currentData.schedule?.revision === "0") &&
      JSON.stringify(days) ===
        JSON.stringify(currentData.schedule?.schoolDays || [])
    ) {
      draft.dirty = false;
      draft.proposal = false;
      draft.error = null;
      renderSettings(currentData);
      return;
    }
    const target = currentData.milestone,
      source = sourceGeneration,
      targetScope = scope,
      submittedData = currentData;
    generation++;
    draft.saving = true;
    draft.error = null;
    renderSettings(currentData);
    try {
      const response = await fetch(
          `api/burndown/schedule?milestone=${target}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              schoolDays: days,
              expectedRevision: draft.revision,
              requestId: crypto.randomUUID(),
            }),
          },
        ),
        data = await response.json();
      if (source !== sourceGeneration) return;
      if (response.status === 403 || response.status === 401) {
        invalidate();
        if (response.status === 401 || data.error === "scope_not_public")
          onPrivate();
        else onFieldPrivate();
        return;
      }
      if (scheduleDrafts.get(target) !== draft || scope !== targetScope) return;
      if (!response.ok)
        throw new Error(
          response.status === 409
            ? "日程が別の操作で更新されました。再取得して確認してください。"
            : "保存結果を確認できません。再取得して確認してください。",
        );
      if (
        !Array.isArray(data.schedule?.schoolDays) ||
        typeof data.schedule?.revision !== "string"
      )
        throw new Error(
          "保存結果を確認できません。再取得して確認してください。",
        );
      draft.dirty = JSON.stringify(draft.days) !== submittedDraft;
      if (!draft.dirty) draft.proposal = false;
      draft.revision = data.schedule.revision;
      const next = {
        ...(cache.get(target) || submittedData),
        schedule: data.schedule,
      };
      remember(next);
      if (dialog.open && key() === target) render(next);
    } catch (e) {
      if (scheduleDrafts.get(target) !== draft || scope !== targetScope) return;
      draft.error = e.message;
    } finally {
      draft.saving = false;
      if (
        dialog.open &&
        currentData?.milestone === target &&
        scheduleDrafts.get(target) === draft
      )
        renderSettings(currentData);
      if (dialog.open && source === sourceGeneration) {
        wakeQueued = null;
        refreshQueued = true;
        if (!loading) {
          refreshQueued = false;
          void load();
        }
      }
    }
  };
  select.onchange = () => {
    selected = Number(select.value);
    closeSettings();
    error.hidden = true;
    generation++;
    showPrevious();
    void load();
  };
  function wake(boardMilestone) {
    if (
      !dialog.open ||
      document.visibilityState === "hidden" ||
      !navigator.onLine
    )
      return;
    const target = key(),
      checked = verified.get(target),
      attempt = attempted.get(target),
      now = Date.now(),
      day = todayJst(now),
      outsideBoard = boardMilestone !== "" && Number(boardMilestone) !== target;
    if (
      checked &&
      checked.day === day &&
      (!outsideBoard || now - checked.at < 45000)
    )
      return;
    // Repeated focus/online wakes neither invalidate a fresh flight nor turn a
    // failed read into a 5-second poll. A new JST day remains an immediate wake.
    if (attempt?.day === day && now - attempt.at < 45000) return;
    if (loading || scheduleDrafts.get(target)?.saving) {
      // Passive wakes do not invalidate a complete read already in flight.
      // Recheck freshness and visibility after it settles; keep at most one.
      wakeQueued = { boardMilestone };
      return;
    }
    void load();
  }
  return {
    open(milestone, displayedPbis = null) {
      origin = document.activeElement;
      selected = milestone ? Number(milestone) : selected;
      pbis = Array.isArray(displayedPbis) ? [...displayedPbis] : null;
      closeSettings();
      error.hidden = true;
      dialog.showModal();
      showPrevious();
      close.focus();
      void load();
    },
    get visible() {
      return dialog.open;
    },
    refresh() {
      if (dialog.open) void load();
    },
    wake,
    close: hide,
    invalidate,
  };
}
