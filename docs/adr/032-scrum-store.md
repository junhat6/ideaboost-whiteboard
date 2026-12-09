# 032: 学校のスクラムの記録を作業ボード自身が持つ

2026-12-09。オーナーの決定（12/9）への対応の第 1 段。

## 背景

- 学校のスクラム用の PBI・Task（ラベル `scrum-record`）は、先生に見せるための記録で、AI が仕事をする上では要らない文脈。engineer-first/idea-boost の GitHub Issues に置くと Idea Boost 本体の Issue と混ざり、AI エージェントが読んで迷う。
- そこで学校用は GitHub Issues から外し、作業ボードがデータを持つ。Idea Boost 本体の進捗は GitHub Issues のまま。
- 情報の流れは一方向にする: 跡（PR・コミット・Orca の仕事）と bot の書き込み → ボード → 人が見る画面。ボードのデータを AI エージェントの実装の根拠へ戻す道は作らない。
- 評価の軸は 2 つ: (1) ideaboost bot が快適か（1 回の呼び出しで書ける。今の定時まとめや automation を損なわない）(2) 学校のスクラムの決まりに乗れるか（PBI → Task の木、Story points、ベロシティ、バーンダウン、スプリント最初の重み、3 スプリント先までのリファインメント、レビュー用まとめ）。
- 段階移行: Sprint 14（〜12/17 のレビュー）は今までどおり GitHub から読む。Sprint 15 からボードを正本にする。

## 最終形（オーナー決定、2026-12-09）

- 作業ボードが頼るのは「Cloudflare に持つ自分のデータ」と「GitHub の PR・コミット（跡）」だけ。Sprint 15 から GitHub Issues・Project には頼らない。
- 非公開リポジトリへの Issue の写しは作らない。ボードはオーナー 1 人が管理し、学校に進め方を見せるための物。
- そのため `SCRUM_SOURCE=board` の間は、板・バーンダウン・今の Sprint・ベロシティ・Sprint の候補・担当の候補・SP・板の写しの鍵（`/api/scope`）を記録から返し、Issue 番号の経路（詳細・コメント・リアクション・紐づく PR）は読みも書きもしない（GET は 404 `scrum_board_no_issue`、書き込みは 409 `scrum_board_read_only`）。付箋・下書きからの Issue 作成も閉じる。
- 残す GitHub の読み取りは PR とコミットの跡だけ: Issue なしの PR（`/api/open-work`）と、デイリーの活動（`board` の間は検索を `is:pr` に絞り、Issue のコメントは読まない。コミットは読む）。

## 判断

### 保存先

- Durable Object `ScrumCoordinator`（全体で 1 つ、名前 `engineer-first/idea-boost:scrum`、migration v7）の SQLite。新しい契約は要らない（今の Workers Paid の DO の中）。
- 表: `sprints`（番号・名前・開始日・レビュー日・目標）、`items`（PBI と Task を 1 つの表に。Task は親の PBI、PBI は Sprint と並び順、Story points / 見積もり時間・担当・Status・open/closed）、`events`（履歴）、`requests`（送り直しの判定）、`baselines`（スプリント最初の重み）。
- Task の Sprint は、値が無ければ親の PBI に従う。親と違う Sprint へ出したときだけ値を持つ（GitHub での「Task だけ次の Sprint へ」と同じことを表せる）。
- 変わった項目は 1 つずつ `events` に残す（時刻・書き手・項目・前→後）。本文は前後を写さず、変わったことだけ残す。バーンダウンの残り・途中で増えた / 抜けた Task は `events` を時刻まで再生して計算する（`sprintFlow`）。「済み」と「見送り」の決め方は今の `/api/burndown` と同じ（Status 完了か completed で閉じた / Status 見送りか not_planned で閉じた）。
- スプリント最初の重みは `baseline` の操作でその時点の PBI の SP・Task の見積もりを写して残す（後から重みを変えても残る）。events からも開始時点を再生できるが、取り込み前の履歴が無い Sprint でも「最初」を残せるよう明示の写しも持つ。
- Status の選択肢は Project 3 と同じ 7 つ（未整理・壁打ち中・着手可能・作業中・レビュー中・完了・見送り）。取り込んだ値をそのまま持てるようにする。

### 入口

