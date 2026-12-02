import { test, expect, type Page } from "@playwright/test";
import { setup } from "./fixtures";

async function openPicker(page: Page) {
  if (
    (await page.locator("#operations").getAttribute("aria-expanded")) !== "true"
  )
    await page.locator("#operations").click();
  await page.locator("#choose-pbis").click();
  await expect(page.locator("#pbi-picker")).toBeVisible();
}

// プランニング（#109）: 「管理するPBI」で選びながら、選んだ PBI の SP 合計と前回のベロシティを並べる。
// 確かめられない SP を 0 と断定せず、GitHub へは何も書かない。
test("PBI picker shows each SP, the selected total and the previous velocity without writing", async ({
  page,
}) => {
  const f = await setup(page);
  (f.board as any).storyPoints = {
    values: { 1: 3, 2: 5, 3: 2, 4: 1, 5: 8, 6: null },
  };
  f.velocity.json = {
    ok: true,
    sprints: [
      {
        number: 9,
        title: "Sprint 9",
        startAt: "2026-10-13T15:00:00.000Z",
        endAt: "2026-10-20T15:00:00.000Z",
        velocity: 12,
        pbis: 3,
        unpointed: 0,
      },
    ],
    checkedAt: "2026-10-26T00:00:00Z",
  };
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  const before = f.posts();
  await openPicker(page);
  const picker = page.locator("#pbi-picker");
  await expect(picker).toBeVisible();
  await expect(picker.locator('[data-picker-points="p0"]')).toHaveText("3 SP");
  await expect(picker.locator('[data-picker-points="p5"]')).toHaveText(
    "SP 未設定",
  );
  // 7 件目は同梱の値に無い（確かめられない）ので、何も出さない。
  await expect(picker.locator('[data-picker-points="p6"]')).toHaveCount(0);
  const total = picker.locator("[data-plan-total]"),
    velocity = picker.locator("[data-plan-velocity]");
  await expect(total).toHaveText("選択中 計 19 SP（SP 未設定 1件）");
  // 未設定がある間は部分和との差を出さない。
  await expect(velocity).toHaveText("前回のベロシティ 12 SP（Sprint 9）");

  // 選択を変えるとすぐ合計と差が変わる。
  await picker.locator('[data-select-pbi="p5"]').uncheck();
  await expect(total).toHaveText("選択中 計 19 SP");
  await expect(velocity).toHaveText("前回のベロシティ 12 SP（Sprint 9）（+7）");
  await picker.locator('[data-select-pbi="p4"]').uncheck();
  await expect(total).toHaveText("選択中 計 11 SP");
  await expect(velocity).toHaveText("前回のベロシティ 12 SP（Sprint 9）（−1）");
  // 確かめられない PBI を選ぶと合計を出さない（0 や部分和を断定しない）。
  await picker.locator('[data-select-pbi="p6"]').check();
  await expect(total).toHaveText(
    "選択中の SP: 確認できない PBI 1件（合計は出しません）",
  );
  await expect(velocity).toHaveText("前回のベロシティ 12 SP（Sprint 9）");
  await picker.locator("#pbi-cancel").click();
  await expect(picker).toBeHidden();
  expect(f.posts()).toBe(before);
});

// SP 未設定の完了 PBI がある前回・読めない前回は、値を断定しない。SP が無い間は何も出さない。
test("PBI picker never asserts an unreadable previous velocity and hides the plan without points", async ({
  page,
}) => {
  const f = await setup(page);
  (f.board as any).storyPoints = {
    values: { 1: 3, 2: 5, 3: 2, 4: 1, 5: 8, 6: 2 },
  };
  f.velocity.json = {
    ok: true,
    sprints: [
      {
        number: 9,
        title: "Sprint 9",
        startAt: "2026-10-13T15:00:00.000Z",
        endAt: "2026-10-20T15:00:00.000Z",
        velocity: 12,
        pbis: 3,
        unpointed: 1,
      },
    ],
    checkedAt: "2026-10-26T00:00:00Z",
  };
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  const picker = page.locator("#pbi-picker");
  await openPicker(page);
  await expect(picker.locator("[data-plan-total]")).toHaveText(
    "選択中 計 21 SP",
  );
  await expect(picker.locator("[data-plan-velocity]")).toHaveText(
    "前回のベロシティ（Sprint 9）: 12 SP・SP 未設定 1件",
  );
  await page.keyboard.press("Escape");
  await expect(picker).toBeHidden();

  // 同梱の SP が無い（公開確認できない）間は、候補の SP も合計も出さない。
  delete (f.board as any).storyPoints;
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await openPicker(page);
  await expect(picker).toBeVisible();
  await expect(picker.locator("#pbi-plan")).toBeHidden();
  await expect(picker.locator("[data-picker-points]")).toHaveCount(0);
});

