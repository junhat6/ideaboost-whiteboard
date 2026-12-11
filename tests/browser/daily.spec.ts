import {
  test,
  expect,
  type Page,
  type Route,
  type WebSocketRoute,
} from "@playwright/test";
import { DailyLiveHub, type LiveSocket } from "../../worker/daily-live";

// デイリースクラムの画面（ADR 028）。API は route で置き換え、実チームのデータは使わない。
const roster = ["alice", "bob", "carol"];
type Entry = {
  yesterday: string;
  today: string;
  blockers: string;
  absent: boolean;
  rev: number;
  by: string;
  at: number;
};
function server(
  page: Page,
  {
    features = { ai: false, voice: false, github: true },
    entries = {} as Record<string, Entry>,
    shared = undefined as undefined | { day: unknown },
    defaultAliases = {} as Record<string, string>,
    people = {} as Record<string, { callNames: string[]; avatar: null }>,
    sheetMembers = [] as { login: string; name: string }[],
    laterCarry = [] as { from: string; login: string; text: string }[],
    onWrite = undefined as
      undefined | ((body: Record<string, unknown>, result: unknown) => void),
    ai = undefined as
      | undefined
      | ((body: Record<string, unknown>) => unknown | Promise<unknown>),
  } = {},
) {
  // shared を渡すと、別の画面（別のブラウザ）と同じ記録を読み書きする。
  const fresh = {
    date: "2026-12-03",
    entries: structuredClone(entries),
    memos: { general: [] as object[], teacher: [] as object[] },
  };
  const day = (shared?.day as typeof fresh | undefined) ?? fresh;
  let cleared: typeof fresh | null = null;
  let settings = { rev: 0, order: [] as string[], members: {} as object };
  const duties: Record<string, { duties: string[]; rev: number }> = {};
  const aiCalls: Record<string, unknown>[] = [];
  const posts: Record<string, unknown>[] = [];
  // version: 読み取りの応答に付ける版の印（X-App-Version）。空なら付けない。
  const control = {
    failNext: "" as "" | "conflict" | "unknown",
    version: "",
  };
  page.route("**/api/daily?**", (route) => read(route));
  page.route("**/api/daily", async (route) => {
    if (route.request().method() === "GET") return read(route);
    const body = route.request().postDataJSON();
    posts.push(body);
    if (control.failNext === "unknown") {
      control.failNext = "";
      return route.fulfill({
        status: 503,
        json: { ok: false, error: "daily_outcome_unresolved", ambiguous: true },
      });
    }
    if (body.op === "entry") {
      const cur = day.entries[body.login] ?? {
        yesterday: "",
        today: "",
        blockers: "",
        absent: false,
        rev: 0,
        by: "",
        at: 0,
      };
      if (control.failNext === "conflict") {
        control.failNext = "";
        const other = { ...cur, today: "別の画面の内容", rev: cur.rev + 1 };
        day.entries[body.login] = other;
        return route.fulfill({
          status: 409,
          json: { ok: false, error: "daily_conflict", entry: other },
        });
      }
      if (cur.rev !== body.rev)
        return route.fulfill({
          status: 409,
          json: { ok: false, error: "daily_conflict", entry: cur },
        });
      const next = { ...cur, ...body.fields, rev: cur.rev + 1, at: Date.now() };
      day.entries[body.login] = next;
      onWrite?.(body, next);
      return route.fulfill({ json: { ok: true, entry: next } });
    }
    if (body.op === "memo-add") {
      const memo = {
        id: "m_test" + posts.length.toString().padStart(8, "0"),
        text: body.text,
        rev: 1,
        by: "member:alice",
        at: Date.parse("2026-12-03T00:05:00Z"),
      };
      day.memos[body.phase as "general"].push(memo);
      onWrite?.(body, memo);
      return route.fulfill({ json: { ok: true, memo } });
    }
    if (body.op === "memo-ai") {
      // 本物の DO と同じく、印の付いた項目だけを base が合うときに置き換える（同じ本文は id をそのまま）。
      const list = day.memos[body.phase as "general"] as {
        id: string;
        text: string;
        rev: number;
        ai?: boolean;
      }[];
      const olds = list.filter((m) => m.ai);
      if (
        olds
          .map((m) => `${m.id}:${m.rev}`)
          .sort()
          .join() !== [...body.base].sort().join()
      )
        return route.fulfill({
          status: 409,
          json: { ok: false, error: "daily_conflict" },
        });
      const next = [
        ...list.filter((m) => !m.ai),
        ...body.texts.map(
          (text: string, i: number) =>
            olds.find((m) => m.text === text) ?? {
              id: "m_ai" + posts.length.toString().padStart(6, "0") + i,
              text,
              rev: 1,
              by: "member:alice",
              at: Date.parse("2026-12-03T00:05:00Z"),
              ai: true,
            },
        ),
      ];
      day.memos[body.phase as "general"] = next;
      onWrite?.(body, next);
      return route.fulfill({ json: { ok: true, memos: next } });
    }
    if (body.op === "memo-remove") {
      const list = day.memos[body.phase as "general"] as {
        id: string;
        text: string;
        ai?: boolean;
      }[];
      const gone = list.find((m) => m.id === body.id);
      day.memos[body.phase as "general"] = list.filter((m) => m !== gone);
      if (gone?.ai) {
        const d = day as { dropped?: Record<string, string[]> };
        (d.dropped ??= {})[body.phase] = [
          gone.text,
          ...(d.dropped[body.phase] ?? []),
        ];
      }
      return route.fulfill({ json: { ok: true, removed: body.id } });
    }
    if (body.op === "clear") {
      // 本物の DO と同じく、記入は空にして rev を進め、メモを消す（元に戻す用に控える）。
      cleared = structuredClone(day);
      for (const [login, e] of Object.entries(day.entries))
        day.entries[login] = {
          ...e,
          yesterday: "",
          today: "",
          blockers: "",
          absent: false,
          rev: e.rev + 1,
        };
      day.memos = { general: [], teacher: [] };
      onWrite?.(body, null);
      return route.fulfill({ json: { ok: true } });
    }
    if (body.op === "clear-undo" && cleared) {
      for (const [login, e] of Object.entries(cleared.entries))
        day.entries[login] = { ...e, rev: day.entries[login].rev + 1 };
      day.memos = cleared.memos;
      cleared = null;
      return route.fulfill({ json: { ok: true } });
    }
    if (body.op === "duties") {
      const cur = duties[body.login] ?? { duties: [], rev: 0 };
      if (cur.rev !== body.rev)
        return route.fulfill({
          status: 409,
          json: { ok: false, error: "daily_conflict", duties: cur },
        });
      duties[body.login] = { duties: body.duties, rev: cur.rev + 1 };
      return route.fulfill({ json: { ok: true, duties: duties[body.login] } });
    }
    if (body.op === "later") {
      // 本物の DO と同じく、印は言った日（from）に置く。この試験では今日の日だけを持つので、前の日の印は持ち越しから外す。
      if (body.from === day.date) {
        const d = day as { laterDone?: object[] };
        const rest = (
          (d.laterDone ?? []) as { login: string; text: string }[]
        ).filter((l) => !(l.login === body.login && l.text === body.text));
        d.laterDone = body.done
          ? [
              ...rest,
              { login: body.login, text: body.text, by: "member:alice", at: 1 },
            ]
          : rest;
        return route.fulfill({
          json: { ok: true, from: body.from, laterDone: d.laterDone },
        });
      }
      laterCarry = laterCarry.filter(
        (c) =>
          !(
            c.from === body.from &&
            c.login === body.login &&
            c.text === body.text
          ),
      );
      return route.fulfill({
        json: { ok: true, from: body.from, laterDone: [] },
      });
    }
    if (body.op === "settings") {
      settings = {
        rev: settings.rev + 1,
        order: body.order,
        members: body.members,
        ...(body.terms?.length ? { terms: body.terms } : {}),
      };
      return route.fulfill({ json: { ok: true, settings } });
    }
    return route.fulfill({ status: 400, json: { ok: false } });
  });
  page.route("**/api/daily/activity?**", (route) =>
    route.fulfill({
      json: {
        ok: true,
        since: "2026-12-02",
        activity: {
          items: [
            {
              kind: "pr",
              number: 12,
              title: "ログイン画面を直す",
              url: "https://github.com/engineer-first/idea-boost/pull/12",
              done: true,
              label: "マージした",
              state: "closed",
            },
          ],
          commits: [],
        },
        work: [],
        openPrs: [],
        continuity: [
          {
            plan: "#12 ログイン画面を直す",
            status: "done",
            evidence: [
              {
                number: 12,
                url: "https://github.com/engineer-first/idea-boost/pull/12",
                label: "マージした",
              },
            ],
          },
          { plan: "発表資料を作る", status: "unknown", evidence: [] },
        ],
        suggestion: {
          yesterday: "PR #12 ログイン画面を直す（マージした）",
          today: "発表資料を作る（前日の予定の続き）",
          blockers: "",
        },
      },
    }),
  );
  page.route("**/api/daily/ai", async (route) => {
    const body = route.request().postDataJSON();
    aiCalls.push(body);
    const custom = await ai?.(body);
    if (custom) return route.fulfill(custom);
    return route.fulfill({
      json: {
        ok: true,
        mode: body.mode,
        result: {
          yesterday: "ログイン画面を直した",
          today: "発表資料を作る",
          blockers: "",
        },
      },
    });
  });
  page.route("**/api/daily/voice-token", (route) =>
    route.fulfill({
      json: {
        ok: true,
        token: "sutkn_test",
        params: { model_id: "scribe_v2_realtime", language_code: "ja" },
      },
    }),
  );
  page.route("**/api/board", (route) =>
    route.fulfill({
      json: {
        assigneeOptions: [{ login: "alice", name: "Alice Example" }],
      },
    }),
  );
  function read(route: Route) {
    return route.fulfill({
      headers: control.version ? { "x-app-version": control.version } : {},
      json: {
        ok: true,
        today: "2026-12-03",
        roster: settings.order.length ? settings.order : roster,
        settings,
        day,
        previous: {
          date: "2026-12-02",
          plans: { alice: "#12 ログイン画面を直す\n発表資料を作る" },
        },
        dates: ["2026-12-02", "2026-12-03"],
        duties,
        features,
        defaultAliases,
        people,
        sheetMembers,
        laterCarry,
      },
    });
  }
  return { posts, control, day, aiCalls };
}

test("8 つのフェーズを左に並べ、キーボードと「次へ」で欠席を飛ばして進む", async ({
  page,
}) => {
  server(page, {
    entries: {
      bob: {
        yesterday: "",
        today: "",
        blockers: "",
        absent: true,
        rev: 1,
        by: "",
        at: 0,
      },
    },
  });
  await page.goto("/daily");
  const phases = page.locator("#phases .phase");
  await expect(phases).toHaveCount(5);
  await expect(phases.first()).toHaveAttribute("aria-current", "step");
  await expect(page.locator("#stage-title")).toHaveText("全体の連絡・共有事項");
  await expect(phases.nth(1)).toContainText("Alice Example");
  await expect(phases.nth(2)).toContainText("欠席");
  await page.locator("body").press("ArrowDown");
  await expect(page.locator("#stage-title")).toHaveText("Alice Example");
  // bob は欠席なので飛ばす。
  await page.getByRole("button", { name: /次へ/ }).click();
  await expect(page.locator("#stage-title")).toHaveText("carol");
  await page.locator("body").press("k");
  await expect(page.locator("#stage-title")).toHaveText("Alice Example");
  await page.locator("body").press("5");
  await expect(page.locator("#stage-title")).toHaveText("先生からの講評");
  const box = await page.locator(".rail").boundingBox();
  const vw = page.viewportSize()!.width;
  // 右の 7〜8 割が本体。
  expect(box!.width / vw).toBeLessThan(0.25);
});

