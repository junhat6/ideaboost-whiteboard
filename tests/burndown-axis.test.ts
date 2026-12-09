import test from "node:test";
import assert from "node:assert/strict";
import {
  burnPace,
  chart,
  focusNote,
  focusOnPbis,
  remainingText,
} from "../web/burndown.js";

// Minimal read-only DOM for executing the actual chart export without Chromium.
class Element {
  children: Element[] = [];
  attributes: Record<string, string> = {};
  className = "";
  textContent = "";
  constructor(readonly tag: string) {}
  setAttribute(name: string, value: string) {
    this.attributes[name] = value;
  }
  append(...children: Element[]) {
    this.children.push(...children);
  }
}
function render(input: any, legacy = false) {
  // API接続以外の軸テストは、既知の合成状態から返る再計算payloadを明示する。
  const data =
    legacy || input.rebase
      ? input
      : {
          ...input,
          rebase: {
            policy: "latest-scope-observed-completion-v1",
            observations: input.observations.map((p: any) => ({
              at: p.at,
              day: p.day,
              remainingHours: p.estimated ? p.remainingHours : null,
            })),
          },
        };
  const before = globalThis.document;
  globalThis.document = {
    createElement: (tag: string) => new Element(tag),
    createElementNS: (_ns: string, tag: string) => new Element(tag),
  } as unknown as Document;
  try {
    return chart(data) as unknown as Element;
  } finally {
    globalThis.document = before;
  }
}
function nodes(root: Element, className: string): Element[] {
  return [
    root,
    ...root.children.flatMap((child) => nodes(child, className)),
  ].filter((element) =>
    (element.attributes.class || element.className)
      .split(" ")
      .includes(className),
  );
}
const summary = {
  estimatedHours: 60,
  remainingHours: 23,
  estimated: 14,
  unestimated: 10,
  total: 24,
  cancelled: 1,
  excludedChildren: 1,
};
const observation = (day: string, at: string, remainingHours: number) => ({
  ...summary,
  day,
  at,
  remainingHours,
});
const data = {
  observedAt: "2026-10-28T18:02:47.093Z",
  current: summary,
  schedule: {
    schoolDays: [
      "2026-10-29",
      "2026-11-02",
      "2026-11-04",
      "2026-11-05",
      "2026-11-06",
      "2026-11-09",
    ],
    revision: "saved",
  },
  observations: [
    observation("2026-10-28", "2026-10-28T10:13:18.433Z", 53),
    observation("2026-10-29", "2026-10-28T18:02:40.037Z", 23),
  ],
};
test("学校日開始前の観測は描画から除外し、保存日程と履歴は変更しない", () => {
  const before = structuredClone(data),
    root = render(data),
    points = nodes(root, "burn-point");
  assert.equal(points.length, 1);
  assert.match(points[0].children[0].textContent, /2026-10-29.*23h/);
  assert.deepEqual(data, before, "描画で学校日や保存履歴を変更しない");
});
function pathPoints(root: Element, className: string) {
  return [
    ...nodes(root, className)[0].attributes.d.matchAll(
      /([ML])\s+(-?[\d.]+)\s+(-?[\d.]+)/g,
    ),
  ].map((match) => ({
    command: match[1],
    x: Number(match[2]),
    y: Number(match[3]),
  }));
}
function at(day: string, remaining: number) {
  return observation(day, `${day}T08:00:00Z`, remaining);
}
test("学校日だけの場合は既存青線の座標と60/43の異なる指標を保持", () => {
  const root = render({
    ...data,
    observedAt: "2026-11-04T08:00:00Z",
    current: { ...summary, remainingHours: 43 },
    schedule: { schoolDays: ["2026-10-29", "2026-11-02", "2026-11-04"] },
    observations: [at("2026-10-29", 43)],
  });
  assert.equal(nodes(root, "burn-ideal")[0].attributes.d, "M 60 50 L 680 310");
  assert.ok(Number(nodes(root, "burn-point")[0].attributes.cy) > 50);
  assert.match(
    nodes(root, "burn-point")[0].attributes["aria-label"],
    /43h.*未見積10件/,
  );
});
test("学校日間の実観測は暦日比率で配置し、青は直線、未観測学校日で赤を切る", () => {
  const root = render({
    ...data,
    observedAt: "2026-11-04T08:00:00Z",
    current: { ...summary, remainingHours: 0 },
    schedule: { schoolDays: ["2026-10-29", "2026-11-02", "2026-11-04"] },
    observations: [
      at("2026-10-29", 43),
      at("2026-10-30", 35),
      at("2026-11-04", 0),
    ],
  });
  const ideal = pathPoints(root, "burn-ideal"),
    actual = pathPoints(root, "burn-actual");
  assert.equal(ideal.length, 2);
  assert.deepEqual(
    ideal.map((point) => point.y),
    [50, 310],
  );
  assert.equal(actual[2].x, 60 + 310 / 4);
  assert.deepEqual(
    actual.map((point) => point.command),
    ["M", "L", "L", "M"],
  );
  assert.equal(actual.at(-1)!.y, 310, "実際に完了した0hは正当な赤点");
  assert.equal(nodes(root, "burn-point").length, 3);
});
test("学校期間の前後の観測は非表示、境界学校日だけに軸を限定", () => {
  const root = render({
    ...data,
    observedAt: "2026-11-10T08:00:00Z",
    schedule: { schoolDays: ["2026-10-29", "2026-11-02"] },
    observations: [at("2026-10-28", 53), at("2026-11-10", 12)],
  });
  assert.equal(nodes(root, "burn-point").length, 0);
  assert.deepEqual(
    pathPoints(root, "burn-ideal").map((p) => p.x),
    [60, 680],
  );
  assert.equal(nodes(root, "burn-actual")[0].attributes.d, "M 60 50");
});
test("同日の順不同観測は最後の保存時刻を選び原JST時刻も示す", () => {
  const root = render({
    ...data,
    observations: [
      observation("2026-10-29", "2026-10-28T18:01:18.433Z", 53),
      observation("2026-10-29", "2026-10-28T16:00:00Z", 58),
    ],
  });
  const points = nodes(root, "burn-point");
  assert.equal(points.length, 1);
  assert.match(points[0].children[0].textContent, /53h.*3:01:18/);
});
test("未見積だけの観測は完了0hとして描かず、学校日外のunknownで赤線を切る", () => {
  const unknown = {
    ...at("2026-10-30", 0),
    estimated: 0,
    estimatedHours: 0,
    unestimated: 24,
  };
  const empty = render({ ...data, current: unknown, observations: [unknown] });
  assert.equal(nodes(empty, "burn-point").length, 0);
  assert.equal(nodes(empty, "burn-ideal").length, 0);
  assert.match(nodes(empty, "burn-empty")[0].textContent, /未設定/);
  const root = render({
    ...data,
    observedAt: "2026-11-02T08:00:00Z",
    schedule: { schoolDays: ["2026-10-29", "2026-11-02"] },
    observations: [at("2026-10-29", 43), unknown, at("2026-11-02", 23)],
  });
  assert.deepEqual(
    pathPoints(root, "burn-actual").map((point) => point.command),
    ["M", "L", "M"],
  );
  assert.equal(nodes(root, "burn-point").length, 2);
});
test("記録上限時に現在23hから未保存の赤点を作らない", () => {
  const root = render({
    ...data,
    recordingLimited: true,
    observations: [at("2026-10-29", 53)],
    observedAt: "2026-10-29T08:00:00Z",
  });
  assert.equal(nodes(root, "burn-point").length, 1);
  assert.match(nodes(root, "burn-point")[0].children[0].textContent, /53h/);
  assert.doesNotMatch(
    nodes(root, "burn-point")[0].children[0].textContent,
    /23h/,
  );
});
test("historical61hは現scopeの0や境界時刻以降の観測で書き換えない", () => {
  const cutoff = "2026-10-27T15:00:00Z",
    observedAt = "2026-10-27T14:59:59.999Z",
    root = render({
      ...data,
      current: {
        ...summary,
        remainingHours: 0,
        estimatedHours: 0,
        estimated: 0,
        total: 0,
      },
      display: {
        mode: "historical",
        summary: { ...summary, estimatedHours: 95.5, remainingHours: 61 },
        observedAt,
        cutoff,
      },
      schedule: {
        schoolDays: [
          "2026-10-21",
          "2026-10-22",
          "2026-10-23",
          "2026-10-26",
          "2026-10-27",
          "2026-10-28",
        ],
      },
      observations: [
        observation("2026-10-27", observedAt, 61),
        observation("2026-10-28", cutoff, 0),
      ],
    });
  const points = nodes(root, "burn-point");
  assert.equal(points.length, 1);
  assert.match(points[0].children[0].textContent, /61h.*23:59:59/);
  assert.equal(nodes(root, "burn-ideal")[0].attributes.d, "M 60 50 L 680 310");
  assert.equal(
    nodes(root, "burn-ideal-label")[0].textContent,
    "理想（最終記録の全体見積）",
  );
});
for (const schoolDays of [[], ["2026-10-29"]])
  test(`学校日${schoolDays.length}日の時は保存点を残すが理想を作らない`, () => {
    const root = render({ ...data, schedule: { schoolDays } });
    assert.equal(nodes(root, "burn-point").length, schoolDays.length ? 1 : 2);
    assert.equal(nodes(root, "burn-ideal").length, 0);
  });
