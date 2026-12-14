# 本番導入・運用

## 初回導入時の承認と継続する境界

2026-10-26: Cloudflare対象は承認済みの固定アカウント。ユーザーは複雑なURLでの一時的な**匿名閲覧・匿名編集**を、URLを知った誰でも実Issueを変更できると確認したうえで承認した。Access allowlistの設定はしない。初回導入時のSource repositoryはprivate。ソース公開の確認事項は[PUBLICATION.md](PUBLICATION.md)を参照。

既存GitHub App「Idea Boost Whiteboard」App ID 5473658 / installation 175301060に本番鍵を1本追加し、Cloudflare Worker secretへ保存する操作も承認済み。既存デモ鍵は保持し、Sites secretを抽出しない。別App Project Status Syncは変更しない。

Cloudflare OAuthとGitHub sudo本人確認は完了。指定アカウントだけで4 scopeを付与し、Freeプランのまま配信済み。追加鍵はCloudflareのGITHUB_APP_PRIVATE_KEYへ登録済みで、一時ダウンロードは公開fingerprint照合後に削除した。既存デモ鍵は保持。GitHub正本の読取と本番UIを検証済み。配信版と検証範囲はDEPLOYMENT.mdを参照。

## 導入手順

1. `npx wrangler login --use-keyring --scopes account:read user:read workers_scripts:write`。ChromeのCloudflareログインを本人が完了し、Wrangler consentのaccount:read / user:read / workers_scripts:write / offline_accessを確認する。既定callback localhost:8976。成功後 `npx wrangler whoami` で対象メールとaccount_idを照合する。追加scopeは勝手に広げない。
2. account_idを固定。既存/Free枠を確認し、有料契約や課金上限変更はしない。SQLite Durable ObjectsとRate Limiting bindingを使う。Rate Limit namespace 5473658に既存用途がないか確認し、必要なら未使用の専用整数を選ぶ。
3. `AUTH_MODE=public-temporary`、`APP_ORIGIN=https://<確定hostname>`、`PUBLIC_PATH=/b/<暗号学的乱数24byteのlowercase hex>` を設定する。pathは本人認証ではないが、匿名編集能力を持つ秘密として扱い、リポジトリ・ログへ実URLを固定しない。preview_urls:false、run_worker_first:true。APP_ORIGIN外とpath外は拒否。
4. GitHub engineer-first → Settings → Developer settings → GitHub Apps → Idea Boost Whiteboard → Edit → Credentials → Key pairs → New key。App IDを照合し、既存鍵を削除しない。sudo/passkeyが必要なら本人へ引き継ぐ。25鍵上限なら停止する。
5. ダウンロードPEMを秘密として扱い、本文をツール出力・チャット・引数へ出さない。標準入力で `npx wrangler secret put GITHUB_APP_PRIVATE_KEY --name ideaboost-whiteboard`。この操作は新Worker版を即時デプロイする。PKCS#1/PKCS#8対応。初回はGitHub secretなしでWorkerを作り、path/host/Originの境界を確認してから登録する。
6. `npm ci && npm run check && npm run test:e2e`。同じcommitから承認済みCLIで `npm run deploy`。現在の通常配信は[ACTIONS-DEPLOYMENT.md](ACTIONS-DEPLOYMENT.md)の承認済みCI経路を使う。新しいtokenの付与・更新は別承認。
7. URL、Git SHA、Cloudflare version IDを記録。本番読み取りを確認する。実IssueをQA目的で書き換えない。

## 公開モードの意味と防御

長いパス・noindex・no-referrerは発見を抑える補助であり、本人確認や編集権限ではない。アプリは匿名の全利用者を一つのpublic-anonymous主体として扱い、誰が保存したかを識別できない。GitHubにはAppの代理操作として記録される。

公開APIは30 requests/60秒のCloudflare rate limitをread/write別の共有キーで適用。これは各Cloudflare location内で近似的に計数され、全世界の厳密上限やDDoS完全防御ではない。Origin制限はブラウザーからのcross-site送信対策であり、直接クライアントの意図的な編集を止めない。