test("前へ・次へはボタンにキーを出し、矢印・J/K・PageUp/PageDown で動く。入力中は効かず、戻っても記入は消えない", async ({
  page,
}) => {
  // 12/7 のデイリーで「次へをマウスで押すのが面倒、押し間違いで戻りたい」（オーナー）。
  const { posts } = server(page);
  await page.goto("/daily");
  const title = page.locator("#stage-title");
  await expect(page.locator("#phase-next kbd")).toHaveText("↓");
  await expect(page.locator("#phase-prev kbd")).toHaveText("↑");
  await page.locator("body").press("ArrowRight");
  await expect(title).toHaveText("Alice Example");
  await page.locator("#f-today").fill("発表資料を作る");
  // 入力欄で打っている間は、矢印も文字も番を動かさない。
  await page.locator("#f-today").press("ArrowRight");
  await page.locator("#f-today").press("j");
  await expect(title).toHaveText("Alice Example");
  await expect(page.locator("#f-today")).toHaveValue("発表資料を作るj");
  await page.locator("#f-today").fill("発表資料を作る");
  await page.locator("#f-today").press("Escape");
  await page.locator("body").press("PageDown");
  await expect(title).toHaveText("bob");
  // 押し間違えたら戻る。戻っても記入は消えない。
  await page.getByRole("button", { name: /前へ/ }).click();
  await expect(title).toHaveText("Alice Example");
  await expect(page.locator("#f-today")).toHaveValue("発表資料を作る");
  await page.locator("body").press("PageUp");
  await expect(title).toHaveText("全体の連絡・共有事項");
  await page.locator("body").press("ArrowLeft");
  await expect(title).toHaveText("全体の連絡・共有事項");
  await expect
    .poll(() => posts.filter((p) => p.op === "entry").at(-1))
    .toMatchObject({ login: "alice", fields: { today: "発表資料を作る" } });
});

test("記入は少し待って自動で保存し、前日の予定とのつながりと GitHub の案を出す", async ({
  page,
}) => {
  const { posts } = server(page);
  await page.goto("/daily");
  await page.locator('#phases [data-phase="alice"]').click();
  await expect(page.locator(".plan-links li.done")).toContainText(
    "#12 ログイン画面を直す",
  );
  await expect(page.locator(".plan-links li.unknown")).toContainText(
    "発表資料を作る",
  );
  // GitHub からの案は発表の前に見る補助で、たたんである。
  await page.getByText("GitHub からの案（発表の前に）").click();
  await expect(page.locator(".assist")).toContainText("マージした");
  await page
    .locator(".assist .suggest-col")
    .first()
    .getByRole("button", { name: "入れる" })
    .click();
  await expect(page.locator("#f-yesterday")).toHaveValue(
    "PR #12 ログイン画面を直す（マージした）",
  );
  await page.locator("#f-today").fill("発表資料の図を作る");
  await expect(page.locator(".save-state")).toHaveText("保存済み");
  const last = posts.at(-1)!;
  expect(last).toMatchObject({
    op: "entry",
    login: "alice",
    date: "2026-12-03",
    fields: {
      yesterday: "PR #12 ログイン画面を直す（マージした）",
      today: "発表資料の図を作る",
    },
  });
  // 繰り返し編集しても rev を進めて続けて保存できる。
  await page.locator("#f-blockers").fill("レビュー待ち");
  await expect(page.locator(".save-state")).toHaveText("保存済み");
  expect(posts.at(-1)).toMatchObject({ rev: (last.rev as number) + 1 });
});

test("競合と結果不明は自動で送り直さず、人に選ばせる", async ({ page }) => {
  const { posts, control } = server(page);
  await page.goto("/daily");
  await page.locator('#phases [data-phase="carol"]').click();
  control.failNext = "conflict";
  await page.locator("#f-today").fill("自分の内容");
  await expect(page.locator(".entry-problem")).toContainText(
    "別の画面で同じ欄が書き換えられました",
  );
  const sent = posts.length;
  await page.locator("#f-today").fill("自分の内容を続けて書く");
  await page.waitForTimeout(1600);
  expect(posts.length).toBe(sent);
  await page.getByRole("button", { name: "自分の内容で上書き" }).click();
  await expect(page.locator(".save-state")).toHaveText("保存済み");
  expect(posts.at(-1)).toMatchObject({
    rev: 1,
    fields: { today: "自分の内容を続けて書く" },
  });

  control.failNext = "unknown";
  await page.locator("#f-blockers").fill("結果不明になる");
  await expect(page.locator(".entry-problem")).toContainText(
    "保存できたか分かりません",
  );
  const after = posts.length;
  await page.waitForTimeout(1600);
  expect(posts.length).toBe(after);
  await page.getByRole("button", { name: "読み直して確かめる" }).click();
  await expect(page.locator(".entry-problem")).toContainText(
    "別の画面で同じ欄が書き換えられました",
  );
  await page.getByRole("button", { name: "相手の内容にする" }).click();
  await expect(page.locator("#f-blockers")).toHaveValue("");
});

test("欠席を付けると記入欄を閉じ、管理簿の順と氏名・列の並びで 1 日分をコピーできる", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  server(page, {
    entries: {
      alice: {
        yesterday: "PR #12 を出した",
        today: "発表資料\n図を作る",
        blockers: "",
        absent: false,
        rev: 2,
        by: "",
        at: 0,
      },
    },
    // 管理簿の行の順（発表の順とは違う）と氏名。carol は無いので呼び名で後ろに付く。
    sheetMembers: [
      { login: "bob", name: "Bob Builder" },
      { login: "alice", name: "Alice Liddell" },
    ],
  });
  await page.goto("/daily");
  await page.locator('#phases [data-phase="bob"]').click();
  await page.getByLabel("欠席").check();
  await expect(page.locator(".absent-note")).toBeVisible();
  await expect(page.locator('#phases [data-phase="bob"]')).toContainText(
    "欠席",
  );
  await page.getByRole("button", { name: "管理簿の形でコピー" }).click();
  await expect(page.locator("#toast")).toContainText("3 人分をコピーしました");
  await expect(page.locator("#toast")).toContainText(
    "1 人は氏名が未設定のため呼び名で入れました",
  );
  const text = await page.evaluate(() => navigator.clipboard.readText());
  // A 日付（1 行目だけ）・B 氏名・C 出欠・D 昨日・E/F 空・G 今日・H/I 空・J 困りごと。セルの中に改行を入れない。
  expect(text.split("\n")).toEqual([
    "12/03\tBob Builder\t欠席\t\t\t\t\t\t\t",
    "\tAlice Liddell\t出席\tPR #12 を出した\t\t\t発表資料、図を作る\t\t\t",
    "\tcarol\t出席\t\t\t\t\t\t\t",
  ]);
});

const SHEET_ID = "fixture_sheet_id_0123456789";
test("中継があれば「管理簿へ入れる」でその日の頼みを置き、入れた範囲を出して書いた行を新しいタブで開く。失敗したらタブを閉じ、コピーへ落とせる（ADR 031）", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  server(page, {
    features: { ai: false, voice: false, github: true, sheet: true } as never,
    entries: {
      alice: {
        yesterday: "PR #12 を出した",
        today: "発表資料",
        blockers: "",
        absent: false,
        rev: 2,
        by: "",
        at: 0,
      },
    },
    sheetMembers: [
      { login: "bob", name: "Bob Builder" },
      { login: "alice", name: "Alice Liddell" },
    ],
  });
  const sent: Record<string, unknown>[] = [];
  let result: Record<string, unknown> = {
    state: "done",
    result: {
      ok: true,
      tab: "DS管理簿 #3",
      firstRow: 20,
      lastRow: 22,
      cells: ["A20", "B20", "D21"],
      appended: 3,
      spreadsheetId: SHEET_ID,
      gid: 77,
    },
  };
  // 押した瞬間に開いた空のタブを、入ったら書いた先頭の行へ移す（外へは出さない）。
  await context.route("https://docs.google.com/**", (route) =>
    route.fulfill({ body: "sheet" }),
  );
  let polls = 0;
  let reject: Record<string, unknown> | null = null;
  await page.route("**/api/daily/sheet**", async (route) => {
    const req = route.request();
    if (req.method() === "POST") {
      sent.push(req.postDataJSON());
      if (reject) return route.fulfill({ status: 400, json: reject });
      return route.fulfill({
        json: {
          ok: true,
          skipped: 0,
          job: { id: "00000000-0000-4000-8000-000000000001", state: "pending" },
          relay: { alive: true },
        },
      });
    }
    polls++;
    return route.fulfill({
      json: {
        ok: true,
        job: polls < 2 ? { id: "x", state: "working" } : { id: "x", ...result },
        relay: { alive: true },
      },
    });
  });
  await page.goto("/daily");
  const button = page.getByRole("button", { name: "管理簿へ入れる" });
  const popup = context.waitForEvent("page");
  await button.click();
  const tab = await popup;
  await expect(
    page.getByRole("button", { name: "管理簿へ入れています…" }),
  ).toBeDisabled();
  await expect(page.locator("#toast")).toContainText(
    "管理簿に入れました（DS管理簿 #3 の 20〜22 行目、3 セル・3 行を追加）",
  );
  await expect(tab).toHaveURL(
    `https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit?gid=77#gid=77&range=A20`,
  );
  expect(await tab.evaluate(() => window.opener)).toBeNull();
  await tab.close();
  // 氏名のある人だけ・管理簿の順で、login と記入を送る（氏名は送らない）。carol は氏名が無いので送らない。
  expect(sent).toHaveLength(1);
  expect(sent[0].date).toBe("2026-12-03");
  expect(sent[0].rows).toEqual([
    { login: "bob", absent: false, yesterday: "", today: "", blockers: "" },
    {
      login: "alice",
      absent: false,
      yesterday: "PR #12 を出した",
      today: "発表資料",
      blockers: "",
    },
  ]);
  await expect(button).toBeEnabled();
  // 失敗したら理由と「コピーする」。押すと今までどおり管理簿の形でクリップボードへ入る。
  polls = 0;
  result = {
    state: "failed",
    result: {
      ok: false,
      error: "rows_missing",
      message: "その日の行に 1 人の行がありません。",
    },
  };
  const failedTab = context.waitForEvent("page");
  await button.click();
  await expect(page.locator("#toast")).toContainText(
    "管理簿に入れられませんでした: その日の行に 1 人の行がありません。",
  );
  // 入らなければ開いたタブを閉じる（タブを残さない）。
  const closed = await failedTab;
  await expect.poll(() => closed.isClosed()).toBe(true);
  await page
    .locator("#toast")
    .getByRole("button", { name: "コピーする" })
    .click();
  await expect(page.locator("#toast")).toContainText("3 人分をコピーしました");
  const text = await page.evaluate(() => navigator.clipboard.readText());
  expect(text.split("\n")[1]).toContain("Alice Liddell");
  // 頼みを受け付けなかったときは、コードだけでなく誰の何を直せばよいかを出す（2026-12-09 の invalid_request）。
  reject = { ok: false, error: "sheet_cell_too_long", login: "alice" };
  const rejectedTab = context.waitForEvent("page");
  await button.click();
  const rejected = await rejectedTab;
  await expect.poll(() => rejected.isClosed()).toBe(true);
  await expect(page.locator("#toast")).toContainText(
    "さんの記入が長すぎて、管理簿の 1 セルに入れられません",
  );
  await expect(
    page.locator("#toast").getByRole("button", { name: "コピーする" }),
  ).toBeVisible();
  await expect(button).toBeEnabled();
});