test("historical未記録は現在scopeや現在値で過去点を補完しない", () => {
  const root = render({
    ...data,
    observations: [],
    display: {
      mode: "historical",
      summary: null,
      observedAt: null,
      cutoff: "2026-10-27T15:00:00Z",
    },
  });
  assert.equal(nodes(root, "burn-point").length, 0);
  assert.equal(nodes(root, "burn-empty")[0].textContent, "記録なし");
});

// 最小層で守る契約: scope変更は青の開始値のみ引き直し、日次履歴・軸を改変しない。
test("再見積後も学校日は等間隔、休校日は無ラベルの内挿点、未来の実績を作らない", () => {
  const observations = [
    at("2026-10-29", 30),
    at("2026-10-30", 31),
    at("2026-10-31", 31),
    at("2026-11-01", 31),
    at("2026-11-02", 0),
  ];
  const root = render({
    ...data,
    current: { ...summary, estimatedHours: 87 },
    observedAt: "2026-11-01T08:00:00Z",
    observations,
  });
  const ticks = nodes(root, "burn-axis").filter(
    (p) => p.attributes["aria-label"],
  );
  assert.equal(ticks.length, 6);
  assert.deepEqual(
    ticks.map((p) => Number(p.attributes.x)),
    [60, 184, 308, 432, 556, 680],
  );
  assert.deepEqual(
    nodes(root, "burn-point").map((p) => Number(p.attributes.cx)),
    [60, 91, 122, 153],
  );
  assert.deepEqual(pathPoints(root, "burn-ideal"), [
    { command: "M", x: 60, y: 50 },
    { command: "L", x: 680, y: 310 },
  ]);
  assert.equal(
    Number(nodes(root, "burn-point")[0].attributes.cy),
    310 - (30 / 87) * 260,
  );
  assert.match(
    nodes(root, "burn-point")[3].attributes["aria-label"],
    /2026-11-01.*学校日外/,
  );
});

