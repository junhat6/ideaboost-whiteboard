import test from "node:test";
import assert from "node:assert/strict";
import {
  parseMembers,
  personOps,
  formatPeople,
} from "../scripts/scrum-people-laminar.mjs";

// 担当の結び付けの契約: Laminar の利用者に当たる人は userId、居ない人は最初のメールで送り、表にはメールを出さない。
// データは作り物。
const text = [
  "# login メール…",
  "alice-dev alice@example.com alice@school.example",
  "bob-dev bob@example.com bob@school.example",
  "",
  "not/a-login carol@example.com",
  "dave-dev",
].join("\n");

test("members.txt を読み、利用者に当たる人は userId、居ない人は最初のメールで person を作る", () => {
  const { people, skipped } = parseMembers(text);
  assert.equal(people.length, 2);
  assert.equal(skipped, 2);
  const r = personOps(people, [
    { id: "u-1", email: "ALICE@school.example" },
    { id: "u-9", email: "someone@example.com" },
  ]);
  assert.deepEqual(r.ops, [
    { op: "person", login: "alice-dev", userId: "u-1" },
    { op: "person", login: "bob-dev", email: "bob@example.com" },
  ]);
  assert.equal(r.byUser, 1);
  assert.equal(r.byEmail, 1);
  assert.throws(
    () => parseMembers(`${text}\nAlice-dev x@example.com`),
    /同じ login/,
  );
  const table = formatPeople({
    people: 2,
    skipped: 2,
    sent: 2,
    byUser: 1,
    byEmail: 1,
    linked: 1,
    waiting: 1,
    assigned: 3,
    issues: 10,
  });
  assert.doesNotMatch(table, /@|alice|bob/);
});