test("管理簿へのコピーは、番を終えた人の長いセルだけを先に作った短い文で出し、昨日・今日・困りごとを 3 列の結合で貼れる表にする（#324）", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const { aiCalls } = server(page, {
    features: { ai: true, voice: false, github: false },
    entries: {
      alice: {
        yesterday: "PR #12 を出した",
        today:
          "発表資料の構成を決める\n図を 3 枚作る\n台本を書く\n通しで練習する",
        blockers: "",
        absent: false,
        rev: 2,
        by: "",
        at: 0,
      },
    },
    ai: (body) =>
      body.mode === "sheet"
        ? {
            json: {
              ok: true,
              mode: "sheet",
              result: {
                yesterday: "",
                today: "発表資料と図 3 枚、練習",
                blockers: "",
              },
            },
          }
        : undefined,
  });
  await page.goto("/daily");
  await page.locator('#phases [data-phase="alice"]').click();
  await page.locator('#phases [data-phase="bob"]').click();
  // 番を終えた人の分を、コピーを押す前に作っておく。短くする必要のある欄（30 字を超える）だけを送る。
  await expect
    .poll(() => aiCalls.filter((c) => c.mode === "sheet").length)
    .toBe(1);
  const sent = aiCalls.find((c) => c.mode === "sheet")!;
  expect(sent.yesterday).toBe("");
  expect(sent.today).toContain("通しで練習する");
  await page
    .locator("tr.just-done")
    .getByRole("button", { name: /コピー.*の行を管理簿の形で/ })
    .click();
  await expect(page.locator("#toast")).toContainText("の行をコピーしました");
  const { text, html } = await page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    return {
      text: await (await item.getType("text/plain")).text(),
      html: await (await item.getType("text/html")).text(),
    };
  });
  expect(text).toBe(
    "12/03\tAlice Example\t出席\tPR #12 を出した\t\t\t発表資料と図 3 枚、練習\t\t\t",
  );
  expect(html.match(/colspan="3"/g)).toHaveLength(3);
  // 画面の欄は細かいまま。
  await page.locator('#phases [data-phase="alice"]').click();
  await expect(page.locator("#f-today")).toHaveValue(/通しで練習する/);
});

test("次の人へ移ると前の人の行を「いま終わった」で省略せずに出し、1 行ずつ管理簿の形でコピーできる（#314）", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  server(page, {
    entries: {
      alice: {
        yesterday: "PR #12 を出した",
        today: "発表資料\n図を作る\n台本\n練習",
        blockers: "",
        absent: false,
        rev: 2,
        by: "",
        at: 0,
      },
    },
  });
  await page.goto("/daily");
  await page.locator('#phases [data-phase="alice"]').click();
  const table = page.locator(".today-table");
  await expect(table.locator("tr.just-done")).toHaveCount(0);
  await page.locator('#phases [data-phase="bob"]').click();
  const done = table.locator("tr.just-done");
  await expect(done).toHaveCount(1);
  await expect(done.locator("th")).toContainText("いま終わった");
  await expect(done.locator(".full")).toHaveCount(3);
  // 1 行だけを管理簿と同じ列の並びでコピーする。
  const copyAlice = done.getByRole("button", {
    name: /コピー.*の行を管理簿の形で/,
  });
  await copyAlice.click();
  await expect(page.locator("#toast")).toContainText("の行をコピーしました");
  const text = await page.evaluate(() => navigator.clipboard.readText());
  expect(text).toBe(
    "12/03\tAlice Example\t出席\tPR #12 を出した\t\t\t発表資料、図を作る、台本、練習\t\t\t",
  );
  await expect(table.locator("tr.just-done .copy-row")).toHaveText(
    /コピー済み/,
  );
  await expect(table.locator("tr.just-done .copy-row")).toBeFocused();
  // コピーした後に内容が変わったら、もう一度コピーするよう示す。
  const bobCopy = table.locator("tr.current .copy-row");
  await bobCopy.click();
  await expect(bobCopy).toHaveText(/コピー済み/);
  await page.locator("#f-today").fill("レビュー");
  await expect(table.locator("tr.current .copy-row")).toHaveText(
    /変わりました · もう一度/,
  );
  // 講評の番にも今日の全員を出し、最後に話した人の行を「いま終わった」で出す。全体の連絡の番には出さない。
  await page.locator('#phases [data-phase="carol"]').click();
  await page.locator('#phases [data-phase="teacher"]').click();
  await expect(table).toBeVisible();
  await expect(table.locator("tbody tr")).toHaveCount(3);
  await expect(table.locator("tr.just-done th")).toContainText("いま終わった");
  await expect(table.locator("tr.current")).toHaveCount(0);
  await table.getByRole("button", { name: /^Alice/ }).click();
  await expect(page.locator('#phases [data-phase="alice"]')).toHaveAttribute(
    "aria-current",
    "step",
  );
  await page.locator('#phases [data-phase="general"]').click();
  await expect(table).toHaveCount(0);
});

test("全体連絡と先生の講評はメモを積み重ね、並びと呼び名を保存できる", async ({
  page,
}) => {
  const { posts } = server(page);
  await page.goto("/daily");
  await page.locator("#memo-input").fill("12/10 は休講");
  await page.locator("#memo-input").press("Control+Enter");
  await expect(page.locator(".memo-text")).toHaveText("12/10 は休講");
  await page.locator("#memo-input").fill("発表は 3 分");
  await page.getByRole("button", { name: "追加" }).click();
  await expect(page.locator(".memo-text")).toHaveCount(2);
  expect(posts.filter((p) => p.op === "memo-add")).toHaveLength(2);

  await page.getByRole("button", { name: "並び・呼び名" }).click();
  await page.getByLabel("carol の呼び名").fill("キャロル");
  await page.getByRole("button", { name: "carol を上へ" }).click();
  await page.getByRole("button", { name: "carol を上へ" }).click();
  await page
    .locator("#order-form")
    .getByRole("button", { name: "保存" })
    .click();
  await expect(page.locator("#phases .phase").nth(1)).toContainText("キャロル");
  expect(posts.at(-1)).toMatchObject({
    op: "settings",
    order: ["carol", "alice", "bob"],
  });
});

test("あとで話す: 発表の「あとで共有・相談したい」を講評の前にまとめ、記入を直すと一覧も変わる", async ({
  page,
}) => {
  const entry = (today: string) => ({
    yesterday: "",
    today,
    blockers: "",
    absent: false,
    rev: 1,
    by: "x",
    at: 1,
  });
  server(page, {
    entries: {
      alice: entry("LP の文言を直す（あとで bob と相談したい）"),
      carol: entry("発表資料を作る"),
    },
  });
  await page.goto("/daily");
  const teacher = page.locator('#phases [data-phase="teacher"]');
  await expect(teacher).toContainText("あとで 1");
  await teacher.click();
  const box = page.getByRole("region", { name: "あとで話す" });
  await expect(box.locator(".later-item")).toHaveCount(1);
  await expect(box).toContainText("LP の文言を直す（あとで bob と相談したい）");
  await expect(box).toContainText("関係する人: bob");

  await page.locator('#phases [data-phase="carol"]').click();
  await page
    .getByLabel("今日やること")
    .fill("発表資料を作る\nあとで構成を共有したい");
  await teacher.click();
  await expect(box.locator(".later-item")).toHaveCount(2);
  await box.locator(".later-who", { hasText: "alice" }).click();
  await expect(page.locator('#phases [data-phase="alice"]')).toHaveAttribute(
    "aria-current",
    "step",
  );
});

test("あとで話す（#340）: 「話した」を押すまで次の登校日に持ち越し、押し間違いは戻せる。結果不明は自動で送り直さない", async ({
  page,
}) => {
  const { posts, control } = server(page, {
    entries: {
      alice: {
        yesterday: "",
        today: "LP の文言を直す（あとで bob と相談したい）",
        blockers: "",
        absent: false,
        rev: 1,
        by: "x",
        at: 1,
      },
    },
    laterCarry: [
      {
        from: "2026-12-01",
        last: "2026-12-02",
        login: "carol",
        text: "構成をあとで共有したい",
      },
      // 今日も同じことを言っていれば今日の行だけを出す。
      {
        from: "2026-12-02",
        login: "alice",
        text: "LP の文言を直す（あとで bob と相談したい）",
      },
    ],
  });
  await page.goto("/daily");
  const teacher = page.locator('#phases [data-phase="teacher"]');
  await expect(teacher).toContainText("あとで 2");
  await teacher.click();
  const box = page.getByRole("region", { name: "あとで話す" });
  const carry = box.locator(".later-carry");
  await expect(box.locator(".later-item")).toHaveCount(2);
  await expect(carry.locator(".later-item")).toHaveCount(1);
  await expect(carry).toContainText("構成をあとで共有したい");
  await expect(carry).toContainText("12/1 から · 3 日目");

  // 今日の項目に「話した」: 行は消さずに印を付け、数から外す。
  const mine = box.getByRole("button", { name: /LP の文言.*を話した/ });
  await mine.click();
  await expect(
    box.getByRole("button", { name: /LP の文言.*をまだ話していないに戻す/ }),
  ).toHaveAttribute("aria-pressed", "true");
  expect(posts.at(-1)).toMatchObject({
    op: "later",
    date: "2026-12-03",
    from: "2026-12-03",
    login: "alice",
    text: "LP の文言を直す（あとで bob と相談したい）",
    done: true,
  });
  await expect(teacher).toContainText("あとで 1");
  await expect(box.locator(".later-count").first()).toContainText(
    "まだ 1 件 · 話した 1 件",
  );
  // 押し間違いは戻せる。
  await box
    .getByRole("button", { name: /LP の文言.*をまだ話していないに戻す/ })
    .click();
  await expect(mine).toHaveAttribute("aria-pressed", "false");
  await expect(teacher).toContainText("あとで 2");

  // 結果が分からないときは送り直さず、読み直すよう伝える。
  control.failNext = "unknown";
  const carried = carry.getByRole("button", { name: /構成をあとで.*を話した/ });
  await carried.click();
  await expect(page.locator("#problem")).toContainText(
    "保存できたか分かりません",
  );
  const sent = posts.length;
  await page.waitForTimeout(800);
  expect(posts.length).toBe(sent);
  await expect(carry.locator(".later-item")).toHaveCount(1);

  // 持ち越しの項目に「話した」: 一番新しく言った日に印を置く（それより前の同じ項目もまとめて閉じる）。
  // 読み直すと持ち越しから消えるが、この画面では押し間違いを戻せるよう「✓ 話した」で残す。
  await carried.click();
  expect(posts.at(-1)).toMatchObject({
    op: "later",
    date: "2026-12-03",
    from: "2026-12-02",
    login: "carol",
    done: true,
  });
  await expect(teacher).toContainText("あとで 1");
  const undo = carry.getByRole("button", {
    name: /構成をあとで.*をまだ話していないに戻す/,
  });
  await expect(undo).toHaveAttribute("aria-pressed", "true");
  await undo.click();
  expect(posts.at(-1)).toMatchObject({ from: "2026-12-02", done: false });
  await expect(carried).toHaveAttribute("aria-pressed", "false");
  await expect(teacher).toContainText("あとで 2");

  // 保存されていない下書きの「あとで」は、保存されるまで押せない。
  await page.locator('#phases [data-phase="bob"]').click();
  await page.route("**/api/daily", (route) =>
    route.request().method() === "POST" &&
    route.request().postDataJSON().op === "entry"
      ? new Promise(() => {})
      : route.fallback(),
  );
  await page.getByLabel("今日やること").fill("資料をあとで共有したい");
  await teacher.click();
  await expect(
    box.getByRole("button", { name: /資料をあとで共有したい.*を話した/ }),
  ).toBeDisabled();
});

