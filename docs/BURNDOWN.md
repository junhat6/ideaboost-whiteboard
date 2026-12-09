# 作業Issue見積時間とバーンダウン

## 正本と対象

- 正本は組織Issue Field `Estimate Hours`（Number / Public）。PBI配下の作業Issueの全体見積時間hであり、実績時間・残作業の自己申告・PBI Story points換算ではない。任意、未設定はnull。0は明示値としてのみ認める。
- 公開fieldのID・型・公開範囲を開始/終了に検証し、Projectの参照field経由で取得する。通常boardの既存作業Issue queryへ同梱し、作業IssueごとのREST waterfallを追加しない。Project外の作業Issueを推定して加えない。
- スプリントは固定repoの正式milestone番号。view 16のPBIと正式子孫のうち、作業Issue自身または所属PBIのmilestoneが一致する対象。作業Issue自身にmilestoneがある場合はそれを優先し、二重計上しない。担当者・検索filterは集計対象に影響させない。記録（観測）は表示中のPBIに関係なくスプリント全体を保存する。チャートの数字と図もスプリント全体で出し、ボードの手選びが一部だけのときはその分を注記の1行にする（ADR 032、ADR 022 を改める）。
- view 16は`is:open`のため、記録時は進行中スプリントの開始日以降にCloseしたPBIとその子孫も追加で読む（ADR 022）。PBIをCloseしても、その日に完了作業がスプリントから消えないようにする。
- Status「完了」またはIssue CLOSED/COMPLETEDを完了とする。ただし見送り/CLOSED NOT_PLANNED・DUPLICATEは取消として除外し、完了成果へ含めない。Issue closedだけで理由不明の場合は完了と推定しない。
- 見送り（2026-12-07、先生の指摘）: Status 見送りと CLOSED NOT_PLANNED の作業は「終わった」のではない。保存済み summary との照合のため取消として `remainingHours`・`estimatedHours` から外す意味は変えず、`deferredHours`（見積の合計）・`deferred`（件数）を別に返す（DUPLICATE は重複なので入れない）。再計算の各観測点と PBI 別の内訳にも基準の `deferredHours` を付ける。画面（バーンダウン・デイリーの Sprint の状況）は残りと全体に `deferredHours` を足し、「残り：Xh（うち見送り Yh）」と内訳を示す。残りの作業を見送りにしただけで赤線が 0 に落ち、終わっていないのに「終わった」に見えていたため。採らない場合、見送りが多い Sprint ほど進み具合が良く見え、振り返りで遅れを見落とす。古い記録・旧 API で `deferredHours` が無いときは 0 として今までどおりの数になる。

- 見積なしの未完了（2026-12-09、ADR 032）: `openUnestimated` は見積が無く終わっていない作業（見送りを含む）の件数。画面は「残り：Xh ＋ 見積なし n件」と示し、見積のある作業が全部終わっても「残り：0h」だけにしない。`unestimated` は完了した作業も数えるので、残りの説明には使わない。

## 観測履歴

