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
- ジャンル: PBI に `"genre":"ハッカソン"`（`ハッカソン・アプリ・発信・その他`、外すときは `null`）。画面の絞り込みと予定の段に使う。
- 予定（画面の「予定」の節目と帯）: 節目は `{"op":"plan","ref":"hack-deadline","lane":"ハッカソン","title":"申込締切","date":"2027-01-10"}`、帯は `{"op":"plan","ref":"hack-dev","lane":"ハッカソン","title":"開発","start":"2027-01-16","end":"2027-01-22"}`。`lane` は `スプリント・ハッカソン・アプリ・発信・その他`。同じ `ref` は上書き、消すのは `{"op":"unplan","ref":"hack-dev"}`。読むと `plan` に並ぶ（Sprint で絞っても全部）。
- 並べ替え: `{"op":"order","sprint":15,"pbis":["pbi-b","pbi-a"]}`。スプリント最初の重みを残す: `{"op":"baseline","sprint":15}`（Sprint の初日に 1 回）。
- メンバー（2026-12-10）: `{"op":"member","login":"<GitHub の login>","callNames":["<呼び名>","<別の呼び方>"],"discord":"<Discord のユーザー ID>"}`。書かなかった項目は残る。`callNames` はデイリーで「<呼び名>です」「<呼び名>が話します」「<呼び名>さんお願いします」などと言ったときに話し手を切り替える呼び名（空白・読点なしの 20 字まで、8 個まで）。音声認識の語彙にも渡るので、認識が書きがちな書き方（漢字・ひらがな・カタカナ）をそれぞれ入れておくと当たりやすい（長音のゆれとひらがな・カタカナの違いは同じに見る）。`discord` はアイコンの同期に使う。消すのは `{"op":"unmember","login":"…"}`（アイコンも消える）。値は記録（DO）にだけ置き、リポジトリに書かない。読むと `members` に並ぶ。
- アイコン: mini の `scripts/discord-avatars.mjs` が 1 日 1 回、Discord の ID のある人のアイコンを Discord から取り、`PUT /bot/scrum/avatar/<login>` に `{"images":{"96":"<base64 の WebP>","192":"…"}}` で控える（同じ絵なら書かない。外すのは `DELETE`）。画面は `/api/daily/avatar/<login>/<96|192>?v=<印>` から読み、Discord の CDN は読まない。
- 履歴とバーンダウン: `GET /bot/scrum/history?since=<seq>`、`GET /bot/scrum/flow?sprint=15`（日ごとの残り・途中で増えた / 抜けた Task）、`GET /bot/scrum/baseline?sprint=15`。
- 失敗は `{"ok":false,"error":"…","index":<何番目の op か>}`。`result_unknown` のときは自動で送り直さず、GET で確かめてから同じ `requestId` で送るか決める。

Status は `未整理・壁打ち中・着手可能・作業中・レビュー中・完了・見送り`。MCP（`/mcp`）からは `scrum_read`・`scrum_write` で同じ操作ができる（書き手は `mcp:<利用者>`、読み取りは本文なし）。記録は先生に見せるためのもので、AI の実装の根拠にしない。

## 取り込み（GitHub の Sprint → 記録）

`node scripts/scrum-import.mjs --milestone 14 --dry-run` で GitHub（ラベル `scrum-record`）を読んで数字だけ出し、`--dry-run` を外し、鍵を `SCRUM_BOT_SECRET="$(op read 'op://Automation/ideaboost SCRUM_BOT_SECRET/credential')"` で渡すと `/bot/scrum` へ 1 回で書いて、読み直した数字（PBI の件数・SP・Task の件数・見積もり時間・未設定・閉じた Task）が GitHub と一致するか照らす。GitHub は読むだけ。ref は `github:<番号>` なので、何度流しても増えない。

終わった Sprint は `--done-only` を付けると、ベロシティの分（Sprint と、完了で閉じた PBI の題・SP）だけを写す（本文・Task は写さない）。板のベロシティは直近 3 つの終わった Sprint を数えるので、切り替える前に入れておく。

