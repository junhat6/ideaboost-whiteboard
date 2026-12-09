#!/usr/bin/env bash
# 教室の PC（Fedora）で、教室のマイクまわりの状態を読むだけの確かめ（2026-12-09）。
# 何も変えない: 録音・meeting-logger・マイクの設定・ファイルに触らず、sudo も使わない。
# 秘密（token・Client Secret）と聞き取った言葉は出さない（env は MIC_SOURCE の行だけ読む。journal は状態だけ）。
#
# 使い方（mini から）: ssh fedora-raw 'bash -s' < agents/classroom-mic/check.sh
set -u
section() { printf '\n== %s ==\n' "$1"; }
have() { command -v "$1" >/dev/null 2>&1; }

section "PC"
uname -sr
uptime
echo "cpu: $(nproc) コア"
free -h | sed -n '1,2p'

section "再起動・ログアウトの後に戻るか"
echo "linger: $(loginctl show-user "$USER" -p Linger --value 2>/dev/null)"
for u in tailscaled sshd; do
  echo "$u: enabled=$(systemctl is-enabled "$u" 2>/dev/null) active=$(systemctl is-active "$u" 2>/dev/null)"
done
have tailscale && tailscale status --self=true --peers=false 2>/dev/null | head -n 3
# スリープ（AC 電源で放っておいたとき）。0 か 'nothing' なら眠らない。
if have gsettings; then
  echo "sleep(AC): $(gsettings get org.gnome.settings-daemon.plugins.power sleep-inactive-ac-type 2>/dev/null) after $(gsettings get org.gnome.settings-daemon.plugins.power sleep-inactive-ac-timeout 2>/dev/null)s"
fi
echo "sleep.target: $(systemctl is-enabled sleep.target 2>/dev/null) suspend.target: $(systemctl is-enabled suspend.target 2>/dev/null)"

section "教室のマイクの常駐"
echo "ideaboost-classroom-mic: enabled=$(systemctl --user is-enabled ideaboost-classroom-mic 2>/dev/null) active=$(systemctl --user is-active ideaboost-classroom-mic 2>/dev/null)"
dir="$HOME/.local/share/ideaboost-classroom-mic"
if [ -d "$dir" ]; then
  (cd "$dir" && sha256sum ./*.mjs 2>/dev/null)
else
  echo "未設置: $dir"
fi
env_file="$HOME/.config/ideaboost-classroom-mic/env"
[ -f "$env_file" ] && grep -E '^MIC_SOURCE=' "$env_file"
state="${XDG_STATE_HOME:-$HOME/.local/state}/ideaboost-classroom-mic/paused-units.json"
if [ -f "$state" ]; then echo "止めたまま戻していない meeting-logger: $(cat "$state")"; else echo "止めたままの meeting-logger: なし"; fi
journalctl --user -u ideaboost-classroom-mic -n 30 --no-pager -o short-iso 2>/dev/null | tail -n 30

section "マイク"
have arecord && arecord -l 2>/dev/null
if have pactl; then
  pactl list short sources 2>/dev/null
  echo "既定の入力: $(pactl get-default-source 2>/dev/null)"
  src="$(grep -E '^MIC_SOURCE=' "$env_file" 2>/dev/null | cut -d= -f2-)"
  [ -n "$src" ] && pactl get-source-volume "$src" 2>/dev/null
  echo "-- いまマイクを読んでいるストリーム --"
  pactl list short source-outputs 2>/dev/null
fi
have node && echo "node: $(node --version)"
have parec && echo "parec: $(command -v parec)"

section "meeting-logger（読むだけ）"
systemctl --user list-timers 'meeting-logger*' --no-pager 2>/dev/null | head -n 8
for u in meeting-logger-record.service meeting-logger-transcribe-live.service; do
  echo "$u: $(systemctl --user is-active "$u" 2>/dev/null)"
done