// 同日の開始基準と実観測を両立し、欠測は成果0や旧残量へ見せかけない。
test("再計算の開始基準は青と一致し、同日の完了分を縦線で残し欠測で切る", () => {
  const observations = [
    at("2026-10-29", 20),
    at("2026-10-30", 20),
    at("2026-11-01", 10),
  ];
  const root = render({
    ...data,
    observedAt: "2026-11-01T09:00:00Z",
    current: { ...summary, estimatedHours: 87 },
    observations,
    rebase: {
      policy: "latest-scope-observed-completion-v1",
      observations: observations.map((p, i) => ({
        at: p.at,
        day: p.day,
        remainingHours: [70, null, 40][i],
        assumedIncompleteTasks: i === 0 ? 1 : 0,
      })),
    },
  });
  const baseline = nodes(root, "burn-baseline")[0];
  assert.equal(baseline.attributes.cy, "50");
  assert.match(
    baseline.attributes["aria-label"],
    /開始基準 87h.*実測ではありません/,
  );
  assert.deepEqual(
    pathPoints(root, "burn-actual").map((p) => p.command),
    ["M", "L", "M"],
  );
  assert.deepEqual(
    nodes(root, "burn-point").map((p) => Number(p.attributes.cx)),
    [60, 153],
  );
  assert.match(
    nodes(root, "burn-point")[0].attributes["aria-label"],
    /70h.*再計算/,
  );
  assert.ok(
    nodes(root, "burn-note").some((p) => p.textContent.includes("記録が不足")),
  );
  assert.ok(
    nodes(root, "burn-note").some((p) =>
      p.textContent.includes("未完了として再計算"),
    ),
  );
});
test("再計算データの欠落は旧残量へfallbackせず、未来には開始基準を作らない", () => {
  const root = render({
    ...data,
    rebase: { policy: "latest-scope-observed-completion-v1", observations: [] },
  });
  assert.equal(nodes(root, "burn-point").length, 0);
  const future = render({
    ...data,
    observedAt: "2026-10-28T08:00:00Z",
    rebase: { policy: "latest-scope-observed-completion-v1", observations: [] },
  });
  assert.equal(nodes(future, "burn-baseline").length, 0);
});

