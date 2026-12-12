#!/usr/bin/env node
/**
 * 1 回だけの手順: GitHub の login と Laminar の利用者を結ぶ（Laminar の school_people、docs/SCRUM-BOT.md）。
 *
 *   node scripts/scrum-people-laminar.mjs <members.txt のパス> [--dry-run]
 *
 * - members.txt は git の外に置く対応表（1 行に「login メール…」、# から始まる行と空行は読み飛ばす）。
 * - Laminar のワークスペースの利用者にメールの当たる人は userId で、まだ居ない人は行の最初のメールで
 *   `{op:"person"}` を 1 回の /bot/scrum の書き込みで送る（同じ login は置き換わるので、流し直してよい）。
 *   メールで入れた人は、その人が初めて Laminar にログインした後の次の読み書きで結ばれる。
 * - 送った後に GET /bot/scrum の people（{login, linked}）で結ばれた人数を数え、Laminar の担当が付いた issue を数える。
 * - 出すのは件数だけ。メール・実名・login の一覧は表示しない。毎朝の同期には入れない。
 */
import { readFile } from "node:fs/promises";
import { laminarFromEnv, listIssues } from "./scrum-import-laminar.mjs";
import { secrets } from "./scrum-sync-laminar.mjs";
import { requestId } from "./laminar-school.mjs";

const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;

/** members.txt を読む。login が GitHub の形でない行・メールの無い行は数えて飛ばす。 */
export function parseMembers(text) {
  const people = [];
  let skipped = 0;
  for (const line of text.split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const [login, ...rest] = t.split(/\s+/);
    const emails = rest
      .filter((f) => f.includes("@"))
      .map((e) => e.toLowerCase());
    if (!LOGIN.test(login) || !emails.length) {
      skipped++;
      continue;
    }
    people.push({ login, emails });
  }
  const logins = people.map((p) => p.login.toLowerCase());
  if (new Set(logins).size !== logins.length)
    throw new Error("同じ login が 2 行あります");
  return { people, skipped };
}

/** 送る person の op。利用者にメールの当たる人は userId、居ない人は最初のメール。 */
export function personOps(people, users) {
  const byEmail = new Map(
    users
      .filter((u) => u.email)
      .map((u) => [String(u.email).toLowerCase(), u.id]),
  );
  const ops = people.map((p) => {
    const userId = p.emails.map((e) => byEmail.get(e)).find(Boolean);
    return userId
      ? { op: "person", login: p.login, userId }
      : { op: "person", login: p.login, email: p.emails[0] };
  });
  return {
    ops,
    byUser: ops.filter((o) => o.userId).length,
    byEmail: ops.filter((o) => o.email).length,
  };
}

/** 件数だけの表。 */
export function formatPeople(c) {
  return [
    "| 担当の結び付け | 件数 |",
    "|---|---|",
    `| members.txt の人（飛ばした行） | ${c.people}（${c.skipped}） |`,
    `| 送った person（利用者で / メールで待つ） | ${c.sent}（${c.byUser} / ${c.byEmail}） |`,
    `| Laminar の people（結ばれた / まだ） | ${c.linked} / ${c.waiting} |`,
    `| Laminar の担当が付いた issue | ${c.assigned} / ${c.issues} |`,
  ].join("\n");
}

async function main() {
  const argv = process.argv.slice(2);
  const dryRun = argv.includes("--dry-run");
  const paths = argv.filter((a) => a !== "--dry-run");
  if (paths.length !== 1)
    throw new Error(
      "使い方: node scripts/scrum-people-laminar.mjs <members.txt のパス> [--dry-run]",
    );
  const { people, skipped } = parseMembers(await readFile(paths[0], "utf8"));
  const env = await secrets(process.env, [
    "LAMINAR_ACCESS_ID",
    "LAMINAR_ACCESS_SECRET",
    "LAMINAR_PK",
  ]);
  const api = laminarFromEnv(env);
  const ws = await api.get(
    `/api/workspaces/${env.LAMINAR_WORKSPACE || "projektor"}`,
  );
  const { ops, byUser, byEmail } = personOps(people, ws.members ?? []);
  if (!dryRun && ops.length)
    await api.post("/bot/scrum", { requestId: requestId("people", ops), ops });

  const scrum = await api.get("/bot/scrum?body=0");
  const list = scrum.people ?? [];
  const projects = await api.get("/api/projects");
  const project = []
    .concat(projects.items ?? projects)
    .find((p) => p.key === "SCRUM");
  const issues = project ? await listIssues(api, project.id) : [];
  console.log(
    formatPeople({
      people: people.length,
      skipped,
      sent: dryRun ? 0 : ops.length,
      byUser,
      byEmail,
      linked: list.filter((p) => p.linked).length,
      waiting: list.filter((p) => !p.linked).length,
      assigned: issues.filter((i) => i.assignees?.length || i.assignee_id)
        .length,
      issues: issues.length,
    }),
  );
  if (dryRun) console.log("書いていません（--dry-run）。");
}

if (import.meta.url === `file://${process.argv[1]}`)
  main().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
