import test from "node:test";
import assert from "node:assert/strict";
import { nextPatch, publishTag, TagConflict } from "../scripts/release-tag.mjs";

// 並行リリースで tag 名がぶつかっても、黙って別の commit に付けたり上書きしたりしない契約（#112）。
// origin は tag 名 → sha の Map と Release の集合で表し、push と Release 作成は「既にある」を返すだけ（force しない）。
function fakeOrigin(tags: Record<string, string>, releases: string[] = [], { racer }: { racer?: (name: string) => void } = {}) {
  const origin = new Map(Object.entries(tags));
  const published = new Set(releases);
  const pushed: string[] = [];
  const ops = {
    tagSha: (name: string) => origin.get(name) ?? null,
    knownVersions: () => [...origin.keys(), ...published],
    pushTag: (name: string, sha: string) => {
      racer?.(name);
      if (origin.has(name)) return "exists";
      origin.set(name, sha);
      pushed.push(name);
      return "created";
    },
    createRelease: (name: string) => {
      assert.ok(origin.has(name), "Release は origin にある tag にだけ付ける");
      if (published.has(name)) return "exists";
      published.add(name);
      return "created";
    },
  };
  return { ops, origin, published, pushed };
}

test("次の版は tag と Release の両方を見た最大の版の patch +1（無ければ v1.0.0）", () => {
  assert.equal(nextPatch([]), "v1.0.0");
  assert.equal(nextPatch(["v1.0.9", "v1.0.35", "latest", "v1.0.35-rc"]), "v1.0.36");
  assert.equal(nextPatch(["v1.0.35", "v1.0.36"]), "v1.0.37"); // Release だけが先に v1.0.36 を持っている
  assert.equal(nextPatch(["v1.9.0", "v1.10.1", "v2.0.0"]), "v2.0.1");
});

test("tag が無ければ main の sha に作って Release を付ける", () => {
  const o = fakeOrigin({ "v1.0.35": "old" }, ["v1.0.35"]);
  assert.equal(publishTag({ version: "v1.0.36", mainSha: "main", ops: o.ops }), "v1.0.36");
  assert.equal(o.origin.get("v1.0.36"), "main");
  assert.ok(o.published.has("v1.0.36"));
});

test("既にある tag が同じ main を指していれば、別のリリースが先に作ったものとして成功で終える", () => {
  const o = fakeOrigin({ "v1.0.36": "main" }, ["v1.0.36"]);
  assert.equal(publishTag({ version: "v1.0.36", mainSha: "main", ops: o.ops }), "v1.0.36");
  assert.deepEqual(o.pushed, []);
  const noRelease = fakeOrigin({ "v1.0.36": "main" });
  assert.equal(publishTag({ version: "v1.0.36", mainSha: "main", ops: noRelease.ops }), "v1.0.36");
  assert.ok(noRelease.published.has("v1.0.36"), "tag だけ先にあれば Release を付ける");
});

test("既にある tag が別の sha なら上書きせず、自動採番は次の番号で作り直す", () => {
  const o = fakeOrigin({ "v1.0.36": "other" }, ["v1.0.36", "v1.0.37"]);
  assert.equal(publishTag({ version: "v1.0.36", mainSha: "main", ops: o.ops }), "v1.0.38");
  assert.equal(o.origin.get("v1.0.36"), "other");
  assert.equal(o.origin.get("v1.0.38"), "main");
});

test("--version 指定の tag が別の sha を指していれば止めて理由を出す", () => {
  const o = fakeOrigin({ "v2.0.0": "other" });
  assert.throws(() => publishTag({ version: "v2.0.0", mainSha: "main", explicit: true, ops: o.ops }), TagConflict);
  assert.equal(o.origin.get("v2.0.0"), "other");
  assert.deepEqual(o.pushed, []);
});

test("同時に作られた tag で push が弾かれたら読み直し、同じ sha なら成功・違えば次の番号", () => {
  const same = fakeOrigin({}, [], { racer: (name) => name === "v1.0.36" && same.origin.set(name, "main") });
  assert.equal(publishTag({ version: "v1.0.36", mainSha: "main", ops: same.ops }), "v1.0.36");
  assert.ok(same.published.has("v1.0.36"));

  let raced = false;
  const other = fakeOrigin({ "v1.0.35": "old" }, [], {
    racer: (name) => {
      if (raced) return;
      raced = true;
      other.origin.set(name, "other");
    },
  });
  assert.equal(publishTag({ version: "v1.0.36", mainSha: "main", ops: other.ops }), "v1.0.37");
  assert.equal(other.origin.get("v1.0.36"), "other");
});

test("ぶつかり続けたら上限で止める（無限に番号を進めない）", () => {
  const o = fakeOrigin({}, [], { racer: (name) => o.origin.set(name, `other-${name}`) });
  assert.throws(() => publishTag({ version: "v1.0.36", mainSha: "main", ops: o.ops }), TagConflict);
  assert.deepEqual(o.pushed, []);
});
