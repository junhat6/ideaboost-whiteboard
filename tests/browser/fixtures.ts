import { expect, type Page } from "@playwright/test";
const statuses = ["未整理", "作業中", "レビュー中", "完了"];
export function snapshot() {
  const base = {
    revision: "2026-10-26T00:00:00Z",
    state: "OPEN",
    assignees: [
      {
        login: "tester",
        name: "検証担当者",
        avatarUrl: "https://avatars.githubusercontent.com/u/1?v=4",
      },
    ],
    projectItemId: "item",
    statusEditable: true,
    body: "## ユーザーに提供する体験\n- 原文の **Markdown** を保持する\n\n## 詳細\n本文の全体",
  };
  const lanes = Array.from({ length: 7 }, (_, i) => ({
    ...base,
    id: `p${i}`,
    nodeId: `p${i}`,
    number: i + 1,
    type: "PBI",
    url: `https://github.com/engineer-first/idea-boost/issues/${i + 1}`,
    status: "作業中",
    title: `チームのアイデアを共有して育てる ${i + 1}`,
  }));
  const tasks = lanes.flatMap((l, i) =>
    statuses.flatMap((status, j) =>
      Array.from({ length: j === 0 ? 5 : 4 }, (_, k) => ({
        ...base,
        id: `t${i}-${j}-${k}`,
        nodeId: `t${i}-${j}-${k}`,
        number: 100 + i * 20 + j * 5 + k,
        type: "Task",
        url: `https://github.com/engineer-first/idea-boost/issues/${100 + i * 20 + j * 5 + k}`,
        title: `利用者が投稿したアイデアの内容を確認して、チームへ共有できる ${k + 1}`,
        status,
        lane: l.id,
      })),
    ),
  );
  return {
    lanes,
    tasks,
    assigneeOptions: base.assignees,
    scope: {
      owner: "engineer-first",
      repo: "idea-boost",
      projectNumber: 3,
      viewNumber: 16,
      filterApplied: true,
    },
    fetchedAt: "2026-10-26T00:00:00Z",
  };
}
export async function setup(
  page: Page,
  {
    failure = false,
    slow = false,
    abort = false,
    conflict = false,
    prefix = "",
    longPbi = false,
    customCurrentSprint = false,
  } = {},
) {
  const board = snapshot();
  if (longPbi)
    board.lanes[0].title =
      "日本語の非常に長いPBIタイトルを読みながら進捗も確認する".repeat(8);
  let posts = 0;
  let reads = 0;
  // デイリーの時間の記録（#156）。GitHub への書き込みではないので posts に数えない。
  const dailyRecords: { status: number; bodies: unknown[] } = {
    status: 200,
    bodies: [],
  };
  let sprintReads = 0;
  const milestones = [
    { number: 1, title: "Sprint 1", dueOn: null },
    { number: 2, title: "Sprint 2", dueOn: null },
  ];
  // 前回のベロシティ（/api/velocity）。既定は終わった Sprint なし。試験ごとに差し替える。
  const velocity: { status: number; json: unknown } = {
    status: 200,
    json: { ok: true, sprints: [], checkedAt: "2026-10-26T00:00:00Z" },
  };
  // レビューの理由・反省の共有（#224）。既定は読めない（503）で、画面はこの端末だけの保存に戻る。
  // 共有を試す試験は status を 200 にし、store（milestone → 欄）を直接書き換えて「ほかの人の書き込み」を作る。
  // post は POST だけの差し替え（"abort" は応答なし、数値はその status で保存しない）。
  const reviewNotes: {
    status: number;
    post: "ok" | "abort" | number;
    store: Map<number, Record<string, { text: string; revision: string }>>;
    writes: any[];
  } = { status: 503, post: "ok", store: new Map(), writes: [] };
  await page.route("**/api/**", async (route) => {
    const p = new URL(route.request().url()).pathname.slice(prefix.length);
    // 付箋の棚は各試験が個別に route する。無ければ静的プレビューの見本（サンプル表示）になる。
    if (p === "/api/team-notes") return route.fallback();
    if (p === "/api/health")
      return route.fulfill({
        json: {
          configured: true,
          accessMode: prefix ? "public-temporary" : "team",
        },
      });
    // 学校のカレンダー（デイリーと共有、ボードの進み具合のバーも読む）。既定は置かれていない（平日で数える）。
    // Issue なしの PR（2026-12-07）。既定は読めない（出さない）。試す試験は個別に route する。
    // 利用の数（ADR 030）。既定は読めない（出さない）。
    if (p === "/api/goal-counts" && route.request().method() === "GET")
      return route.fulfill({ status: 503, json: { ok: false } });
    if (p === "/api/open-work" && route.request().method() === "GET")
      return route.fulfill({ status: 503, json: { ok: false } });
    // 「今」の昨日からの動き（PR・コミットの跡）。既定は読めない（出さない）。
    if (p === "/api/recent-work" && route.request().method() === "GET")
      return route.fulfill({ status: 503, json: { ok: false } });
    // 作業の跡（PR の推定の直し・振り返りの 3 行）。既定は読めない（直す・AI を出さない）。
    if (
      (p === "/api/work-trace" || p.startsWith("/api/work-trace/")) &&
      route.request().method() === "GET"
    )
      return route.fulfill({ status: 503, json: { ok: false } });
    if (p === "/api/daily/calendar" && route.request().method() === "GET")
      return route.fulfill({ status: 404, json: { ok: false } });
    if (p === "/api/board") {
      reads++;
      return route.fulfill({ json: board });
    }
    if (p === "/api/current-sprint") {
      if (customCurrentSprint) return route.fallback();
      sprintReads++;
      return route.fulfill({
        json: {
          ok: true,
          status: "none",
          currentSprint: null,
          checkedAt: new Date().toISOString(),
        },
      });
    }
    if (p === "/api/velocity" && route.request().method() === "GET")
      return velocity.status === 200
        ? route.fulfill({ json: velocity.json })
        : route.fulfill({ status: velocity.status, json: velocity.json });
    // 記録が無い既定（まとめは起票日時だけで数える）。記録を使う試験は setup の後に route を足す。
    if (p === "/api/burndown" && route.request().method() === "GET")
      return route.fulfill({
        status: 404,
        json: { error: "sprint_unavailable" },
      });
    if (p === "/api/review-notes") {
      if (reviewNotes.status !== 200)
        return route.fulfill({
          status: reviewNotes.status,
          json: { error: "review_notes_unavailable" },
        });
      if (route.request().method() === "GET") {
        const milestone = Number(
          new URL(route.request().url()).searchParams.get("milestone"),
        );
        return route.fulfill({
          json: {
            ok: true,
            milestone,
            fields: reviewNotes.store.get(milestone) ?? {},
          },
        });
      }
      const body = route.request().postDataJSON();
      reviewNotes.writes.push(body);
      if (reviewNotes.post === "abort") return route.abort("connectionreset");
      if (typeof reviewNotes.post === "number")
        return route.fulfill({
          status: reviewNotes.post,
          json: { error: "rate_limited" },
        });
      const fields = { ...(reviewNotes.store.get(body.milestone) ?? {}) };
      const current = fields[body.field];
      if ((current?.revision ?? "0") !== body.expectedRevision)
        return route.fulfill({
          status: 409,
          json: {
            error: "review_note_conflict",
            field: body.field,
            note: current ?? { text: "", revision: "0" },
          },
        });
      const note = body.text
        ? { text: body.text, revision: crypto.randomUUID() }
        : { text: "", revision: "0" };
      if (body.text) fields[body.field] = note;
      else delete fields[body.field];
      reviewNotes.store.set(body.milestone, fields);
      return route.fulfill({
        json: { ok: true, milestone: body.milestone, field: body.field, note },
      });
    }
    if (p === "/api/burndown/daily" && route.request().method() === "POST") {
      dailyRecords.bodies.push(route.request().postDataJSON());
      return dailyRecords.status === 200
        ? route.fulfill({ json: { ok: true } })
        : route.fulfill({
            status: dailyRecords.status,
            json: { error: "observation_unavailable" },
          });
    }
    // 表示の共有（ADR 033）。既定は無い環境（404）で、このブラウザーの選択のまま動く。
    if (p === "/api/board-display")
      return route.fulfill({ status: 404, json: { error: "not_found" } });
    // 詳細の Sprint 選択（#186）の候補。開いた milestone だけ。試験ごとに差し替える。
    if (p === "/api/milestones" && route.request().method() === "GET")
      return route.fulfill({ json: { milestones } });
    if (p.endsWith("/comments") && route.request().method() === "GET")
      return route.fulfill({ json: { comments: [], nextPage: null } });
    if (p.endsWith("/pull-requests") && route.request().method() === "GET")
      return route.fulfill({ json: { prs: [], nextCursor: null } });
    posts++;
    if (conflict)
      return route.fulfill({
        status: 409,
        json: { ok: false, error: "conflict" },
      });
    if (abort) return route.abort("connectionreset");
    if (slow) await new Promise((r) => setTimeout(r, 500));
    if (failure)
      return route.fulfill({
        status: 502,
        json: { ok: false, ambiguous: true, partial: true },
      });
    const patch = route.request().postDataJSON();
    const id = Number(p.split("/").pop());
    const issue = [...board.lanes, ...board.tasks].find(
      (i) => i.number === id,
    )!;
    Object.assign(issue, {
      ...patch,
      ...(patch.assignees
        ? {
            assignees: patch.assignees.map(
              (login: string) =>
                board.assigneeOptions.find((a) => a.login === login) ||
                issue.assignees.find((a) => a.login === login) || { login },
            ),
          }
        : {}),
      revision: "2026-10-26T00:00:01Z",
    });
    return route.fulfill({ json: { ok: true, issue } });
  });
  // 同じ URL・hash への goto は読み直さないので、二度目の setup は reload にする。
  if (new URL(page.url(), "http://x").hash === "#flow") await page.reload();
  else await page.goto(prefix + "/#flow");
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await shelfSettled(page);
  return {
    board,
    posts: () => posts,
    reads: () => reads,
    sprintReads: () => sprintReads,
    velocity,
    dailyRecords,
    milestones,
    reviewNotes,
  };
}

