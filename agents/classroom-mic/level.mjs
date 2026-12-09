#!/usr/bin/env node
// 教室のマイクの音の大きさだけを 1 秒ごとに出す確かめ（2026-12-09）。音は保存せず、言葉も扱わない。
// 静かなとき（雑音の床）と、離れた席で試験用の音声を鳴らしたときの差を見るために使う。
// 使い方（教室の PC で）:
//   parec --raw --format=s16le --rate=16000 --channels=1 --device="$MIC_SOURCE" | node level.mjs 30
// 出力: 秒・平均の大きさ（dBFS）・最大（dBFS）。-60 より小さければほぼ無音、話し声は -35〜-15 ほど。
const seconds = Math.max(1, Math.min(600, Number(process.argv[2]) || 20));
const PER_SEC = 16000;
let sum = 0,
  peak = 0,
  n = 0,
  t = 0,
  carry = null;
const db = (v) => (v > 0 ? (20 * Math.log10(v)).toFixed(1) : "-inf");
process.stdin.on("data", (chunk) => {
  let buf = carry ? Buffer.concat([carry, chunk]) : chunk;
  const even = buf.length - (buf.length % 2);
  carry = even < buf.length ? buf.subarray(even) : null;
  for (let i = 0; i < even; i += 2) {
    const v = buf.readInt16LE(i) / 32768;
    sum += v * v;
    peak = Math.max(peak, Math.abs(v));
    if (++n === PER_SEC) {
      t++;
      console.log(`${t}s\trms ${db(Math.sqrt(sum / n))}\tpeak ${db(peak)}`);
      sum = peak = n = 0;
      if (t >= seconds) process.exit(0);
    }
  }
});
process.stdin.on("end", () => process.exit(0));
