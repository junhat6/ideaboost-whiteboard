import test from "node:test";
import assert from "node:assert/strict";
import {
  toProjektor,
  reconcile,
  formatTable,
} from "../scripts/scrum-export-projektor.mjs";

// Laminar（Projektor の fork）へ写す書き出しの契約: 対応（PBI→Story・Task→Task・SP・見積もり・担当・Status・ジャンル）と、
// 器の無いものを extras に残すこと、照らし合わせが数字の違いを見逃さないこと。データは作り物。
type Item = Record<string, unknown>;
const base = {
  body: "",
  rank: null,
  points: null,
  estimate: null,
  genre: null,
  assignees: [] as string[],
  state: "open",
  reason: null,
  status: null,
  sprint: null,
  pbi: null,
  createdAt: 1,
  updatedAt: 2,
  closedAt: null,
  revision: 1,
};
const pbi = (o: Item) => ({ ...base, kind: "pbi", ...o });
const task = (o: Item) => ({ ...base, kind: "task", ...o });

function fixture() {
  return {
    snapshot: {
      revision: 42,
      sprints: [
        {
          number: 1,
          title: "Sprint 1",
          start: "2026-11-01",
          review: "2026-11-07",
          goal: "目標 A",
          updatedAt: 1,
        },
        {
          number: 2,
          title: "Sprint 2",
          start: "2026-12-10",
          review: "2026-12-16",
          goal: "",
          updatedAt: 1,
        },
      ],
      pbis: [
        pbi({
          id: 1,
          number: 101,
          ref: "github:101",
          sprint: 1,
          rank: 1,
          title: "見本 PBI 1",
          points: 3,
          status: "完了",
          state: "closed",
          reason: "completed",
          genre: "アプリ",
          assignees: ["alice-dev"],
        }),
        pbi({
          id: 2,
          number: 102,
          ref: null,
          sprint: 2,
          rank: 2,
          title: "見本 PBI 2",
          points: 5,
          status: "作業中",
        }),
        pbi({
          id: 3,
          number: 103,
          ref: "pbi-x",
          sprint: null,
          rank: 3,
          title: "見本 PBI 3",
        }),
      ],
      tasks: [
        task({
          id: 4,
          number: 104,
          ref: "task-a",
          pbi: 1,
          title: "見本 Task a",
          estimate: 2,
          state: "closed",
          reason: "completed",
          status: "作業中",
        }),
        task({
          id: 5,
          number: 105,
          ref: "task-b",
          pbi: 2,
          title: "見本 Task b",
          estimate: 1.5,
          status: "見送り",
          assignees: ["bob-dev"],
        }),
        // 親と違う Sprint に置いた Task（自分の Sprint が勝つ）。
        task({
          id: 6,
          number: 106,
          ref: "task-c",
          pbi: 1,
          sprint: 2,
          title: "見本 Task c",
          estimate: 4,
          status: "完了",
        }),
      ],
      baselines: [{ sprint: 2, at: 5 }],
      plan: [
        {
          ref: "p1",
          kind: "milestone",
          lane: "アプリ",
          title: "見本の節目",
          start: "2026-12-20",
          end: null,
          updatedAt: 1,
        },
      ],
      members: [
        {
          login: "alice-dev",
          callNames: ["呼び名"],
          discord: "123456789012345678",
          avatar: null,
        },
      ],
    },
    events: [
      {
        seq: 1,
        at: 3,
        actor: "bot",
        item: 4,
        sprint: null,
        field: "estimate",
        old: 1,
        new: 2,
      },
    ],
    baselines: [
      {
        sprint: 2,
        at: 5,
        actor: "bot",
        pbis: [{ id: 2, ref: null, title: "見本 PBI 2", points: 5, rank: 2 }],
        tasks: [],
      },
    ],
  };
}
const NOW = Date.parse("2026-12-12T03:00:00Z");