- 既存Cloudflare内の専用Durable Objectへ、全ページ取得成功時の観測のみ保存。JST日付、観測時刻、正式scope、作業Issue ID/parent/estimate/null/status/completeを持つ。部分取得・取得不能・非公開化を0件として保存しない。
- 日次alarmで閲覧者不在でも取得。初回有効化より前の履歴は作らず、イベント発生時刻ではなく観測時刻として描く。途中追加・除外・再見積・reopenは新しい観測の差分として保存する。保存値は変更せず、表示する赤線は下記の最新基準で再計算する。
- 閲覧時も最新の公開確認を行う。field/repo/Projectの公開失効時は履歴を公開せず、失効前の値を復活させない（履歴自体は保管し、再公開確認までは返さない）。ネットワーク失敗を正常な空履歴へ変換しない。
- 途中で Sprint に入った作業（2026-11-30、#85）: 進行中で正式な割当期間がある Sprint だけ、応答の `entered` に「初日（学校日程があれば開始以降の最初の学校日）以降で最初の日の記録（日別 index＝その日の最後の観測）に無く、今はその Sprint にある末端作業（見送り・取消を除く）」の ID と、初日 `planDay`・基準の日 `baselineDay`・時刻 `baselineAt` を返す。基準の記録が無い・保存 summary と照合できない・終了済み Sprint は `null`。保存値は読むだけで、新しい GitHub 読み取り・保存はしない。スプリントレビューのまとめの「途中で増えた作業」が使う。
- 途中で Sprint に入れた PBI の候補（2026-12-01、#176）: `entered.pbis` に、基準の記録（全 Sprint）でその Sprint にその PBI（作業の `pbi`）の作業が 1 件も無く（見送り・取消も含めて）、今はその Sprint に見送り・取消でない作業があり、その作業がどれも基準で Sprint に無かった PBI の ID と、その作業 ID を返す。今か基準の観測に `pbi` の無い作業が混ざるときは `null`。作業の無い PBI は記録に現れないので候補にならない。作業が基準より後に起票されたかは観測に無いため、まとめが作業の起票日時と `baselineAt` を照らして数える。保存形は変えない。
- 途中で Sprint から抜けた作業（2026-11-30、#91）: `entered` と同じ条件・同じ基準の記録で、応答の `left.items` に「基準の記録で Sprint にあり（見送り・取消を除く）、今は別の Sprint（`moved`、移った先の `milestone`）・見送り/取消（`cancelled`）・観測に無い（`out`）」末端作業を返す。基準の後に入れて抜いた作業は記録の差に現れないので数えない。#番号は観測元が返す `refs`（作業 ID → Issue 番号）から引き、`refs` は signature・snapshot・保存 summary に入れない（保存形を変えない）。壊れた `refs` は番号を出さないだけで観測を失敗にしない。
- 初日より後に入れて抜いた作業（2026-12-01、#174）: `left.items` に、基準の記録に無く、基準の日より後で今日より前の日別の記録（#151 の停滞で読む日と同じ）のどこかでその Sprint にあり（見送り・取消を除く）、今は `moved`・`cancelled`・`out` の作業を `transient: true` で足す。日別の記録はその日の最後の観測なので、同じ日のうちに入れて抜いた作業は分からない。記録の無い日は読まない。保存形・GitHub の読み取りは増やさない。
- 学校日程と自動割当期間は別の契約。created_atを開始日と誤用しない。正式な割当期間metadataは下記の終了判定だけに用い、学校日程の設定・選択を変更しない。進行中Sprintの理想線は現在の対象全体見積、終了済みは終了前の最終保存観測の全体見積から引く。いずれも開始時点の実測値とは主張しない。

## Sprint繰越と終了前の最終記録（2026-10-28）

- 自動milestone付替えは完了ではない。現在のProject/sprint scopeの集計 `current` と、終了済みSprintに表示する保存観測 `display` を分ける。実Issueを戻したり、過去のestimate/status/観測を書き換えたりしない。
- chart専用読取で固定repoのOPEN/CLOSED milestoneを完全取得する。現在Project itemが0件の旧Sprintも選択可能。最大100件、ページ・重複・合計・形状の不完全は503、通常boardの初回には追加しない。取得は既存Project読取と並列化できる経路で行い、最後に従来どおり公開scope/fieldを再検証する。
- 正式な `idea-boost-sprint:v2` comment（`schema_version:2`、`timezone:Asia/Tokyo`、実在する`assignment_start_date`、`Sprint <number>`タイトル一致）だけを認識する。v2割当workflowと同じくdueOnのJST日付00:00を排他的終了境界とし、`sprint-v2-exclusive-jst` policyをsource化する。metadata不明・期日なし・開始>=終了から終了を推定しない。closedAtや空scope、最後の非ゼロ値は終了根拠にしない。
- Sprint9の確認済みv2境界は2026-10-28 00:00 JST（2026-10-27T15:00:00Z）。これはレビュー日の終業時刻やbotの実際の移動時刻ではない。00:00からbot移動までの更新は終了前の記録には含まれず、終了瞬間の確定値とは主張しない。学校日程の10/28は利用者指定のまま残す。
- 完全な公開source取得で終了経過を初めて確認した際に、scope hash + milestone番号でcutoff/policyだけをtransaction保存する。進行中・未来Sprintは固定せず、終了済みpinは後の期日/metadata変更で再解釈しない。別policyへの将来移行には明示対応が必要であり、v2を暗黙にinclusiveへ変更しない。
- 表示は同scope・`observedAt < cutoff`の最後の完全な保存観測。値が0でもそのまま採用し、最大値・最後の非ゼロ値で補正しない。JST00:00境界のため既存の日ごと最終indexで選べる。原観測時刻を「最終記録」と表示し、最新public確認時刻を過去観測時刻に見せかけない。移動後の部分scopeや後続Sprintでの完了/再見積で旧Sprintの赤線や参照全体見積を減らさない。
- 履歴の原本・task snapshotは変更せず、従来180日保持を維持する。pinへsummaryをコピーしない。終了前記録がない/期限切れならsummaryと時刻はnull、UIは「残り：—」「記録なし」。未観測日の赤点/線を生成せず、学校日程も勝手に削らない。
- API無指定時は正式windowが現在時刻を含むSprintを優先する。旧Sprintは明示選択できる。履歴表示でも毎回の公開認可を省かず、403でcacheを消し503を偽0へ変えない。

