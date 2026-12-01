# 026: 詳細画面で PBI・タスクの Sprint（milestone）を付け替える

2026-12-02（#186）。スプリントプランニングで「この PBI・タスクを今の Sprint に入れる／次へ回す」は GitHub の milestone を付け替える作業だが、ボードは milestone を読むだけで、最後に GitHub を開いて 1 件ずつ直す必要があった。

## 判断

- **入口**: PBI・タスクの詳細の右欄「Sprint」。親 PBI の付け替え（ADR 024）と同じ native `<select>`（「Sprint なし」と開いた milestone）と「変更する」ボタン。選んだだけでは送らない（取り違えた選択で実 Issue の Sprint を変えないため）。
- **何を書くか**: `PATCH /repos/{owner}/{repo}/issues/{n}` に `{ milestone: 番号 | null }`。既存のタイトル・本文の更新と同じ REST で、追加の権限は要らない（既存の `issues: write`）。本文・タイトル・担当者を便乗して送らない。
- **付け替え先の範囲**: このリポジトリの開いた milestone だけ。送る直前に GraphQL で番号と state を読み、無ければ 400 `milestone_not_found`、閉じていれば 400 `milestone_closed`。対象の Issue は他の項目と同じ書き込み範囲（Project 3 にある、または PBI の子孫。Project 外の作業は `assertWorkScope`）。
- **競合の検出**: 画面は開いたときの milestone 番号（なしは `null`）を `expectedMilestone` として送る。開いたときの値が読めない形なら送らない（fail closed）。サーバーは revision・raw Status・fingerprint の既存の前提に加え、milestone を読み込み時と送る直前（SavePreflight）の 2 回照合し、違えば書かずに 409 `conflict`。他の項目と同じく原子的な CAS ではなく、照合から PATCH までの 1 要求分の窓は残る（正本の GitHub の履歴に残る）。
- **部分保存・結果不明**: 送った後に読み直し、milestone 番号が付け替え先と一致したときだけ成功。通信エラー・読み直しの不一致は ambiguous として返し、自動で再送しない。
- **直列化**: 既存の `POST /api/issues/<番号>` と同じく Issue ごとの MutationCoordinator（明示 queue・requestId の永続記録・結果不明の fence）を通す。milestone は Issue の属性なので Issue 単位の直列化で足りる。
- **候補の読み取り**: `GET /api/milestones`（問い合わせ文字列なし）。現在の Sprint と同じ milestone 一覧の読み取りを使い、開いたものの番号・題・期日だけを返す。公開範囲は前後で `assertPublic` により確かめる。詳細を開いたときに後読みし 5 分使い回す。ボードの読み取りには足さない（全員の読み込みを 1 クエリ重くしないため）。
- **反映**: 成功後は手元の Issue の milestone を応答で直し、通常の静かな再取得で正本から作り直す。表示範囲・バーンダウン・レビュー用まとめの Sprint 判定は次の再取得から変わる。
- **出さないところ**: 全画面の閲覧モード（#100）、保存できない接続先（サンプル表示）。

## 追記: 未完了の子タスクも一緒に移す（#200、2026-12-02）

6 日で 1 スプリントなので、終わらなかった PBI の持ち越しは毎週ある。バーンダウンとレビュー用まとめはタスク自身の milestone で数える（ADR 022）ため、PBI だけ移すと未完了の子タスクが古い Sprint に残り、次の Sprint の数字から抜ける。

- PBI の詳細の「Sprint」に「未完了の子タスク N 件も一緒に移す」を出し、既定で選ぶ。対象は PBI と同じ milestone（なし同士を含む）にいる、Open で Status が ToDo・Doing・Wait の列にあたる子タスク（Done・見送り・Status 未設定は動かさない）。持ち越しの途中は、もう一度 Sprint を変えられないようにする（2 回の持ち越しが混ざると子タスクが 2 つの Sprint に分かれるため）。完了した作業は終わった Sprint の実績として残す。
- サーバーの経路は増やさない。PBI の付け替えが成功（読み直しで一致）してから、子タスクを 1 件ずつ、前の 1 件の成功を確かめて既存の `POST /api/issues/<番号>` で送る。前提は送る直前の手元の値で作り、その間に Sprint・Status が変わった子タスクは送らない。
- 1 件でも失敗・結果不明・保存中に当たればそこで止め、後ろは送らない。何件移してどこで止まったかを知らせ、止まった Issue は既存の「保存を確認」に出る。自動再送しない。
- 一括の API（1 要求で複数 Issue を書く）は採らない。Issue 別の直列化（ADR 002）と結果不明の fence を Issue ごとに保つため。代わりに N 件分の往復がかかる（1 PBI の子タスクは多くて十数件）。

## 試験

`server/milestone-move.test.mjs`（形の検証・PBI とタスクの PATCH の形・なしへの付け替え・2 回の前提照合・closed/存在しない milestone・範囲外・結果不明と二度書きしない・候補の読み取り）、`tests/browser/milestone-move.spec.ts`（キーボードでの付け替えと送る項目、なしへの付け替えと閉じた milestone を選べない、競合・結果不明で再送しない、全画面では出さない、子タスクの持ち越しを 1 件ずつ送る・外せば PBI だけ・途中の失敗で残りを送らない）。
