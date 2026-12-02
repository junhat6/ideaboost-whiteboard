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

// プランニングの平均ベロシティ（#209）。終わった Sprint（/api/velocity の新しい順、最大 3 件）の平均。
// 1 Sprint の値は休みや持ち越しで振れるので、前回の値と並べて目安にする。
// - 終わった Sprint が 1 つ以下なら平均は出さない（前回と同じ値を「平均」と呼ばない）→ null。
// - 読めない Sprint（velocity が null）が 1 つでもあれば平均を出さない（state: "unavailable"）。
//   読めた Sprint だけで割ると「直近 N Sprint」の N が黙って変わり、どの Sprint の平均か分からなくなるため。
// - SP 未設定の完了 PBI がある Sprint は、その Sprint の合計（未設定を 0 として数えない部分和）を
//   含めて平均を出すが、unpointed に件数を返し、画面では差を出さず件数を添える（前回のベロシティと
//   同じ扱い）。その Sprint を外すと残りの Sprint に偏り、含めると低めに出る。どちらも断定できないので、
//   値は見せつつ「確かではない」ことを件数で示し、計画との差（判断の決め手になる数）は出さない。
// average は小数 1 桁に丸める（3 で割り切れない値の桁を並べても判断は変わらないため）。
export function averageVelocity(sprints, limit = 3) {
  const recent = (Array.isArray(sprints) ? sprints : []).slice(0, limit);
  if (recent.length < 2) return null;
  let total = 0,
    unpointed = 0;
  for (const sprint of recent) {
    const value = sprint?.velocity;
    if (typeof value !== "number" || !Number.isFinite(value))
      return { state: "unavailable", count: recent.length };
    total += value;
    if (Number.isSafeInteger(sprint.unpointed) && sprint.unpointed > 0)
      unpointed += sprint.unpointed;
  }
  return {
    state: "ok",
    count: recent.length,
    average: Math.round((total / recent.length) * 10) / 10,
    unpointed,
  };
}