test("音声と AI はキーが無ければ出さない。キーがあればボタンを出す", async ({
  page,
}) => {
  server(page);
  await page.goto("/daily");
  await page.locator('#phases [data-phase="alice"]').click();
  await expect(page.locator("#voice-toggle")).toBeHidden();
  await expect(page.getByRole("button", { name: "AI で下書き" })).toHaveCount(
    0,
  );
  await page.unrouteAll({ behavior: "ignoreErrors" });
  server(page, { features: { ai: true, voice: true, github: true } });
  await page.reload();
  await page.locator('#phases [data-phase="alice"]').click();
  // 始める前は大きい「始める」だけで、音声入力の個別の切り替えは始めた後に出す（2026-12-10）。
  await expect(page.getByRole("button", { name: "始める" })).toBeVisible();
  await expect(page.locator("#voice-toggle")).toBeHidden();
  await page.keyboard.press("d");
  await expect(page.getByRole("button", { name: "始める" })).toBeHidden();
  await expect(page.locator("#voice-toggle")).toBeVisible();
  await page.getByText("GitHub からの案（発表の前に）").click();
  await expect(page.getByRole("button", { name: "AI で下書き" })).toBeVisible();
});

test("公開モード・未ログインで API が使えないときは理由を示す", async ({
  page,
}) => {
  await page.route("**/api/daily**", (route) =>
    route.fulfill({ status: 404, json: { ok: false, error: "not_found" } }),
  );
  await page.route("**/api/board", (route) =>
    route.fulfill({ status: 404, json: {} }),
  );
  await page.goto("/daily");
  await expect(page.locator("#stage")).toContainText(
    "ログインが必要なチームモードでだけ使えます",
  );
});

test("返事を待つ間に日付を変えても、前の日の保存結果を今の日の画面に入れない", async ({
  page,
}) => {
  const days: Record<
    string,
    { date: string; entries: Record<string, unknown>; memos: object }
  > = {
    "2026-12-02": {
      date: "2026-12-02",
      entries: {},
      memos: { general: [], teacher: [] },
    },
    "2026-12-03": {
      date: "2026-12-03",
      entries: {},
      memos: { general: [], teacher: [] },
    },
  };
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  await page.route("**/api/board", (route) =>
    route.fulfill({ json: { assigneeOptions: [] } }),
  );
  await page.route(/\/api\/daily(\?.*)?$/, async (route) => {
    const req = route.request();
    if (req.method() === "GET") {
      const date = new URL(req.url()).searchParams.get("date") || "2026-12-03";
      return route.fulfill({
        json: {
          ok: true,
          today: "2026-12-03",
          roster,
          settings: { rev: 0, order: [], members: {} },
          day: days[date],
          previous: null,
          dates: ["2026-12-02", "2026-12-03"],
          features: { ai: false, voice: false, github: false },
        },
      });
    }
    const body = req.postDataJSON();
    await held;
    const entry = {
      yesterday: "",
      today: "前の日の内容",
      blockers: "",
      absent: true,
      rev: 1,
      by: "",
      at: 0,
    };
    days[body.date].entries[body.login] = entry;
    return route.fulfill({ json: { ok: true, entry } });
  });
  await page.goto("/daily?date=2026-12-02");
  await page.locator('#phases [data-phase="alice"]').click();
  await page.getByLabel("欠席").check();
  await page.getByRole("button", { name: "今日" }).click();
  await expect(page.locator("#date-note")).toContainText("今日");
  release();
  await page.waitForTimeout(300);
  await expect(page.locator('#phases [data-phase="alice"]')).not.toContainText(
    "欠席",
  );
  await expect(page.locator("#f-today")).toHaveValue("");
});

// 音声認識の接続とマイクを、ページの中の偽物に置き換える（外へ接続しない）。
async function fakeVoice(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    class FakeSocket extends EventTarget {
      static OPEN = 1;
      readyState = 1;
      sent: string[] = [];
      constructor(public url: string) {
        super();
        w.__socket = this;
        setTimeout(() => this.dispatchEvent(new Event("open")), 0);
      }
      send(data: string) {
        this.sent.push(data);
      }
      close() {
        this.readyState = 3;
      }
    }
    // 音声認識の接続だけを作り物にする（画面どうしの中継 /api/daily/live は本物の経路か routeWebSocket へ）。
    const Real = window.WebSocket;
    w.WebSocket = Object.assign(
      function (url: string | URL) {
        return String(url).includes("elevenlabs")
          ? new FakeSocket(String(url))
          : new Real(url);
      },
      { OPEN: 1, CONNECTING: 0, CLOSING: 2, CLOSED: 3 },
    );
    w.__say = (message_type: string, text: string) =>
      (w.__socket as EventTarget).dispatchEvent(
        new MessageEvent("message", {
          data: JSON.stringify({ message_type, text }),
        }),
      );
    Object.defineProperty(navigator, "mediaDevices", {
      value: {
        getUserMedia: async () => {
          w.__mics = ((w.__mics as number) || 0) + 1;
          return { getTracks: () => [{ stop() {} }] };
        },
      },
    });
    w.AudioContext = class {
      audioWorklet = { addModule: async () => {} };
      createMediaStreamSource() {
        return { connect() {} };
      }
      close() {
        return Promise.resolve();
      }
    };
    w.AudioWorkletNode = class {
      port = {};
    };
  });
}

const sayer = (page: Page) => (type: string, text: string) =>
  page.evaluate(
    ([t, x]) =>
      (window as unknown as { __say: (a: string, b: string) => void }).__say(
        t,
        x,
      ),
    [type, text],
  );

test("音声: 生の文字は字幕に流すだけで、欄には AI が番の発言全体から整えた内容だけを入れて保存する", async ({
  page,
}) => {
  await fakeVoice(page);
  const { posts, aiCalls } = server(page, {
    features: { ai: true, voice: true, github: false },
    ai: (body) =>
      body.mode === "tidy"
        ? {
            json: {
              ok: true,
              mode: "tidy",
              result: String(body.transcript).includes("台本")
                ? {
                    yesterday: "企画書の修正",
                    today: "台本を書く（明後日まで）",
                    blockers: "",
                  }
                : { yesterday: "企画書の修正", today: "", blockers: "" },
            },
          }
        : undefined,
  });
  await page.goto("/daily");
  await page.locator('#phases [data-phase="alice"]').click();
  await page.getByRole("button", { name: "始める" }).click();
  await expect(page.locator("#voice-state")).toContainText("聞き取り中");
  const say = sayer(page);
  await say("partial_transcript", "えーっと昨日は");
  await expect(page.locator(".caption-text .partial")).toHaveText(
    "えーっと昨日は",
  );
  await say(
    "committed_transcript",
    "えーっと、昨日やったことは、か。ー。企画書の修正です。",
  );
  // 生の文字は欄に入れない。少し間があくと AI が整えて入れる。
  await expect(page.locator("#f-yesterday")).toHaveValue("");
  await expect(page.locator(".caption-text")).toContainText("企画書の修正です");
  await expect(page.locator("#f-yesterday")).toHaveValue("企画書の修正");
  await say("committed_transcript", "今日は台本を書きます。");
  await say("committed_transcript", "それいつまで？ 明後日までです。");
  // 同じ人を続けて整えるのは 6 秒おき（回数と予算を抑える）。
  await expect(page.locator("#f-today")).toHaveValue(
    "台本を書く（明後日まで）",
    { timeout: 12000 },
  );
  await expect(page.locator(".save-state")).toHaveText("保存済み");
  const tidy = aiCalls.filter((c) => c.mode === "tidy");
  // 2 回目も番の発言全体を送り、前に AI が作った内容は送らない（毎回作り直す）。
  expect(tidy.at(-1)).toMatchObject({
    name: "Alice Example",
    yesterday: "",
    plan: "#12 ログイン画面を直す\n発表資料を作る",
  });
  expect(String(tidy.at(-1)!.transcript).split("\n")).toHaveLength(3);
  // 言いよどみを含む生の文字は保存に送らない。
  for (const p of posts) expect(JSON.stringify(p)).not.toContain("えーっと");
});

test("音声: 全体の連絡の番も、AI が番の発言全体から項目を取り出してメモに入れ、手書きのメモと人が消した項目は作り直さない", async ({
  page,
}) => {
  await fakeVoice(page);
  const { posts, aiCalls } = server(page, {
    features: { ai: true, voice: true, github: false },
    ai: (body) =>
      body.mode === "memo"
        ? {
            json: {
              ok: true,
              mode: "memo",
              result: {
                items: [
                  "12/10 は休講",
                  ...(String(body.transcript).includes("金曜")
                    ? ["発表資料の締切は金曜"]
                    : []),
                  // 人が書いたメモと同じ内容は画面でも重ねない。
                  "手で書いた連絡",
                ],
              },
            },
          }
        : undefined,
  });
  await page.goto("/daily");
  await expect(page.locator("#stage-title")).toHaveText("全体の連絡・共有事項");
  await page.locator("#memo-input").fill("手で書いた連絡");
  await page.getByRole("button", { name: "追加" }).click();
  await expect(page.locator(".memo-text")).toHaveText(["手で書いた連絡"]);
  await page.getByRole("button", { name: "始める" }).click();
  await expect(page.locator("#voice-state")).toContainText("聞き取り中");
  const say = sayer(page);
  await say(
    "committed_transcript",
    "えーっと、じゃあ始めます。12/10 は休講です。",
  );
  // 生の文字はメモにも入力欄にも入れず、字幕に流すだけ。
  await expect(page.locator(".caption-text")).toContainText("休講です");
  await expect(page.locator("#memo-input")).toHaveValue("");
  await expect(page.locator(".memo-text")).toHaveText([
    "手で書いた連絡",
    "12/10 は休講",
  ]);
  await expect(page.locator(".memo.ai .memo-by")).toHaveText(["AI"]);
  const memo = aiCalls.filter((c) => c.mode === "memo");
  expect(memo[0]).toMatchObject({
    phase: "general",
    current: "手で書いた連絡",
  });
  // 人が AI の項目を消すと、次の取り出しで同じ項目を作り直さない（消した本文を渡し、画面でも除く）。
  page.once("dialog", (d) => d.accept());
  await page
    .locator(".memo.ai", { hasText: "12/10 は休講" })
    .getByRole("button", { name: "消す" })
    .click();
  await expect(page.locator(".memo-text")).toHaveText(["手で書いた連絡"]);
  await say("committed_transcript", "発表資料の締切は金曜です。");
  await expect(page.locator(".memo-text")).toHaveText(
    ["手で書いた連絡", "発表資料の締切は金曜"],
    { timeout: 12000 },
  );
  expect(aiCalls.filter((c) => c.mode === "memo").at(-1)).toMatchObject({
    dropped: "12/10 は休講",
  });
  // 置き換えは AI の項目だけ。手書きのメモは送らない・消さない。言いよどみを含む生の文字は保存に送らない。
  const replaces = posts.filter((p) => p.op === "memo-ai");
  expect(replaces.length).toBeGreaterThanOrEqual(2);
  for (const p of replaces) expect(p.texts).not.toContain("手で書いた連絡");
  for (const p of posts) expect(JSON.stringify(p)).not.toContain("えーっと");
});