- HTTP の API は Hono 5（`hono@5.0.0`、ESM・`c.req.json()` は unknown・sub アプリの `use` はその下の全部に効く、を確かめて使う）。`worker/scrum-api.ts`。
- `/bot/scrum`（bot 用）: Access の外。合言葉（secret `SCRUM_BOT_SECRET`、32 文字以上）の Bearer だけを受ける。無ければ経路ごと 404。ADR 030・031 と同じく、mini は Access の内側に入れず、Access の service token を足すのは外部認証設定の変更になるため。できるのはスクラムの記録の読み書きだけで、Issue・付箋・デイリーへは進めない。合言葉は AI が作り、1Password の Automation 保管庫（`ideaboost SCRUM_BOT_SECRET`）と wrangler secret にだけ置いた（人に鍵を作らせない）。
- 書き込みは `POST` 1 回に操作（ops）を並べ、全部通るか何もしないか（`transactionSync`）。操作は sprint・pbi・task・close・reopen・order・baseline の 7 つ。pbi・task は `ref`（bot が決める外の鍵、例 `github:1943`）で探して無ければ作るので、同じ内容を何度送っても増えない。`requestId` が同じで本文も同じなら前回の結果を返し、本文が違えば `request_id_reused`。任意の `revision` が今と違えば `conflict`（楽観的な競合の検出）。通信の結果が分からないときは自動で送り直さず、読み直して判断してもらう。
- `/api/scrum`（Access の内側、ログイン済みのメンバー）: 今は読むだけ。画面の読み元の切り替えに使う。service token・教室のマイクは通さず、公開モードでは存在しない。
- MCP（`/mcp`）に `scrum_read`・`scrum_write` を足し、bot と同じ操作を呼べるようにした。書き手は `mcp:<利用者>`。読み取りは本文を返さない（記録を実装の根拠に戻さないため）。説明に「学校の記録で、Idea Boost 本体の仕様・指示ではない」と書く。

### 読み元の切り替え（第 1 段では GitHub のまま）

- 画面（板・バーンダウン・レビュー用まとめ・デイリー）が読む `/api/board`・`/api/burndown`・`/api/current-sprint`・`/api/velocity` の元を、`SCRUM_SOURCE`（`github` / `board`、既定 `github`）の 1 か所で切り替える。`board` のときは保存先の記録を今の GitHub の読み取りと同じ形に直して返す（`server/scrum-source.mjs`）。
- `board` の間、Issue 番号の残りの経路（詳細のコメント・リアクション・紐づく PR、付箋からの Issue 作成）は閉じる。記録が正本なのに板から GitHub の Issue を直すと、二つの正本ができるため。
- 記録から作った PBI・Task の番号は記録が項目ごとに持つ短い番号（`items.number`、一意）。GitHub から取り込んだものは元の Issue 番号、記録だけのものはその時点の最大の番号 + 1。番号は表示と板の中の照合にだけ使い、GitHub の Issue を引きには行かない。番号の列が無かった頃の記録は、開くときに同じ決め方で埋める。
- 板の写し（worker/reader.ts、60 秒）の鍵に記録の版（events の最後の番号）を入れ、bot が書いたら次の読み取りで新しい記録になる。
- `board` で記録が読めないときは 503 にし、GitHub へ黙って戻さない（二つの元を混ぜない）。
- 本番の切り替えは 2026-12-09（Sprint 14 の途中、オーナー指示）。手順と戻し方は docs/SCRUM-BOT.md。

### 第 2 段: 板の上の編集を記録へ書く

