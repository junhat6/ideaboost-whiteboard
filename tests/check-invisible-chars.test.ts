import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { findInvisibleChars } from "../scripts/check-invisible-chars.mjs";

// 見えない文字をこのファイルに直書きすると検査自身に落とされるので、\u 表記で書く。

test("見えない文字を見つける", () => {
  for (const text of [
    "a\u{E0100}b", // 異体字補助
    "a\u{E01EF}b",
    "a\u{E0041}b", // タグ文字
    "a\uFE00\uFE0Fb", // 異体字セレクターの連続
    "\u2764\uFE0F\uFE01",
    "a\u202Eb", // 双方向制御文字
    "a\u2066b\u2069",
    "a\u200Fb",
  ])
    assert.notDeepEqual(findInvisibleChars(text), [], JSON.stringify(text));
  assert.deepEqual(findInvisibleChars("1\n2\u{E0100}\u{E0101}\n"), [
    { line: 2, first: "U+E0100", count: 2 },
  ]);
});

test("絵文字の直後の U+FE0F 1 個と \\u 表記は通す", () => {
  for (const text of [
    "\u2764\uFE0F 1\uFE0F\u20E3",
    "\u2764\uFE0F\u200D\u{1F525}",
    String.raw`/[\u202a-\u202e]/`,
  ])
    assert.deepEqual(findInvisibleChars(text), []);
});

test("CLI は見えない文字の入ったファイルの場所を出して落ち、バイナリは見ない", () => {
  const dir = mkdtempSync(join(tmpdir(), "invisible-chars-"));
  const run = () => {
    spawnSync("git", ["add", "-A"], { cwd: dir });
    return spawnSync(
      process.execPath,
      [fileURLToPath(new URL("../scripts/check-invisible-chars.mjs", import.meta.url))],
      { cwd: dir, encoding: "utf8" },
    );
  };
  try {
    spawnSync("git", ["init", "-q"], { cwd: dir });
    writeFileSync(join(dir, "ok.ts"), "export {};\n");
    writeFileSync(join(dir, "a.png"), "\0\u202E");
    assert.equal(run().status, 0);
    // NUL を混ぜてバイナリに見せたコードも落とす
    writeFileSync(join(dir, "日本語.js"), "// \0\nlet s = `\u{E0100}`;\n");
    const result = run();
    assert.equal(result.status, 1);
    assert.match(result.stderr, /日本語\.js:2: U\+E0100/);
    rmSync(join(dir, "日本語.js"));
    // 拡張子の無い hook と、UTF-16 で保存したファイル
    const utf16 = Buffer.from("\uFEFF<p>\u{E0100}</p>", "utf16le");
    for (const [name, body] of [
      ["pre-commit", "#!/bin/sh\n# \0\n# \u{E0100}\n"],
      ["le.html", utf16],
      ["be.html", Buffer.from(utf16).swap16()],
    ] as const) {
      writeFileSync(join(dir, name), body);
      assert.equal(run().status, 1, name);
      rmSync(join(dir, name));
    }
  } finally {
    rmSync(dir, { recursive: true });
  }
});