test("音声: 全体の連絡の番で AI が止まっても、生の言葉はメモにも入力欄にも入れず、理由と「整え直す」を出す", async ({
  page,
}) => {
  await fakeVoice(page);
  let stopped = true;
  const { posts, aiCalls } = server(page, {
    features: { ai: true, voice: true, github: false },
    ai: (body) =>
      body.mode !== "memo"
        ? undefined
        : stopped
          ? { status: 429, json: { ok: false, error: "ai_daily_limit" } }
          : {
              json: {
                ok: true,
                mode: "memo",
                result: { items: ["12/10 は休講"] },
              },
            },
  });
  await page.goto("/daily");
  await expect(page.locator("#stage-title")).toHaveText("全体の連絡・共有事項");
  await page.getByRole("button", { name: "始める" }).click();
  await expect(page.locator("#voice-state")).toContainText("聞き取り中");
  const say = sayer(page);
  await say("committed_transcript", "えーっと、じゃあ始めます。");
  await expect(page.locator(".tidy-state.error")).toContainText(
    "字幕にだけ残しています",
  );
  await say("committed_transcript", "12/10 は休講です。");
  // 止まった後の言葉も字幕に流すだけ。入力欄・メモには入れず、AI も呼び直さない。
  await expect(page.locator(".caption-text")).toContainText("休講です");
  await expect(page.locator("#memo-input")).toHaveValue("");
  await expect(page.locator(".memo")).toHaveCount(0);
  expect(aiCalls.filter((c) => c.mode === "memo")).toHaveLength(1);
  // 「整え直す」で、残っている発言全体から取り出す。
  stopped = false;
  await page.getByRole("button", { name: "整え直す" }).click();
  await expect(page.locator(".memo-text")).toHaveText(["12/10 は休講"]);
  expect(aiCalls.filter((c) => c.mode === "memo").at(-1)).toMatchObject({
    transcript: "えーっと、じゃあ始めます。\n12/10 は休講です。",
  });
  await expect(page.locator("#memo-input")).toHaveValue("");
  for (const p of posts) expect(JSON.stringify(p)).not.toContain("えーっと");
});

test("開いたままの画面に新しい版が出たら「読み込み直す」を出す", async ({
  page,
}) => {
  const { control } = server(page);
  control.version = "v1";
  // API を呼ばない間も、画面に戻ったときなどに版の印だけを確かめる（HEAD）。
  await page.route("**/daily", (route) =>
    route.request().method() === "HEAD"
      ? route.fulfill({ headers: { "x-app-version": control.version } })
      : route.fallback(),
  );
  await page.goto("/daily");
  await expect(page.locator("#stage-title")).toHaveText("全体の連絡・共有事項");
  await expect(page.locator("#update-note")).toBeHidden();
  control.version = "v2";
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  const note = page.locator("#update-note");
  await expect(note).toContainText("新しい版が出ています");
  await note.getByRole("button", { name: "読み込み直す" }).click();
  // 読み込み直した画面は今の版を基準にするので、もう知らせない。
  await expect(page.locator("#stage-title")).toHaveText("全体の連絡・共有事項");
  await expect(page.locator("#update-note")).toBeHidden();
});

test("音声: 話している途中で次の人へ移ったら、押した時点までを前の人に、続きを移った先の人の字幕と欄に入れる。番は決まった型の文でだけ声で動き、確定前の文字でも移る", async ({
  page,
}) => {
  await fakeVoice(page);
  const { aiCalls } = server(page, {
    features: { ai: true, voice: true, github: false },
    people: { carol: { callNames: ["キャロ"], avatar: null } },
  });
  await page.goto("/daily");
  await page.locator('#phases [data-phase="alice"]').click();
  await page.getByRole("button", { name: "始める" }).click();
  await expect(page.locator("#voice-state")).toContainText("聞き取り中");
  const say = sayer(page);
  // 教室の雑音で無音の区切りが来ないまま、次の人が話し始める。
  await say("partial_transcript", "今日やることは発表資料です");
  await page.getByRole("button", { name: /次へ/ }).click();
  await expect(page.locator("#stage-title")).toHaveText("bob");
  // 移った直後から、移った先の字幕に続きが出る（前の人の文字は出さない）。
  await say("partial_transcript", "今日やることは発表資料です 昨日は企画書");
  await expect(page.locator(".caption-text .partial")).toHaveText(
    "昨日は企画書",
  );
  // 確定では句読点が入っても、押した時点で分ける。
  await say(
    "committed_transcript",
    "今日やることは、発表資料です。昨日は企画書を直しました。",
  );
  await expect
    .poll(() => aiCalls.filter((c) => c.mode === "tidy").map((c) => c.name))
    .toEqual(expect.arrayContaining(["Alice Example", "bob"]));
  expect(
    aiCalls.find((c) => c.mode === "tidy" && c.name === "Alice Example")!
      .transcript,
  ).toBe("今日やることは発表資料です");
  expect(
    aiCalls.findLast((c) => c.mode === "tidy" && c.name === "bob")!.transcript,
  ).toBe("昨日は企画書を直しました。");
  // 記録の呼び名（bot が書く callNames）も音声認識の語彙に渡す（照らす呼び名と語彙をそろえる。2026-12-11）。
  const url = await page.evaluate(
    () => (window as unknown as Record<string, { url: string }>).__socket.url,
  );
  expect(new URL(url).searchParams.getAll("keyterms")).toContain("キャロ");
  // 「じゃあ次」だけ・名前が文の途中に出てくるだけでは移らない（ADR 028 改訂 3 の誤り）。
  await say("committed_transcript", "はい。じゃあ次。");
  await say("committed_transcript", "担当はキャロです。");
  await expect(page.locator(".caption-text")).toContainText(
    "担当はキャロです。",
  );
  await expect(page.locator("#stage-title")).toHaveText("bob");

  // 「以上です」だけの文で次の人へ進む。続けての「以上です」では進まない（弱い合図は移った直後に見ない）。
  await say("committed_transcript", "資料は直しました。以上です。");
  await expect(page.locator("#stage-title")).toHaveText("carol");
  await expect(page.locator("#toast")).toContainText("carol の番");
  await say("committed_transcript", "以上です。");
  await expect(page.locator(".caption-text")).toContainText("以上です。");
  await expect(page.locator("#stage-title")).toHaveText("carol");
  await page
    .locator("#toast")
    .getByRole("button", { name: "元に戻す" })
    .click();
  await expect(page.locator("#stage-title")).toHaveText("bob");

  // 「<呼び名>です」は確定を待たずに、確定前の文字で移る。合図の後ろの言葉は移った先の字幕に出し、
  // 同じ区切りの確定ではもう一度移らない・合図の言葉を字幕に残さない。
  await say("partial_transcript", "はい、キャロです");
  await expect(page.locator("#stage-title")).toHaveText("carol");
  await expect(page.locator("#toast")).toContainText("carol の番");
  await say("partial_transcript", "はい、キャロです 昨日は資料");
  await expect(page.locator(".caption-text .partial")).toHaveText("昨日は資料");
  // 確定の前に「元に戻す」を押したら、同じ区切りの確定では移り直さない。戻すのは手で番を動かしたのと同じで、
  // 押すまでの言葉は移った先の人、続きは戻した先の人に入る。
  await page
    .locator("#toast")
    .getByRole("button", { name: "元に戻す" })
    .click();
  await expect(page.locator("#stage-title")).toHaveText("bob");
  await say(
    "committed_transcript",
    "はい、キャロです。昨日は資料を直しました。",
  );
  await expect(page.locator(".caption-text")).toContainText("を直しました。");
  await expect(page.locator("#stage-title")).toHaveText("bob");
  await page.locator('#phases [data-phase="carol"]').click();
  await expect(page.locator(".caption-text")).toContainText("昨日は資料");
  await expect(page.locator(".caption-text")).not.toContainText("キャロです");
  await page.locator('#phases [data-phase="bob"]').click();
  await expect(page.locator("#stage-title")).toHaveText("bob");
  // そのまま確定が届いても二度は移らず、合図の言葉は字幕に残さない。
  await say("partial_transcript", "キャロです");
  await expect(page.locator("#stage-title")).toHaveText("carol");
  await say("committed_transcript", "キャロです。資料を見ました。");
  await expect(page.locator(".caption-text")).toContainText("資料を見ました。");
  await expect(page.locator(".caption-text")).not.toContainText("キャロです");
  await page.locator('#phases [data-phase="bob"]').click();
  await expect(page.locator("#stage-title")).toHaveText("bob");
  // 進行役が呼ぶ型でも移る。
  await say("committed_transcript", "じゃあ次、キャロさんお願いします");
  await expect(page.locator("#stage-title")).toHaveText("carol");
  // 「次へ」と戻るは今までどおり手で使える。
  await page.keyboard.press("k");
  await expect(page.locator("#stage-title")).toHaveText("bob");
});

test("止めるも 1 つ: 始めた後は左の「止める」だけで時間と音声入力をまとめて止め、もう一度「始める」で両方始まる", async ({
  page,
}) => {
  // 2026-12-11 オーナー「始めるは統一されたけど止めるも統一したい」。別々の停止ボタンは出さない。
  await fakeVoice(page);
  server(page, { features: { ai: false, voice: true, github: false } });
  await page.goto("/daily");
  const start = page.getByRole("button", { name: "始める" });
  const stop = page.getByRole("button", { name: "止める", exact: true });
  await start.click();
  await expect(page.locator("#voice-state")).toContainText("聞き取り中");
  await expect(page.locator("#clock-display")).toBeVisible();
  await expect(stop).toBeVisible();
  await expect(page.locator("#voice-toggle")).toBeHidden();

  await stop.click();
  await expect(page.locator("#voice-state")).toBeHidden();
  await expect(page.locator("#clock-display")).toBeHidden();
  await expect(page.locator("#voice-toggle")).toBeHidden();
  await expect(start).toBeVisible();

  await start.click();
  await expect(page.locator("#voice-state")).toContainText("聞き取り中");
  await expect(page.locator("#clock-display")).toBeVisible();
  // 音声認識だけが切れたときは、時間は計り続け、「音声入力」で音声だけをやり直せる。
  await page.evaluate(() =>
    (
      window as unknown as Record<string, EventTarget>
    ).__socket.dispatchEvent(new Event("close")),
  );
  await expect(
    page.getByRole("button", { name: "音声入力", exact: true }),
  ).toBeVisible();
  await expect(page.locator("#clock-display")).toBeVisible();
  await stop.click();
  await expect(start).toBeVisible();
});

test("音声: AI が使えないときは、言いよどみを消して前置きで欄へ振り分ける", async ({
  page,
}) => {
  await fakeVoice(page);
  const { posts } = server(page, {
    features: { ai: false, voice: true, github: false },
  });
  await page.goto("/daily");
  await page.locator('#phases [data-phase="alice"]').click();
  await page.getByRole("button", { name: "始める" }).click();
  await expect(page.locator("#voice-state")).toContainText("聞き取り中");
  const say = sayer(page);
  await say(
    "committed_transcript",
    "えーっと、昨日やったことはログイン画面を直しました。今日やることは発表資料を作ります",
  );
  await expect(page.locator("#f-yesterday")).toHaveValue(
    "ログイン画面を直しました。",
  );
  await expect(page.locator("#f-today")).toHaveValue("発表資料を作ります");
  await expect(page.locator(".save-state")).toHaveText("保存済み");
  expect(posts.at(-1)).toMatchObject({ op: "entry", login: "alice" });
});

test("AI が止まったら理由を示し、その日は自動では呼び直さない", async ({
  page,
}) => {
  await fakeVoice(page);
  const { aiCalls } = server(page, {
    features: { ai: true, voice: true, github: false },
    ai: () => ({
      status: 429,
      json: { ok: false, error: "ai_daily_limit" },
    }),
  });
  await page.goto("/daily");
  await page.locator('#phases [data-phase="alice"]').click();
  await page.getByRole("button", { name: "始める" }).click();
  await expect(page.locator("#voice-state")).toContainText("聞き取り中");
  const say = sayer(page);
  await say("committed_transcript", "昨日は企画書を直しました");
  await expect(page.locator(".tidy-state")).toBeVisible();
  await say("committed_transcript", "今日は台本です");
  await page.waitForTimeout(3500);
  expect(aiCalls.filter((c) => c.mode === "tidy")).toHaveLength(1);
});

