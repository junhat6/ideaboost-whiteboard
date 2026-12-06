import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DISCORD_LIMIT,
  DISCORD_NOTE,
  discordDigest,
} from "../web/daily-discord.js";

// Discord 用のまとめ（#338）。今後守る契約: 1 回で貼れる形（見出し・各人の昨日 / 今日・欠席・あとで話す・講評・
// 聞き違いの注意）、貼った人の権限で全員通知が飛ばないこと、2000 字を超えたら人の途中で切らずに続きへ分けること。
// 試験データは架空の名前と文だけ。

test("その日のまとめを見出し・各人の昨日 / 今日・欠席・あとで話す・講評の順に並べ、注意書きで閉じる", () => {
  const [text, ...rest] = discordDigest({
    date: "2026-12-03",
    weekday: "木",
    sprint: "Sprint 7 · 3 学校日目",
    general: ["発表は金曜\n- 部屋は 3 階"],
    members: [
      { name: "アリス", yesterday: "- PR を出した", today: "図を作る\nなし" },
      { name: "ボブ", absent: true },
      { name: "キャロル" },
      { name: "デイブ", blockers: "なし" },
    ],
    later: [{ name: "アリス", text: "あとでボブと相談したい" }],
    teacher: ["発表は結論から"],
  });
  assert.deepEqual(rest, []);
  assert.equal(
    text,
    [
      "## 12/3（木） デイリー\n-# Sprint 7 · 3 学校日目",
      "**全体の連絡・共有事項**\n- 発表は金曜\n- 部屋は 3 階",
      "**アリス**\n- 昨日\n  - PR を出した\n- 今日\n  - 図を作る",
      "**キャロル**\n- （記入なし）",
      "**デイブ**\n- （記入なし）",
      "**欠席**: ボブ",
      "**あとで話す**\n- アリス: あとでボブと相談したい",
      "**先生からの講評**\n- 発表は結論から",
      DISCORD_NOTE,
    ].join("\n\n"),
  );
});

test("@everyone・@here・<@…> は通知にならない形にする", () => {
  const [text] = discordDigest({
    date: "2026-12-03",
    members: [{ name: "アリス", today: "@everyone に連絡 <@123> と @here" }],
  });
  assert.doesNotMatch(text, /@everyone|@here|<@/);
  const zw = String.fromCharCode(0x200b);
  assert.ok(
    text.includes(`@${zw}everyone に連絡 <${zw}@123> と @${zw}here`),
    text,
  );
});

test("2000 字を超えたら人の途中で切らずに続きの通へ分け、2 通目から（続き n/N）を付ける", () => {
  const long = "作業".repeat(200); // 400 字
  const members = Array.from({ length: 6 }, (_, i) => ({
    name: `人${i + 1}`,
    yesterday: long,
    today: long,
  }));
  const parts = discordDigest({ date: "2026-12-03", members });
  assert.ok(parts.length >= 2);
  for (const p of parts) assert.ok(p.length <= DISCORD_LIMIT, `${p.length}`);
  assert.match(parts[1], new RegExp(`^（続き 2/${parts.length}）\n\\*\\*人`));
  // 1 人分は同じ通の中にそろう。
  for (let i = 1; i <= 6; i++)
    assert.equal(
      parts.filter((p) => p.includes(`**人${i}**`)).length,
      1,
      `人${i}`,
    );
  // 1 行が上限を超えても上限で切る。
  const huge = discordDigest(
    { date: "2026-12-03", members: [{ name: "a", today: "x".repeat(5000) }] },
    500,
  );
  for (const p of huge) assert.ok(p.length <= 500);
});