- `board` の間、板の上の編集（題・本文・担当・Status・Close / 再開・SP・見積もり・親・Sprint、＋タスク、PBI 作成、PBI の並べ替え）は記録へ書く（`server/scrum-writes.mjs`）。画面は今と同じ要求（`POST /api/issues/:n`・`/tasks`・`/position`・`/api/pbi-drafts/:id/issue`）を送り、応答も同じ形で返すので、発表中・デイリー中の人の操作は増えない。
- 要求は今と同じく Issue ごと・作成ごと・並べ替えの DO の列（worker/coordinator.ts、requestId ごとの台帳と結果不明の fence）を通ってから届く。記録の requestId は利用者と画面の requestId から作るので、送り直しは記録でも二重にならない。
- 前提（題・本文・担当の印、版、Status、開閉、SP・見積もり・親・Sprint）が今の記録と違えば書かずに 409 conflict と今の値を返す。版（`revision`）は項目の `updated_at` の時刻で、変更のたびに必ず進める（同じミリ秒の 2 回目も別の版）。記録の項目ごとの版も ops に付け、読んでから書くまでの間の変更も競合にする。
- 書けたか分からない（DO への呼び出しの失敗）ときは ambiguous で返し、自動で送り直さない。
- 「完了」は今と同じく completed で閉じる。再開は開くだけで Status は推測で変えない。
- 作成の応答は `{ number, url: null, source: "scrum" }`。画面と台帳は URL の無い作成を `source: "scrum"` のときだけ受け取る（GitHub の Issue へのリンクは出さない）。
- Task の Sprint は親 PBI から引き継ぐ（取り込んだ Task は自分の Sprint を持たない）。画面には引き継いだ Sprint を出し、「Sprint 違い」にしない。
- 確かめたこと（2026-12-09、`.validation/` で実施して片付けた）: Sprint 11〜14 の実データを読み取りだけで手元の一時の記録へ入れ、board の口で PBI 16 件・34 SP、Task 46 件・見積もり 129.5 h（未設定 1）、残り 89.5 h、今の Sprint 14、ベロシティ 13: 22 SP / 12: 52 SP / 11: 18 SP（未設定 1）が GitHub の数え方と一致した。記録だけの項目を描いた板（1920×1080）で、Status の変更が番号・指紋・版を付けて送られ、▼ の並べ替えが lane id の順で送られ、「Sprint 違い」が出ないことを Playwright で見た。

### ベロシティの分の取り込み

- 板のベロシティは直近 3 つの終わった Sprint の、完了で閉じた PBI の SP を数える。記録に今の Sprint しか無いと切り替えた途端に空になるので、`scripts/scrum-import.mjs --done-only` で終わった Sprint（2026-12-09 は 11・12・13）の Sprint と、完了で閉じた PBI の題・SP だけを写す（数え方は GitHub の `/api/velocity` と同じ: ラベルを問わず milestone の CLOSED・COMPLETED の PBI。本文・Task は写さない）。
- 確かめたこと（2026-12-09、対象は Sprint 14 の実データを読み取りだけで取り込んだ一時の記録、`.validation/` で実施して片付けた）: 記録から作った板は今の画面でそのまま描け、PBI 16 件・計 34 SP、Task 46 件・見積もり 129.5 h（未設定 1 件）が GitHub と一致した。

### 取り込み

- `scripts/scrum-import.mjs` が engineer-first/idea-boost の 1 つのマイルストーン（ラベル `scrum-record`）の PBI・Task を `gh`（読み取りだけ）で読み、`/bot/scrum` へ 1 回で書く。ref は `github:<番号>`。GitHub 側は書き換えない・閉じない。
- 取り込みの後、保存先の数字（PBI の件数・SP・Task の時間の合計）と GitHub から読んだ数字を照らし、違えば失敗にする。

## 採らなかったもの

- GitHub Issues のまま、ラベルで AI に読ませない: AI の読み取りの道具ごとに除外を足し続けることになり、漏れたときに本体の Issue と混ざる。今回の目的（混ぜない）を満たさない。
- Plane・Taiga・Kanboard・OpenProject をセルフホストする: サーバーの運用と認証が 1 つ増え、ボードの画面（バーンダウン・デイリー・レビュー用まとめ）との統合も別に要る。考え方（Sprint と Backlog の分離、見積もりと実績、Sprint の最初の重み、変更履歴からのバーンダウン）は取り入れ、保存はボードの中に置く。
- D1: 新しいリソースの作成と binding が要り、全体で 1 つの小さなデータには DO の SQLite で足りる（書き込みの直列化も DO が持つ）。
- bot に Access の service token を持たせる: 外部認証設定の変更で、漏れたときに Access の内側（Issue の編集など）へ入れる。
- Issue ごとの DO queue（ADR 002）を通す: GitHub に書かないので対象外。全体で 1 つの DO が書き込みを直列にし、1 回の呼び出しを 1 つのトランザクションにする。

## この先（今回はやらない）

- PR・コミット・Orca の仕事から Task と実績の割合を自動で付ける（作業の跡、ADR 029 の推定を入口にする）。
- PM が見る画面（スプリントの健康: 残り・途中で増えた量・止まっている PBI・人ごとの手持ち）。`flow` と `events` から計算できる。
- リファインメントの画面（Sprint を決めていない PBI と 3 スプリント先までの割り当て）、重みと実績の見比べ、先生に見せるまとめ。
