#!/usr/bin/env node
/**
 * mini に「管理簿へ入れる」の中継（relay.mjs）を launchd の常駐として入れる・外す（ADR 031、docs/OPERATIONS.md）。
 *
 *   node scripts/daily-sheet/install.mjs              ~/ideaboost-daily-sheet へ写して起動する（入れ直しも同じ）
 *   node scripts/daily-sheet/install.mjs --uninstall  止めて plist を外す（写したファイルと設定・合言葉は残す）
 *
 * 設定（~/.config/ideaboost-daily-sheet/config.json）と合言葉（キーチェーン）は先に置いておく。ここでは作らない。
 * ほかの launchd（com.junhat6.discord-cal-bot など）には触らない。
 */
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const LABEL = "com.junhat6.ideaboost-daily-sheet";
const HOME = homedir();
const DEST = join(HOME, "ideaboost-daily-sheet");
const PLIST = join(HOME, "Library/LaunchAgents", `${LABEL}.plist`);
const LOG = join(HOME, "Library/Logs/ideaboost-daily-sheet.log");
const CONFIG = join(HOME, ".config/ideaboost-daily-sheet/config.json");
const here = dirname(fileURLToPath(import.meta.url));
const domain = `gui/${process.getuid()}`;

function bootout() {
  try {
    execFileSync("launchctl", ["bootout", `${domain}/${LABEL}`], {
      stdio: "ignore",
    });
  } catch {
    /* 入っていなければ何もしない */
  }
}

if (process.argv.includes("--uninstall")) {
  bootout();
  rmSync(PLIST, { force: true });
  console.log(
    `止めました（${LABEL}）。${DEST} と設定・キーチェーンの合言葉は残しています。`,
  );
  process.exit(0);
}

if (!existsSync(CONFIG)) {
  console.error(
    `設定がありません: ${CONFIG}（docs/OPERATIONS.md の「管理簿へ入れる」）`,
  );
  process.exit(1);
}
mkdirSync(DEST, { recursive: true });
for (const f of ["plan.mjs", "relay.mjs"])
  copyFileSync(join(here, f), join(DEST, f));
writeFileSync(
  join(DEST, "package.json"),
  '{ "type": "module", "private": true }\n',
);
const lts = join(HOME, ".local/share/mise/installs/node/lts/bin/node");
const node = existsSync(lts) ? lts : process.execPath;
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
writeFileSync(
  PLIST,
  `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array><string>${esc(node)}</string><string>${esc(join(DEST, "relay.mjs"))}</string></array>
  <key>WorkingDirectory</key><string>${esc(DEST)}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key><string>${esc(HOME)}</string>
    <key>PATH</key><string>/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>StandardOutPath</key><string>${esc(LOG)}</string>
  <key>StandardErrorPath</key><string>${esc(LOG)}</string>
</dict>
</plist>
`,
);
// 常駐と同じ環境（launchd の plist と同じ HOME・PATH だけ、シェルの設定を通らない）で、書かずに読めるかを先に確かめる。
// 読めなければ入れ替えない（今の常駐を止めずに済む）。
const PATHS = "/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin";
try {
  const out = execFileSync(node, [join(DEST, "relay.mjs"), "--dry-run"], {
    cwd: DEST,
    env: { HOME, PATH: PATHS },
    encoding: "utf8",
  });
  console.log(`常駐の環境で読めました: ${out.trim()}`);
} catch (e) {
  console.error(
    `常駐の環境では管理簿を読めませんでした: ${String(e.stdout ?? "").trim() || "relay.mjs が落ちました"}`,
  );
  process.exit(1);
}
bootout();
// bootout は止め終わるのを待たずに戻るので、bootstrap が「Input/output error」になることがある。少し待って数回試す。
for (let n = 0; ; n++) {
  try {
    execFileSync("launchctl", ["bootstrap", domain, PLIST], { stdio: "pipe" });
    break;
  } catch (e) {
    if (n >= 5) throw e;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
  }
}
console.log(`起動しました（${LABEL}）。ログ: ${LOG}`);