test("AI の整えが遅いときは、欄を前の内容のまま残し、字幕は流し続け、遅れていると示す", async ({
  page,
}) => {
  await fakeVoice(page);
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  server(page, {
    features: { ai: true, voice: true, github: false },
    entries: {
      alice: {
        yesterday: "前の内容",
        today: "",
        blockers: "",
        absent: false,
        rev: 1,
        by: "",
        at: 0,
      },
    },
    ai: async (body) => {
      if (body.mode !== "tidy") return undefined;
      await held;
      return {
        json: {
          ok: true,
          mode: "tidy",
          result: { yesterday: "企画書の修正", today: "", blockers: "" },
        },
      };
    },
  });
  await page.goto("/daily");
  await page.locator('#phases [data-phase="alice"]').click();
  await page.getByRole("button", { name: "始める" }).click();
  await expect(page.locator("#voice-state")).toContainText("聞き取り中");
  const say = sayer(page);
  await say("committed_transcript", "昨日は企画書を直しました");
  await expect(page.locator(".tidy-state")).toHaveText("AI が整えています…");
  await expect(page.locator(".tidy-state.slow")).toContainText(
    "欄は前の内容のまま",
    { timeout: 12000 },
  );
  await expect(page.locator("#f-yesterday")).toHaveValue("前の内容");
  await say("committed_transcript", "今日は台本を書きます");
  await expect(page.locator(".caption-text")).toContainText("台本を書きます");
  release();
  await expect(page.locator("#f-yesterday")).toHaveValue("企画書の修正");
  await expect(page.locator(".tidy-state.slow")).toHaveCount(0);
});

test("人が直した欄は AI の結果で置き換えず、前の AI の結果は送らず、人の内容だけを残す内容として送る", async ({
  page,
}) => {
  await fakeVoice(page);
  const { aiCalls } = server(page, {
    features: { ai: true, voice: true, github: false },
    ai: (body) =>
      body.mode === "tidy"
        ? {
            json: {
              ok: true,
              mode: "tidy",
              result: {
                yesterday: "AI の昨日",
                today: "AI の今日",
                blockers: "",
              },
            },
          }
        : undefined,
  });
  await page.goto("/daily");
  await page.locator('#phases [data-phase="alice"]').click();
  await page.getByRole("button", { name: "始める" }).click();
  await expect(page.locator("#voice-state")).toContainText("聞き取り中");
  const say = sayer(page);
  await say("committed_transcript", "昨日は企画書を直しました");
  await expect(page.locator("#f-today")).toHaveValue("AI の今日");
  // 人が今日の欄を直し、欄から離れる。
  await page.locator("#f-today").fill("人が直した今日");
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  await say("committed_transcript", "今日は台本です");
  await expect
    .poll(() => aiCalls.filter((c) => c.mode === "tidy").length, {
      timeout: 12000,
    })
    .toBe(2);
  const second = aiCalls.filter((c) => c.mode === "tidy")[1];
  // 前に AI が作った昨日は送らず、人が直した今日だけを残す内容として送る。
  expect(second).toMatchObject({ yesterday: "", today: "人が直した今日" });
  await page.waitForTimeout(300);
  await expect(page.locator("#f-today")).toHaveValue("人が直した今日");
  await expect(page.locator("#f-yesterday")).toHaveValue("AI の昨日");
});

test("「聞こえた言葉を消す」の後も、それまでに整えた欄は残す内容として送り、消さない", async ({
  page,
}) => {
  await fakeVoice(page);
  const { aiCalls } = server(page, {
    features: { ai: true, voice: true, github: false },
    ai: (body) =>
      body.mode === "tidy"
        ? {
            json: {
              ok: true,
              mode: "tidy",
              result: String(body.transcript).includes("台本")
                ? { yesterday: "", today: "台本", blockers: "" }
                : { yesterday: "企画書の修正", today: "", blockers: "" },
            },
          }
        : undefined,
  });
  await page.goto("/daily");
  await page.locator('#phases [data-phase="alice"]').click();
  await page.getByRole("button", { name: "始める" }).click();
  await expect(page.locator("#voice-state")).toContainText("聞き取り中");
  const say = sayer(page);
  await say("committed_transcript", "昨日は企画書を直しました");
  await expect(page.locator("#f-yesterday")).toHaveValue("企画書の修正");
  await page.getByRole("button", { name: "聞こえた言葉を消す" }).click();
  await say("committed_transcript", "今日は台本です");
  await expect
    .poll(() => aiCalls.filter((c) => c.mode === "tidy").length, {
      timeout: 12000,
    })
    .toBe(2);
  expect(aiCalls.filter((c) => c.mode === "tidy")[1]).toMatchObject({
    transcript: "今日は台本です",
    yesterday: "企画書の修正",
  });
  await expect(page.locator("#f-today")).toHaveValue("台本");
  await expect(page.locator("#f-yesterday")).toHaveValue("企画書の修正");
});

test("AI が止まった後の発言は、予備の振り分けで欄に入れて落とさない", async ({
  page,
}) => {
  await fakeVoice(page);
  server(page, {
    features: { ai: true, voice: true, github: false },
    ai: () => ({ status: 429, json: { ok: false, error: "ai_daily_limit" } }),
  });
  await page.goto("/daily");
  await page.locator('#phases [data-phase="alice"]').click();
  await page.getByRole("button", { name: "始める" }).click();
  await expect(page.locator("#voice-state")).toContainText("聞き取り中");
  const say = sayer(page);
  await say("committed_transcript", "昨日は企画書を直しました");
  await expect(page.locator(".tidy-state.error")).toBeVisible();
  // 止まる原因になった呼び出しが運んでいた発言も、予備の振り分けで欄に入る。
  await expect(page.locator("#f-yesterday")).toHaveValue("企画書を直しました");
  await say("committed_transcript", "今日やることは台本を書きます");
  await expect(page.locator("#f-today")).toHaveValue("台本を書きます");
});

test("人を順に移るだけで、話していない人には AI を呼ばない", async ({
  page,
}) => {
  const written = {
    yesterday: "ログイン画面を直した",
    today: "発表資料",
    blockers: "",
    absent: false,
    rev: 1,
    by: "",
    at: 0,
  };
  const { aiCalls } = server(page, {
    features: { ai: true, voice: false, github: false },
    entries: { alice: written, bob: written },
  });
  await page.goto("/daily");
  await page.locator('#phases [data-phase="alice"]').click();
  await expect(page.locator("#f-yesterday")).toHaveValue(
    "ログイン画面を直した",
  );
  await page.getByRole("button", { name: /次へ/ }).click();
  await page.getByRole("button", { name: /次へ/ }).click();
  await page.waitForTimeout(3000);
  expect(aiCalls.filter((c) => c.mode === "tidy")).toHaveLength(0);
  // 今日の画面を開いたときに 1 回だけ温める（発言は送らない）。
  expect(aiCalls).toEqual([{ mode: "warm" }]);
});

test("第一責任は人ごとに直せて、直近 1 週間の日付のバーから日を選べる", async ({
  page,
}) => {
  const { posts } = server(page);
  await page.goto("/daily");
  const days = page.locator("#days .day");
  await expect(days).toHaveCount(7);
  await expect(days.first()).toHaveAttribute("aria-current", "date");
  await expect(days.nth(1)).toHaveAttribute("aria-label", /12\/2.*記録あり/);
  await page.locator('#phases [data-phase="alice"]').click();
  await page.locator(".duties").getByRole("button", { name: "書く" }).click();
  await page
    .getByLabel("第一責任 1")
    .fill("IdeaBoost をより良いものにしていく");
  await page.getByLabel("第一責任 2").fill("ハッカソンの準備");
  await page.getByLabel("第一責任 2").press("Enter");
  await expect(page.locator(".duties li")).toHaveText([
    "IdeaBoost をより良いものにしていく",
    "ハッカソンの準備",
  ]);
  expect(posts.at(-1)).toMatchObject({
    op: "duties",
    login: "alice",
    rev: 0,
    duties: ["IdeaBoost をより良いものにしていく", "ハッカソンの準備"],
  });
  const asked = page.waitForRequest((r) =>
    r.url().includes("api/daily?date=2026-12-02"),
  );
  await days.nth(1).click();
  await asked;
});

// 画面どうしの中継（ADR 028 改訂 3）。本物の中継の処理（DailyLiveHub）に、2 つのブラウザの接続をつなぐ。
function liveHub() {
  const sockets: (LiveSocket & { closed: boolean; tags: string[] })[] = [];
  const hub = new DailyLiveHub({
    acceptWebSocket: (ws, tags) =>
      Object.assign(ws as (typeof sockets)[number], { tags }),
    getWebSockets: (tag) =>
      sockets.filter((s) => !s.closed && (!tag || s.tags.includes(tag))),
    ensureAlarm: () => {},
  });
  const seats = new Map<string, (typeof sockets)[number]>();
  const connect = (page: Page, user: string) =>
    page.routeWebSocket(/\/api\/daily\/live/, (ws) => {
      let attachment: unknown = null;
      const sock = {
        closed: false,
        tags: [] as string[],
        send: (m: string) => {
          if (!sock.closed) ws.send(m);
        },
        close: () => {
          if (sock.closed) return;
          sock.closed = true;
          ws.close();
        },
        serializeAttachment: (v: unknown) => (attachment = structuredClone(v)),
        deserializeAttachment: () => structuredClone(attachment),
      };
      sockets.push(sock);
      seats.set(user, sock);
      hub.join(sock, user, new URL(ws.url()).searchParams.get("date")!);
      ws.onMessage((m) => hub.message(sock, String(m)));
      ws.onClose(() => {
        if (sock.closed) return;
        hub.close(sock);
      });
    });
  // 記録の DO と同じく、保存が済んだらその日の画面へ知らせる。
  const onWrite = (body: Record<string, unknown>, result: unknown) =>
    body.op === "clear" || body.op === "clear-undo"
      ? hub.notify(String(body.date), { t: "cleared" })
      : body.op === "entry"
        ? hub.notify(String(body.date), {
            t: "entry",
            login: body.login,
            entry: result,
          })
        : hub.notify(String(body.date), { t: "changed" });
  // 接続が切れたとき（DO の webSocketClose と同じ）。
  const drop = (user: string) => {
    const s = seats.get(user)!;
    if (!s.closed) hub.close(s);
  };
  // 教室のマイク（agents/classroom-mic）の接続。ブラウザではなく、中継の処理へ直接つなぐ。
  const device = (date = "2026-12-03") => {
    let attachment: unknown = null;
    const inbox: Record<string, unknown>[] = [];
    const sock = {
      closed: false,
      tags: [] as string[],
      send: (m: string) => void inbox.push(JSON.parse(m)),
      close: () => void (sock.closed = true),
      serializeAttachment: (v: unknown) => (attachment = structuredClone(v)),
      deserializeAttachment: () => structuredClone(attachment),
    };
    sockets.push(sock);
    hub.join(sock, "device:classroom-mic", date);
    return {
      say: (m: object) => hub.message(sock, JSON.stringify(m)),
      last: (t: string) => [...inbox].reverse().find((m) => m.t === t),
      drop: () => {
        sock.closed = true;
        hub.close(sock);
      },
    };
  };
  return { connect, onWrite, drop, device };
}