固定対象以外のIssue/Projectをプロキシしない。読取前後にrepo isPrivate=false、Project public=trueを要求する。公開範囲の変更と応答の間の外部競合まで原子的にはできない。秘密鍵・tokenはサーバーだけ。全応答no-store、Markdownは原文テキスト。将来チーム認証へ移行する場合はpublic-temporaryを無効にし、保持しているJWT/allowlist境界を設定・検証する。

## 本番スモーク

- root、誤path、旧preview/別hostnameでHTML/APIが露出しない。
- 正しい公開pathでは匿名のHTML/assets/boardが読める。メンバーだけと誤表示しない。
- 偽認証ヘッダー、別OriginのPOST、任意Issue/Project、入力過大を拒否。レート上限で429。
- GitHub publicフラグ検証、6 PBI、原文、アバター、全画面、45秒更新。
- 同時保存/部分保存/通信中断はmock試験を用い、実Issue書込成功と混同しない。

## 障害・保存停止

409競合は最新取得後に新しい編集を行う。`mutation_outcome_unresolved` は未確定の外部処理が残るため、そのIssueの新IDも拒否する。読み直しだけでは解除しない。管理者がGitHub正本・履歴・外部処理の終息を確認し、承認された保守変更で対象Objectのpendingを処理する必要がある。現在公開リセットAPIや自動TTLはなく、コードによる保守が必要という運用制約がある。元request記録を残し、再送・namespace変更・全記録削除をしない。

付箋からの Issue 作成（ADR 019）は付箋ごとの Object（`note-issue:<付箋ID>`）で同じ規則に従う。結果不明が残った付箋からは作れない。GitHub の Issue 一覧で作られたかを人が確かめ、作られていれば GitHub 上で Project・Status・親を直して付箋を済みにし、作られていなければ新しい付箋に貼り直して作る。public-temporary の間は匿名で新しい Issue を作れるため、作成専用の `NOTE_ISSUE_LIMITER`（5 回/60 秒、匿名全体で 1 key）でも数える。作成だけを止めるときは、この binding を外して昇格する（作成は 503、棚は使える）。

各Issue10,000記録で `mutation_ledger_capacity`。履歴を無条件に消さず保持方針を見直す。共有調停なしの旧版へrollbackすると同時保存の保証が失われるため戻さない。Worker rollbackはGitHub上の変更を戻さない。

## 参照

- https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/
- https://developers.cloudflare.com/workers/configuration/secrets/
- https://developers.cloudflare.com/durable-objects/platform/pricing/
- https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/managing-private-keys-for-github-apps

## 共有読み取りメモリー

`MUTATIONS` namespace内でも `engineer-first/idea-boost:board-reader` はIssue保存DOとは別インスタンス。保存ledgerのstorageへ本文を書かない。最大60秒・2MBのdefault board1個と進行中最大8要求のみをメモリー保持。全APIレスポンスはprivate,no-store。初回画面の「直近の取得結果」は完全な最新取得の完了を意味しない。

保存中・結果不明・無効化終了通知に失敗した状態では共有結果の再利用を止め、通常のfresh読取へ戻る。確定した保存結果は終了通知だけの失敗で覆さない。再起動/eviction/deployではメモリーが消える。結果不明のIssue保存ledgerの保守は従来通り必要で、読み取りキャッシュの消失は保存再送の許可ではない。新しいDB・鍵・Webhook・alarm・有料プランは追加していない。

## 作業見積と観測履歴（ADR012）

従来の現在boardメモリーとは別に、承認済みのバーンダウン用途で`HISTORY` / `HistoryCoordinator`（SQLite DO、migration v2）を追加。`ESTIMATE_HOURS_READ_ENABLED=true`、field ID49079931 / node IFN_kgDOAuzmew / Project field PVTF_lADOEYcVLM4Bb8yFzhnZdjcを固定する。IDはクライアント入力から採用しない。新しいApp権限や秘密は不要。

