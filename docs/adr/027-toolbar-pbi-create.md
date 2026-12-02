# 027: ツールバーから付箋を経ずに PBI を作る

2026-12-02。#225。リファインメントで新しい PBI を足すとき、これまでは付箋を貼ってから「Issue に」（ADR 019）で種類を PBI に切り替える遠回りしかなかった。付箋の棚が無効な構成では PBI をボードから作れなかった。物差しの「ストーリーポイント（PBI）」「リファインメントでの優先順の並べ替え」の前段にあたり、その場で PBI を起こして SP・受け入れ条件まで続けて書けるようにする。

## 判断

- **入口**: ツールバーの「＋PBI」（`#pbi-create-open`）と `B`。付箋の Issue 化と同じ見た目の中くらいのダイアログ（`#pbi-create-dialog`）で、ボードを背後に残す。全画面の閲覧モード（#100）と、GitHub に接続していない表示（サンプル・未設定）では出さない。付箋の棚とは独立（`TEAM_NOTES_ENABLED` に依らない、ADR 025 の「＋タスク」と同じ）。
- **欄**: ADR 019 の PBI と同じ（タイトル・ユーザーストーリー・Why 必須、ユーザーに提供する体験・補足は任意、本文はサーバーが組み立てる）。Status（初期値は未整理）と、任意の **Sprint**（milestone）。Project は Project 3 に固定（選ばせない）。親・見積 h・担当者・SP は受けない。SP と受け入れ条件は作った後に詳細で書く（作成の要求に GitHub の書き込み段を増やすと、部分保存の段が増え、Project の SP 欄の公開範囲の確認も要るため）。
- **Sprint**: 付け替え（ADR 026）と同じく、このリポジトリの開いた milestone だけ。作る前に GraphQL で番号と state を読み、無ければ 400 `milestone_not_found`、閉じていれば 400 `milestone_closed` で作らない。milestone は `POST /issues` の同じ要求で付け、最後の読み直しで番号を確かめ、違えば部分保存の段 `milestone`。候補は詳細の Sprint と同じ `GET /api/milestones`（5 分使い回し）。初期値はボードの Sprint の絞り込み → 現在の Sprint → なし（作った PBI が今見ている範囲に入るように）。
- **経路**: `POST /api/pbi-drafts/<下書き ID>/issue`。下書き ID（`d_` + 英小文字数字 16〜32）は画面がダイアログの下書きごとに作り、本文の `draftId` と一致しなければ 400。本文は `{ requestId, draftId, title, status, story, why, experience?, notes?, milestone? }`。種類・親・付箋 ID・Task の欄・見積 h・担当者は 400 `invalid_fields`（黙って捨てない）。検証は `validatePbiCreate`（`server/note-issue.mjs`、欄の判定は `validateNoteIssue` に任せる）、作成・Project・Status・読み直しは `createFromNote` をそのまま使う。
- **直列化と二重作成の防止**: Worker は **下書きごとの MutationCoordinator**（`engineer-first/idea-boost:pbi-create:<下書き ID>`）へ転送する。明示 queue・requestId の記録・結果不明の fence は既存のまま。
  - 付箋と同じく **1 つの下書きから PBI は 1 件だけ**（`issued`）。同じ requestId の再送は受領を返し、別の requestId で押し直しても 409 `draft_already_issued` と前の PBI を返す。ボタンの押し直し・二重送信で 2 件目を作らないため。作れたら画面は下書きを捨て、次に開くと新しい下書き ID になる。
  - 作る前の Issue には番号が無いので、付箋 ID の代わりに下書き ID を鍵にした。1 つの DO に全員の PBI 作成を集めない（結果不明の fence が 1 件起きるとチーム全員の作成が止まるため、ADR 019 と同じ理由）。
- **公開範囲・枠**: 秘密の path・固定 host・Origin・公開範囲の確認は既存の書き込みと同じ。rate limit は入口の `public-write` に加えて、付箋の Issue 化・＋タスクと**同じ** `NOTE_ISSUE_LIMITER` を**同じ key**（public-temporary は `public-note-issue`、チームモードは `note-issue:<利用者>`）で数える。入口を増やして作成の枠を増やさないため。binding が無い構成では 503 で閉じる。`GITHUB_WRITES` 停止中は DO にも GitHub にも届かず 403。匿名・nonmember の扱いは付箋の Issue 化と同じ（public-temporary の間は匿名で作れ、チームモードは認証を通った利用者だけ）。App 権限は増やさない（既存の `issues: write`・`organization_projects: write`）。
- **画面の結果**: 作れたらダイアログを閉じ、ボードを静かに読み直してから、その PBI を表示中の PBI に足して（上位 N 件の表示で外にあれば、今の N 件にその 1 行を足した手動の選択にする）行の題へフォーカスする。読み直しに出ない（Sprint の絞り込みの外など）ときはその旨を通知に書く。部分保存はダイアログに番号のリンクと済んでいない段を文字で出し、同じ画面からは押させない。結果不明はその下書きからの作成を止め（開き直しても押せない）、GitHub の Issue 一覧へのリンクを添える。作られていなければ再読み込みしてから作り直す（新しい下書き ID になる）。自動では再送しない。

## 運用（結果不明の fence）

下書きごとの MutationCoordinator に結果不明の fence が残っても、止まるのはその下書きだけ（画面を再読み込みすれば新しい下書き ID で作れる）。GitHub の Issue 一覧で作られたかを人が確かめ、作られていれば GitHub 上で Project・Status・Sprint を直す。DO の記録を消す保守は要らない（その下書き ID は二度と使われない）。