test("PBI・Task・Sprint を Projektor の形に写し、照合キーで親と Sprint をつなぐ", () => {
  const doc = toProjektor(fixture(), { now: NOW });
  const by = Object.fromEntries(
    doc.issues.map((i: Item) => [i.externalRef, i]),
  );
  assert.deepEqual(
    doc.sprints.map((s: Item) => [s.externalRef, s.status]),
    [
      ["sprint:1", "completed"],
      ["sprint:2", "active"],
    ],
  );
  assert.equal(
    doc.sprints[0].startDate,
    Date.parse("2026-11-01T00:00:00+09:00") / 1000,
  );
  assert.equal(by["github:101"].type, "story");
  assert.deepEqual(by["github:101"].customFields, {
    ideaboost_ref: "github:101",
    story_points: 3,
  });
  assert.deepEqual(by["github:101"].labels, ["アプリ"]);
  assert.deepEqual(by["github:101"].assignees, ["alice-dev"]);
  // ref の無い項目は記録の番号を照合キーにする。
  assert.equal(by["ideaboost:102"].sprintId, "sprint:2");
  assert.equal(by["task-b"].parentId, "ideaboost:102");
  assert.equal(by["task-b"].customFields.estimate_hours, 1.5);
  assert.equal(by["task-c"].sprintId, "sprint:2");
  assert.equal(by["pbi-x"].sprintId, null);
  // 閉じた（completed）なら Status が作業中でも完了、見送りは category cancelled の「見送り」。
  assert.equal(by["task-a"].statusKey, "done");
  assert.equal(by["task-b"].statusKey, "dropped");
  const dropped = doc.taskStatuses.find((s: Item) => s.key === "dropped");
  assert.deepEqual([dropped.name, dropped.category], ["見送り", "cancelled"]);
  assert.equal(by["pbi-x"].statusKey, null);
});

test("器の無いもの（履歴・最初の重み・並び・予定・元の開閉）は extras に残し、メンバーの呼び名は出さない", () => {
  const doc = toProjektor(fixture(), { now: NOW });
  assert.equal(doc.extras.events.length, 1);
  assert.equal(doc.extras.baselines[0].sprint, 2);
  assert.deepEqual(
    doc.extras.order.map((o: Item) => o.ref),
    ["github:101", "ideaboost:102", "pbi-x"],
  );
  assert.equal(doc.extras.plan.length, 1);
  assert.equal(doc.extras.itemIds["4"], "task-a");
  assert.deepEqual(
    doc.extras.items.find((i: Item) => i.ref === "task-a"),
    {
      ref: "task-a",
      number: 104,
      status: "作業中",
      state: "closed",
      reason: "completed",
      createdAt: 1,
      updatedAt: 2,
      closedAt: null,
    },
  );
  const text = JSON.stringify(doc);
  assert.ok(!text.includes("呼び名") && !text.includes("123456789012345678"));
});

test("照らし合わせは Sprint ごとに数え、書き出しの違い・つながらない親で失敗にする", () => {
  const data = fixture();
  const doc = toProjektor(data, { now: NOW });
  const ok = reconcile(data.snapshot, doc);
  assert.equal(ok.ok, true, ok.problems.join());
  const s2 = ok.rows.find((r: Item) => r.sprint === "2");
  // Sprint 2: PBI 1 件・5 SP、Task 2 件（b は見送りでも数える）・5.5h、完了 Task 1 件。
  assert.deepEqual(s2.source, {
    pbis: 1,
    points: 5,
    tasks: 2,
    hours: 5.5,
    donePbis: 0,
    doneTasks: 1,
  });
  assert.match(
    formatTable(ok),
    /\| 2 \| 1 \| 5 \| 2 \| 5\.5 \| 0 \| 1 \| ○ \|/,
  );

  const lost = structuredClone(doc);
  lost.issues.find(
    (i: Item) => i.externalRef === "task-c",
  ).customFields.estimate_hours = 3;
  const bad = reconcile(data.snapshot, lost);
  assert.equal(bad.ok, false);
  assert.match(formatTable(bad), /5\.5 → 4\.5/);

  const orphan = structuredClone(doc);
  orphan.issues.find((i: Item) => i.externalRef === "task-a").parentId =
    "nowhere";
  assert.match(
    reconcile(data.snapshot, orphan).problems.join(),
    /つながらない/,
  );
});
