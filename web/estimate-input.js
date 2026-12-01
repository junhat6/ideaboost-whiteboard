// ボード上の数値入力（PBI の Story points・作業の見積時間）を保存前に確かめる。
// サーバーの validateMutation と同じ値の範囲だけを通し、送ってから 400 で弾かれる往復を作らない。
// 丸め・換算はしない（GitHub の正本へ書く値は、利用者が打った数そのもの）。
export const STORY_POINT_SCALE = [0.1, 1, 2, 3, 5, 8, 13];
export const HOURS_MAX = 1000;

// 戻り値: { ok: true, value: number | null } または { ok: false, message }。
// 空欄は「未設定に戻す」（null）。全角数字・全角ピリオドは IME のまま打てるよう半角へ直す。
export function parseEstimateInput(raw, field) {
  if (field !== "storyPoints" && field !== "estimateHours")
    return { ok: false, message: "この項目は書けません。" };
  let text = String(raw ?? "")
    .normalize("NFKC")
    .trim();
  if (field === "estimateHours") text = text.replace(/\s*(h|時間)$/i, "");
  if (text === "") return { ok: true, value: null };
  if (text.startsWith("-"))
    return { ok: false, message: "負の数は保存できません。" };
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(text))
    return { ok: false, message: "数字で入力してください。" };
  const value = Number(text);
  if (!Number.isFinite(value))
    return { ok: false, message: "数字で入力してください。" };
  if (field === "storyPoints") {
    if (!STORY_POINT_SCALE.includes(value))
      return {
        ok: false,
        message: `Story points は ${STORY_POINT_SCALE.join("・")} のどれかです。`,
      };
    return { ok: true, value };
  }
  if (value > HOURS_MAX)
    return {
      ok: false,
      message: `見積時間は ${HOURS_MAX} 時間までです。`,
    };
  return { ok: true, value };
}

// SP を付けるときの見本（#167）。終わった Sprint（/api/velocity の新しい順）の完了 PBI を、
// SP の値ごとに新しい Sprint から最大 perPoint 件。開いている PBI 自身（exclude）は出さない。
// 戻り値: { groups: [{ points, items: [{ number, title, sprint }] }]（SP の小さい順）, partial }。
// partial は読めなかった Sprint がある（見本が欠けているかもしれない）こと。
export function pointExamples(sprints, exclude, perPoint = 2) {
  const groups = new Map(),
    seen = new Set();
  let partial = false;
  for (const sprint of Array.isArray(sprints) ? sprints : []) {
    if (!Array.isArray(sprint?.examples)) {
      partial = true;
      continue;
    }
    for (const example of sprint.examples) {
      const { number, title, points } = example ?? {};
      if (
        !Number.isSafeInteger(number) ||
        number === exclude ||
        seen.has(number) ||
        typeof title !== "string" ||
        !title ||
        typeof points !== "number" ||
        !Number.isFinite(points)
      )
        continue;
      const items = groups.get(points) ?? [];
      if (items.length >= perPoint) continue;
      seen.add(number);
      items.push({
        number,
        title,
        sprint: typeof sprint.title === "string" ? sprint.title : "",
      });
      groups.set(points, items);
    }
  }
  return {
    groups: [...groups]
      .sort((a, b) => a[0] - b[0])
      .map(([points, items]) => ({ points, items })),
    partial,
  };
}