配信後、正規公開pathのGET `/api/burndown` を一度確認してJST日次alarmを起動する。実Issue値は入力しない。HTTP503は取得不能/階層不完全であり、0時間達成ではない。HTTP403は確定した公開失効で閲覧を遮断するが履歴は保持。read-only確認では時刻・未見積件数・field公開性・POST0を確認する。旧estラベルは正本に混ぜない。

詳細はBURNDOWN.md。日次indexだけをチャートへ読み、保存済み原観測を後日の見積で書き換えない。保持180日・1日96観測を超える時は履歴制限を明示。永久保管や過去イベント再現を保証しない。

公開性の確認不能（optional queryのfallback等）は503、一致した正規fieldのORG_ONLY確認は403。いずれも記録を返さず、既存履歴を消去しない。再公開を正規readで確認できた場合のみ保管済み履歴を再び閲覧可能にする。

## 会議まとめ（ADR 015）— Workers AI で有効

2026-12-03 から本番で有効（`MEETINGS_AI_ENABLED: "true"`、`"ai": { "binding": "AI" }`、Durable Object `MEETINGS_BUDGET`）。入力は貼り付けだけで、GitHub へは読みにも書きにも行かない。公開モードでは常に 404。秘密・API キー・新しい契約・App 権限は要らない。

- モデルは `@cf/google/gemma-4-26b-a4b-it`（思考オフ）で固定。替えるときはコードの変更として実際の記録で試す（ADR 015）。
- 費用: アカウントは **Workers Paid** で、Workers AI の無料枠（1 日 1 万 neurons、日本時間 9 時にリセット）を超えると課金される。Worker の 1 日の予算 8,000 neurons を超える生成は AI を呼ばずに `meeting_ai_daily_limit`（429）で断る。利用者ごとに 3 回 / 60 秒（`MEETINGS_LIMITER`）。
- 利用量の確認: Cloudflare ダッシュボードの Workers AI、または GraphQL の `aiInferenceAdaptiveGroups`（`sum.totalNeurons`、日付・モデル別）。予算の Object（名前 `meetings-ai`）はその日の見積り・精算後の合計だけを持ち、本文は持たない。
- 止めるとき: `vars` の `MEETINGS_AI_ENABLED` を外して昇格する（一覧は `ai:false`、生成は 503）。

本番の動作確認（service token、読み取りのみ・GitHub へは書かない）:

1. `npx wrangler secret put MEETINGS_SERVICE_SMOKE --name ideaboost-whiteboard` に標準入力で `true`。この間だけ CI の service token が生成（POST `/api/meetings/digest`）を呼べる。ほかの経路は secret があっても 403。
2. キーチェーンの service token（`ideaboost-ci-smoke`）の `CF-Access-Client-Id`・`CF-Access-Client-Secret` と `Origin: https://ideaboost.junhat6.com` を付けて、短い架空の議事録を `{"text": "...", "pbis": []}` で POST する。値はログに出さない。
3. 終わったらすぐ `npx wrangler secret delete MEETINGS_SERVICE_SMOKE --name ideaboost-whiteboard`。消えた後の同じ POST が 403（`service_token_read_only`）になることを確かめる。

## デイリースクラム（ADR 028）

- 画面 `/daily` と記録（Durable Object `DAILY`、migration v5）は秘密なしで本番に出る。GitHub の履歴からの案も既存の App の鍵だけで動く（`issues: read` のトークンを別に発行）。
- AI（Gemini）と音声（ElevenLabs）は secret が置かれたときだけ開く。値はリポジトリ・ログ・Issue に書かない。オーナーが mini で次を実行する（プロンプトに値を貼る）:
  - `npx wrangler secret put GEMINI_API_KEY --name ideaboost-whiteboard`（Google AI Studio で、Google AI Pro のクレジットが付いた＝請求先のあるプロジェクトのキーを発行する。無料枠のキーだと入力が Google の改善に使われうる）
  - `npx wrangler secret put ELEVENLABS_API_KEY --name ideaboost-whiteboard`（ElevenLabs の API キー。権限は Speech to Text だけにしてよい）