export async function fillEditor(page: Page, value: string) {
  await page.locator(".cm-content").click();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.insertText(value);
}

export async function chooseToolbarOption(
  page: Page,
  id: string,
  value: string,
) {
  const index = await page
    .locator(`#${id}`)
    .evaluate(
      (select: HTMLSelectElement, wanted) =>
        [...select.options].findIndex((o) => o.value === wanted),
      value,
    );
  expect(index).toBeGreaterThanOrEqual(0);
  await page.locator(`#${id}-trigger`).click();
  await page.locator(`#${id}-options`).getByRole("option").nth(index).click();
}

export async function renderReadHarness(page: Page) {
  await page.locator("#editor-options").click();
  await page.locator("#markdown-source").click();
  await page.evaluate(async () => {
    const module = await import(/* @vite-ignore */ "/editor-bundle.js");
    const target = document.querySelector("#detail-body-view") as HTMLElement;
    const input = document.querySelector("#detail-body") as HTMLTextAreaElement;
    (document.querySelector("#markdown-editor") as HTMLElement).hidden = true;
    input.hidden = true;
    target.hidden = false;
    module.preview(input.value, target);
  });
}
export async function closeReadHarness(page: Page) {
  await page.evaluate(async () => {
    const module = await import(/* @vite-ignore */ "/editor-bundle.js");
    const target = document.querySelector("#detail-body-view") as HTMLElement;
    module.clearPreview(target);
    target.hidden = true;
    (document.querySelector("#markdown-editor") as HTMLElement).hidden = false;
  });
  await page.locator("#editor-options").click();
  await page.locator("#markdown-source").click();
}

/**
 * 付箋の棚は GET の結果で出るか決まり、出るとボードを描き直す。寸法や要素を
 * 測る前に、棚の表示が決まり描き直しが終わるのを待つ（アプリの準備完了の待ち）。
 */
export async function shelfSettled(page: Page) {
  await expect(page.locator("#team-shelf")).not.toHaveAttribute(
    "data-mode",
    "loading",
  );
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
}
