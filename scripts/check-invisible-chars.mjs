// 目に見えない文字が、git で管理するファイルに入っていないかを調べる（npm run check の中で回る）。
// 背景（2026-12-31、オーナーの依頼）：異体字セレクターなどにコードを隠すマルウェア（GlassWorm）は、GitHub の
// レビュー画面でも見えない。変更の多くを AI が自動で取り込んでいるので、人の目に頼れない。
// https://xtech.nikkei.com/atcl/nxt/column/18/00989/040100204/
// 外してよい条件：GitHub が見えない文字の入った変更を止めるようになったとき。
// 正当に要る文字は、直書きせず \u 表記で書く。
import { spawnSync } from "node:child_process";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

// 異体字補助、タグ文字、異体字セレクターの連続、双方向制御文字。
// 絵文字の直後の U+FE0F のような 1 個だけの異体字セレクターは通す。
const INVISIBLE =
  /[\u{E0100}-\u{E01EF}\u{E0000}-\u{E007F}]+|[\uFE00-\uFE0F]{2,}|\p{Bidi_Control}+/gu;

// 中身がバイナリの拡張子。これ以外は、NUL を混ぜてバイナリに見せたファイルも調べる。
const BINARY_FILE =
  /\.(?:png|jpe?g|gif|webp|avif|ico|mp[34]|m4a|wav|webm|mov|woff2?|ttf|otf|pdf|zip|gz|wasm)$/i;

/** 見えない文字の並びごとに、行・最初の符号位置・文字数を返す。 */
export function findInvisibleChars(text) {
  return [...text.matchAll(INVISIBLE)].map((match) => ({
    line: text.slice(0, match.index).split("\n").length,
    first: `U+${match[0].codePointAt(0).toString(16).toUpperCase().padStart(4, "0")}`,
    count: [...match[0]].length,
  }));
}

/** BOM があれば UTF-16、無ければ UTF-8 として読む。 */
function decode(body) {
  if (body[0] === 0xff && body[1] === 0xfe) return body.toString("utf16le");
  if (body[0] === 0xfe && body[1] === 0xff)
    return new TextDecoder("utf-16be").decode(body);
  return body.toString();
}

function trackedFiles() {
  const result = spawnSync("git", ["ls-files", "-z"], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.status !== 0) {
    console.error(result.stderr || result.error);
    process.exit(2);
  }
  // symlink・submodule・手元で消したファイルは外す
  return result.stdout
    .split("\0")
    .filter(
      (file) => file && lstatSync(file, { throwIfNoEntry: false })?.isFile(),
    );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href
) {
  for (const file of trackedFiles()) {
    const body = readFileSync(file);
    if (BINARY_FILE.test(file) && body.includes(0)) continue;
    for (const { line, first, count } of findInvisibleChars(decode(body))) {
      console.error(
        `${file}:${line}: ${first} から見えない文字が ${count} 個。消すか、要るなら \\u 表記で書く`,
      );
      process.exitCode = 1;
    }
  }
}