## 読み元の切り替え（2026-12-09 に board へ切り替えた）

画面の読み元は `wrangler.jsonc` の `SCRUM_SOURCE` の 1 か所で決まる（`github` が前、`board` が記録）。

1. 終わった直近 3 Sprint のベロシティの分を入れる: `--milestone 11 --done-only`・`12`・`13`（それぞれ数字の一致を確かめる）。
2. 今の Sprint の最後の状態を取り込み直す: `node scripts/scrum-import.mjs --milestone 14`（数字の一致を確かめる）。
3. `SCRUM_SOURCE` を `"board"` にして develop へ入れ、`npm run release` で本番へ出す。
4. 本番の板・デイリー・レビュー用まとめで、PBI の件数・SP・Task の時間・ベロシティが取り込みの数字と同じかを見る。

**戻し方**: `wrangler.jsonc` の `SCRUM_SOURCE` を `"github"` に戻して develop へ入れ、`npm run release` で出し直す。記録は消えない（DO に残る）。ただし board の間に板で直したものは GitHub の Issue へは入っていないので、戻した後は GitHub の値が見える（必要なら人が GitHub で直す）。

次の Sprint（15 から）は Issue・Project を使わない。bot が `{"op":"sprint","number":15,…}` と PBI・Task を書き（Sprint 14 から持ち越すものは `{"op":"pbi","ref":"github:<番号>","sprint":15}` で Sprint だけ移す）、開始日に `{"op":"baseline","sprint":15}` で最初の重みを残す。

`board` の間、GitHub の Issue・Project は読みも書きもしない。板の上の編集（題・本文・担当・Status・Close / 再開・SP・見積もり・親・Sprint、＋タスク、PBI 作成、PBI の並べ替え）は記録へ書く（画面の操作は前と同じ）。Issue 番号の残りの経路（詳細のコメント・リアクション・紐づく PR、付箋からの Issue 作成）は閉じる（書き込みは 409 `scrum_board_read_only`、読み取りは 404 `scrum_board_no_issue`）。PR・コミットの跡（Issue なしの PR、デイリーの活動）は今までどおり読む。記録だけの PBI・Task の番号は短い番号（その時点の最大の番号 + 1）で、取り込んだものは元の Issue 番号のまま。取り込んだものも GitHub の Issue へはリンクしない（元の Issue は移したときに「見送りではない」と書いて not planned で閉じたので、板から開くと見送りに見えた。2026-12-12）。

2026-12-09 に本番の記録へ Sprint 14 を取り込み、GitHub と一致した: PBI 16 件・34 SP（未設定 0）、Task 46 件・見積もり 129.5 h（未設定 1 件）、閉じた Task 8 件。取り込み直しの変更は 0 件。

## Discord のアイコンの同期（mini、2026-12-10）

置き場所を mini の launchd にしたのは、Discord のトークン（dundun）が mini にだけあり、Worker の cron にすると同じトークンを Worker の secret へ写す（鍵が増える）ため。作業ボードへの書き込みは既存の `SCRUM_BOT_SECRET` を使う。

- スクリプト: `scripts/discord-avatars.mjs`（依存なし）。launchd から読む写しを `~/ideaboost-discord-avatars/discord-avatars.mjs` に置き、鍵を取り出して動かす `run.sh` を同じ場所に置く（worktree を片付けても止まらないように）。スクリプトを直したら写し直す。
- 定期実行: `~/Library/LaunchAgents/com.junhat6.ideaboost-discord-avatars.plist`（毎日 6:10 JST）。`run.sh` が `SCRUM_BOT_SECRET` をキーチェーン（`ideaboost-scrum-bot-secret`）から読み、`IDEABOOST_BOT_URL`（上の旧ホスト）を付けて動かす。launchd の中では `op read` が返らなかった（2026-12-10）ので、管理簿の中継と同じくキーチェーンに置いた。正本は 1Password の Automation「ideaboost SCRUM_BOT_SECRET」で、変えたらキーチェーンへ入れ直す。ログは件数だけ（`~/Library/Logs/ideaboost-discord-avatars.log`）。
- 手で動かす: `launchctl kickstart -k gui/$(id -u)/com.junhat6.ideaboost-discord-avatars`。
- Discord の CDN は `size=192` を 400 で断る（2 の累乗などしか受けない）。192px の枠には CDN の 256px を入れる（2026-12-10、初回の同期が 6 人とも `cdn 400` で落ちた）。
- 対象は `member` に `discord` を入れた人だけ。入れたその日のうちに見たいときは手で動かす。

