// release.mjs が tag 名を決めて作る部分。複数のリリースが同時に走っても同じ tag を奪い合わないようにする（#112）。
// git / gh の呼び出しは ops で受け取り、判断だけをここに置いて単体試験する。

const SEMVER = /^v(\d+)\.(\d+)\.(\d+)$/;
const MAX_ATTEMPTS = 5;

export class TagConflict extends Error {}

// origin の tag と GitHub Release の tag 名を合わせ、最大の版の patch +1 を返す。
export function nextPatch(names) {
  let best = null;
  for (const name of names) {
    const m = SEMVER.exec(name);
    if (!m) continue;
    const v = m.slice(1).map(Number);
    if (!best || compare(v, best) > 0) best = v;
  }
  return best ? `v${best[0]}.${best[1]}.${best[2] + 1}` : "v1.0.0";
}

function compare(a, b) {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

// version の tag を mainSha に作り、GitHub Release を付ける。作った（または既にあった）tag 名を返す。
// - 同じ名前の tag が既に mainSha を指している: 別のリリースが先に作ったものとして成功扱い（Release が無ければ付ける）
// - 違う sha を指している: --version 指定なら止める。自動採番なら最新の一覧から次の番号で作り直す
// - tag の push が「既にある」で弾かれた（同時に作られた）: 読み直して上の判断をやり直す
// 上書き・force push はしない。
//
// ops:
//   tagSha(name)          origin を読み直した上での tag の commit sha（無ければ null）
//   knownVersions()       origin の tag と GitHub Release の tag 名（読み直した上で）
//   pushTag(name, sha)    "created" | "exists"（force しない）
//   createRelease(name)   "created" | "exists"（tag は既に origin にある前提）
export function publishTag({ version, mainSha, explicit = false, ops, log = () => {} }) {
  let candidate = version;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const current = ops.tagSha(candidate);
    if (current === mainSha) {
      if (ops.createRelease(candidate) === "exists") log(`${candidate} は別のリリースが同じ ${short(mainSha)} に作っていました`);
      return candidate;
    }
    if (current) {
      if (explicit) throw new TagConflict(`tag ${candidate} は既に別の commit ${short(current)} を指しています（${short(mainSha)} ではない）。--version を変えて npm run release -- --continue をやり直してください`);
      const next = nextPatch([...ops.knownVersions(), candidate]);
      log(`tag ${candidate} は別のリリースが ${short(current)} に使ったため ${next} にします`);
      candidate = next;
      continue;
    }
    if (ops.pushTag(candidate, mainSha) === "exists") {
      log(`tag ${candidate} の push が同時に作られた tag とぶつかりました。読み直します`);
      continue;
    }
    ops.createRelease(candidate);
    return candidate;
  }
  throw new TagConflict(`tag を ${MAX_ATTEMPTS} 回作り直しても他のリリースとぶつかりました（最後の候補 ${candidate}）。並行リリースが終わってから npm run release -- --continue をやり直してください`);
}

const short = (sha) => String(sha).slice(0, 7);
