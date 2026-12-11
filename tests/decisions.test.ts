import assert from "node:assert/strict";
import { test } from "node:test";
import {
  decisionOrder,
  isDecision,
  isUndecided,
  undecidedCount,
} from "../web/decisions.js";

// PBI の画面の「未決 N」と Task の並び（2026-12-11）。bot が記録へ書く Task の題の先頭だけで見分ける。
// 判定を広げる（本文・途中の語・閉じた未決）と、決めたことまで「まだ」と数えて人を急かすため固定する。
const t = (title: string, state = "OPEN") => ({ title, state });

test("未決は題が「未決：」で始まる開いた Task だけ、決定は「決定：」で始まる閉じた Task だけ", () => {
  assert.equal(isUndecided(t("未決：会場の下見｜A｜1/10 まで")), true);
  assert.equal(isUndecided(t("未決：会場の下見", "CLOSED")), false);
  assert.equal(isUndecided(t("会場の下見（未決：あとで）")), false);
  assert.equal(isUndecided(t("未決:半角のコロン")), false);
  assert.equal(isDecision(t("決定：発表は 3 分", "CLOSED")), true);
  assert.equal(isDecision(t("決定：発表は 3 分")), false);
  assert.equal(isDecision(t("資料を作る", "CLOSED")), false);
  assert.equal(
    undecidedCount([
      t("未決：一"),
      t("未決：二"),
      t("未決：済み", "CLOSED"),
      t("ふつう"),
    ]),
    2,
  );
  assert.equal(undecidedCount(undefined), 0);
});

test("並びは未決・ふつう・決定の順にまとめ、それぞれの中は元の順を保つ", () => {
  const list = [
    t("決定：一", "CLOSED"),
    t("ふつう一"),
    t("未決：一"),
    t("ふつう二", "CLOSED"),
    t("未決：二"),
    t("決定：二", "CLOSED"),
  ];
  assert.deepEqual(
    decisionOrder(list).map((x) => x.title),
    ["未決：一", "未決：二", "ふつう一", "ふつう二", "決定：一", "決定：二"],
  );
});