## Laminar（Projektor の fork）への書き出し（2026-12-12）

記録を Laminar（TAJD/projektor の fork、junhat6/laminar）へ載せ替えるため、`scripts/scrum-export-projektor.mjs` が `GET /bot/scrum`（本文あり）・`/history`（全件）・`/baseline`（最初の重みのある Sprint）を読み、Projektor の形の JSON にする。GET だけで、記録にも Laminar にも書かない（取り込みは Laminar 側の仕事）。

```sh
SCRUM_BOT_SECRET="$(op read 'op://Automation/ideaboost SCRUM_BOT_SECRET/credential')" \
  node scripts/scrum-export-projektor.mjs --out "$(mktemp -d)/scrum-projektor.json"
```

書き出した JSON は題・本文・担当を含むので、リポジトリに入れず `mktemp -d` に置く（ファイルは 600）。

- 対応: Sprint → Sprint（名前・目標・開始日とレビュー日を JST の Unix 秒・状態は今日と日付から planned / active / completed）、PBI → type `story`、Task → type `task`（`parentId` は親 PBI の照合キー、Sprint は自分か親）、SP → custom field `story_points`、見積もり → `estimate_hours`、担当 → GitHub の login のまま、ジャンル → ラベル。
- Status は 7 つの task status（key・名前・category）で書き出す。見送りは category `cancelled` の「見送り」。Projektor は開閉を持たないので、閉じたものは済み（completed）なら「完了」、予定外（not_planned）なら「見送り」にする（バーンダウンと同じ決め方）。元の Status と開閉は `extras.items` に残す。
- 照合キー: Projektor の issue に外部 ID の列が無いので、custom field `ideaboost_ref` に bot の ref（無ければ `ideaboost:<番号>`）を入れる。Laminar の取り込みはこれで既存を探して直し、何度流しても二重にしない。`sprintId`・`parentId` は JSON の中の照合キー（`sprint:<番号>`・項目の照合キー）で、取り込みで UUID に直す。
- 器が無いので `extras` に残すもの: 履歴（events）、スプリント最初の重み（baselines）、PBI の並び（rank）、予定（plan）、元の Status・開閉・番号・時刻、記録の id → 照合キー、Projektor の上限（目標 2000 字・本文 50000 字）を超えて切った値の全文。
- 書き出さないもの: メンバーの呼び名・Discord の ID・アイコン（実名に当たりうるため）。
- 照らし合わせ: Sprint ごとの PBI の件数・SP・Task の件数・見積もり時間（見送りも含めた合計）・完了の件数（PBI・Task）を、元の記録と書き出した形から別々に数えて表にする（数字だけ）。1 つでも違う・親につながらない Task・重なる照合キーがあれば終了コード 1。読んでいる間に記録が変わったら止まる（流し直す）。
- 形を合わせた Projektor: 057bccf（2026-12-12）の `apps/api/src/schemas`（sprints・issues・task-statuses・custom-fields）と MCP の `create_issues`（50 件ずつ）・`move_issues_to_sprint`。

## Laminar への取り込み（2026-12-13）

`scripts/scrum-import-laminar.mjs` が、上の書き出しの JSON を Laminar（https://laminar.junhat6.com 、リポジトリ junhat6/laminar）の workspace `projektor` のプロジェクト `SCRUM`（学校のスクラム）へ書く。作業ボードは読みも書きもしない（JSON だけを読む）。