- secret は置いた直後から効く（deploy は要らない）。外すときは `npx wrangler secret delete <名前> --name ideaboost-whiteboard`。外すと画面のボタンが消え、API は 404。
- 音声で呼ぶ既定の別名は secret `DAILY_MEMBER_ALIASES`（JSON。`{"login": "別名、別名"}`、各 120 字まで）。実名を含むのでリポジトリ・Issue に書かない。画面の「並び・呼び名」で保存した別名が優先する。
- 「管理簿の形でコピー」の行の順と氏名は secret `DAILY_SHEET_MEMBERS`（JSON。`[{"login": "...", "name": "氏名"}, …]` を学校の DS 管理簿の行の順に。氏名は管理簿のプルダウンの値と同じ字で、各 40 字まで）。実名なのでリポジトリ・Issue・ログに書かない。無い人は呼び名で後ろに付き、コピーの知らせにその人数が出る。
- 「管理簿へ入れる」（ADR 031）: 画面のボタンが頼みを置き、mini の常駐の中継が gog（`school`）で学校の DS 管理簿へ書く。Worker の secret `DAILY_SHEET_RELAY_SECRET`（32 文字以上）と `DAILY_SHEET_MEMBERS` の両方があるときだけボタンが「管理簿へ入れる」になる（無ければコピーのまま）。
  - mini の置き場所: `~/ideaboost-daily-sheet/`（`plan.mjs`・`relay.mjs` の写し）。launchd は `com.junhat6.ideaboost-daily-sheet`（`~/Library/LaunchAgents/`）、ログは `~/Library/Logs/ideaboost-daily-sheet.log`（頼みの id・セル数・失敗の種類だけ。記入・氏名は出さない）。ほかの launchd とは別。
  - 設定: `~/.config/ideaboost-daily-sheet/config.json` に `{"relayUrl": "https://<workers.dev のホスト>/relay/daily-sheet", "spreadsheetId": "<管理簿の ID>", "tab": "DS管理簿 #3", "account": "school"}`。管理簿の ID はリポジトリ・Issue に書かない。合言葉はキーチェーン（`security add-generic-password -s ideaboost-daily-sheet-relay -a relay -w`、値はプロンプトに貼る）と 1Password の Automation 保管庫に置き、同じ値を `npx wrangler secret put DAILY_SHEET_RELAY_SECRET --name ideaboost-whiteboard` に標準入力で渡す。
  - 入れる・入れ直す: リポジトリで `node scripts/daily-sheet/install.mjs`（写して launchd に入れ直す。`relay.mjs`・`plan.mjs` を変えた版を本番に出したら入れ直す）。表の形だけ確かめる（書かない）: `node ~/ideaboost-daily-sheet/relay.mjs --dry-run`。
  - 止める: `node scripts/daily-sheet/install.mjs --uninstall`（plist を外す。設定と合言葉は残る）。頼みは Worker に残り、戻したら入る（3 日まで）。経路ごと止めるときは `npx wrangler secret delete DAILY_SHEET_RELAY_SECRET --name ideaboost-whiteboard`（ボタンはコピーに戻る）。
  - 期が変わったら: 設定の `tab` を新しいタブの名前にして `launchctl kickstart -k gui/$(id -u)/com.junhat6.ideaboost-daily-sheet`。新しい番号のタブができると、入れたときの知らせに出る。13 行目の見出しの並びが違うタブには書かずに止まる。
  - 常駐が動くか: `install.mjs` が常駐と同じ環境（HOME と PATH だけ）で読むだけの確かめをしてから入れ替える。常駐は起動のたびにログへ `self-check ok` か失敗の種類（`gog_keyring` など）を書く。gog の鍵の合言葉は `~/.local/state/gog-setup/keyring-pass` から読む（launchd は `~/.zshenv` を通らない）。
  - 試すとき: 学校のシートで試し書きをしない。個人の Drive に同じ形のスプレッドシートを作り、`DAILY_SHEET_CONFIG=<試しの設定> node scripts/daily-sheet/relay.mjs --once` で確かめる。