## 採らなかった案

- **付箋を経由する**（棚に貼る → Issue に → 種類を PBI に）: 今の遠回りそのもの。付箋の棚が無効な構成では使えず、付箋 DO に PBI を作るためだけの付箋が残る。
- **作成時に SP・受け入れ条件も書く**: SP は Project の欄で、公開範囲の確認と書き込みの段が増え、部分保存の組み合わせが増える。受け入れ条件は本文の節で、詳細のエディターで書く方が長文に向く。作った行へフォーカスを移し、続けて詳細で書けるようにした。**SP は 2026-12-03 に下の追記（#240）で採った**（受け入れ条件は引き続き詳細で書く）。
- **1 つの DO（Project 全体）で直列化する**: 結果不明の fence 1 件でチーム全員の PBI 作成が止まる。
- **requestId ごとの DO**: ボタンの押し直し（別の requestId）を DO が止められず、2 件目ができる。
- **作成専用の新しい limiter binding**: 匿名で実 Issue を作れる枠が入口ごとに増える。wrangler 設定の変更も要る。

## 追記: 作成時に SP も決める（2026-12-03、#240）

採らなかった案のうち SP だけを採る。#216 の「平均ベロシティに収まる線」と U の「SP 未設定」の強調ができてから、SP の無い PBI はプランニングの線を止める（線より下を断定できない）ため、作った直後に別操作で SP を書き忘れる損が大きくなった。部分保存の組み合わせが増える懸念は、Task の見積 h（#194）と同じ形で抑える。

- ツールバーの「＋PBI」と付箋からの PBI（ADR 019）の画面に任意の「SP」（未設定 / 0.1・1・2・3・5・8・13、ボードの SP 入力と同じ尺度）を置く。SP を読める接続（`scope.storyPointsField === true`）だけで出し、未設定なら欄ごと送らない（今までと同じ要求）。Task には受けない（`invalid_fields`）。
- サーバーは、SP を選んだ要求だけ、**作る前に** SP の読み取りが有効で Story points の Issue field（49067031）が公開の数値欄かを確かめる。違えば作らずに断る（`story_points_unavailable` / `story_points_not_public`）。確かめられた理由で「作ったが SP だけ書けない」を起こさない。
- 作成・Project・Status の後に Issue field へ書き、書く直前にも欄を確かめ直す。書けたかは書き込みの応答でなく、詳細の SP と同じ `pointValue` で読み直して確かめる。合わない・読めなければ部分保存の段 `storyPoints`（画面では「SP」）に出し、自動で書き直さない。
- 経路（付箋ごと・下書きごとの DO、requestId の受領、結果不明の fence）、作成の枠、App 権限は変えない。SP の書き込みは詳細の SP と同じ endpoint・同じ権限。
- 付箋からの PBI と「＋PBI」は同じ部品（`web/task-plan.js` の `fillPoints` / `pointsBody`）で、片方だけ直して食い違わないようにする。
- 検証: `tests/pbi-create.test.ts`（尺度外・Task の拒否、書いて読み直す、選ばなければ欄を確かめも書きもしない、書けない構成では作らない、書けなければ部分保存で作り直さない）、`tests/browser/pbi-create.spec.ts`・`tests/browser/note-issue.spec.ts`（SP を読める接続だけで出る、Tab の順、送る本文、未設定・Task では送らない、部分保存の「SP」）。

## 検証

- `tests/pbi-create.test.ts`: 欄の形と種類・親・Task の欄・見積 h・担当者の拒否・下書き ID の食い違い、Sprint を作成と同じ要求で付けて読み直す・選ばなければ確かめも送りもしない、無い/閉じた Sprint では作らない、Sprint・Project の部分保存は番号と段を返して作り直さない、書き込み停止で GitHub を読まない、下書きごとの DO（同じ requestId は受領・別の requestId も前の PBI・記録に内容を残さない・部分保存の再送・結果不明の fence・形の誤りは記録しない）、Worker の DO 名・枠の共有・枠なしで閉じる・Origin・GET は 405・転送失敗は結果不明。
- `tests/browser/pbi-create.spec.ts`（1920×1080・2560×1440）: キーボードだけで開く（入力中の B では開かない）・必須欄・Enter で作らない・Tab の順・⌘/Ctrl+Enter で作る・送る本文・読み直して 7 件目の後の新しい行を表示範囲に入れてフォーカス・次は新しい下書き、Escape で閉じて下書きが残る・絞り込み中の Sprint が初期値、結果不明は再送せず開き直しても押せない、部分保存の表示と押し直し不可、全画面・未接続では出さない。
- 実 GitHub への書き込みはこの変更では行っていない（AGENTS.md: 実 Issue をテスト目的で変更しない）。本番での初回は、チームが実際にリファインメントで作る 1 件目で確かめる。
- 別 context の独立検証（2026-12-02）: 要修正 0・軽微 3。直したもの: 作成前に始まった自動の再取得を使い回すと新しい行が見つからず「表示範囲に入らない」と誤って知らせた（1 回だけ読み直し、文言を「まだボードに出ていない」に）、絞り込み中の Sprint が閉じていると黙って「Sprint なし」になった（理由を Sprint の下に出す）、作成中に届いた Sprint 候補を捨てていた（作成が終わったら反映する）。