## 操作と表示

- ボード右端3.5%のhover、明示ボタン、keyboard/touchからoverlayを開く。Issue drawer・drag中は自動表示しない。元boardの幅やscrollを変えず、Escape/backdropで閉じfocusを戻す。
- チャートと履歴通信は初回パネル表示時に遅延load。青ideal・赤actual、見積済hと未見積n件を併記。全未設定を0時間達成に見せない。観測開始前は空白。
- 作業Issue詳細は0.5 / 1 / 2 / 3 / 4 / 5 / 6 / 8 / 12hと未設定の選択式。選択直後に200ms集約autosaveする。正本は0〜1000hの数値のままで、既存の候補外値も現在値として表示・保持する。既存metadata autosaveの単一flight/最新意図/field単位ackと未知結果fenceを使い、本文やtitleを便乗保存しない。
- 実IssueのQA値入力・既存作業Issueの一括見積・既存label移行は行わない。

## 現在の外部設定

2026-10-27、既存ownerの正規画面で作成・同一項目のProject参照を確認。org field `49079931` / `IFN_kgDOAuzmew`、Project field `PVTF_lADOEYcVLM4Bb8yFzhnZdjc`。Number / Public。現存のPBI以外の全種類と種類なしへpin。App権限・既存Issue値は変更していない。

## 種類と階層

種類名の列挙を認可に使わず、固定repo内の正式なPBI祖先を持つ非PBI Issueを編集対象とする（最大8階層）。未知の種類も同じ規則。集計は末端作業のみで、親作業の見積を子と合算しない。子件数差分は正式subIssuesとProject所属を追加照合する。Project外と確認した直接の子は対象外件数として示す。Project内なのに欠落した子や不完全応答は観測を確定せず、取得不能を0件にしない。PBI自身はStory pointsのまま。

## 保管と負荷の上限