test("中継: 音声入力を始めた画面が進行役になり、同じ日の他の画面に番・字幕・欄とメモの更新が出る", async ({
  page,
  browser,
}) => {
  const live = liveHub();
  const shared = {
    day: {
      date: "2026-12-03",
      entries: {},
      memos: { general: [], teacher: [] },
    },
  };
  const options = {
    features: { ai: true, voice: true, github: false },
    shared,
    onWrite: live.onWrite,
    ai: (body: Record<string, unknown>) =>
      body.mode === "tidy"
        ? {
            json: {
              ok: true,
              mode: "tidy",
              result: { yesterday: "企画書の修正", today: "", blockers: "" },
            },
          }
        : undefined,
  };
  await fakeVoice(page);
  server(page, options);
  await live.connect(page, "member:alice");
  const other = await browser.newContext({
    baseURL: test.info().project.use.baseURL,
  });
  const viewer = await other.newPage();
  await fakeVoice(viewer);
  server(viewer, options);
  await live.connect(viewer, "member:bob");
  await page.goto("/daily");
  await viewer.goto("/daily");

  // 中継を routeWebSocket でつなぐと音声認識の接続もその仕組みを通るので、こちらも routeWebSocket で受ける。
  let recognizer: WebSocketRoute | null = null;
  await page.routeWebSocket(/elevenlabs/, (ws) => {
    recognizer = ws;
    ws.onMessage(() => {});
  });
  await page.locator('#phases [data-phase="alice"]').click();
  await page.getByRole("button", { name: "始める" }).click();
  await expect(page.locator("#live-state")).toContainText("この画面が進行役");
  await expect(viewer.locator("#live-state")).toHaveText(
    "Alice Example さんの画面に合わせています",
  );
  await expect(viewer.locator("#stage-title")).toHaveText("Alice Example");
  // 今日の音声入力を始めた進行役の画面だけ、時間も計り始める（#344）。見ている画面では計らない。
  await expect(page.locator("#clock-toggle")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  // 「始める」で始めたので、時計が出るだけで「計り始めました」の文は出さない（文言は最小限、2026-12-10）。
  await expect(page.locator("#clock-note")).toBeHidden();
  await expect(viewer.locator("#clock-toggle")).toHaveAttribute(
    "aria-pressed",
    "false",
  );

  // 字幕（聞こえている言葉）は、確定前の文字から流れる。
  const say = async (message_type: string, text: string) =>
    recognizer!.send(JSON.stringify({ message_type, text }));
  await say("partial_transcript", "昨日は企画書");
  await expect(viewer.locator(".caption-text .partial")).toHaveText(
    "昨日は企画書",
  );
  await say("committed_transcript", "昨日は企画書の修正をしました。");
  await expect(viewer.locator(".caption-text")).toContainText(
    "昨日は企画書の修正をしました。",
  );
  await expect(viewer.locator(".caption-clear")).toHaveCount(0);

  // 進行役の画面で AI が整えて保存した欄が出る。見ている画面では読むだけ。
  await expect(viewer.locator("#f-yesterday")).toHaveValue("企画書の修正");
  await expect(viewer.locator("#f-yesterday")).toHaveJSProperty(
    "readOnly",
    true,
  );
  await expect(viewer.locator(".absent-toggle input")).toBeDisabled();
  await expect(viewer.locator('#phases [data-phase="alice"]')).toContainText(
    "記入済み",
  );
  // 見ている画面からは進行役になれない。
  await viewer.getByRole("button", { name: "始める" }).click();
  await expect(viewer.locator("#toast")).toHaveText(
    "Alice Example さんの画面が進行役です。終わってから「音声入力」を押してください。",
  );
  await expect(viewer.locator("#voice-state")).toBeHidden();

  // 番は進行役に合わせて動く。自分で選ぶと合わせるのをやめ、ボタンで戻る。
  await page.getByRole("button", { name: /次へ/ }).click();
  await expect(viewer.locator("#stage-title")).toHaveText("bob");
  await viewer.locator('#phases [data-phase="carol"]').click();
  await page.locator('#phases [data-phase="general"]').click();
  await expect(viewer.locator("#stage-title")).toHaveText("carol");
  await expect(viewer.locator("#live-state")).toContainText(
    "Alice Example さんが進行中",
  );
  await viewer.getByRole("button", { name: "進行に合わせる" }).click();
  await expect(viewer.locator("#stage-title")).toHaveText(
    "全体の連絡・共有事項",
  );
  // 全体の連絡の番も、AI があればメンバーの番と同じ字幕の枠で進行役の画面の言葉を待つ。
  await expect(viewer.locator(".transcript.caption")).toContainText(
    "Alice Example さんの画面で聞こえた言葉がここに流れます",
  );

  // 進行役の画面で足したメモが出る。
  await page.locator("#memo-input").fill("発表会は金曜");
  await page.getByRole("button", { name: "追加", exact: true }).click();
  await expect(viewer.locator(".memo-text")).toHaveText(["発表会は金曜"]);

  // 進行役の画面で今日の分をクリアすると、見ている画面の欄も空になる。
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "今日の分をクリア" }).click();
  await expect(viewer.locator(".memo-text")).toHaveCount(0);
  await viewer.locator('#phases [data-phase="alice"]').click();
  await expect(viewer.locator("#f-yesterday")).toHaveValue("");
  await viewer.getByRole("button", { name: "進行に合わせる" }).click();

  // 進行役の画面が切れたら、見ている画面が代われる。
  await page.close();
  live.drop("member:alice");
  await expect(viewer.locator("#toast")).toContainText(
    "進行役の画面がいなくなりました",
  );
  await expect(viewer.locator("#f-yesterday")).toHaveCount(0);
  await viewer.locator('#phases [data-phase="alice"]').click();
  await expect(viewer.locator("#f-yesterday")).toHaveJSProperty(
    "readOnly",
    false,
  );
  // 見ている画面は前に「始める」を押して断られた（時間だけ始まっている）ので、音声入力の小さい切り替えで代わる。
  await viewer.getByRole("button", { name: "音声入力", exact: true }).click();
  await expect(viewer.locator("#live-state")).toContainText("この画面が進行役");
  await other.close();
});

test("教室のマイク: 進行役の画面で選んで始めると、教室のマイクで聞こえた言葉がその番に入り、切れたら分かる", async ({
  page,
  browser,
}) => {
  const live = liveHub();
  const shared = {
    day: {
      date: "2026-12-03",
      entries: {},
      memos: { general: [], teacher: [] },
    },
  };
  const options = {
    features: { ai: true, voice: true, github: false },
    shared,
    onWrite: live.onWrite,
    ai: (body: Record<string, unknown>) =>
      body.mode === "tidy"
        ? {
            json: {
              ok: true,
              mode: "tidy",
              result: { yesterday: "企画書の修正", today: "", blockers: "" },
            },
          }
        : undefined,
  };
  await fakeVoice(page);
  server(page, options);
  await live.connect(page, "member:alice");
  const other = await browser.newContext({
    baseURL: test.info().project.use.baseURL,
  });
  const viewer = await other.newPage();
  server(viewer, options);
  await live.connect(viewer, "member:bob");
  await page.goto("/daily");
  await viewer.goto("/daily");
  const mic = page.locator("#mic-source");
  await expect(mic.locator('option[value="classroom"]')).toHaveText(
    "教室のマイク（つながっていません）",
  );
  await expect(mic).toHaveValue("local");

  // 教室のマイクがつながると、何も選んでいない画面は教室のマイクを使う。
  const room = live.device();
  await expect(mic.locator('option[value="classroom"]')).toHaveText(
    "教室のマイク（待機中）",
  );
  await expect(mic).toHaveValue("classroom");
  // 押す前から、教室のマイクがつながっているかを選択の色で分ける。
  await expect(mic).toHaveAttribute("data-mic", "on");
  await page.locator('#phases [data-phase="alice"]').click();
  await page.getByRole("button", { name: "始める" }).click();
  await expect(page.locator("#live-state")).toContainText("この画面が進行役");
  await expect
    .poll(() => (room.last("listen")?.session as string) ?? "")
    .toMatch(/^[0-9a-f]{16}$/);
  const session = room.last("listen")!.session as string;
  expect(room.last("listen")!.terms).toContain("Alice");
  await expect(mic).toBeHidden();
  // 返事が来るまでは「準備中」の形（聞き取り中と見分ける。言葉はまだ届かない）。
  await expect(page.locator("#voice-state")).toHaveAttribute(
    "data-tone",
    "prep",
  );
  room.say({ t: "mic-state", state: "listening", session });
  await expect(page.locator("#voice-state")).toHaveText(
    "● 教室のマイクで聞き取り中",
  );
  await expect(page.locator("#voice-state")).toHaveAttribute("data-tone", "on");

  // 教室のマイクで聞こえた言葉は、進行役の画面の今の番に入り、見ている画面にも字幕で流れる。
  room.say({ t: "heard", kind: "partial", text: "昨日は企画書", session });
  await expect(viewer.locator(".caption-text .partial")).toHaveText(
    "昨日は企画書",
  );
  room.say({
    t: "heard",
    kind: "commit",
    text: "昨日は企画書の修正をしました。",
    session,
  });
  await expect(page.locator("#f-yesterday")).toHaveValue("企画書の修正");
  await expect(viewer.locator("#f-yesterday")).toHaveValue("企画書の修正");
  // 教室の PC が音声認識をつなぎ直している間は、そう出す（音声入力は止めない）。戻れば聞き取り中に戻る。
  room.say({
    t: "mic-state",
    state: "reconnecting",
    session,
    error: "recognizer_closed",
  });
  await expect(page.locator("#voice-state")).toHaveText(
    "● 教室のマイクをつなぎ直しています…",
  );
  await expect(page.locator("#voice-state")).toHaveAttribute(
    "data-tone",
    "retry",
  );
  // 止める操作は左の「止める」1 つ（時間と音声入力をまとめて止める。2026-12-11 オーナー）。
  await expect(
    page.getByRole("button", { name: "止める", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "音声入力を止める" }),
  ).toBeHidden();
  room.say({ t: "mic-state", state: "listening", session });
  await expect(page.locator("#voice-state")).toHaveText(
    "● 教室のマイクで聞き取り中",
  );
  // この PC のマイクは開かない。
  expect(
    await page.evaluate(
      () => (window as unknown as { __mics?: number }).__mics,
    ),
  ).toBeUndefined();

  // 教室のマイクが切れたら、進行役の画面に出る。戻れば同じ回を続けられる。
  room.drop();
  await expect(page.locator("#voice-state")).toHaveText(
    "● 教室のマイクが切れています",
  );
  await expect(page.locator("#voice-state")).toHaveAttribute(
    "data-tone",
    "lost",
  );
  await expect(page.locator("#toast")).toContainText(
    "教室のマイクとの接続が切れました。戻れば続きから聞き取ります。",
  );
  const back = live.device();
  expect(back.last("hello")).toMatchObject({ session });

  // 「止める」で時間と一緒に音声入力も止まり、教室のマイクにすぐ止めるよう伝える。
  await page.getByRole("button", { name: "止める", exact: true }).click();
  expect(back.last("listen")).toEqual({
    t: "listen",
    session: null,
    ended: true,
  });
  await expect(mic).toBeVisible();
  await expect(page.locator("#clock-display")).toBeHidden();
  await expect(page.locator("#voice-toggle")).toBeHidden();

  // 「この PC」を選べば、教室のマイクがあってもこの PC のマイクで聞き取る（選択は覚える）。
  await mic.selectOption("local");
  // 止めた後も「始める」で時間と音声入力をまた始められる。
  await page.getByRole("button", { name: "始める" }).click();
  await expect(page.locator("#clock-display")).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { __mics?: number }).__mics),
    )
    .toBe(1);
  await page.reload();
  await expect(page.locator("#mic-source")).toHaveValue("local");
  await other.close();
});