```sh
LAMINAR_ACCESS_ID="$(op read 'op://Automation/ideaboost-scrum-bot-access/client_id')" \
LAMINAR_ACCESS_SECRET="$(op read 'op://Automation/ideaboost-scrum-bot-access/credential')" \
LAMINAR_PK="$(op read 'op://Automation/ideaboost-scrum-bot-pk/credential')" \
  node scripts/scrum-import-laminar.mjs --in <書き出した JSON> --dry-run   # 外すと書く
```

- 経路: REST（`/api/projects`・`/api/custom-fields`・`/api/sprints`・`/api/issues/bulk`（MCP の create_issues と同じ）・`PATCH /api/issues/:id`）。Access の service token と `pk_` を両方付ける（片方では Access の 302 かアプリの 401）。
- 照合: custom field `ideaboost_ref`（プロジェクトに作る）で探し、無ければ作り、違う所だけ直す。Sprint は名前で照らす。2 回目は全部「そのまま」になる。同じ ref が 2 つあれば止まる。
- Status は Laminar の `/bot/scrum`（Laminar の docs/SCHOOL-SCRUM.md）と同じ対応: 未整理 → backlog、壁打ち中 → discussing（区分 todo）、着手可能 → todo、作業中 → in_progress、レビュー中 → in_review、完了 → done、見送り → dropped（区分 cancelled）。
- 担当: login をカスタム項目 `github_assignees`（カンマ区切り）に入れる（Laminar の `/bot/scrum` と同じ置き場所）。Laminar の利用者への結び付けは Laminar の `school_people`（D1 にだけ置く）が受け持つ。
- custom field は REST が null・空を読み飛ばすので、元で消した SP・時間・担当は Laminar の `POST /bot/scrum` の op（`points: null`・`estimate: null`・`assignees: []`）で消す。
- 今のボードに無い（Laminar だけにある）項目は消さない・見送りにもしない。「今のボードに無い」件数として出すだけ。
- extras（履歴・最初の重み・並び・予定）は取り込みでは入れず、同期（下の「Laminar との同期」）が Laminar の `/bot/scrum` の op で送る。
- 書けたあと読み直し、Sprint ごとの PBI の件数・SP・Task の件数・時間・完了と、項目ごとの値（作り直し・直しが残っていないか）を照らし、違えば終了コード 1。結果の分からない失敗は送り直さない（流し直せば照合キーで照らす）。
- 手元の DNS（Tailscale）が新しいホストを引けないときは、スクリプトが 8.8.8.8・9.9.9.9・1.1.1.1 に順に聞き直す（1.1.1.1 は 3 割ほど「無い」と答えた、2026-12-13）。

2026-12-13 に 1 回流し、Sprint 11〜14 の PBI 44 件・Task 79 件を作った。照らし合わせは全部一致（11: PBI 5・18 SP / 12: 16・52 SP / 13: 6・22 SP / 14: 17・36 SP・Task 79・208.5 h・完了 PBI 1・完了 Task 33）。流し直しの下見は全部「そのまま」（123 件）。

## Laminar との同期（並べて動かす間、2026-12-13）

今のボードが正本。`npm run scrum:sync-laminar` の 1 回で、今のボードから読むだけで書き出し（元と書き出しを照らす）→ Laminar へ取り込み → Laminar を読み直して照らす。`-- --dry-run` を付けると Laminar に書かない。表は数字だけで、題・人の名前は出さない。どこかで違えば終了コード 1。最後に PR の跡を Laminar へ押し込む（`scripts/laminar-prs.mjs`、単独では `npm run scrum:prs-laminar`）。5 つのリポジトリの PR を mini の gh（読めなければ GitHub App の 1 時間のトークン）で読み、Laminar の `POST /bot/scrum/prs` へ送る。Laminar の Cron が鍵なしで読めないリポジトリの分で、GitHub App の鍵は Worker に移さない。

