# 023: PBI の優先順をボード上で並べ替える

2026-11-29（#38）。リファインメントで優先順を並べ替えるたびに GitHub Project の画面へ移っていた。ボードは共有手動順を読むだけだった（DESIGN.md「PBIの優先順」）。

## 判断

- **入口**: PBI 行の ▲▼（hover・focus のときだけ幅を取る）と、PBI の題の上で `Alt+↑` / `Alt+↓`。表示中の隣の PBI と 1 つずつ入れ替える。ドラッグは付箋の Status ドラッグと取り違えやすく、行全体を掴む誤操作が実 Project の順を変えるので設けない。
- **何を書くか**: `updateProjectV2ItemPosition`（Project 3 の共有手動順）。上へは「隣の PBI の直前の項目（タスクを含む）の後ろ」、隣が先頭なら `afterId` なし（先頭へ）。下へは「隣の PBI の後ろ」。表示していない PBI（マイルストーン外・手選択外）を挟んでいても、見えている隣と入れ替わる。数値「優先順位」など旧フィールドには書かない。
- **競合の検出**: 画面は表示中の PBI（Project 内のものだけ、最大 200）の順を `expectedOrder` として送る。サーバーは Project 全体を `POSITION ASC` で読み、同じ PBI を抜き出した順が `expectedOrder` と違えば動かさず 409 `conflict`。送った後に読み直し、入れ替え後の順になっていれば成功し、その順（`lanes`）を返す。GitHub が受け付けたのに順が違えば、同じ間に別の並べ替えが重なったとして 409 `lane_order_changed`（結果は確定しているので ambiguous ではない）。
- **結果不明**: 送信が通信エラー・GraphQL エラーなら読み直し、反映済みなら成功、未反映なら ambiguous。GitHub の 4xx は未反映が確定。自動で再送しない。画面は理由を告げ、「最新を取得」を案内する。
- **直列化**: Worker は `POST /api/issues/<番号>/position` を **Project 全体で 1 つの MutationCoordinator**（`engineer-first/idea-boost:project-order`）へ送る。AGENTS.md の「mutation は Issue ごとの DO」は Issue という資源ごとに直列化するための決まりで、共有手動順は Project に 1 つの資源なので、その単位で直列化する。Issue ごとの DO に載せると、別の PBI の並べ替えが互いの前提確認と書き込みの間に割り込める。明示 queue・requestId の永続記録・結果不明の fence は既存の coordinator をそのまま使う。fence はこの DO の並べ替えだけを止め、Issue の編集は止めない。
  - この DO の記録（requestId の永続記録、TTL なし・10,000 件）は Project 全体で共有する。1 押し 1 件なので、1 スプリント数十回なら何年も持つが、上限に達すると並べ替え全体が 503 `mutation_ledger_capacity` になる。結果不明の fence も並べ替え全体を止める（GraphQL のエラー応答も、確かめられなければ結果不明として扱う）。どちらも運用者が GitHub の順を確かめてから、Worker の DO 名を `project-order-v2` のように改める（記録は Issue の内容を含まないので捨ててよい）。
- **アーカイブ済みの PBI**: Project でアーカイブされた PBI は、子の親として「Project 外の親」の位置に補われ、`projectItemId` を持って表示されることがある。サーバーはそれを前提の比較から外し（毎回 409 にならないように）、動かす対象・隣にはせず 409 `lane_archived` を返す。上へ動かす `afterId` にもアーカイブ済みの項目は使わない。
- **境界**: 書き込み停止（`GITHUB_WRITES`）・Origin・rate limit（`public-write`）・public-temporary の公開範囲確認は既存の Issue 書き込みと同じ経路。追加の権限は要らない（`organization_projects: write` の範囲）。
- **成功後**: 画面はサーバーが読み直して確かめた順（`lanes`）で手元の行を並べ替え、再取得はしない。リファインメントで続けて押せるようにするため（読み込み中は並べ替えを受け付けないので、毎回読み直すと数秒ずつ待たされる）。他の人の変更は通常の自動更新で入る。共有の読み取りスナップショットは coordinator 経由の書き込みとして既存どおり無効化される。

## 採らなかったもの

- ピッカー（管理する PBI）での並べ替え: リファインメント中はボードを映したまま話すので、行の上で動かせるほうが早い。
- 任意の位置へ一度に移す API: 前提確認が複雑になり、1 つずつで足りる（6 行の画面で数回押せば済む）。

## 試験

`tests/lane-order.test.ts`（送る afterId・競合・結果不明・読み直しの失敗・重なり・アーカイブ済み・書き込み停止・公開範囲・DO の経由）、`tests/browser/lane-order.spec.ts`（▲▼ と Alt+↑/↓、送信中の抑止、待つ間に移った焦点を奪わない、競合の案内、6 PBI 表示）。

## 独立検証（R2、2026-11-29 同じ周回の別 context）

重大なし。要修正 3 件（アーカイブ済み PBI で毎回 409、応答時に焦点を奪う、Project 全体 DO の上限と fence の明記）と軽微のうち、公開範囲の停止・再接続後の ▲▼ の固着・送信中のページ移動の引き戻し・アーカイブ済み afterId・AGENTS.md の例外の明記を直した。
