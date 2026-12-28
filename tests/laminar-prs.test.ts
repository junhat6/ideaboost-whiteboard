import test from "node:test";
import assert from "node:assert/strict";
import { slim } from "../scripts/laminar-prs.mjs";

// Laminar の POST /bot/scrum/prs は本文が UTF-16 で 65,536 を超えると、全リポジトリ分をまとめて断る。
// GitHub は文字（コードポイント）で数えるので、絵文字入りの本文は GitHub の上限内でも超える。データは作り物。
const pr = (body: string | null) => ({
  number: 1,
  state: "open",
  title: "見本",
  body,
  created_at: "2026-01-01T00:00:00Z",
});

test("PR の本文は Laminar が読む先頭 20,000 字だけを送る", () => {
  const head = "Closes #12\n";
  const body = head + "😀".repeat(20) + "あ".repeat(65_500);
  assert.ok([...body].length <= 65_536 && body.length > 65_536);

  const sent = slim(pr(body)).body;
  assert.equal(sent, body.slice(0, 20_000));
  assert.ok(sent?.startsWith(head));
});

test("短い本文と空の本文はそのまま送る", () => {
  assert.equal(slim(pr("Closes #12 😀")).body, "Closes #12 😀");
  assert.equal(slim(pr("")).body, "");
  assert.equal(slim(pr(null)).body, null);
});