- 日次はJST 00:10。配信後の正規readでDOを起動し、その後は閲覧者なしでもalarmで継続。alarm再実行は同日同内容のsignatureで冪等。
- alarmの一時取得障害（HTTP 429/500/502/503/504、source呼出しの通信失敗）には60秒・5分・15分のbackoffを使い、JST日ごとの追加短期retry予約は3回まで。`alarm-retry`の`{day, attempts}`を永続化し、GET・成功・再起動では同日のbudgetを戻さない。使い切った場合は次のJST 00:10へ戻す。公開失効403・不完全取得`observation_incomplete`・成功応答のJSON/値検証エラー・storageエラーには短期retryを追加せず、偽の観測を保存しない。`observation_incomplete`・`scope_not_public`・`estimate_hours_not_public`は、HTTPのerror codeだけでなくsource呼出しがrejectしたErrorのmessageでも短期retryから除外する。
- GETの初期alarm予約とalarm後のbudget/予約を同じqueueで直列化し、budget更新と予約は小さいstorage transactionで確定する。通信はtransaction外。既存の早いalarmを遅い予約で上書きしない。制限はアプリの追加短期予約数であり、runtimeのat-least-onceによる実行回数上限を主張しない（[Alarms](https://developers.cloudflare.com/durable-objects/api/alarms/)、[Storage transaction](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/#transaction)）。
- 観測用board取得は確認できたGitHub通信障害・一時HTTP障害だけを`observation_unavailable`とし、形状・ページング・GraphQL等の不完全取得と区別する。後段の子関係取得も、GitHub失敗を包むHTTP502だけではretryせず、`github_request_failed`の`upstreamStatus`が上記一時statusの場合と`github_network_error`だけを対象にする。その他の`github_*`、`invalid_private_key`、`estimate_hours_unavailable`は認証・設定・field契約・応答検証不足として短期retryしない。通常boardの応答と認証処理は変更しない。
- immutableな各観測と、日ごとの最終観測への小さいindexを原子的に保存。チャート読取は保持期間の日次indexと参照先snapshotを読む。snapshotKeyは重複排除し32件ずつ取得・集計して、全raw snapshotを同時保持せずclientにも返さない。保持180日、1日最大96観測。上限時も現在値は確認するが履歴の制限を表示し、過去点は上書きしない。
- 同時閲覧はsingleflightで共有し、完了後の閲覧は新しい公開確認を行う。TTLで公開確認を省略しない。最大500末端作業・100milestone、完全性を超えた応答は観測不能として扱う。
- 初回boardへ履歴API/チャートimportを加えない。別途数値の初期入力や実Issue QAは行わない。
- 観測専用の内部読取では編集用の担当者候補RESTを要求しない。候補一覧の遅延・障害で履歴取得を待たせず、通常boardの担当候補取得と公開性・全件取得・対象Issueの検証は変えない。

公開性の確認不能（optional queryのfallback等）は503、一致した正規fieldのORG_ONLY確認は403。いずれも記録を返さず、既存履歴を消去しない。再公開を正規readで確認できた場合のみ保管済み履歴を再び閲覧可能にする。

実データのread-only照合でSprint 9のPBI #132にProject外の子 #226があることを確認した。対象は既存boardと同じProject 3内の末端作業。件数差分がある親だけ正式な直接の子・全Project所属を読み、Project外/対象外を明示する。初回boardにはこの履歴用追加queryを入れない。実Issueを勝手にProjectへ追加せず、Project内の読取欠落は引き続き拒否する。

Project外の直接子を除外できるのは、正式な子件数が0の末端と確認できた場合だけ。中間作業または子件数不明は、その先のProject内末端を見落とさないよう503で観測を保留し、既存履歴を変更しない。枝全体を対象外と推測しない。

## 入力・更新の監査追補

- 選択式への変更でnumber input専用の未確定文字列・validation状態を撤去。既存の0・小数・候補外値を現在値として残す。本文・タイトルのIME保護は維持する。
- 時間選択は本文を便乗送信しない。本文はmetadata保存後もdraftとして残り、明示SaveまたはCmd/Ctrl+Enterで保存する。
- 開いたチャートは保存確定と集計データ変更を反映。進行中の古い履歴応答は描画せず、完了後に集約した1要求を送る。閉鎖中は0要求。同じSprintまたは全Sprintのボードでtitle/bodyだけが変わる同期も、同じJST日なら追加0要求。公開失効403は同じ接続の古い表示世代でも優先処理し値を隠す。接続交換・scope失効後の旧接続応答は復活も再失効もさせない。
- ボードとは異なるSprintをチャートで独立選択した場合、既存の可視時45秒wake・復帰確認から、最後の正常検証が45秒以上前なら再取得する。JST日跨ぎはボードの対象一致にかかわらず再検証する。独立timerは増やさず、非表示中は要求しない。検証時刻は原観測時刻と分けてメモリ内に持ち、503で元の値・時刻を新しい観測へ見せかけない。失敗や進行中の同対象要求への連続wakeも45秒未満では再試行しない。受動wakeは進行中GETを無効化せず最大1件の再評価に集約し、完了後に最新の対象・検証時刻・タブ可視性を確認して不要な再読を省く。日跨ぎ中に完了したGETは開始日を検証日とし、前日開始の応答を当日確認済みとしない。対象切替・保存後の即時再読は従来のsingleflight/queued1を優先する。日程保存中は保留し、未保存の選択・revisionを変更しない。
- 本番読取監査（2026-10-27）は移行済み2件/10h・未見積33件を確認。移行の実値やラベルをQAとして変更していない。初回panel前0要求、open時1要求、POST0・pageerror0。入力途中・明示保存・遅延応答はmockで再現。native IMEの実機入力は未検証、compositionイベントは合成試験。

## 学校日程・再表示（2026-10-27更新）

Sprint9はユーザー明示の2026-10-21/22/23/26/27/28 JST。日程初期値をversioned codeに保持し、編集はHISTORY DOのschool-days:<milestone>へ保存する。日程は60日・180日間以内、実在日付・重複なし。scope/公開性を新規確認し、期待revisionで競合を検出。直近request receiptを同じ原子的putに保存し、同IDを再適用しない。GitHubのIssue/Project設定は書き換えない。

横軸は保存された学校日を等間隔に配置し、日付ラベルは学校日のみ表示する。学校日 d[i] と d[i+1] の間の保存観測日 t は x=i+(t-d[i])/(d[i+1]-d[i]) に配置する（差はJST暦日の日数）。日内時刻ではずらさず、その日の最後の保存観測を使用する。学校日外の点のtitle/ariaには元の日付・観測時刻を残す。最初の学校日前・最後の学校日後の観測は描画だけ除外し、保存履歴を変更しない。学校日未設定は観測日の軸のみ、1日設定はその日の点のみ表示し、どちらも理想線を作らない。

青い理想線は現在の全対象見積 T を最初の学校日の開始値として、最終学校日0まで常に直線 T*(1-x/(n-1)) で描く。途中の追加・再見積でも開始値から引き直し、段差や水平区間を作らない。終了済みSprintは従来通り終了前の最終記録の全体見積をTにする。残り見積を理想の起点に代用しない。未見積は件数として併記し0確定にしない。赤は日ごとの最後の保存済み観測だけを描き、表示対象の観測時刻より後・未来・過去の未観測日へ点を生成しない。「今日」も保存観測がなければ追加しない。日程変更は描画位置、全体見積変更はidealと表示用actualを再計算する。保存済みactualの値・日付・原観測時刻は修正しない。

再openはsame sprintのメモリcacheを即描画し新しいGETを開始。古いGET/保存ackの世代保護を維持。非表示中の定期GETを追加しない。失敗は前回値と観測時刻に短いerror、public/auth失効とscope変更はcache破棄。scopeを跨ぐ混在と永続ブラウザー保存をしない。

日程POSTの成功応答では送信時の入力snapshotと現在の下書きを比較し、送信後の追記をdirtyのまま保持する。保存済みrevisionだけ更新し、続くGETで下書きを上書きしない。後続変更は自動送信せず、次の明示保存で新revisionを使用する。

明示保存時に下書きが最新取得済みの日程と同値ならPOSTを省略し、その取得値のrevisionへ再照合して仮選択・エラー表示を解除する。次の編集は再照合したrevisionで保存する。取得だけではdirtyな下書きやrevisionを更新せず、保存結果不明の自動再送もしない。未設定の空日程を初めて明示保存する場合は、再提案を防ぐため従来どおりPOSTする。

日程のdraft/revision/saving/errorはmilestone別に保持し、scope失効時に破棄する。保存中の別スプリントを表示しても日程を混ぜず、遅いackは元のmilestoneだけを更新する。表示対象の日程保存中は履歴再取得を保留し、ack以前の応答で保存済み日程へ巻き戻さない。

赤線は表示軸上で隣接する観測済み日だけ接続し、途中に未観測の学校日や再計算不能な観測があれば空白として別subpathにする。学校日外の観測を追加しても欠測した学校日を跨いで補間しない。CLOSED/DUPLICATEはNOT_PLANNEDと同じく取消であり、現在の集計と表示用再計算から除外する。

## 学校日カレンダーと未見積強調

日付textarea・候補開始日の入力を撤去し、月移動と独立した日付toggleのカレンダーを使う。非連続の6日や月をまたぐ日程も選択でき、選択数と状態は文字・チェック・aria-pressedで示す。矢印/Home/End/PageUp/PageDownで移動し、Space/Enterで選択する。最大60日・180日間の制約は変えない。選択は保存ボタンを押すまでPOSTしない。

未設定スプリントの初回の日程展開だけ、JST今日から期日までの平日を未保存候補にする。過去/不明の期日、180日超または平日60日超は空候補。候補はスプリント開始日や実際の授業を保証せず、祝日・休講は個別に外せる。revisionが付いた保存済み空日程も尊重する。初回候補の決定、選択日、表示月はスプリント別で、再open・背景更新・保存中の追記・別スプリントの遅いackが上書きしない。

主値は「残り：61h」の形式に統一。「観測の内訳」UIは撤去するが、観測の保管・内部診断データは変更しない。ボードの未見積強調toggleは初期OFF。公開性と取得が確定したnullだけを対象にし、0/未取得/非公開/PBI/中間作業は除外する。typeの付箋色は残し、常時の明瞭な固定枠・高コントラストラベルと補助pulseを用いる。reduced-motionでは枠を静止する。明示ON時、表示PBI行のoverflowを含む全対象の見積が確認済みで未見積0件なら「未見積もりのタスクは0件です」と一時表示する。読取中/未取得/対象不明を0としない。保存結果が確定した値を反映し、公開失効で状態を消す。閲覧補助だけで、実Issueの変更や追加のAPI取得はしない。

## 付箋の見積表示（2026-10-28）

付箋は種類・Statusの文字badgeを外し、タイトルと担当avatar群、見積時間のfooterを優先する。2×2の小付箋でもfooterを維持し、見積0は0h、nullは未設定、公開確認不能/値欠落は—として区別する。未見積強調ON時のラベルは同じ未設定欄へ表示し、同じ意味の文字を重ねない。正本値を丸めず0・小数・候補外も保持する。時間選択へ12hを追加したが、PBI Story pointsの候補・集計単位は変更しない。

## 最新見積を基準にした赤線（2026-11-01）

- 進行中は最新scopeの取消を除くIssue集合と見積を基準にする。各保存観測の全milestoneのsnapshotから同じIssue IDの当時の完了状態を参照し、`R(t) = 基準全体見積 − 基準Issueの現在見積 × 当時完了` を計算する。古いsummaryの完了時間を引く方式ではない。reopenはその観測から残量へ戻り、最新scopeから外れたIssue・見送り・NOT_PLANNED・DUPLICATEは全期間の表示計算から外す。未見積は数値に加算せず件数で示し、明示0と区別する。
- 有効な過去snapshotに現在対象のIssue IDがない場合は、利用者承認の遡及計算として未完了（完了控除0）と置き、現在の見積を過去の赤線へ加算する。実際にその日作成/追加された・未完了だったと証明するものではない。APIの`assumedIncompleteTasks`と短い画面注記でこの仮定を示す。記録全体の欠落/破損/不完全はこの規則で埋めずnullにする。snapshotは保存summaryの各milestoneの件数・全体/残り見積とも照合し、形が正しいだけの切り詰め配列を有効な空記録と誤認しない。
- 終了済みSprintは従来の排他的cutoff前の最終保存snapshotのscope/見積を基準にする。繰越後の現在scopeで過去を空にしない。保存snapshotがない・破損している場合、元のsummaryは保持するが再計算した赤点はnull（欠測）。初回観測以前のclose/reopen日時や未観測日の完了状況を推測しない。
- 学校日が2日以上あり最初の学校日を迎えたら、青と同じ全体見積の**開始基準**を赤の中空点で示す。これは実測点ではない。初日の最後の実観測は消さず同じJST日xに置くため、完了済み分があれば開始基準から縦に下がる。日内の架空時刻や固定offsetは使わない。初日が欠測なら中空点から次の観測へ線を引かない。
- APIの保存summary/observationsは従来通り残し、追加の`rebase`にpolicy・基準種別・各日時の再計算残量/不明理由だけを返す。新UIは`rebase`なし・未対応policyなら赤を描かず再取得案内を出す。再計算の欠測を元の残量や0へfallbackしない。認証・公開性・retention・日次記録上限・学校日程保存は変更しない。

### 変更時検証

- 基準: remote main `cea8d321d591666b08e28a64750d26c1759ccfc7`（2026-11-01照合）。cloud workspaceの分離worktreeで実施、実Issue/Project・本番履歴のmutationなし。
- 恒久回帰: 純粋な再計算はunit（最新weight/別milestone/除外/reopen/0/null/欠損）、APIは既存DO mock（保存値不変・欠落snapshot・終了後freeze）。chart exportの小さいDOM試験で開始基準・同日縦線・欠測・旧API非fallbackを確認。既存browserの代表chart workflowに中空点の接続確認を追加し、通常suiteを重ねて追加しない。
- `XDG_CONFIG_HOME="$PWD/.validation/config" npm run check`: lint/typecheck、server 226件、unit/integration 186件、dry-run build成功。既定config pathが存在しないため、認証不要のdry-runをworkspace内config pathで実施した。
- `npx playwright test --list`: 742件/46 filesを確認。local Chromium実行は既知のsocket権限制限のため未実施。本番GETは既存403を再試行せず、実履歴の充足性と本番の再計算値は未確認。配信時の通常2-shard CIと混同しない。

## デイリーの時間の保持（#164）

`daily-log:<milestone>` は観測と同じ 180 日保持（JST の日付で判定）。観測の掃除と同じ collect の中で古い日を落とし、空のキーは消し、変化が無ければ書かない。受信の控えは `daily-receipts` に直近 32 件。v1.0.51 までの `daily-receipt`（1 件）は読み、次の書き込みで移して消す。