- 鍵は 1Password の Automation から `op read` で読む（`ideaboost SCRUM_BOT_SECRET`・`ideaboost-scrum-bot-access`・`ideaboost-scrum-bot-pk`）。`OP_SERVICE_ACCOUNT_TOKEN` が無ければ mini のキーチェーン（`op-service-account-token`）から渡すので、人の操作なしで動く。環境変数に鍵があればそれを使う。値は表示しない。
- 今のボードで消えた PBI・Task は Laminar では消さず、見送りにもせず、「今のボードに無い」件数として表に出すだけ（照らし合わせは落とさない。消すかは人が決める）。
- 2026-12-13 に mini で、環境変数を空にした（`env -i`）状態から 1 回流した: Task 12 件の Status を直し（壁打ち中 → discussing）、作るのは 0 件。読み直しの表は Sprint 11〜14 で一致、今のボードに無いのは 0 件。Laminar の Status の内訳は done 61・in_progress 24・todo 23・discussing 12・in_review 3（計 123）。

### 書き方の型（2026-12-14）

Laminar は見せる用なので、PBI・Task の題と本文を学校の書き方の型にそろえて出す（決まりは Laminar の SCRUM の Wiki「Issue の書き方」、Laminar の docs/SCHOOL-SCRUM.md「書き方の型」）。今のボードの記録は書き換えない。

- PBI: 題は短い名前（今のボードの題が「名前：説明」ならその名前から上の段のジャンルの言葉を除く。「X発信」→「X」）。本文の先頭にユーザーストーリー 1 文（今のボードの本文の先頭にあればそのまま）、その下に `## デモ手順` 1〜3 行。Task: 題は「〇〇を△△する」、本文は `## 完了条件` 1〜2 行。
- 型に直した題・本文は Laminar の `style` op（`school_styles`、`GET /bot/scrum/styles`）に置く。同期（`scripts/laminar-style.mjs`）は 2 の前にそれを書き出しに当て、2〜4 はその形で送り・照らすので、毎朝の同期で元に戻らない。数字（件数・SP・時間・Status・Sprint・親）は変えない。
- style の `source` は今のボードの題・本文の要約（sha256）。新しい項目・ボードで題・本文が変わった項目は、mini の `claude -p`（定額のログイン。`ANTHROPIC_API_KEY` は子に渡さず、従量課金の API に流さない）で 20 件ずつ書いて送る。書けなければ同期は止めず、前の style か今のボードのままで送り、表の「書けなかった」に出す（次の朝にまた書く）。`--dry-run` では書かない。
- ジャンルの無い PBI には style の `genre` を付ける（今のボードにジャンルがあればそちらが勝つ）。同期はそのジャンルを送るので、その PBI もジャンルの Epic の下に入る。4 のジャンルの表の「今のボード」の列は、この型を当てた後の数。

### ジャンル・並び・履歴・予定（2026-12-13）

Projektor の issue に器の無いものは、Laminar の `/bot/scrum`（`school_items` などの表）へ op で書く（`scripts/laminar-school.mjs`、同期の 4・5 番目）。

- ジャンル: `{"op":"pbi","ref":…,"genre":…}`（違う PBI だけ）。並び: 今のボードの全体で 1 本の順を `{"op":"order","sprint":<Laminar にある最後の Sprint>,"pbis":[…]}` 1 つで送る（Laminar の order は名指した PBI に 1..n の rank を付け、PBI の Sprint は確かめない）。読み直した get_scrum で、ジャンルごとの PBI の件数・項目ごとのジャンルの違い・並びの一致を表にし、違えば終了コード 1。
- 履歴（events）と予定（plan）: Laminar の器と op の形は作っている途中。`EXTRAS`（器があるかの確かめ・op への直し方・日ごとの残りの読み口）だけを差し替えれば流せる作り。器が無い間は送らず、JSON に残す。器があれば 200 件ずつ送り、今の Sprint の日ごとの残り h（日の終わりの点、JST）を今のボードの `/bot/scrum/flow` と照らす。
- 2026-12-13 に 1 回流した: ジャンル 17 件を書き、ハッカソン 3・アプリ 5・発信 8・その他 1・なし 27 が一致、並びも一致（Laminar は rank が無ければ番号の順で、今のボードの順と同じだった）。履歴 294 件・予定 9 件は Laminar に器が無いので送っていない。

