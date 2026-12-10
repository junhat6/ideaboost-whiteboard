// Discord のアイコンを作業ボードへ控える（2026-12-10）。mini の launchd が 1 日 1 回動かす（docs/SCRUM-BOT.md）。
//
// 1. 作業ボードの学校のスクラムの記録（GET /bot/scrum）から、Discord の ID が入ったメンバーを読む。
// 2. mini の Discord bot（dundun）のトークンで Discord の API からその人のアイコンを調べ（サーバー内のアイコンがあれば
//    それ、無ければ本人のアイコン）、Discord の CDN から 96px・192px の WebP を取る。
// 3. PUT /bot/scrum/avatar/<login> で控える（同じ絵なら作業ボードは書かない）。アイコンを外した人は DELETE。
//
// 画面は Discord の CDN を読まないので、Discord が落ちていても控えた絵が出る。鍵は増やさない:
// - IDEABOOST_BOT_URL: /bot/scrum のある旧ホスト（Access の外）の origin。
// - SCRUM_BOT_SECRET: 1Password の Automation 保管庫の「ideaboost SCRUM_BOT_SECRET」（呼び出し側が op read で渡す）。
// - DISCORD_BOT_TOKEN: 無ければ ~/.claude/channels/discord/.env から読む（dundun のトークン）。
// - DISCORD_GUILD_ID: 任意。チームのサーバーの ID。無ければ bot が入っているサーバーが 1 つのときそれを使う。
//   サーバー内のアイコンがあれば、本人のアイコンより先に使う（Discord の画面で見える絵と同じにする）。
// トークン・合言葉・Discord の ID は表示・ログに出さない。出すのは件数だけ。
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// 控える枠（作業ボードの 96px・192px）と、Discord の CDN に頼む大きさ。CDN は 2 の累乗と一部の値しか受けず、
// size=192 は 400 を返す（2026-12-10 に確かめた。96・128・256 は通る）。2x の枠には 256px を入れ、画面が縮めて出す。
const SIZES = [
  { slot: 96, cdn: 96 },
  { slot: 192, cdn: 256 },
];
const API = "https://discord.com/api/v10";
const CDN = "https://cdn.discordapp.com";
const ID = /^\d{15,22}$/;
const HASH = /^(?:a_)?[0-9a-f]{32}$/;

function discordToken() {
  if (process.env.DISCORD_BOT_TOKEN) return process.env.DISCORD_BOT_TOKEN;
  const file = join(homedir(), ".claude/channels/discord/.env");
  for (const line of readFileSync(file, "utf8").split("\n"))
    if (line.startsWith("DISCORD_BOT_TOKEN="))
      return line
        .slice("DISCORD_BOT_TOKEN=".length)
        .trim()
        .replace(/^["']|["']$/g, "");
  throw new Error("Discord のトークンが見つかりません");
}

const isWebp = (b) =>
  b.length > 12 &&
  b.subarray(0, 4).toString("latin1") === "RIFF" &&
  b.subarray(8, 12).toString("latin1") === "WEBP";

async function main() {
  const origin = process.env.IDEABOOST_BOT_URL;
  const secret = process.env.SCRUM_BOT_SECRET;
  if (!origin || !/^https:\/\//.test(origin))
    throw new Error("IDEABOOST_BOT_URL（https の origin）が要ります");
  if (!secret || secret.length < 32)
    throw new Error("SCRUM_BOT_SECRET が要ります");
  let guild = process.env.DISCORD_GUILD_ID;
  if (guild && !ID.test(guild)) throw new Error("DISCORD_GUILD_ID は数字の ID");
  const token = discordToken();
  const bot = { authorization: `Bearer ${secret}` };
  const discord = {
    authorization: `Bot ${token}`,
    "user-agent":
      "DiscordBot (https://github.com/junhat6/ideaboost-whiteboard, 1)",
  };

  // サーバーの指定が無く、bot が入っているサーバーが 1 つだけなら、そのサーバーのアイコンを先に見る。
  if (!guild) {
    const r = await fetch(`${API}/users/@me/guilds`, { headers: discord });
    const list = r.ok ? await r.json() : [];
    if (Array.isArray(list) && list.length === 1 && ID.test(list[0].id))
      guild = list[0].id;
  }
  const read = await fetch(new URL("/bot/scrum?body=0", origin), {
    headers: bot,
  });
  if (!read.ok)
    throw new Error(`作業ボードを読めませんでした（${read.status}）`);
  const members = ((await read.json()).members ?? []).filter(
    (m) => typeof m.discord === "string" && ID.test(m.discord),
  );

  const count = { changed: 0, same: 0, cleared: 0, failed: 0 };
  for (const m of members) {
    try {
      // サーバー内のアイコン（あれば）→ 本人のアイコン。どちらも無ければ外す（画面は頭文字の丸）。
      let path = null;
      if (guild) {
        const r = await fetch(`${API}/guilds/${guild}/members/${m.discord}`, {
          headers: discord,
        });
        if (r.ok) {
          const g = await r.json();
          if (HASH.test(g.avatar ?? ""))
            path = `guilds/${guild}/users/${m.discord}/avatars/${g.avatar}`;
        }
      }
      if (!path) {
        const r = await fetch(`${API}/users/${m.discord}`, {
          headers: discord,
        });
        if (!r.ok) throw new Error(`users ${r.status}`);
        const u = await r.json();
        if (HASH.test(u.avatar ?? ""))
          path = `avatars/${m.discord}/${u.avatar}`;
      }
      if (!path) {
        if (m.avatar) {
          const r = await fetch(
            new URL(`/bot/scrum/avatar/${m.login}`, origin),
            {
              method: "DELETE",
              headers: bot,
            },
          );
          if (!r.ok) throw new Error(`delete ${r.status}`);
          count.cleared++;
        } else count.same++;
        continue;
      }
      const images = {};
      for (const { slot, cdn } of SIZES) {
        // 動くアイコン（a_）も WebP の止まった絵で取る。
        const r = await fetch(`${CDN}/${path}.webp?size=${cdn}`);
        const b = Buffer.from(await r.arrayBuffer());
        if (!r.ok || !isWebp(b)) throw new Error(`cdn ${r.status}`);
        images[slot] = b.toString("base64");
      }
      const put = await fetch(new URL(`/bot/scrum/avatar/${m.login}`, origin), {
        method: "PUT",
        headers: { ...bot, "content-type": "application/json" },
        body: JSON.stringify({ images }),
      });
      if (!put.ok) throw new Error(`put ${put.status}`);
      if ((await put.json()).changed) count.changed++;
      else count.same++;
    } catch (e) {
      // 1 人の失敗で全体を止めない。どの人かは出さず、理由の種類だけ出す。
      count.failed++;
      console.error(
        `[discord-avatars] 1 人を控えられませんでした: ${e.message}`,
      );
    }
  }
  console.log(
    `[discord-avatars] 対象 ${members.length} 人: 更新 ${count.changed}・同じ ${count.same}・外した ${count.cleared}・失敗 ${count.failed}`,
  );
  if (count.failed) process.exitCode = 1;
}

main().catch((e) => {
  console.error(`[discord-avatars] ${e.message}`);
  process.exitCode = 1;
});
