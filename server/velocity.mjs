// 前回のベロシティ（終わった Sprint の、CLOSED/COMPLETED の PBI の Story points 合計）。
// 直前の Sprint の PBI は view 16（is:open）から外れるので、ボードのデータでは出せない。
// ここは GitHub の応答を検証して数えるだけの純粋な関数。読み取りは github.mjs が行う。
import { projectPoint } from "./project-points.mjs";

export const VELOCITY_SPRINTS = 3;

// 現在の Sprint 選択（currentSprintSelection）と同じ割当メタデータだけを信じる。
// 割当メタデータを名乗るのに読めない milestone があれば、どれが直前か決めつけない。
// 期間が終わった（endAt <= now）Sprint を新しい順に最大 count 件。
export function endedSprints(milestones, now, count = VELOCITY_SPRINTS) {
  if (!Number.isFinite(now)) return null;
  const managed = milestones.filter((m) => m.hasAssignmentMetadata);
  if (managed.some((m) => !m.assignmentWindow)) return null;
  return managed
    .filter(
      (m) =>
        m.assignmentWindow.endAt !== null &&
        Date.parse(m.assignmentWindow.endAt) <= now,
    )
    .sort(
      (a, b) =>
        Date.parse(b.assignmentWindow.startAt) -
        Date.parse(a.assignmentWindow.startAt),
    )
    .slice(0, count)
    .map((m) => ({
      number: m.number,
      title: m.title,
      startAt: m.assignmentWindow.startAt,
      endAt: m.assignmentWindow.endAt,
    }));
}

const sum = (values) =>
  Math.round(values.reduce((a, b) => a + b, 0) * 1000) / 1000;

/**
 * milestone の CLOSED な Issue（全ページ分）から、完了した PBI の SP を数える。
 * 応答の形が想定と違えば例外にして、その Sprint を「取得できません」にする（0 にしない）。
 * @param {any[]} nodes
 * @param {{owner: string, repo: string, project: number}} scope
 */
export function sprintVelocity(nodes, { owner, repo, project }) {
  let pbis = 0,
    unpointed = 0;
  const points = [],
    // SP を付けるときの見本（#167）。SP が読めた完了 PBI だけ。題が無ければ見本にしない（合計には足す）。
    examples = [];
  for (const issue of nodes) {
    if (
      !issue ||
      !Number.isSafeInteger(issue.number) ||
      issue.repository?.nameWithOwner !== `${owner}/${repo}` ||
      issue.state !== "CLOSED"
    )
      throw new Error("velocity_unverified");
    // 完了の定義はバーンダウン・まとめと同じ CLOSED/COMPLETED。見送り・重複は数えない。
    if (issue.issueType?.name !== "PBI" || issue.stateReason !== "COMPLETED")
      continue;
    const items = issue.projectItems;
    if (!Array.isArray(items?.nodes) || items.pageInfo?.hasNextPage !== false)
      throw new Error("velocity_unverified");
    // 他の Project の同名フィールドを拾わないよう、固定の Project の item だけを見る。
    const own = items.nodes.filter(
      (item) =>
        item?.project?.number === project &&
        item.project.owner?.login === owner,
    );
    if (own.length > 1) throw new Error("velocity_unverified");
    pbis++;
    if (!own.length) {
      // Project から外れた PBI は SP を読めない。0 として足さず、件数で示す。
      unpointed++;
      continue;
    }
    const value = projectPoint(own[0].pointsValue ?? null);
    if (value === undefined) throw new Error("velocity_unverified");
    if (value === null) unpointed++;
    else {
      points.push(value);
      if (typeof issue.title === "string" && issue.title.trim())
        examples.push({
          number: issue.number,
          title: issue.title.trim().slice(0, 200),
          points: value,
        });
    }
  }
  return { velocity: sum(points), pbis, unpointed, examples };
}