### 履歴・予定とバーンダウンの照らし合わせ（2026-12-13）

Laminar に履歴と予定の器と op が入った（junhat6/laminar#13）。同期の 5 番目で、毎回 履歴（op `event`、200 件ずつ）と予定（op `plan`）を送る。同じ seq・同じ ref は Laminar が 1 つにまとめるので、何度送っても増えない。

- 履歴の item と、親を指す値（`create` の `new.pbi`・field `pbi` の `new`）は今のボードの記録の id なので、照合キー（ref）に直して送る（数のままだと Laminar は今の親を使う）。
- 照らすのは今の Sprint の日ごとの 残り h・見送りの h・見積なしの未完了の件数（JST の日の終わりの点。最後の「今」の点は比べない）。今のボードの `/bot/scrum/flow` は 残り・全体・見積なし しか返さないので、見送りの h（`worker/burndown.ts` の deferredHours）と見積なしの未完了（openUnestimated）は同期が履歴を再生して数える。再生が `/flow` の 3 つと合わなければ、同期の側の誤りとして失敗にする。
- Laminar で PR の跡などから履歴を直した Sprint（Laminar の `/bot/scrum/flow` が `corrected: true`）は、今のボードの履歴が書いた時刻のままで合わないので、日ごとの数字を照らさない（2026-12-14、Sprint 14）。値（Status・見積もり・SP）は今まで通り照らす。
- 2026-12-13 に本番へ流した: 予定 9 件・履歴 294 件を送り、Sprint 14 の 12/09〜12/12 は 残り 89.5・89.5・117.5・117.5 h、見送り 0 h、見積なし 1 件で全部一致。2 回目も一致し、Laminar の履歴の行（1,965）・予定（9）・PBI（44）・Task（79）は増えなかった。

### スプリント最初の重み・PBI ごとの重み・担当の結び付け（2026-12-13）

