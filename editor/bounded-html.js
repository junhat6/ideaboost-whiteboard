import { html } from "@codemirror/lang-html";
import { Parser, Tree } from "@lezer/common";

// @lezer/common の Tree.build は入れ子の深さ 2500 まで再帰する。Chromium ではその途中で
// スタックが尽きることがあり（JIT の状態で揺らぐ）、深い生 HTML を含む本文を開くと
// "Maximum call stack size exceeded" が出る。深すぎる HTML 片だけは HTML として
// 構文解析せず空の木を返し、Markdown 側の HTMLBlock のまま扱う（色付けが無くなるだけ）。
export const MAX_HTML_DEPTH = 256;

const TAG = /<(\/?)([A-Za-z][\w:-]*)[^<>]*?(\/?)>/g;
const VOID = new Set(
  "area base br col embed hr img input link meta param source track wbr".split(
    " ",
  ),
);

/** 開きタグと閉じタグの差から入れ子の深さを概算する。上限を超えた時点で打ち切る。 */
export function htmlTooDeep(text, limit = MAX_HTML_DEPTH) {
  let depth = 0;
  TAG.lastIndex = 0;
  for (let m; (m = TAG.exec(text));) {
    if (m[1]) depth = Math.max(0, depth - 1);
    else if (!m[3] && !VOID.has(m[2].toLowerCase()) && ++depth > limit)
      return true;
  }
  return false;
}

class BoundedHTMLParser extends Parser {
  constructor(inner) {
    super();
    this.inner = inner;
  }
  createParse(input, fragments, ranges) {
    const text = ranges.map((r) => input.read(r.from, r.to)).join("");
    if (!htmlTooDeep(text))
      return this.inner.createParse(input, fragments, ranges);
    const from = ranges[0].from,
      to = ranges[ranges.length - 1].to,
      type = this.inner.topNode;
    return {
      parsedPos: to,
      stoppedAt: null,
      stopAt() {},
      advance: () => new Tree(type, [], [], to - from),
    };
  }
}

const base = html({ matchClosingTags: false });
/** lang-markdown の htmlTagLanguage に渡す。既定（matchClosingTags: false）と同じ設定。 */
export const boundedHtmlLanguage = {
  support: base.support,
  language: { parser: new BoundedHTMLParser(base.language.parser) },
};