test("旧API応答の保存残量を新しい赤線として表示しない", () => {
  const root = render(data, true);
  assert.equal(nodes(root, "burn-point").length, 0);
  assert.equal(nodes(root, "burn-baseline").length, 0);
  assert.ok(
    nodes(root, "burn-note").some((p) =>
      p.textContent.includes("再計算データを取得できません"),
    ),
  );
});

test("表示中のPBIだけを合計し、PBI別の内訳がない応答は全体のまま推測しない", () => {
  const sprint = (byPbi: any) => ({
    milestone: 12,
    current: {
      remainingHours: 9,
      estimatedHours: 20,
      estimated: 3,
      unestimated: 1,
      total: 4,
      cancelled: 0,
      excludedChildren: 0,
    },
    display: { mode: "live" },
    pbis: {
      OPEN: {
        remainingHours: 4,
        estimatedHours: 10,
        estimated: 2,
        unestimated: 1,
        total: 3,
        cancelled: 0,
      },
      CLOSED: {
        remainingHours: 0,
        estimatedHours: 5,
        estimated: 1,
        unestimated: 0,
        total: 1,
        cancelled: 0,
      },
      OTHER: {
        remainingHours: 5,
        estimatedHours: 5,
        estimated: 1,
        unestimated: 0,
        total: 1,
        cancelled: 0,
      },
    },
    rebase: {
      policy: "latest-scope-observed-completion-v1",
      observations: [
        {
          at: "a",
          day: "2026-11-18",
          remainingHours: 20,
          assumedIncompleteTasks: 0,
          byPbi,
        },
      ],
    },
  });
  const focused = focusOnPbis(
    sprint({
      OPEN: { remainingHours: 10, assumedIncompleteTasks: 0 },
      CLOSED: { remainingHours: 5, assumedIncompleteTasks: 1 },
      OTHER: { remainingHours: 5, assumedIncompleteTasks: 0 },
    }),
    ["OPEN", "CLOSED", "NOT_IN_SPRINT"],
  );
  assert.deepEqual(focused.current, {
    remainingHours: 4,
    estimatedHours: 15,
    unestimated: 1,
    estimated: 3,
    total: 4,
    cancelled: 0,
    deferred: 0,
    deferredHours: 0,
    excludedChildren: 0,
  });
  assert.deepEqual(focused.focus, { pbis: 3, inSprint: 2 });
  assert.equal(focused.rebase.observations[0].remainingHours, 15);
  assert.equal(focused.rebase.observations[0].assumedIncompleteTasks, 1);
  // 古い記録の日はPBI別に分けられないため空白にし、全体値を流用しない。
  assert.equal(
    focusOnPbis(sprint(null), ["OPEN"]).rebase.observations[0].remainingHours,
    null,
  );
  const legacy = { ...sprint(null), pbis: undefined };
  assert.equal(focusOnPbis(legacy, ["OPEN"]), legacy);
  assert.equal(focusOnPbis(sprint(null), null).current.remainingHours, 9);
  // 数字と図は Sprint の全 PBI のまま。手選びが一部だけなら、その分は注記の 1 行（ADR 032）。
  assert.equal(
    focusNote(sprint(null), ["OPEN", "CLOSED", "NOT_IN_SPRINT"]),
    "上の数字と図はこのスプリントの全PBI 3件です。ボードで表示中のPBIだけ（2件）なら 残り 4h / 全体 15h。",
  );
  assert.equal(focusNote(sprint(null), ["OPEN", "CLOSED", "OTHER"]), null);
  assert.equal(focusNote(sprint(null), null), null);
  assert.equal(focusNote(legacy, ["OPEN"]), null);
});

// 見積の無い未完了（2026-12-09）。見積のある作業が全部終わっても「残り：0h」だけにせず、件数で示す。
test("remainingText never shows bare 0h while unestimated work is unfinished", () => {
  const base = { estimated: 2, remainingHours: 0, estimatedHours: 5 };
  assert.equal(remainingText(base), "残り：0h");
  assert.equal(
    remainingText({ ...base, openUnestimated: 2 }),
    "残り：0h ＋ 見積なし 2件",
  );
  assert.equal(
    remainingText({
      ...base,
      remainingHours: 3,
      deferredHours: 3,
      openUnestimated: 1,
    }),
    "残り：3h（うち見送り 3h） ＋ 見積なし 1件",
  );
  assert.equal(
    remainingText({ estimated: 0, remainingHours: 0, openUnestimated: 3 }),
    "残り：見積なし 3件",
  );
  assert.equal(remainingText({ estimated: 0, remainingHours: 0 }), "残り：—");
  assert.equal(remainingText(null), "残り：—");
  // 旧 API の PBI 別集計に openUnestimated が無ければ、絞った合計でも 0 と断定しない。
  const data = {
    current: {},
    display: { mode: "live" },
    pbis: {
      A: {
        remainingHours: 0,
        estimatedHours: 1,
        estimated: 1,
        openUnestimated: 1,
      },
      B: { remainingHours: 0, estimatedHours: 1, estimated: 1 },
    },
  };
  assert.equal(focusOnPbis(data, ["A"]).current.openUnestimated, 1);
  assert.equal(
    "openUnestimated" in focusOnPbis(data, ["A", "B"]).current,
    false,
  );
});