- 今のボードの「重み」は、Sprint の最初の PBI の SP と Task の見積の写し（`baseline`、ADR 032）。人ごとの割合（貢献度）の器は今のボードの `/bot/scrum` に無い（PBI・Task に `weights` が無い）。だから同期は人ごとの割合を送らず、Laminar で付いた割合（`pbi` の `weights`）にも触らない。
- 同期の 2 番目で、今のボードに `baseline` があり Laminar にまだ写しが無い Sprint に、`{"op":"baseline","sprint":N}` を送る。値を今のボードに揃える書き込み（消す値の op）と同じ 1 回に入れる。Laminar は開始日の次の日から、送らなくても最初の書き込みの前に写すので、揃える前の値で写らないようにするため。Laminar の写しは置き換えないので、2 回目からは送らない。
- 6 番目で、Sprint ごとに今のボードと Laminar の写し（PBI の件数・SP、Task の件数・h、ref ごとの SP・見積）と写した日を照らす。今のボードにまだ無く Laminar が自動で写した Sprint は「Laminar だけ（自動）」と数えるだけ。あわせて Laminar の重みのある PBI と、合計が 100 でない PBI の件数を出す（0 でなければ終了コード 1）。
- 同じ日に写るのは、今のボードで baseline を取った後に同期が流れたとき。朝 7:00 の同期の後に取ると、Laminar の写しは次の朝の値になる（その間に SP・見積が変われば照らし合わせが × になり、写しは置き換えないので人が直す）。
- 担当の結び付け（Laminar の `school_people`、GitHub の login → Laminar の利用者）は、1 回だけの手順 `node scripts/scrum-people-laminar.mjs <members.txt のパス> [--dry-run]` で入れる（Laminar の `person` op、junhat6/laminar#23。毎朝の同期には入れない）。members.txt は git の外の対応表（1 行に login とメール）。Laminar の利用者にメールの当たる人は userId で、居ない人は行の最初のメールで送り、出すのは件数だけ。同じ login は置き換わるので流し直してよい。
- linked でない人は、その人が初めて Laminar にログインした後の次の `/bot/scrum` の読み書きで結ばれ、担当が付く（ログインに使うメールが行の最初のメールと違うときは、行の並びを直して流し直す）。
- 2026-12-13 に入れた: 6 人（利用者で 1・メールで待つ 5）、結ばれたのは 1 人。同期の後、Laminar の担当が付いた issue は 123 件中 54 件。
- Sprint の最初に決めた人ごとの割合（シートにある）は、1 回だけの手順 `node scripts/scrum-weights-laminar.mjs --sheet <id> --tab <タブ> --sprint <N> --columns <列と login の対応のファイル> --decided <決めた日> [--dry-run]` で Laminar の `pbi` の `weights` に入れる。シートは gog（読むだけ）でその場で読み、名前の列は git の外の対応（「列：名前=login・…」）で login に直す。Issue 番号か題で ref に当て、当てられない行・合計が 100 でない行は入れず、Laminar にもう別の重みがある PBI は上書きしない。出すのは件数だけ。
- Laminar の `pbi` の op に出どころ（source・note）の欄は無いので、決めた日は requestId（`sheet-weights-<決めた日>-…`）にだけ残る。最初に付けた重みは Laminar の `school_weights.first` に残り（上書きしない）、Sprint の写しに重みが無い PBI は `first` が開始の値になる。
- 2026-12-13 に Sprint 14 を入れた（12/9 に決めた「12-9 立て直し」のタブ）: 16 行を全部当てて送り、合計が 100 でない行・当てられない行は 0。Laminar の Sprint 14 の PBI で行が無いのは 1 件（後から足した PBI）。Sprint 14 の写し（12/13 に自動で写った、重みなし）は変わらず、開始の値に重みのある PBI は 16 件。

### レビュー用まとめの反省・残った理由（2026-12-13）

- 今のボードに、bot が読むだけの `GET /bot/scrum/review-notes?sprint=N` を足した（合言葉の検査は `/bot/scrum` と同じ。無ければ 404、違えば 401。書き込みの道は無く、`/api/scrum` には置かない）。中身は画面のレビュー用まとめと同じ観測 DO の `GET /api/review-notes` で、公開範囲も DO が確かめる（見えない Sprint は 404 `sprint_not_found`）。返す形は `{ok, sprint, notes: {[field]: {text, revision}}}`。
- 同期の 7 番目で、Sprint ごとに Laminar の `school_review_notes`（`POST /api/school/review/notes`、junhat6/laminar#30）へ写す。good・change はそのまま、`reason:scrum-<記録の id>` は `reason:<ideaboost_ref>` に直す（Laminar にその Task があるときだけ）。GitHub が正本だった頃の理由（GitHub の項目の id）は直せないので、写さずに件数を出す。
- 今のボードにあって文が違う欄だけを、revision なし（上書き）で送る。Laminar にだけある欄（人が Laminar で書いたもの）は送らないので、消えも上書きもされない。空の欄は送らない（Laminar では空が「消す」意味のため）。今のボードで消した欄は Laminar に残る。
- 表は Sprint ごとの good/change/理由の件数・直せない理由・Laminar だけの欄・違う欄（中身の文は出さない）。違う欄があれば終了コード 1。今のボードに読み口が無い間（出す前）は写さずに進む。
- PBI の本文（デモゴールなどの見出し）は、取り込みの REST の `body` で毎回照らして写している（2026-12-13: 見出しのある PBI は今のボード 9・Laminar 9）。
