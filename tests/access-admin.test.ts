import test from "node:test";
import assert from "node:assert/strict";
import { directoryFromGroups } from "../scripts/access-admin.mjs";
import { parseMemberDirectory } from "../worker/auth.ts";

// Access のグループ（人が Zero Trust の画面で作る）から Worker の対応表を作る契約。
// 名前の形が違うグループ・email 以外の規則は数えない。作った表は Worker がそのまま受け入れる。
test("ideaboost:<キー> のグループだけを対応表にし、Worker の検査を通る形にする", () => {
  const directory = directoryFromGroups([
    { name: "ideaboost:member-a", include: [{ email: { email: "A@example.com" } }, { email: { email: "a@school.example.edu" } }] },
    { name: "ideaboost:member-b", include: [{ email: { email: "b@example.com" } }, { email_domain: { domain: "example.com" } }] },
    { name: "ideaboost:Bad Key", include: [{ email: { email: "x@example.com" } }] },
    { name: "other-team", include: [{ email: { email: "y@example.com" } }] },
    { name: "ideaboost:empty", include: [{ everyone: {} }] },
  ]);
  assert.deepEqual(directory, {
    "member-a": ["a@example.com", "a@school.example.edu"],
    "member-b": ["b@example.com"],
  });
  assert.equal(parseMemberDirectory(JSON.stringify(directory))?.get("a@school.example.edu"), "member-a");
});

test("メンバー一覧のファイル: login ごとにメールをまとめ、重複や形の誤りは行番号だけ出して止める", async () => {
  const { parseMembersFile } = await import("../scripts/access-admin.mjs");
  assert.deepEqual(parseMembersFile("Member-A a@example.com A2@school.example.edu\n\n# comment\nmember-b b@example.com\n"), {
    "member-a": ["a@example.com", "a2@school.example.edu"],
    "member-b": ["b@example.com"],
  });
  for (const bad of ["member-a", "member-a not-an-email", "member-a a@example.com\nmember-a b@example.com", "member-a a@example.com\nmember-b A@example.com", "Bad_Key a@example.com"])
    assert.throws(() => parseMembersFile(bad), (e: Error) => !e.message.includes("@"));
});
