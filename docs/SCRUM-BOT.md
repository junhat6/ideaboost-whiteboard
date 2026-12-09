# 学校のスクラムの記録を bot から書く

作業ボードが持つ学校のスクラムの記録（Sprint・PBI・Task・SP・見積もり時間・担当・Status）の使い方。決めたことと理由は [ADR 032](adr/032-scrum-store.md)。GitHub Issues には書かない。

## bot の呼び出し（10 行）

- 宛先: `https://ideaboost-whiteboard.ideaboost-whiteboard.workers.dev/bot/scrum`（Access の外の旧ホスト。新しいホストはログインが要る）。
- 鍵: `Authorization: Bearer $(op read "op://Automation/ideaboost SCRUM_BOT_SECRET/credential")`。値を表示・ログに出さない。
- 全部読む: `GET /bot/scrum`（`?sprint=15` でその Sprint だけ、`&body=0` で本文なし）。Sprint ごとの数字は `summary`。
- 書く: `POST /bot/scrum` に `{"requestId": "<12〜80 文字、書くたびに新しく>", "ops": [...], "read": {"sprint": 15}}`。全部通るか何もしないか。`read` を付けると書いた後の記録も返る。
- Sprint を立てる: `{"op":"sprint","number":15,"title":"Sprint 15","start":"2026-12-18","review":"2026-12-24","goal":"…"}`
- PBI をまとめて書く: `{"op":"pbi","ref":"pbi-login","sprint":15,"title":"…","points":3,"status":"着手可能","assignees":["junhat6"]}` を並べる。同じ `ref` は作り直さずに直す（`id` でも指せる）。
- Task を足す: `{"op":"task","ref":"task-1","pbi":"pbi-login","title":"…","estimate":2}`。閉じる: `{"op":"close","ref":"task-1"}`（`"reason":"not_planned"` で見送り）。開き直す: `reopen`。
- 並べ替え: `{"op":"order","sprint":15,"pbis":["pbi-b","pbi-a"]}`。スプリント最初の重みを残す: `{"op":"baseline","sprint":15}`（Sprint の初日に 1 回）。
- 履歴とバーンダウン: `GET /bot/scrum/history?since=<seq>`、`GET /bot/scrum/flow?sprint=15`（日ごとの残り・途中で増えた / 抜けた Task）、`GET /bot/scrum/baseline?sprint=15`。
- 失敗は `{"ok":false,"error":"…","index":<何番目の op か>}`。`result_unknown` のときは自動で送り直さず、GET で確かめてから同じ `requestId` で送るか決める。

Status は `未整理・壁打ち中・着手可能・作業中・レビュー中・完了・見送り`。MCP（`/mcp`）からは `scrum_read`・`scrum_write` で同じ操作ができる（書き手は `mcp:<利用者>`、読み取りは本文なし）。記録は先生に見せるためのもので、AI の実装の根拠にしない。
