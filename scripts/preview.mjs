// Test-only static server. No credentials, GitHub calls or production auth bypass.
import http from "node:http";
import { readFile } from "node:fs/promises";
import { localPorts } from "./worktree/ports.mjs";
const allowed = new Map([
  ["/", "index.html"],
  ["/app.js", "app.js"],
  ["/burndown.js", "burndown.js"],
  ["/sprint-review.js", "sprint-review.js"],
  ["/school-calendar.js", "school-calendar.js"],
  ["/work-guess.js", "work-guess.js"],
  ["/toolbar-select.js", "toolbar-select.js"],
  ["/page-navigation.js", "page-navigation.js"],
  ["/estimate-input.js", "estimate-input.js"],
  ["/assignee-cycle.js", "assignee-cycle.js"],
  ["/issue-ref.js", "issue-ref.js"],
  ["/daily-timer.js", "daily-timer.js"],
  ["/goal-checks.js", "goal-checks.js"],
  ["/decisions.js", "decisions.js"],
  ["/icons.js", "icons.js"],
  ["/ui-tools.js", "ui-tools.js"],
  ["/editor-bundle.js", "editor-bundle.js"],
  ["/diagram-worker.js", "diagram-worker.js"],
  ["/api-adapter.js", "api-adapter.js"],
  ["/task-plan.js", "task-plan.js"],
  ["/team-notes.js", "team-notes.js"],
  ["/pbi-task.js", "pbi-task.js"],
  ["/pbi-create.js", "pbi-create.js"],
  ["/meeting.js", "meeting.js"],
  ["/views.js", "views.js"],
  ["/views.css", "views.css"],
  ["/styles.css", "styles.css"],
  ["/daily", "daily.html"],
  ["/daily.js", "daily.js"],
  ["/daily-phrases.js", "daily-phrases.js"],
  ["/daily-pcm-worklet.js", "daily-pcm-worklet.js"],
  ["/daily-recognizer.js", "daily-recognizer.js"],
  ["/daily.css", "daily.css"],
  ["/daily-sprint.js", "daily-sprint.js"],
  ["/daily-sprint.css", "daily-sprint.css"],
  ["/daily-clock.js", "daily-clock.js"],
  ["/daily-clock.css", "daily-clock.css"],
  ["/daily-plans.js", "daily-plans.js"],
  ["/daily-discord.js", "daily-discord.js"],
  ["/daily-sheet-link.js", "daily-sheet-link.js"],
  ["/daily-plans-view.js", "daily-plans-view.js"],
  ["/daily-plans.css", "daily-plans.css"],
  ["/daily-school-days.js", "daily-school-days.js"],
]);
// 付箋の棚の見本。本番の Worker は sample を返さない（無効なら 404 で棚を隠す）。
const sampleNote = (text, i, extra = {}) => ({
  id: "n_sample" + String(i).padStart(4, "0"),
  text,
  done: false,
  rev: 1,
  ...extra,
});
// 直し案・添付・提案付箋を 1 つずつ含める（M1）。
const teamNotesSample = JSON.stringify({
  ok: true,
  sample: true,
  notes: [
    sampleNote("ハッカソン告知文を考える", 0, {
      suggestions: [
        {
          id: "s_sample0001",
          before: "ハッカソン告知文を考える",
          after: "ハッカソンの告知文を 12/1 までに Slack に出す",
          by: "sample-ai",
          at: 0,
        },
      ],
    }),
    sampleNote("会場の電源と延長コードを確認", 1, {
      attachments: [
        {
          id: "a_sample0001",
          kind: "url",
          value: "https://example.com/venue-checklist",
          label: "会場チェックリスト（見本）",
          state: "pending",
          by: "sample-ai",
          at: 0,
        },
      ],
    }),
    sampleNote("スポンサーへのお礼メール", 2),
  ],
  proposals: [
    sampleNote("当日の受付係を決める", 100, {
      proposal: true,
      hours: 1,
      memo: "受付が決まっていないと、開場の 10 分前に人が足りなくなる。\n去年は受付が 1 人で列が伸びた。",
    }),
  ],
});
http
  .createServer(async (req, res) => {
    const pathname = new URL(req.url, "http://localhost").pathname.replace(
      /^\/b\/[a-f0-9]{48}/,
      "",
    );
    if (pathname === "/api/team-notes" && req.method === "GET") {
      res.setHeader("content-type", "application/json");
      res.end(teamNotesSample);
      return;
    }
    const file = allowed.get(pathname);
    if (!file) {
      res.writeHead(404);
      res.end();
      return;
    }
    try {
      const body = await readFile(new URL("../web/" + file, import.meta.url));
      res.setHeader(
        "content-type",
        file.endsWith(".js")
          ? "text/javascript"
          : file.endsWith(".css")
            ? "text/css"
            : "text/html",
      );
      res.end(body);
    } catch {
      res.writeHead(500);
      res.end();
    }
  })
  .listen(localPorts().preview, "127.0.0.1");
