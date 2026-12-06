// デイリーのまとめを Discord に貼る形にする（#338）。チームは文字起こしと AI の要約を手で Discord（#議事録）に
// 貼っていたので、その日の全体の連絡・各人の昨日 / 今日・あとで話す・講評を 1 回のコピーで貼れる文にする。
// 参考: Kollabe・DailyBot（締めたらチャットへ要約）、Granola（Send to Slack と聞き違いの注意書き）、Range（欠席者にも届く）。
// 表示や保存には触れない純粋な関数。自動投稿（Webhook）はしない。

// Discord の 1 メッセージの上限（文字数）。超える分は続きのメッセージに分ける。
export const DISCORD_LIMIT = 2000;
export const DISCORD_NOTE =
  "-# AI が整えた内容です。名前や言葉の聞き違いがあるかもしれません。";

/**
 * @typedef {{name: string, absent?: boolean, yesterday?: string, today?: string, blockers?: string}} DigestMember
 * @typedef {{
 *   date: string, weekday?: string, sprint?: string,
 *   general?: string[], members: DigestMember[],
 *   later?: {name: string, text: string}[], teacher?: string[],
 * }} Digest
 */

// 貼った人の権限で全員に通知が飛ばないよう、@everyone・@here・<@…> を無効にする（ゼロ幅の空白を挟む）。
function quiet(text) {
  return String(text || "")
    .replace(/@(everyone|here)/gi, "@​$1")
    .replace(/<([@#&])/g, "<​$1");
}
// 欄の文を行に分け、先頭の箇条書きの記号を外す。空・「なし」だけの行は捨てる。
function lines(text) {
  return quiet(text)
    .split("\n")
    .map((l) => l.replace(/^\s*(?:[-*・●○]|\d+[.)．])\s*/, "").trim())
    .filter((l) => l && !/^(なし|特になし|無し)$/.test(l));
}
const bullets = (items, indent = "") => items.map((t) => `${indent}- ${t}`);

/**
 * @param {Digest} d
 * @returns {string[]} 段落（見出しとその中身）の並び。1 段落は分けない単位。
 */
function blocks(d) {
  const out = [];
  const date = `${Number(d.date.slice(5, 7))}/${Number(d.date.slice(8, 10))}`;
  out.push(
    `## ${date}${d.weekday ? `（${d.weekday}）` : ""} デイリー` +
      (d.sprint ? `\n-# ${quiet(d.sprint)}` : ""),
  );
  const general = (d.general || []).flatMap(lines);
  if (general.length)
    out.push(["**全体の連絡・共有事項**", ...bullets(general)].join("\n"));
  const absent = [];
  for (const m of d.members) {
    if (m.absent) {
      absent.push(quiet(m.name));
      continue;
    }
    const parts = [
      ["昨日", lines(m.yesterday)],
      ["今日", lines(m.today)],
      ["困りごと", lines(m.blockers)],
    ].filter(([, items]) => items.length);
    out.push(
      [
        `**${quiet(m.name)}**`,
        ...(parts.length
          ? parts.flatMap(([label, items]) => [
              `- ${label}`,
              ...bullets(items, "  "),
            ])
          : ["- （記入なし）"]),
      ].join("\n"),
    );
  }
  if (absent.length) out.push(`**欠席**: ${absent.join("、")}`);
  if (d.later?.length)
    out.push(
      [
        "**あとで話す**",
        ...d.later.map((l) => `- ${quiet(l.name)}: ${quiet(l.text)}`),
      ].join("\n"),
    );
  const teacher = (d.teacher || []).flatMap(lines);
  if (teacher.length)
    out.push(["**先生からの講評**", ...bullets(teacher)].join("\n"));
  out.push(DISCORD_NOTE);
  return out;
}

// 1 つの段落が上限を超えるときだけ行で切り、1 行が超えるときは文字で切る。
function pieces(block, limit) {
  if (block.length <= limit) return [block];
  const out = [];
  let cur = "";
  for (const line of block.split("\n")) {
    for (let i = 0; i < Math.max(1, line.length); i += limit) {
      const part = line.slice(i, i + limit);
      if (cur && cur.length + 1 + part.length > limit) {
        out.push(cur);
        cur = part;
      } else cur = cur ? cur + "\n" + part : part;
    }
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * その日のまとめを、Discord の 1 メッセージ（2000 字）ずつに分けて返す。2 つ以上なら 2 つ目から
 * 先頭に「（続き n/N）」を付ける。段落（1 人分など）は途中で切らない。
 * @param {Digest} d
 * @param {number} [limit]
 * @returns {string[]}
 */
export function discordDigest(d, limit = DISCORD_LIMIT) {
  // 続きの印（最大で「（続き 99/99）\n」）の分を空けて詰める。
  const room = limit - 16;
  const messages = [];
  let cur = "";
  for (const block of blocks(d))
    for (const piece of pieces(block, room)) {
      if (cur && cur.length + 2 + piece.length > room) {
        messages.push(cur);
        cur = piece;
      } else cur = cur ? cur + "\n\n" + piece : piece;
    }
  if (cur) messages.push(cur);
  return messages.map((m, i) =>
    i === 0 ? m : `（続き ${i + 1}/${messages.length}）\n${m}`,
  );
}