// デイリー用の 1 行（#103）。図の青線と同じ定義の理想と比べ、確かめられない場面では出さない。
test("burnPace compares remaining hours with the blue ideal line at today and never guesses", () => {
  const days = [
    "2026-10-21",
    "2026-10-22",
    "2026-10-23",
    "2026-10-26",
    "2026-10-27",
    "2026-10-28",
  ];
  const base = {
    schedule: { schoolDays: [...days].reverse(), revision: "1" },
    observedAt: "2026-10-27T08:00:00Z",
    current: { remainingHours: 5, estimatedHours: 8, estimated: 3 },
    observations: [],
  };
  // 10/27 は 5 番目の学校日（index 4/5）: 理想 8 × (1 − 4/5) = 1.6h。今日を含め残り 2 学校日。
  const late = burnPace(base, "2026-10-27")!;
  assert.equal(late.left, 2);
  assert.equal(late.ideal, 1.6);
  assert.equal(late.diff, 3.4);
  assert.equal(late.text, "残り 2 学校日 · 理想の線より 3.4h 多い");
  assert.match(late.label, /理想の線は1.6時間、残りは5時間/);
  // 見送り・not planned の見積（deferredHours）は終わっていないので、残りと全体に足して比べる（2026-12-07）。
  // 残りが全部見送りでも「残り 0・理想どおり」にならない。
  const dropped = burnPace(
    {
      ...base,
      current: {
        remainingHours: 0,
        estimatedHours: 5,
        estimated: 3,
        deferredHours: 3,
      },
    },
    "2026-10-27",
  )!;
  assert.equal(dropped.ideal, 1.6);
  assert.equal(dropped.diff, 1.4);
  // 初日は全体見積が理想。残りが少なければ「少ない」、同じなら「どおり」。
  assert.equal(
    burnPace(
      { ...base, current: { ...base.current, remainingHours: 6 } },
      "2026-10-21",
    )!.text,
    "残り 6 学校日 · 理想の線より 2h 少ない",
  );
  assert.equal(
    burnPace(
      { ...base, current: { ...base.current, remainingHours: 8 } },
      "2026-10-21",
    )!.text,
    "残り 6 学校日 · 理想の線どおり",
  );
  // 学校日外（土曜）は図と同じく前後の学校日の間を暦日の比で内挿する: index 2 + 1/3。
  const weekend = burnPace(base, "2026-10-24")!;
  assert.equal(weekend.left, 3);
  assert.equal(weekend.ideal, 4.3);
  assert.equal(
    burnPace(base, "2026-10-28")!.text,
    "今日が最終学校日 · 理想の線より 5h 多い",
  );
  // 出さない: 期間の外・日程が 1 日以下・見積なし・残りを読めない・最終記録（終わった Sprint）。
  assert.equal(burnPace(base, "2026-10-20"), null);
  assert.equal(burnPace(base, "2026-10-29"), null);
  assert.equal(
    burnPace({ ...base, schedule: { schoolDays: [days[0]] } }, days[0]),
    null,
  );
  assert.equal(burnPace({ ...base, schedule: undefined }, days[0]), null);
  assert.equal(
    burnPace({ ...base, current: { ...base.current, estimated: 0 } }, days[0]),
    null,
  );
  assert.equal(
    burnPace(
      { ...base, current: { ...base.current, remainingHours: null } },
      days[0],
    ),
    null,
  );
  assert.equal(
    burnPace(
      {
        ...base,
        display: {
          mode: "historical",
          summary: base.current,
          observedAt: base.observedAt,
        },
      },
      "2026-10-27",
    ),
    null,
  );
  // ボードで表示中の PBI に絞った図と同じ集計を使う。
  const focused = focusOnPbis(
    {
      ...base,
      pbis: {
        p1: { remainingHours: 2, estimatedHours: 4, estimated: 2 },
        p2: { remainingHours: 3, estimatedHours: 4, estimated: 1 },
      },
    },
    ["p1"],
  );
  assert.equal(
    burnPace(focused, "2026-10-27")!.text,
    "残り 2 学校日 · 理想の線より 1.2h 多い",
  );
});