// 平均ベロシティ（#209）: 前回に加えて直近 3 Sprint の平均と計画との差を並べる。
// 読めない Sprint・SP 未設定の Sprint があれば平均・差を断定せず、終わった Sprint が 1 つなら出さない。
test("PBI picker adds the recent 3-sprint average velocity and never asserts unreadable sprints", async ({
  page,
}) => {
  const f = await setup(page);
  (f.board as any).storyPoints = {
    values: { 1: 3, 2: 5, 3: 2, 4: 1, 5: 8, 6: 2 },
  };
  const sprint = (n: number, velocity: number | null, unpointed = 0) => ({
    number: n,
    title: `Sprint ${n}`,
    startAt: "2026-10-13T15:00:00.000Z",
    endAt: "2026-10-20T15:00:00.000Z",
    velocity,
    pbis: 3,
    unpointed,
  });
  const serve = (sprints: unknown[]) => {
    f.velocity.json = {
      ok: true,
      sprints,
      checkedAt: "2026-10-26T00:00:00Z",
    };
  };
  serve([sprint(9, 12), sprint(8, 13), sprint(7, 15)]);
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  const before = f.posts();
  const picker = page.locator("#pbi-picker");
  await openPicker(page);
  const total = picker.locator("[data-plan-total]"),
    velocity = picker.locator("[data-plan-velocity]"),
    average = picker.locator("[data-plan-average]");
  await expect(total).toHaveText("選択中 計 21 SP");
  await expect(velocity).toHaveText("前回のベロシティ 12 SP（Sprint 9）（+9）");
  await expect(average).toHaveText("直近 3 Sprint の平均 13.3 SP（+7.7）");
  // 合計・前回・平均は、1 行に収まらなくても項目の途中で崩さず、同じ行の高さで並ぶ。
  const boxes = await Promise.all(
    [total, velocity, average].map((l) => l.boundingBox()),
  );
  const line = boxes[0]!.height;
  for (const box of boxes) expect(box!.height).toBeLessThan(line * 1.5);
  // 選択を変えるとすぐ差が変わる。
  await picker.locator('[data-select-pbi="p4"]').uncheck();
  await expect(average).toHaveText("直近 3 Sprint の平均 13.3 SP（−0.3）");
  await page.keyboard.press("Escape");
  await expect(picker).toBeHidden();
  expect(f.posts()).toBe(before);

  // SP 未設定の完了 PBI がある Sprint を含むなら、件数を添えて差は出さない。
  serve([sprint(9, 12), sprint(8, 9, 2), sprint(7, 15)]);
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await openPicker(page);
  await expect(average).toHaveText("直近 3 Sprint の平均 12 SP・SP 未設定 2件");
  await expect(average).toHaveClass(/plan-unset/);
  await page.keyboard.press("Escape");

  // 読めない Sprint があれば平均を出さない（読めた分だけで割らない）。
  serve([sprint(9, 12), sprint(8, null), sprint(7, 15)]);
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await openPicker(page);
  await expect(velocity).toHaveText("前回のベロシティ 12 SP（Sprint 9）（+9）");
  await expect(average).toHaveText(
    "直近 3 Sprint の平均: 取得できない Sprint があります",
  );
  await page.keyboard.press("Escape");

  // 終わった Sprint が 1 つなら前回だけ。
  serve([sprint(9, 12)]);
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await openPicker(page);
  await expect(velocity).toHaveText("前回のベロシティ 12 SP（Sprint 9）（+9）");
  await expect(average).toHaveCount(0);
});

