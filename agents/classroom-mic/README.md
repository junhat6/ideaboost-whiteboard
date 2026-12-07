# 教室のマイク（#266）

K 教室の Fedora に常駐し、デイリー（/daily）の進行役の画面が「教室のマイク」で音声入力を始めたときだけ、
会議用マイクの音を音声認識へ送って、聞こえた言葉を進行役の画面へ返すプログラム。設計は
[ADR 028 の追記「教室のマイク」](../../docs/adr/028-daily-scrum.md)。

- 依存は Node 22 以上と `parec`（pipewire-pulse）だけ。npm のパッケージは使わない。
- 言葉と音は保存しない。journal に出すのは状態（connected / starting / listening / reconnecting / relay silent / stopped …）だけ。
- 回の途中で音声認識かマイクの読み取りが切れたら、同じ回の中で自分でつなぎ直す（続けて 5 回まで）。中継から 50 秒返事が無ければ、中継へつなぎ直す（ADR 028 の追記「教室のマイクが途中で切れる」）。
- 同じマイクを読むほかの処理の設定（既定の入力・音量・形式）は変えない（読むだけの 1 本のストリーム）。
- **デイリーで教室のマイクを使っている間だけ、meeting-logger を止める**（2026-12-07 オーナー）。回が始まったときに動いていた
  `meeting-logger-{watchdog,record,transcribe-live}.timer`・`meeting-logger-record.service`・`meeting-logger-transcribe-live.service`
  を `systemctl --user stop` し、回が終わって 2 分たったら止めたものだけを `start` で戻す（文字起こしはタイマーに任せる）。
  enable・設定・ファイルは触らない。止めたユニットは `~/.local/state/ideaboost-classroom-mic/paused-units.json` に書き、
  止めたまま落ちても次に起きたときに戻す。止めないときは env に `PAUSE_MEETING_LOGGER=0`。

## 置き方（agent が ssh で行う。教室の PC の画面には触らない）

```sh
# 作業ツリーの直下で
node scripts/access-admin.mjs classroom-mic          # token・ポリシー・Worker の secret（初回と更新時）
node scripts/access-admin.mjs classroom-mic-install junhat6@fedora \
  alsa_input.usb-EMEET_EMEET_OfficeCore_M1A_131409988-00.mono-fallback
ssh junhat6@fedora 'mkdir -p ~/.local/share/ideaboost-classroom-mic ~/.config/systemd/user'
scp agents/classroom-mic/{classroom-mic.mjs,controller.mjs,pause-logger.mjs} junhat6@fedora:.local/share/ideaboost-classroom-mic/
scp agents/classroom-mic/ideaboost-classroom-mic.service junhat6@fedora:.config/systemd/user/
ssh junhat6@fedora 'systemctl --user daemon-reload && systemctl --user enable --now ideaboost-classroom-mic'
```

- 状態: `ssh junhat6@fedora 'systemctl --user status ideaboost-classroom-mic; journalctl --user -u ideaboost-classroom-mic -n 20'`
- 止める: `systemctl --user disable --now ideaboost-classroom-mic`
- source の名前は `pactl list short sources` で見る。マイクをつなぎ替えたら `classroom-mic-install` で直して再起動する。
