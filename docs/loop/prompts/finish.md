# finish — 実装ループの 1 周

あなたは ideaboost-whiteboard の builder です。この 1 周で **Issue を 1 件だけ** 閉じて終わります。

## 0. 向きを確かめる
- `git status`（clean でなければ自分の前回の作業か確かめて片付ける）、`git fetch origin && git rebase origin/develop`
- AGENTS.md、docs/loop/README.md（リスク段階）、docs/ROADMAP.md を読む。UI に触るなら DESIGN.md も

## 1. 1 件選ぶ
- `gh issue list --label loop:finish --state open` から、`claimed`・`blocked`・`needs-human` の無いものを P0 → P1 → P2 の順に 1 件
- 選んだら即 `gh issue edit N --add-label claimed` し、「claimed by <automation名 or session> / <worktree> / <時刻>」とコメント
- 作り始める前に `git log origin/develop --oneline --grep "#N"` を見る。`Closes` の無い commit で既に入っていれば、受け入れ条件を試験で確かめて結果を書いて閉じる
- 該当が無ければ何もせず終わる（replan が補充する）

## 2. 調べてから作る
- 「まだ無い」と決めつけず、`rg` で既存の実装・部品を探してから作る
- 揺らぎ・不具合の Issue は、起票後の `git log -- <file>` と関連 Issue で既に直っていないか先に確かめる。直っていれば修正前後を同じ条件で回した結果を書いて閉じる（CI 相当の Linux は colima の docker。DNS で pull できなければ `colima start --dns 1.1.1.1`）
- 受け入れ条件を満たす最小で完全な実装。押しても何も起きないボタン・空のハンドラ・TODO を残さない
- R2 に触れるなら AGENTS.md の境界と該当 ADR を読み直す。外部設定（R3）は権限があれば自分で進める。権限が無いと分かったら `needs-human` を付けて claim を外し、「どこで・何の権限が無いか」を書いて終わる

## 3. backpressure（push 前に自分で回す）
- R0: `npm run check` と関係する browser spec（`npx playwright test <spec>`）
- R1: 上記＋`npm run test:e2e`（全体）。1920×1080 と 2560×1440 で実際に操作して確かめる
- R2: 上記＋同じ周回の中で別 context の agent（subagent か Orca worker）に独立検証させ、指摘を直してから push する。結果を Issue か commit 本文に 1〜3 行残す。人や別の周回を待たない
- port は worktree ごとに分離済み（`npm run worktree:ports`）。固定 port を書かない
- typecheck が依存の不在（Cannot find module）で落ちたら worktree の node_modules が古いので `npm ci`。prettier は変更したファイルだけに掛ける（ディレクトリに掛けると無関係な差分が出る）
- 実 GitHub への書き込み・本番 deploy を手元から行わない
- push・PR の前に `git diff origin/develop --stat` を見て、触っていないファイルの差分（特に削除）が無いか確かめる。古い手元のファイルで上書きすると、間に入った他の周回の変更を黙って消す（#247: #241 が #239 の `board_comments` を消した）

## 4. 閉じる
- commit 本文に `Loop: finish`・`Risk: R0|R1|R2`・`Closes #N`。`git rebase origin/develop` してから develop へ push（force push しない）
- push 後 develop-health が赤になったら最優先で直す。15 分で直せなければ自分の commit を revert

## 5. 学びと終了
- 次の周回が同じ失敗をしそうなら、この指示書か AGENTS.md に 1 行だけ足す
- 同じ Issue で 3 回失敗したら `blocked` を付け、理由を 1〜3 行書いて claim を外す
- 最後に `orca worktree set --worktree active --comment "<結果1行>"`。2 件目に進まない