// 平均に収まる線（#216）: 共有手動順の上から SP を足し、平均に収まる最後の PBI の下に線を引き、
// 「上位 N 件にする」で上位から自動で選ぶ下書きをその件数にする（GitHub へは書かない）。
// 未設定の PBI があればそこから先を断定せず、平均が出せなければ前回のベロシティを目安にする。
test("PBI picker draws the average-velocity cut line and selects the top N up to it", async ({
  page,
}) => {
  const f = await setup(page);
  (f.board as any).storyPoints = {
    values: { 1: 3, 2: 5, 3: 2, 4: 1, 5: 8, 6: 2 },
  };
  const sprint = (n: number, velocity: number) => ({
    number: n,
    title: `Sprint ${n}`,
    startAt: "2026-10-13T15:00:00.000Z",
    endAt: "2026-10-20T15:00:00.000Z",
    velocity,
    pbis: 3,
    unpointed: 0,
  });
  const serve = (sprints: unknown[]) => {
    f.velocity.json = { ok: true, sprints, checkedAt: "2026-10-26T00:00:00Z" };
  };
  serve([sprint(9, 12), sprint(8, 13), sprint(7, 15)]);
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  const before = f.posts();
  const picker = page.locator("#pbi-picker");
  await openPicker(page);
  const cut = picker.locator("[data-plan-cut]");
  // 3 + 5 + 2 + 1 = 11 ≤ 13.3、次の 8 で超える。
  await expect(cut).toContainText(
    "上から 4 件（計 11 SP）が直近 3 Sprint の平均 13.3 SP に収まります",
  );
  const line = picker.locator(".pbi-option.velocity-cut");
  await expect(line).toHaveCount(1);
  await expect(line.locator('[data-select-pbi="p3"]')).toHaveCount(1);
  await expect(line).toHaveAttribute("data-cut-label", "ここまで 計 11 SP");
  // 線は色だけでなく文字でも示し、点線は次の候補に重ならない。
  const [lineBox, nextBox] = await Promise.all([
    line.boundingBox(),
    picker
      .locator('[data-select-pbi="p4"]')
      .locator("xpath=ancestor::label")
      .boundingBox(),
  ]);
  expect(lineBox!.y + lineBox!.height).toBeLessThanOrEqual(nextBox!.y + 1);

  const apply = cut.getByRole("button", { name: "上位 4 件にする" });
  await apply.click();
  await expect(picker.locator("#pbi-mode-top")).toBeChecked();
  await expect(picker.locator("#pbi-top-count")).toHaveValue("4");
  await expect(picker.locator("#pbi-top-count")).toBeFocused();
  await expect(picker.locator("#pbi-selection-count")).toHaveText("4 PBI");
  await expect(picker.locator("[data-plan-total]")).toHaveText(
    "選択中 計 11 SP",
  );
  await expect(
    cut.getByRole("button", { name: "上位 4 件にする" }),
  ).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(picker).toBeHidden();
  expect(f.posts()).toBe(before);

  // 途中に SP 未設定の PBI があれば、そこから先に線を引かない。
  (f.board as any).storyPoints = {
    values: { 1: 3, 2: null, 3: 2, 4: 1, 5: 8, 6: 2 },
  };
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await openPicker(page);
  await expect(cut).toHaveText(
    "#2 の SP が未設定のため、直近 3 Sprint の平均 13.3 SP に収まる位置を出せません（上から 1 件で計 3 SP）",
  );
  await expect(cut.getByRole("button")).toHaveCount(0);
  await expect(picker.locator(".velocity-cut")).toHaveCount(0);
  await page.keyboard.press("Escape");

  // 平均が出せない（終わった Sprint が 1 つ）なら前回のベロシティを目安にする。最初の PBI だけで超える場合も文で出す。
  (f.board as any).storyPoints = {
    values: { 1: 13, 2: 5, 3: 2, 4: 1, 5: 8, 6: 2 },
  };
  serve([sprint(9, 12)]);
  await page.reload();
  await expect(page.locator(".pbi-title")).toHaveCount(6);
  await openPicker(page);
  await expect(cut).toHaveText(
    "最初の #1（13 SP）だけで前回のベロシティ 12 SP を超えます",
  );
  await expect(picker.locator(".velocity-cut")).toHaveCount(0);
});
