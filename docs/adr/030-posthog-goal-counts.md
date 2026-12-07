# 030: Idea Boost の利用の数を PostHog の送り先から受け取る

2026-12-08。オーナーの方針「人の入力を増やさない PDCA」の C（検証）。12/08 のオーナーの返事「API キーを毎回作るのは面倒。人の手間を減らす恒久的な方法にしてほしい」への対応。

## 背景

- ボードから PostHog を読むには Personal API key（人がブラウザで作る）が要る。PostHog の MCP には API キーを作る道具が無い。
- PostHog の組織は無料プラン（支払い方法なし）。リアルタイムの送り先（Destinations）は月 1 万件まで無料で、超えると止まるだけで課金されない（2026-12-08 に billing で確認）。今の流入では、数える 3 つの画面は 1 日に数十件。

## 判断

- 向きを逆にする。PostHog の送り先（Hog function、MCP で作る）が、数える画面の `$pageview` のたびに Worker の受け口 `POST /ingest/posthog` へ 1 件送り、Worker が JST の日ごとに数える。人の操作も API キーも要らない。
- 数えるのは 3 つ: ルームの作成（`/rooms/:id/start`）・招待を開いた（`/invite/:code`）・完了（`/completed-rooms/:id`）。チームの PostHog のファネル（流入元から完了まで）の段と同じ画面。「回」で数える（同じ人の再読み込みも 1 回）。人ごとに数えるには人の識別子を持つ必要があり、それはしない。
- 除外は PostHog の送り先の条件で行う: プロジェクトの「内部ユーザーを除く」設定（cohort 764202・person の is_team）をそのまま使い（設定は変えない）、`utm_source=agent-check` も除く。
- 送る本文はイベントの uuid・時刻・パスだけ。Worker は決めた形以外の項目を 400 で断り、distinct_id・person・IP・URL のクエリは受け取らず保存しない。uuid は送り直しを 1 回に数えるためだけに当日と前日の分を持ち、過ぎたら消す。日ごとの数は 400 日残す。1 日 2000 件で止める。
- 受け口は Access の外（認証の前）に置くしかない（PostHog は Access に入れない。Access のアプリや service token を足すのは外部認証設定の変更になる）。そこで、この 1 つの path の POST だけを、合言葉（secret `POSTHOG_INGEST_SECRET`、32 文字以上）で受ける。合言葉が無ければ経路ごと 404。できるのは日ごとの数を 1 つ増やすことと、開始前の日の埋め戻しだけで、読み取り・ほかの経路へは進めない。新しいホスト（Access の背後）には届かないので、送り先は既存の workers.dev のホストへ送る。
- 合言葉は Worker の secret・1Password の Automation 保管庫・PostHog の送り先の secret 入力にだけ置く。
- 読み取りは `GET /api/goal-counts`（ログイン済みの人だけ。公開モードは 404）。ボードは進捗のゴールの下に「利用 7日 作成 n・招待 n・完了 n」を出す。
- 送り先が動き始める前の日は、MCP の execute-sql で 1 回だけ数え、受け口の埋め戻しで入れる。

## 採らなかったもの

- 人に Personal API key を作ってもらう: 人の操作が要り、期限・ローテーションのたびに繰り返す。
- mini の定時スクリプトや bot の定時まとめで PostHog から取って送る: PostHog を読む鍵か AI のトークンが毎日要る。送り先なら PostHog の中で完結する。
- Access の service token を PostHog に持たせる: 外部認証設定の変更になり、漏れたときに Access の内側へ入れる。