test("教室のマイク: 教室の PC に会議用マイクが外れていたら、押す前に分かり、押しても始めない", async ({
  page,
}) => {
  // 2026-12-09 に実機で、会議用マイクの USB が抜けたまま常駐だけが「待機中」に見えていた。
  const live = liveHub();
  await fakeVoice(page);
  server(page, { features: { ai: false, voice: true, github: false } });
  await live.connect(page, "member:alice");
  await page.goto("/daily");
  const room = live.device();
  room.say({ t: "mic-state", state: "idle", error: "mic_missing" });
  const mic = page.locator("#mic-source");
  await expect(mic.locator('option[value="classroom"]')).toHaveText(
    "教室のマイク（マイクが外れています）",
  );
  // 選んだことの無い画面は、外れている間は教室のマイクを使わない。
  await expect(mic).toHaveValue("local");
  await mic.selectOption("classroom");
  await expect(mic).toHaveAttribute("data-mic", "missing");
  await page.getByRole("button", { name: "始める" }).click();
  await expect(page.locator("#toast")).toContainText(
    "会議用マイクがつながっていません",
  );
  expect(room.last("listen")).toBeUndefined();
  await expect(page.getByRole("button", { name: "音声入力" })).toBeVisible();
});

test("今日の分をクリア: 確かめてから今日の全員の記入・欠席・メモを消し、すぐ元に戻せる。名前は既定の別名の 1 つ目", async ({
  page,
}) => {
  const entry = (today: string, absent = false) => ({
    yesterday: "",
    today,
    blockers: "",
    absent,
    rev: 1,
    by: "member:alice",
    at: 0,
  });
  const { posts, day } = server(page, {
    entries: { alice: entry("資料を作る"), bob: entry("", true) },
    // 既定の別名の 1 つ目を表示名にする（呼び名を保存していない人）。
    defaultAliases: { bob: "ぼぶ、ボブ" },
  });
  day.memos.general.push({
    id: "m_test00000001",
    text: "金曜は発表会",
    rev: 1,
    by: "member:alice",
    at: 0,
  });
  await page.goto("/daily");
  await expect(page.locator('#phases [data-phase="bob"] .name')).toHaveText(
    "ぼぶ",
  );
  await expect(page.locator('#phases [data-phase="bob"] .login')).toHaveText(
    "bob",
  );
  // 名前と login が同じ文字なら 2 行並べない。
  await expect(page.locator('#phases [data-phase="carol"] .login')).toHaveCount(
    0,
  );

  await page.locator('#phases [data-phase="alice"]').click();
  await expect(page.locator("#f-today")).toHaveValue("資料を作る");
  // 確認で「キャンセル」なら何も送らない。
  page.once("dialog", (d) => d.dismiss());
  await page.getByRole("button", { name: "今日の分をクリア" }).click();
  expect(posts.filter((p) => p.op === "clear")).toHaveLength(0);
  page.once("dialog", (d) => {
    expect(d.message()).toContain("本当に削除しますか");
    d.accept();
  });
  await page.getByRole("button", { name: "今日の分をクリア" }).click();
  await expect(page.locator("#f-today")).toHaveValue("");
  await expect(page.locator('#phases [data-phase="bob"]')).not.toContainText(
    "欠席",
  );
  await expect(
    page.locator('#phases [data-phase="general"]'),
  ).not.toContainText("メモ");
  expect(posts.at(-1)).toMatchObject({ op: "clear", date: "2026-12-03" });
  await page
    .locator("#toast")
    .getByRole("button", { name: "元に戻す" })
    .click();
  await expect(page.locator("#f-today")).toHaveValue("資料を作る");
  await expect(page.locator('#phases [data-phase="bob"]')).toContainText(
    "欠席",
  );
  expect(posts.at(-1)).toMatchObject({ op: "clear-undo", date: "2026-12-03" });
});

test("講評の番の「Discord 用にコピー」で、その日のまとめを Discord に貼れる形でコピーする（#338）", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  server(page, {
    entries: {
      alice: {
        yesterday: "PR #12 を出した",
        today: "発表資料\nあとで bob と相談したい",
        blockers: "",
        absent: false,
        rev: 2,
        by: "",
        at: 0,
      },
      bob: {
        yesterday: "",
        today: "",
        blockers: "",
        absent: true,
        rev: 1,
        by: "",
        at: 0,
      },
    },
  });
  await page.goto("/daily");
  await page.locator("#memo-input").fill("発表は金曜");
  await page.getByRole("button", { name: "追加" }).click();
  await page.locator('#phases [data-phase="teacher"]').click();
  // 全体の連絡の番には出さない（終わりの講評の番だけ）。
  await page.locator("#memo-input").fill("結論から話す");
  await page.getByRole("button", { name: "追加" }).click();
  const copy = page.getByRole("button", { name: "Discord 用にコピー" });
  await copy.click();
  await expect(page.locator(".discord-status")).toHaveText(
    "コピーしました。Discord に貼ってください。",
  );
  await expect(
    page.getByRole("button", { name: "✓ コピー済み · もう一度" }),
  ).toBeVisible();
  const text = await page.evaluate(() => navigator.clipboard.readText());
  expect(text).toBe(
    [
      "## 12/3（木） デイリー",
      "**全体の連絡・共有事項**\n- 発表は金曜",
      "**Alice Example**\n- 昨日\n  - PR #12 を出した\n- 今日\n  - 発表資料\n  - あとで bob と相談したい",
      "**carol**\n- （記入なし）",
      "**欠席**: bob",
      "**あとで話す**\n- Alice Example: あとで bob と相談したい",
      "**先生からの講評**\n- 結論から話す",
      "-# AI が整えた内容です。名前や言葉の聞き違いがあるかもしれません。",
    ].join("\n\n"),
  );
  // 中身が変わったら「コピー済み」を外す。
  await page.locator("#memo-input").fill("資料は共有フォルダへ");
  await page.getByRole("button", { name: "追加" }).click();
  await expect(copy).toBeVisible();
  await page.locator('#phases [data-phase="general"]').click();
  await expect(page.locator(".discord-copy")).toHaveCount(0);
});

test("聞き取りの用語（#341）: 並び・呼び名の欄で足すと保存され、音声認識の語彙と AI の整えに渡り、上限を超えると保存しない", async ({
  page,
}) => {
  await fakeVoice(page);
  const { posts, aiCalls } = server(page, {
    features: { ai: true, voice: true, github: false },
    ai: (body) =>
      body.mode === "tidy"
        ? {
            json: {
              ok: true,
              mode: "tidy",
              result: {
                yesterday: "テックユニットの打ち合わせ",
                today: "",
                blockers: "",
              },
            },
          }
        : undefined,
  });
  await page.goto("/daily");
  await page.getByRole("button", { name: "並び・呼び名" }).click();
  const terms = page.getByLabel("聞き取りの用語");
  // 21 字の語は保存せず、理由を出して欄へ戻す。
  await terms.fill("あ".repeat(21));
  await page
    .locator("#order-form")
    .getByRole("button", { name: "保存" })
    .click();
  await expect(page.locator("#order-terms-error")).toContainText(
    "20 字を超えています",
  );
  await expect(terms).toBeFocused();
  expect(posts.filter((p) => p.op === "settings")).toHaveLength(0);

  // 25 語は保存しない（教室のマイクの中継の 30 語に、6 人の呼び名と合わせて収まる 24 語まで）。
  const words = [
    "テックユニット",
    "LP",
    ...Array.from({ length: 22 }, (_, i) => `用語${i + 1}`),
  ];
  await terms.fill([...words, "多すぎる語"].join("\n"));
  await page
    .locator("#order-form")
    .getByRole("button", { name: "保存" })
    .click();
  await expect(page.locator("#order-terms-error")).toHaveText(
    "用語は 24 語までです（今 25 語）。",
  );
  expect(posts.filter((p) => p.op === "settings")).toHaveLength(0);

  // 読点区切り・同じ語は 1 つにまとめる。
  await terms.fill(words.join("\n") + "、テックユニット");
  await page
    .locator("#order-form")
    .getByRole("button", { name: "保存" })
    .click();
  await expect(page.locator("#toast")).toHaveText(
    "並び・呼び名・用語を保存しました。",
  );
  expect(posts.at(-1)).toMatchObject({ op: "settings", terms: words });
  // 開き直すと保存した用語が入っている。
  await page.getByRole("button", { name: "並び・呼び名" }).click();
  await expect(terms).toHaveValue(words.join("\n"));
  await page.getByRole("button", { name: "やめる" }).click();

  await page.locator('#phases [data-phase="alice"]').click();
  await page.getByRole("button", { name: "始める" }).click();
  await expect(page.locator("#voice-state")).toContainText("聞き取り中");
  const url = await page.evaluate(
    () => (window as unknown as Record<string, { url: string }>).__socket.url,
  );
  const keyterms = new URL(url).searchParams.getAll("keyterms");
  // 24 語は呼び名と一緒に全部渡り、語彙は 50 語を超えない。
  expect(keyterms).toEqual(expect.arrayContaining(words));
  expect(keyterms.length).toBeLessThanOrEqual(50);
  await sayer(page)(
    "committed_transcript",
    "昨日はテクニットの打ち合わせでした。",
  );
  await expect(page.locator("#f-yesterday")).toHaveValue(
    "テックユニットの打ち合わせ",
  );
  expect(aiCalls.find((c) => c.mode === "tidy")).toMatchObject({
    terms: words.join("\n"),
  });
});

test("MacBook の 100%（幅 1470px）でも、ヘッダーと 3 つの欄が横にはみ出さずに全部見える", async ({
  page,
}) => {
  // 12/7 のデイリーで、ヘッダーの幅で本体ごと広がり「困っていること」が切れた（オーナー）。進行役・教室のマイク・
  // Sprint の状況が並ぶ、いちばん混んだヘッダーで確かめる。
  const live = liveHub();
  await fakeVoice(page);
  server(page, { features: { ai: true, voice: true, github: true } });
  await page.route("**/api/current-sprint", (route) =>
    route.fulfill({
      json: {
        ok: true,
        status: "current",
        currentSprint: {
          number: 7,
          title: "Sprint 7",
          startAt: "2026-11-30T15:00:00.000Z",
          endAt: "2026-12-08T15:00:00.000Z",
          goal: "通しでデモする",
        },
      },
    }),
  );
  await live.connect(page, "member:alice");
  await page.setViewportSize({ width: 1470, height: 830 });
  await page.goto("/daily");
  live.device();
  await page.locator('#phases [data-phase="alice"]').click();
  await page.getByRole("button", { name: "始める" }).click();
  await expect(page.locator("#live-state")).toContainText("この画面が進行役");
  await expect(page.locator("#voice-state")).toBeVisible();
  const right = async (selector: string) => {
    const box = await page.locator(selector).boundingBox();
    return box!.x + box!.width;
  };
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(1470);
  for (const selector of [
    ".field-blockers",
    "#to-board",
    "#clear-today",
    "#voice-state",
  ])
    expect(await right(selector), selector).toBeLessThanOrEqual(1470);
  // ヘッダーの部品は重ならない（状態の文字は … で切り、全文は title）。
  expect(await right("#plans")).toBeLessThanOrEqual(
    (await page.locator(".head-actions").boundingBox())!.x,
  );
  await expect(page.locator("#live-state")).toHaveAttribute(
    "title",
    /番と字幕を全員の画面へ流しています/,
  );
});
