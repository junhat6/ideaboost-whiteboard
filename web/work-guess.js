// Issue に紐づかない作業中の PR（#369）を、ボードの PBI に「推定」で結び付ける（2026-12-07）。
// 人の入力は使わない。決め方は強い順に
//   1. 人が直した結び付け（保存済み。「紐づけない」も含む）
//   2. PR の本文・ブランチ名・コミットに書かれた番号が、ボードの PBI か子タスクを指す
//   3. 本文が別のオープンな PR を指し（積み重ねた PR）、その PR が 2 で決まっている
//   4. PR の作者が担当している作業中（Doing）の PBI が 1 つだけ
//   5. 押したときだけ動く AI の推定（保存済み）
// どれでも決まらなければ推定なし。GitHub の Issue・Project は書き換えない（表示だけ）。
// 画面（app.js）と Worker（AI に渡す残りを選ぶ）が同じ決め方を使うため、ここに置く。

export const DOING_STATUSES = ["壁打ち中", "着手可能", "作業中"];
const REF_ORDER = ["body", "branch", "commit"];

export const GUESS_REASONS = {
  human: "人が直した結び付け",
  body: "PR の本文の番号",
  branch: "ブランチ名の番号",
  commit: "コミットの番号",
  chain: "本文が指す PR と同じ",
  assignee: "作者の作業中の PBI",
  ai: "AI の推定",
};

const validNumber = (n) => Number.isSafeInteger(n) && n > 0;

/**
 * @param {{number:number, author?:{login:string}|null, refs?:{number:number, from:string}[]}[]} prs
 * @param {{id:string, type?:string, number?:number, status?:string, assignees?:{login:string}[]}[]} lanes
 * @param {{id:string, lane:string, number?:number, status?:string, assignees?:{login:string}[]}[]} tasks
 * @param {Record<string, {pbi:number|null, by:"human"|"ai"}>} [links] 保存済みの結び付け（PR 番号ごと）
 * @returns {Map<number, {lane:string, number:number, reason:string}>} PR 番号 → 推定（推定なしは入らない）
 */
export function guessWork(prs, lanes, tasks, links = {}) {
  const pbis = lanes.filter((l) => l.type === "PBI" && validNumber(l.number));
  const byNumber = new Map(pbis.map((l) => [l.number, l]));
  const pbiIds = new Set(pbis.map((l) => l.id));
  const laneOfTask = new Map();
  for (const t of tasks)
    if (validNumber(t.number) && pbiIds.has(t.lane))
      laneOfTask.set(
        t.number,
        pbis.find((l) => l.id === t.lane),
      );
  const target = (n) => byNumber.get(n) || laneOfTask.get(n) || null;
  const result = new Map();
  const pick = (pr, lane, reason) =>
    result.set(pr.number, { lane: lane.id, number: lane.number, reason });
  const saved = (pr) => {
    const v =
      links && Object.hasOwn(links, String(pr.number))
        ? links[String(pr.number)]
        : null;
    return v && (v.by === "human" || v.by === "ai") ? v : null;
  };
  const human = new Set();
  // 1・2
  for (const pr of prs) {
    if (!validNumber(pr?.number)) continue;
    const link = saved(pr);
    if (link?.by === "human") {
      human.add(pr.number);
      const lane = validNumber(link.pbi) ? byNumber.get(link.pbi) : null;
      if (lane) pick(pr, lane, "human");
      continue;
    }
    const refs = Array.isArray(pr.refs) ? pr.refs : [];
    for (const from of REF_ORDER) {
      const lane = refs
        .filter((r) => r?.from === from && validNumber(r.number))
        .map((r) => target(r.number))
        .find(Boolean);
      if (lane) {
        pick(pr, lane, from);
        break;
      }
    }
  }
  // 3（1 段だけたどる。循環や長い鎖で迷わない）
  for (const pr of prs) {
    if (
      !validNumber(pr?.number) ||
      result.has(pr.number) ||
      human.has(pr.number)
    )
      continue;
    const via = (pr.refs ?? [])
      .filter((r) => r?.from === "body" && validNumber(r.number))
      .map((r) => result.get(r.number))
      .find((g) => g && g.reason !== "chain");
    if (via) result.set(pr.number, { ...via, reason: "chain" });
  }
  // 4
  const doing = (item) => DOING_STATUSES.includes(item?.status);
  const assigned = (item, login) =>
    Array.isArray(item?.assignees) &&
    item.assignees.some((a) => a?.login === login);
  for (const pr of prs) {
    if (
      !validNumber(pr?.number) ||
      result.has(pr.number) ||
      human.has(pr.number)
    )
      continue;
    const login = pr.author?.login;
    if (typeof login !== "string" || !login) continue;
    const mine = new Set();
    for (const l of pbis) if (doing(l) && assigned(l, login)) mine.add(l.id);
    for (const t of tasks)
      if (pbiIds.has(t.lane) && doing(t) && assigned(t, login))
        mine.add(t.lane);
    if (mine.size === 1) {
      const id = [...mine][0];
      pick(
        pr,
        pbis.find((l) => l.id === id),
        "assignee",
      );
    }
  }
  // 5
  for (const pr of prs) {
    if (
      !validNumber(pr?.number) ||
      result.has(pr.number) ||
      human.has(pr.number)
    )
      continue;
    const link = saved(pr);
    const lane =
      link?.by === "ai" && validNumber(link.pbi)
        ? byNumber.get(link.pbi)
        : null;
    if (lane) pick(pr, lane, "ai");
  }
  return result;
}

/** 規則（1〜4）でも保存済みの AI の答えでも決まらず、人も触っていない PR（AI に聞く候補）。 */
export function unguessed(prs, lanes, tasks, links = {}) {
  const guesses = guessWork(prs, lanes, tasks, links);
  return prs.filter(
    (pr) =>
      validNumber(pr?.number) &&
      !guesses.has(pr.number) &&
      !(links && Object.hasOwn(links, String(pr.number))),
  );
}
