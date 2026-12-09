# 学校のスクラムの記録を bot から書く

最終形（オーナー決定、2026-12-09）: 作業ボードが頼るのは Cloudflare に持つ自分のデータと GitHub の PR・コミット（跡）だけ。Sprint 15 から GitHub Issues・Project には頼らず、Issue の写しも作らない。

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

## 取り込み（GitHub の Sprint → 記録）

`node scripts/scrum-import.mjs --milestone 14 --dry-run` で GitHub（ラベル `scrum-record`）を読んで数字だけ出し、`--dry-run` を外し、鍵を `SCRUM_BOT_SECRET="$(op read 'op://Automation/ideaboost SCRUM_BOT_SECRET/credential')"` で渡すと `/bot/scrum` へ 1 回で書いて、読み直した数字（PBI の件数・SP・Task の件数・見積もり時間・未設定・閉じた Task）が GitHub と一致するか照らす。GitHub は読むだけ。ref は `github:<番号>` なので、何度流しても増えない。

## 読み元の切り替え（Sprint 15 の最初に 1 回）

画面の読み元は `wrangler.jsonc` の `SCRUM_SOURCE` の 1 か所で決まる（`github` が今、`board` が記録）。

1. bot が Sprint 15 を立てる: `{"op":"sprint","number":15,"title":"Sprint 15","start":"<開始日>","review":"<レビュー日>","goal":"…"}` と、Sprint 15 の PBI・Task（Sprint 14 から持ち越すものは `{"op":"pbi","ref":"github:<番号>","sprint":15}` で Sprint だけ移す）。
2. Sprint 14 の最後の状態を取り込み直す: `node scripts/scrum-import.mjs --milestone 14`（数字の一致を確かめる）。
3. `SCRUM_SOURCE` を `"board"` にして develop へ入れ、`npm run release` で本番へ出す。
4. 開始日に `{"op":"baseline","sprint":15}` で最初の重みを残す。
5. 本番の板で Sprint 15 の PBI・SP・Task の時間が bot の `summary` と同じかを見る。戻すときは `SCRUM_SOURCE` を `"github"` に戻して出し直す（記録は消えない）。

`board` の間、GitHub の Issue・Project は読みも書きもしない。板の上の編集（Status・見積もり・担当・Close・タスク作成）と Issue 番号の経路（詳細のコメント・リアクション・紐づく PR）は閉じる（書き込みは 409 `scrum_board_read_only`、読み取りは 404 `scrum_board_no_issue`）。PR・コミットの跡（Issue なしの PR、デイリーの活動）は今までどおり読む。記録の直しは bot か MCP の `scrum_write` で行う。記録だけの PBI・Task の番号は `100000 + id` で表示する（GitHub の Issue 番号と重ならない）。

2026-12-09 に本番の記録へ Sprint 14 を取り込み、GitHub と一致した: PBI 16 件・34 SP（未設定 0）、Task 46 件・見積もり 129.5 h（未設定 1 件）、閉じた Task 8 件。取り込み直しの変更は 0 件。