- 学校のカレンダー（登校日）は secret `SCHOOL_CALENDAR`（ADR 028 追記「デイリーを登校日に合わせる」）。学校の「プロジェクトカレンダー」（Google スプレッドシート、タブ「2026」、灰色でない行が登校日）から取り込む。学校の予定表なので、中身とスプレッドシートの ID はリポジトリ・Issue・ログに書かない（ID はオーナーが知っている URL の `/d/` と `/edit` の間）。
  - 取り込み直す（カレンダーが直されたとき。mini で、gog の school アカウントと wrangler のログインがあること）:
    1. `SCHOOL_CALENDAR_SHEET_ID=<ID> node scripts/school-calendar.mjs` — 読むだけ。範囲・登校日の数・スプリントごとの最初と最後の日・スプリントに入らない登校日・「確かめてほしいこと」（灰色なのにスプリントが書かれた行、灰色でない土日など）を出す。スプレッドシートには書かない（`--readonly`）。
    2. まとめが学校のカレンダーと合っていれば `SCHOOL_CALENDAR_SHEET_ID=<ID> node scripts/school-calendar.mjs --put`（`wrangler secret put SCHOOL_CALENDAR --name ideaboost-whiteboard` に標準入力で渡す）。置いた直後から効き、開いている画面は読み込み直すと反映される。
  - カレンダーの色がまだ直っていない休み（代休など、オーナーが確かめた日）は `--off YYYY-MM-DD,…`（または `SCHOOL_CALENDAR_OFF`）で休みにする。行事の名前は残り、まとめの「確かめてほしいこと」に出る。日付はリポジトリに書かず、取り込み直すたびに渡す（学校がカレンダーを直したら要らなくなる）。
  - 色を信じるのは「ソフトⅣ最終日」の行まで（その後の行は色が塗られていない）。その行が無い年は `--to YYYY-MM-DD` で最後の日を決める。範囲の外の日は平日を登校日とみなす。年は `--year`（既定はタブ名）、タブは `--tab`。
  - secret は 5 KB まで。超えるとスクリプトが止まる（行事の名前は 20 字に切っている）。
  - 定期的な取り込みは入れていない。学校がカレンダーを直したら（未確定の日が決まったら）、上の 2 手順を回す。
  - 外すときは `npx wrangler secret delete SCHOOL_CALENDAR --name ideaboost-whiteboard`。外すと画面は今までどおり暦の日で動く。
- 1 日の上限: AI 300 回・デイリーの見積り 4,000 neurons・音声のトークン 40 回（チーム全体、DO で数える）。音声は 1 回 30 分で自動で止まる。
- 記録の保存期間は 180 日。確認は読み取りだけで行う: チームモードで `/daily` を開き、自分の行に試しの文を書いて消す（実 Issue には書かない）。
- 本番の動作確認（service token、記録は読まない・GitHub へは書かない）:
  1. `npx wrangler secret put DAILY_SERVICE_SMOKE --name ideaboost-whiteboard` に標準入力で `true`。この間だけ CI の service token が `GET /api/daily/features`・`POST /api/daily/voice-token`・`POST /api/daily/ai`（作り物の発言だけを送る）・`GET /api/daily/activity` を呼べる。記録（`/api/daily`）は secret があっても 403。
  2. キーチェーンの service token（`ideaboost-ci-smoke`）のヘッダーと `Origin: https://ideaboost.junhat6.com` を付けて呼ぶ。返った一時トークンで ElevenLabs の realtime に、架空の文を読み上げた音声（`say -v Kyoko`）を 16kHz の PCM で流し、文字起こしと前置きの振り分けを確かめる。トークン・音声・文字起こしはログに残さない。
  3. 終わったら `npx wrangler secret delete DAILY_SERVICE_SMOKE --name ideaboost-whiteboard`。
