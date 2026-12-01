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

## 試験

`server/milestone-move.test.mjs`（形の検証・PBI とタスクの PATCH の形・なしへの付け替え・2 回の前提照合・closed/存在しない milestone・範囲外・結果不明と二度書きしない・候補の読み取り）、`tests/browser/milestone-move.spec.ts`（キーボードでの付け替えと送る項目、なしへの付け替えと閉じた milestone を選べない、競合・結果不明で再送しない、全画面では出さない）。
