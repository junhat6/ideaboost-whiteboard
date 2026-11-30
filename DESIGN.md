---
version: alpha
name: IdeaBoost Team Whiteboard
description: 白い作業面で日本語Issueとチームの進行を俯瞰する、静かで正確なデスクトップホワイトボード。
colors:
  canvas: "#f2f6fc"
  surface: "#ffffff"
  surface-soft: "#edf3fc"
  ink: "#182b49"
  muted: "#475569"
  line: "#c9d5e7"
  primary: "#3159c9"
  progress-complete: "{colors.primary}"
  focus: "{colors.primary}"
  selected: "#e8effc"
  input-border: "#7d8da8"
  raised: "#ffffff"
  avatar-fallback-bg: "{colors.selected}"
  avatar-fallback-ink: "{colors.ink}"
  primary-hover: "#2447a8"
  on-primary: "#ffffff"
  todo: "{colors.status-gray}"
  doing: "{colors.status-yellow}"
  wait: "{colors.status-orange}"
  done: "{colors.status-green}"
  status-gray: "#57606a"
  status-blue: "#0969da"
  status-green: "#1a7f37"
  status-yellow: "#9a6700"
  status-orange: "#bc4c00"
  status-red: "#cf222e"
  status-purple: "#8250df"
  status-pink: "#bf3989"
  progress-track: "#e7eefb"
  progress-pending: "#c0cfea"
  status-selected: "#e8effc"
  dark-progress-complete: "#8aa9ff"
  dark-selected: "#283b5e"
  dark-input-border: "#8394b0"
  dark-focus: "#a8b6ff"
  dark-primary-hover: "#c7d0ff"
  dark-progress-track: "#24324a"
  dark-progress-pending: "#596d91"
  dark-status-selected: "#303b49"
  note-yellow: "#FBDF7F"
  note-blue: "#9ECCFA"
  note-neutral: "#E7E9EE"
  card-ink: "#24292F"
  note-pink: "#fceef1"
  note-green: "#ecf5ed"
  error: "#a72a35"
  error-surface: "#fff0f1"
  dark-canvas: "#181b21"
  dark-surface: "#232730"
  dark-ink: "#eceef3"
  dark-muted: "#b7bfcc"
  dark-line: "#424b5b"
  dark-issue-state-open: "#7ee787"
  dark-issue-state-completed: "#bc8cff"
  dark-issue-state-closed: "{colors.dark-muted}"
typography:
  title:
    fontFamily: system-ui, -apple-system, BlinkMacSystemFont, Hiragino Kaku Gothic ProN, Yu Gothic, Meiryo, sans-serif
    fontSize: 18px
    fontWeight: 600
    lineHeight: 1.5
  editor:
    fontFamily: system-ui, -apple-system, BlinkMacSystemFont, Hiragino Kaku Gothic ProN, Yu Gothic, Meiryo, sans-serif
    fontSize: 16px
    fontWeight: 400
    lineHeight: 1.85
  body:
    fontFamily: system-ui, -apple-system, BlinkMacSystemFont, Hiragino Kaku Gothic ProN, Yu Gothic, Meiryo, sans-serif
    fontSize: 14px
    fontWeight: 400
    lineHeight: 1.6
  card:
    fontFamily: system-ui, -apple-system, BlinkMacSystemFont, Hiragino Kaku Gothic ProN, Yu Gothic, Meiryo, sans-serif
    fontSize: 12px
    fontWeight: 500
    lineHeight: 1.25
  label:
    fontFamily: system-ui, -apple-system, BlinkMacSystemFont, Hiragino Kaku Gothic ProN, Yu Gothic, Meiryo, sans-serif
    fontSize: 12px
    fontWeight: 600
    lineHeight: 1.4
rounded:
  sm: 4px
  md: 8px
  lg: 12px
spacing:
  xs: 4px
  sm: 8px
  md: 12px
  lg: 16px
  xl: 24px
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    typography: "{typography.label}"
    rounded: "{rounded.md}"
    padding: 8px
  button-primary-hover:
    backgroundColor: "{colors.primary-hover}"
    textColor: "{colors.on-primary}"
  issue-card:
    backgroundColor: "{colors.note-yellow}"
    textColor: "{colors.card-ink}"
    typography: "{typography.card}"
    rounded: "{rounded.sm}"
    padding: 5px
  issue-card-research:
    backgroundColor: "{colors.note-blue}"
    textColor: "{colors.card-ink}"
  issue-card-unknown:
    backgroundColor: "{colors.note-neutral}"
    textColor: "{colors.card-ink}"
  issue-drawer:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    typography: "{typography.editor}"
    rounded: "{rounded.lg}"
    padding: 24px
  input:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    rounded: "{rounded.md}"
    padding: 8px
---

## Overview

IdeaBoost のチームが、会議中に同じ一枚の作業面を見て状況を理解し、その場で GitHub の実データを編集するための道具。白い背景、読みやすい原文、安定した行列が主役。装飾や巨大な見出しで作業領域を奪わない。

参照したのは getdesign が公開する Linear / Airtable / Notion の独立したデザイン分析。マーケティングページの規則をアプリにそのまま移植しない。Linear から低雑音な境界と控えめな操作色、Airtable から構造化された情報と淡い色による区別、Notion から白い紙面と本文中心の落ち着きを採用する。ロゴ、独自フォント、暗いキャンバス、大きなヒーロー、販促カード、過剰な丸みは採用しない。

最新のStatus比較画像を優先し、GitHubの色輪郭＋淡い内側、neutralな選択面、明瞭な列マークを採用する。[Primer公式のsemantic color方針](https://primer.style/product/getting-started/foundations/color-usage/)を参考に、status-* / progress-* / status-selected を定義。既存ブランド参考は履歴として残し、type色と全体レイアウトは変更しない。色値は本アプリのcontrast選択でありGitHub全画面の完全複製ではない。

本ファイルは Google DESIGN.md alpha の YAML トークンと順序付き本文に従う。値の正本は YAML、用途と例外は本文。参照資料と取得手順は docs/references に保存する。

## Colors

最新の青基調参考に合わせ、canvasは#F2F6FC、白surface、ink#182B49、muted#475569、accent/focus#3159C9へ統一。Demo goalは白surfaceとinkの通常本文とし、薄いmetadata色を使わない。typeの黄/青とcanonical Status小マークは意味を保つ。入力境界はinput-border、選択面はselected、装飾境界はlineで責務を分ける。

既定はライトモード。キャンバスは `{colors.canvas}`、ボード・エディターは `{colors.surface}`、本文は `{colors.ink}`。補助テキストも `{colors.muted}` より薄くしない。フォーカスと主操作は `{colors.primary}` に統一する。

付箋色はGitHub Issue typeの固定対応。現在の正本にはPBI・Task・競合調査が存在する。Taskは参考画像の黄#FBDF7F、競合調査は青#9ECCFA、未知/nullは灰#E7E9EE。PBI左セルは淡青canvas #F2F6FCと最小構成を維持する。色はStatus・担当者・配列順から決めず、付箋内のtype文字・記号は置かず、操作バー内にTask/競合調査/その他・未設定の色凡例を表示する。カードと凡例は同じ分類関数・CSS色tokenを参照し、未知の実type名は凡例のtooltip・アクセシブルラベルへ含める。カード自身の実typeのアクセシブルラベルも維持する。カードタイトルはink #182B49でWCAG比は順に10.78/8.42/11.68。type面の基礎文字token #24292Fは11.14/8.70/12.06、補助文字#374151は7.84/6.12/8.49。focus#3159C9は黄/青背景で4.69/3.66、カード境界#8A7130/#456B91/#7B8290は各背景と3.56/3.31/3.18。参照20色をそのまま増やさず、実typeに必要な二色を選んだ。Status は列名とエディターの原語で判別できる。見送り・未設定・未知の状態を Done 色や完了集計へ混入させない。警告は赤の色面に必ず具体的な文言を添える。

ダークモードは操作メニューから明示的に選ぶ補助機能。自動で白いボードを反転しない。dark 系トークンと濃い付箋色に切り替え、読めるコントラストを維持する。ライトの設計・検証を優先する。

操作バーの2行目は現在のSprintと色凡例を同じ行にまとめる。現在のSprintはボード/チャートで選択中の過去Sprintとは独立し、公開確認した正式なGitHub Milestone期間だけを表示する。開始を含み終了を含まないJST境界を「00:00未満 JST」で明示し、正式な終了未定はそのまま示す。future/gap/closedは「現在のSprintなし」、不正/未知metadata・重複・読取失敗は「現在のSprintを確認できません」とし推測しない。専用GETは初回ボード描画後の後読取で、同時要求をまとめ、既存のボード更新時に5分cache・scope/JST日変更・明示再取得を判定する。新しいpollやlocalStorageは使わず、古い世代の応答を現在表示へ戻さない。公開失効時はボードと同時に消去する。

## Typography

日本語を OS 標準のゴシックで描画し、外部フォント通信を不要にする。英語向けの負の字間や小さな薄文字を日本語タイトルに適用しない。カードは `{typography.card}`、本文は `{typography.body}`、PBI は 14–18px。2560幅ではカードを14pxへ広げる。 [デジタル庁のタイポグラフィ指針](https://design.digital.go.jp/dads/foundations/typography/)で、OS書体の利用・用途に応じた行高・提供weightへのfallbackを確認した。一般本文の16px以上／原則14px未満を使わない基準への準拠を主張せず、この6PBI同時俯瞰ではタイトル12px（wide14px）・500・行高1.25・通常字間を用途上の選択とし、収まらないカードだけ11pxまで調整する。日本語の細部を潰さないよう一律600/700化や外部font追加はせず、既存inkとtype背景の十分なcontrastを維持する。最重要の見積hは12px/600へ上げ、塗りなしの未見積textも同じ書式を継承する（footerは16pxのまま）。

Issue タイトルは原文。勝手な略称、要約、番号への置き換えをしない。限られたカード領域では完全な行単位で表示し、長文はカード内スクロールとクリック先の全文で読めるようにする。部分的な行や文字を切らない。担当者名のみ省略可能で、アバターと名前の全文アクセシブルラベルを持たせる。付箋footerは16pxの非圧縮領域としてGitHub担当者avatarと見積hを常時表示し、名前は全文ariaへ残す。コメントが 1 件以上ある作業だけ、見積 h の左に吹き出しアイコン（12px）と件数（11px/600・muted・等幅数字、100 件以上は「99+」）を置き、読み上げ名は「コメント N件」（2026-11-30、#72）。デイリーやスプリント途中で、議論が起きている作業を付箋を 1 枚ずつ開かずに見つけるため。0 件・件数を読めないときは出さない（常設の飾りにせず、0 と断定もしない）。吹き出しがある付箋は見積の最小幅を詰めて担当者 avatar と人数を削らない。全体一覧の小型付箋では avatar・h・title を優先して出さない。件数はボードの読み取りに `comments { totalCount }` を足して取り、別の読み取り経路は作らない。付箋内のtitle・担当者・見積・保存状態にnative/custom tooltipを出さず、hoverでタイトル全文を補完しない。PBI・操作バーのヒントは維持する。2×2でもfooterを隠さず、type記号・Status文字は置かない。Issue番号は2×2表示の付箋で省略し、1枚・2枚表示でも高さ80px以下なら省略する。大きな付箋では維持する。0h・選択肢外の値は丸めず保持し、公開確認済みnullは「未設定」、未取得・非公開・対象外は「—」で区別する。通常の再取得中は既知値を保ち、公開失効時はDOMの古い数値も即座に消す。 タスクタイトルは行高1.25、縮小下限11pxとし、2×2ではfooter20→16pxとcompact上下padding2→1pxによってタイトルの可用高を6px増やす（largeな2×2は上下padding5→3pxも合わせ8px増）。1920×1080・6PBI・overflowの先行CI実測では、タイトルbuttonの可用高は39.531px、11px/行高13.75pxのtext領域は27.5pxで2行だった。当初の約44.8pxという仮計算はcompact共通cellの高詳細度paddingを見落としていたため訂正する。compactのtask-cellだけ上下paddingを約10pxから約6pxへ上書きし、1枚あたり約4.2pxを戻し、修正後CIで可用高43.766px・3全行を確認した。同じ43字の日本語は11pxのまま25字→38字を表示する。PBI/goal列・横padding・grid gap・文字書式はこの補正で変えない。全ての長文が収まる保証はせず、全文は付箋内scrollと詳細で維持する。文字とavatar・hは重ねず、PBI左列タイトルは変えない。

## Layout

1920×1080 と 2560×1440 のデスクトップが基準。外周8px、ヘッダー44px、残り高さを1ページ1〜6行（初期6）で均等分割。管理するPBIの総数と行数は独立し、12件なら初期6+6の2ページ。ページ全体を縦スクロールさせない。列は PBI / ToDo / Doing / Wait / Done / Demo goal。横幅の大半を4つの作業列に割り当てる。右上の6点ドラッグハンドルは表示せず、カード全体のdragは維持する。初期位置では付箋4枚を2×2で完全表示。5枚目以降は同じセル内で同じ大きさの付箋が縦に続き、範囲/総数と上下操作で移動する。送り行・ボタンは高さ20pxへ抑え、左右40pxのボタン幅と明瞭なfocus・既存Page Up/Down操作を維持して付箋へ高さを戻す。別の一覧ダイアログには移さない。他列の移動先と6行の全体俯瞰を保つ。狭い画面で勝手にモバイル別製品へ変形せず横スクロールで列関係を守る。

左セルは PBI タイトル、PBI自身のcanonical担当者avatar/名前、進捗ゲージ、完了数/対象数。見積時間が公開確認できる時だけ、完了数の右に「残り Nh / 全体 Nh」を出す（2026-11-30、#40）。対象と完了の定義はバーンダウンと同じ（末端作業、見送り・not planned・duplicate を除く、完了＝Status 完了または Closed completed）で、デイリーやリファインメントで付箋の h を足して数える手間を省くため。未見積があれば「· 未見積 n件」を添えて見積済みだけの合計だと示し、対象不明・値の未取得が 1 件でもある行は合計を断定せず出さない。行の高さを増やさないよう進捗と同じ行に置き、入らない幅（付箋の棚を開いた 1920 など）では進捗バーを 64px 未満に潰さず次の行の右端へ回す。Close済みPBIの行だけ、担当者の前に淡い紫の小さな「Close済み」ラベル（11px・詳細のClosed completedと同系色）を置き、行の背景や付箋は変えない。担当者は子Taskやauthorから推測せず、共有avatar部品で複数・未割当・画像失敗を扱う。Demo goal は本文から抽出した原文 Markdown のみ。付加説明・装飾旗・独立したゴールデータを置かない。長いゴール本文はセル内スクロールで読む。例外として、本文から節（ユーザーに提供する体験・受け入れ条件 等）を取り出せない、または節が空の PBI だけ、欄に muted 12px の「受け入れ条件 未記入」を 1 行出す（2026-12-01、#129）。リファインメントで「スプリントに入れられる状態か」を 6 行から見分けるため。空白のままだと読み込み途中と区別できず、レビュー用まとめを開くまで気付けなかった。原文のゴールがある PBI には何も足さないので、上の「付加説明を置かない」は保つ。警告色・枠は使わず、押すと従来どおり詳細が開いてその場で書ける。読み上げ名で書くべき見出しを伝える。サンプル表示・共有スナップショットの間と、見送り・取消の PBI では断定せず出さない。追加の読み書きはしない。

PBI 列の見出しには、件数の左に表示中の PBI 全体（管理中の PBI。ページ外を含み、バーンダウン・担当者の絞り込みと同じ範囲）の「計 N SP · 残り Xh」を 11px muted・等幅数字で出す（2026-11-30、#61）。デイリーやリファインメントで「今の Sprint に何 SP 載っていて、見積があと何 h 残るか」を、PBI 行の SP と h を足さず、まとめやバーンダウンを開かずに見るため。SP はレビュー用まとめの「計画」と同じく見送り・取消の PBI を数えず、公開確認済みの未設定は「（未設定 n件）」と添え、値を確かめられない PBI が 1 件でもあれば SP の合計は出さない。残り h は PBI 行と同じ対象・完了の定義で、未見積は「（未見積 n件）」と添え、対象不明・未取得があれば出さない。付箋の棚を開いた 1920 では見出しの残り幅が約 145px しかないため、見えるのは残りだけにし、全体 h は aria-label / title に残す（PBI 行は「残り / 全体」のまま）。入らない幅では SP と残り h の間でだけ 2 行に折り、数字を省略せず、見出しの高さ 44px を変えない。デイリーの集計を出している間は同じ場所をそちらへ譲る。追加の API 読取はしない。

担当者で絞り込んでいる間（人・未割り当て、#138、2026-12-01）は、同じ場所を絞り込んだ人の担当分「残り Xh（未見積 n件） · 担当分 完了 d/m件」（未割り当ては「未割り当て 完了 d/m件」）に替える。デイリーで A / Shift+A で話す人を送るとき、その人の残りと進み具合が閉じた担当者の選択肢の中（#52・#78 の候補の横）にしか無く、画面共有では見えていなかったため。計算は候補の横の数字と同じ（複数担当は各人に全量、対象不明・未取得があれば出さない）。SP は PBI 単位で人に分けられないので出さない。棚を開いた 1920 の約 145px で「残り 6,766h（未見積 12件）」まで省略せず収めるため、名前は見出しに書かず「担当分」とだけ置き、名前を含む全文は aria-label / title に入れる。「全員」に戻すと「計 N SP · 残り Xh」へ戻り、デイリーの集計（Y）を出している間はこれまでどおりそちらへ譲る。表示だけで読み取り・書き込みは増やさない。

操作バーは検索・絞り込み・表示・補助操作を一行にまとめ、同期/全画面/配色/ヘルプは慣例的なアイコンとtooltip・アクセシブル名で示す。現在のSprintと色凡例を含む2行時も全高64pxに抑え、36pxの操作targetと行間4pxを保ちながら最上段の付箋タイトル中央を覆わない。ボード寸法と操作toggle位置は変えない。常設の操作説明と取得方式の説明はヘルプ内へ移す。正常同期の状態表示は置かず、競合・失敗の説明は省かない。

ツールバーは実際の列見出し行の上半分までのポインター移動、キーボードフォーカス、操作ボタンで現れ、ボードクリックで閉じる。表示の切り替えでボードの位置を動かさない。エディターは利用者の指定に従い、右端から画面幅の88%を使うオーバーレイ。左側12%はボードの文脈を残す。本文領域を広く、担当者と Status は右側の補助列へ。ドロワー内だけスクロールする。編集・保存操作と対処が必要なエラーは本文より上へ置き、長い本文でも操作を見つけられるようにする。更新中も取得済みIssueを即座に開く。正常な同期や保存済みを常設表示しない。本文はCodeMirror 6の構文木に基づく同一面のライブ編集。非選択行は見出し・強調・リスト・リンクの記法を隠し、表・コード・添付を整形表示する。カーソル/選択範囲が入った行やブロックは原文に戻す。複数選択とIME中は記法を隠さない。16px・1.85行高を基準にし、通常の編集でMarkdown/previewタブを往復させない。通常はライブ編集一本とし、読み取り/コード/ライブの常設切替は置かない。原文確認はその他メニューとエディター内F8へ退避する。開いた直後から入力でき、背景GETでは入力を無効にしない。タイトル自体をGitHubへのリンクにし、隣の鉛筆アイコンから同じ位置・26pxのインライン入力に置き換える。Enter/blurは下書きへ反映、Escapeはそのタイトル変更だけ取消。ラベルや完了ボタンを増やさず、サーバー反映は全体の保存に限る。種別・親Issueの重複したメタデータ帯と常設の編集/再取得ボタンを置かない。IssueのOpen/Closedだけは詳細に正本の状態として小さく示す。背景クリックとEscapeは同じ閉じる処理を使い、実際の未保存差分がある時だけ破棄確認する。IME変換中は閉じない。

初回は6行と同じ列構造のスケルトンを出し「GitHubから読み込み中」と表示する。7秒以上は応答待ちを明示し、架空の進捗率は出さない。失敗は理由と再試行ボタン、空データは空状態として分ける。背景同期では既存カードを保ち、正常な同期状態は表示しない。取得時刻は診断用に保持し、エラー時のみ最新未確認であることを示す。表示中は約45秒ごと、タブ復帰・回線復帰時に確認する。入力中も同期し、変更していない項目だけリモート値を反映する。同じ項目への変更は下書きを残して選択を求める。保存中・ドラッグ・選択操作による延期は終了後に再開する。開いた詳細や一覧も同期し、対象が範囲外になった場合は前回表示であることを明示して保存を止め、下書きは保持する。aria-busy/liveとreduced-motionに対応する。

初期表示では、公開状態をその場で確認した60秒以内の共有スナップショットを使う場合がある。カードは原文の完全な取得結果を表示し、「直近の取得結果・最新確認中」と元の取得時刻・経過秒数を明示する。即時に正本を再取得し、入力は即時可能だが、保存はfresh取得で差分を照合してから送信する。dragは最新確認まで無効。再確認失敗は失敗表示と再試行を残す。公開範囲が非公開になったと判明した場合は保持表示をやめる。スケルトンを実データ表示の計測に数えない。

Demo goalの上下paddingは全対象画面で6px、横12px。上寄せし、余った高さを整数行で使う。本文フォントは従来の12px/15pxを縮小せず、長文はcell内scrollで全文へ到達する。

## Elevation & Depth

通常のボードは1pxの境界で区別する。付箋の影はごく薄く、テキストより目立たせない。操作パネルとドロワーのみ影を持つ。ダイアログの背景は弱い暗幕とし、元のボードとの位置関係が分かる。

## Shapes

付箋は `{rounded.sm}`、通常のボタンと入力は `{rounded.md}`、ドロワーの左隅は `{rounded.lg}`。ピル形状は小さなカウントとアバターに限定。装飾目的の有機形状やグラデーションを加えない。

## Components

YAML padding は単一Dimension。横方向はボタン・入力12px、カード7pxを実装上の補正として用い、縦方向は各トークンの8px・5pxを基準にする。

PBI管理は検索・手動選択／上位N自動・適用・キャンセルの明示的なフロー。管理件数に6件上限は設けない。自動は明示opt-inで、GitHub Projectの項目順（POSITION）の先頭N件へ取得後に追従する。Priority値やview sortは未取得のためPriorityフィールド順とは称さず「GitHub Projectの並び順」と示す。Nは1以上の整数で、候補が少なくても設定Nを縮めない。手動は0件・現在の範囲外IDも保持し、別PBIで補充しない。v2 typed設定へlegacy v1配列をmanualとして読み、v1キーは書換・削除しない。自動を選んでも手動IDを復帰用に保持。設定はこのブラウザー・scope内だけで、Issue/Project順/共有設定/保存されるバーンダウン記録を変更しない。バーンダウンの表示はボードで表示中のPBIだけを合計する（ADR 022）。Close済みPBIはview 16の`is:open`から外れるため既定では候補に出ない。スプリントレビューで成果を見せるため、pickerの「最近Closeした PBI も候補に含める（過去10日）」を明示ONにした時だけ、view条件の`is:open`を`is:closed closed:>=10日前`へ置き換えた行を追加取得し、Project順のまま候補・上位Nに含める。切替はpickerを開いたまま再取得して下書きを保持し、設定はこのブラウザーに保存する。OFFの既定読取・共有snapshotは変えない。OFFへ戻すと選択済みのClose済みPBIは範囲外として保持し、別PBIで補充しない。

プランニング（#109）: picker の候補の各行に、ボード読み取りに同梱された SP（公開確認済みの未設定は「SP 未設定」、値が無いものは何も出さない）を右寄せで出す。見出しの下に「選択中 計 N SP」と「前回のベロシティ N SP（Sprint 名）（±差）」を並べ、手動・上位 N のどちらでも選択の変更ですぐ更新する。合計はボード見出し・まとめの「計画」と同じく見送り・取消を数えず、確かめられない PBI や範囲外 ID が 1 件でもあれば合計を出さず件数を示す。前回はレビュー用まとめと同じ `/api/velocity` の直近の終わった Sprint（5 分使い回す）で、SP 未設定の完了 PBI がある・読めない Sprint は値を断定しない。差は未設定・確認できない PBI がある間は出さない（部分和との比較にしない）。サンプル表示・SP 非公開の間は出さない。追加の書き込みはない。

カードと PBI はどちらも Issue エディターを開く（書ける見積 h・SP の数字だけは、ボード上の数値入力を開く。#64）。閲覧、編集、保存中、競合、部分保存、結果不明、再取得失敗を区別する。未保存の変更を静かに捨てない。送信済み保存はIssue IDとrequest IDに紐づけ、ドロワーを閉じても継続する。閉じる操作は同期的にmodalを解除し、別Issueを開ける。同Issueの保存は1件ずつ。担当者・Status・Story pointsの選択はその項目だけ自動保存し、本文・タイトルを便乗送信しない。離散選択の先頭200msはローカルでまとめ、値を元に戻した場合は送信しない。送信中の離散項目の変更は最新の明示選択を集約し、先行成功の正規revisionで続ける。送信済みの完了→Closeは取消さず、後続の未完了Statusで自動reopenしない。失敗・競合・結果不明では後続を停止して下書きを保持する。本文・タイトルは明示保存のまま、自動再送はしない。別Issueの保存は独立し、古い応答は現在の下書きを上書きしない。失敗はドロワー外にも復元導線を残す。ブラウザー自体を閉じた後の完了は保証しない。競合・結果不明は自動再送せず、最新状態を読み直して利用者が次の変更を決める。エラーは消えるトーストだけに依存せずエディターに残す。本文・タイトルの保存は明示ボタンまたは⌘/Ctrl+Enter。正常同期の状態バッジは置かず、保存ボタンの有効状態と送信操作への短い処理中表示だけを使う。結果不明時は確認操作を出す。永続的な未確定書き込みは通常のGETで解除しない。

コメントは本文下の独立領域で軽い3行スケルトン、読み込み・空・失敗を区別する。 コメント本文の全blockを共通の最大100chの読み幅へ揃え、段落だけを狭めない。list/quoteの意味上の字下げ、code/tableの横scroll、mediaの枠内収容は維持する。Markdownのsoft改行は自然な折返し、明示hardbreakはそのままとし、原文やparserは変更しない。本文の表示はコメントを待たない。権限キャッシュを使わず、対象Issueの正式所属だけを毎回検証する。GitHub上の作者/アバター/時刻/リンクを保ち、投稿はGitHub App名義で匿名URL利用者が行えることを常時明示。コメント下書きはIssue本文保存と独立し、結果不明では再投稿を止める。
コメント投稿は接続元・Issue・request ID・送信本文のsnapshotに所属し、POST中も×/Escapeで閉じ、別Issueを開ける。送信中は同Issueのコメント入力だけを止める。閉じても送信済み意図・失敗本文・結果不明の停止状態はメモリで保持し、別Issueの下書きへ結果を混ぜない。既知失敗は明示再操作のみ、結果不明は再投稿を止める。未送信の通常下書きだけは既存の破棄確認を行う。未解決の背景投稿もページ離脱時に警告する。公開失効・接続元変更で下書きと旧応答の所有権を破棄し、同一接続元の公開失効は表示中Issueに関係なく即時消去する。
コメント一覧は初回1ページのみ。追加で開いたページ範囲だけを更新時に再取得し、同じ接続元のコメントGETを最大2件並列に制限する。全必要ページの成功後に一覧・次ページ・取得時刻を一括採用し、部分失敗では従前の一覧を保つ。同じID・本文のDOM、本文/コメントの選択や下書きを再生成しない。POST成功後の再取得は背景で行い、取得中の追加成功は同Issue表示セッションの再取得1件へまとめ、閉じる/切替後の古い一覧応答は表示へ戻さない。投稿時内容は同Issueで最大10件保持し、canonical GETでIDを一度観測したら通常一覧へ統合する。その後の外部編集・削除は再取得で反映する。未観測の投稿が直後に外部削除された場合とGET未反映は区別できないため、それまでは「投稿時の内容」と表示し、現在存在を断定しない。一覧更新を理由にPOSTを自動再送しない。

メディアは安全なGitHub添付のみ。画像はdialog内の表示位置から200px以内で遅延読み込み。動画/種別未確定添付は150px近傍で自動判定し、pausedな先頭画面を表示する。自動playは禁止。未知/動画previewは同時1、12秒でfallback。元リンクを常に残す。16:9の最大480pxコンテナは仮の安定領域であり実寸を主張しない。画像はcontainで全体を表示し、本文・コメント取得はメディア通信を待たない。同じコメントID・本文の再取得では媒体DOMを保持し、作者等の変更はヘッダーだけ更新する。画像の監視はDOM接続後にdialog単位で共有し、同時取得を3件までに抑える。45秒応答しない画像は失敗表示と元リンクへ戻す。閉じる/切替で再生・監視・待機画像を解除し、破棄中に次の待機要求を開始しない。closingアニメーションでlive widgetの接続が残っても、閉じた/閉じかけのdialogではqueueを取消し、新規監視を始めない。画像bytesを独自キャッシュせず、HTTPキャッシュはブラウザーに委ねる。

修飾なしFキーで全画面切替。入力・IME・dialog内・リピートでは実行しない。フォーカスリングは3px。Escape はダイアログを閉じるが、未保存の確認を経由する。Tab はネイティブ dialog 内に留まり、閉じると起点へ戻る。ドラッグ以外に Status セレクトから同じ操作ができる。アニメーションは180ms程度、reduced-motion で停止する。

全画面（F）は閲覧モード（#100）。デイリーで 1 人の画面を映している間の誤操作で Status・見積・本文を書き換えないため、付箋のドラッグ（draggable を出さない）、付箋の見積 h とPBI の SP の入力欄、詳細の書き込みを止める。カード・PBI を押すと読むだけの詳細が開き、本文・コメント・原文（F8）・リンクのコピーは読めるが、タイトル変更・保存/破棄・担当者・Status・見積・親 PBI・Story points の選択・コメント投稿・Close は出さず、保存の上に「全画面では読むだけです」と一行出す。⌘↵ も送らない。下書きは隠すだけで捨てず、全画面を抜けると同じ詳細がそのまま編集に戻る。棚・＋付箋・＋タスク・▲▼ は今どおり隠し、キーボード操作（N/P・A・Y・U・Escape）は変えない。文字の大きさは変えない。

全画面の「発表」（#101、#19 案 C）。デイリーやスプリントレビューで PBI を 1 つずつ話すとき、6 行の中から今の行を目で探さずに済むよう、全画面の間だけ `S`（ツールバー右端の切替、aria-pressed・aria-keyshortcuts="S"、ヘルプに案内）で話している PBI の 1 行を大きくし、ほかの行は題だけの高さ 40px の帯（muted の文字・1 行省略）にして並び順と次の PBI を見せたまま残す。発表中の行は左に accent の 4px の帯を付け、1 セル 4 枚は変えない（付箋が大きくなるだけ）。`↓`/`↑` で表示中の PBI（管理する PBI の並び、ページをまたぐ）を次・前へ送り、送るたびに通知へ「発表: #番号 題（i/n）」を出す。最後の次・最初の前は回り込まずに止まり「最後の PBI です」と知らせる。もう一度 `S`・全画面を抜ける・発表中の PBI が表示から外れると発表をやめ、発表前のページと「6 行・4 枚/セル」の見え方へ戻す。入力中・IME 変換中・ダイアログ/一覧の表示中・ドラッグ中・修飾キー付き・リピートでは反応しない。行の高さは一度に切り替え、動きは付けない（reduced-motion でも同じ）。表示だけで GitHub へは書かず、読み取りも増やさない。キーに S を選んだのは、既存の F・N/P・A・Y・U・T・F8 と、付箋の I/P/M/Z に重ならないため。

本文左上はGitHub正本の作者avatarと名前/login。担当者とは別属性。担当者は検索サジェストを置かず、実候補と現在割当のavatarタイルから複数選ぶ。選択はcheckと青い境界、未選択は中立境界。氏名のellipsisにはtooltip、画像失敗は頭文字fallback。通常の6候補は2列で見渡せる。

Statusは原語名と14pxの色輪郭（2px）＋12%色を混ぜた淡い内側の選択肢。選択はneutral面とcheckで示す。列見出しも同じ14pxの輪郭＋淡い内側と、白surface・input-border・7px角丸の共通status-chipを使う。詳細側を基準とし、列は既存高さを保つため上下4pxのコンパクトなラベルにする。列ラベルにボタン/選択の意味は付けず、件数は従来どおり右端。両者は同じstatus-* tokenを使う。Projectのcolor enumをgray #57606A / blue #0969DA / green #1A7F37 / yellow #9A6700 / orange #BC4C00 / red #CF222E / purple #8250DF / pink #BF3989へ写像する。白との比は6.39/5.19/5.08/4.87/5.03/5.36/5.05/5.05。文字は通常inkで、色だけに依存しない。列見出しはToDo=未整理、Doing=作業中、Wait=レビュー中、Done=完了の代表色。type付箋面は変更しない。未知colorはneutral gray。

進捗は40件まで1task=1segment、完了数だけ塗り、数字を残す。0件は空のtrack、41件以上は極細目盛りを偽って並べず連続バー＋正確な数値へ戻しtooltip/ariaで多数のため連続表示と伝える。分母や完了判定は従来どおり。最新指定により進捗完了色は青のprogress-completeとし、Statusの完了greenとは別の意味にする。GitHub Projectsの見慣れた表現を優先する。参考画像の8px程度のflatな帯を3px間隔で分割し、全体の左右端を丸く、内部の区切りは直線にする。paddingは0、trackは透明（0件はprogress-track）、未完了はprogress-pending、完了はprogress-complete。skeuomorphicな溝・inset・shadow・gradientは使わない。パーセント表示は加えない。数字はtabular-numsで右揃え。

常設B/見出し/リスト/コードの書式列は削除。作者行右側にはその他メニューのみ置き、必要時の原文確認へ入る。Markdown直入力、⌘/Ctrl+B・I・Shift+H・Shift+L・EとUndo/Redo/保存を利用でき、IME中は書式変更しない。

mermaid fenceは近傍でWorker描画し、通常は図、選択/鉛筆では原文。Fitと拡大縮小、拡大後の明示dragを用意。図のcanvasはoverflow:hiddenでホイール対象にせず、overscrollを封じない。通常wheelは本文へ自然に流し、図のscale/位置を変えない。Cmd/Ctrlのブラウザーzoomも横取りしない。図の外部画像/リンクは無効、エラーと元コードはその図の中に収める。詳細な安全上限はADR008を参照。

## Do's and Don'ts

- 原文・アバター・状態の意味を維持する。色だけで情報を伝えない。
- 最初の4枚を必ず見せ、残りを件数で明示する。
- 保存結果を GitHub から確認し、失敗・競合・更新時刻を正直に表示する。
- Project StatusとIssue stateは独立した正本。白板の明示操作でStatusを完了へ変更した時、または詳細の「IssueをClose」を押した時に、その対象IssueをcompletedとしてCloseする。詳細の隣接する三角メニューからはnot_planned／duplicateを理由に閉じられる。詳細からのクローズはProject Statusを変更しない。既にclosedなら状態は変更しない。未完了へ戻しても自動Reopenしない。親子への連鎖や既存Doneの一括処理はしない。見送りを完了に数えない。
- 白い作業面を基本に、長文の可読性とキーボード操作を実機サイズで検証する。
- 宣伝ページ、サイドナビ常設、意味のないカード列、ダミーの実績値を追加しない。

配色検証（ライト）: ink/白14.18:1、muted/白7.58:1、accent/白6.17:1、progress-complete/pending3.92:1、操作境界/白3.36:1。focusの青はtype黄/青上で4.69/3.66:1。構造lineは装飾の区切りであり単独の操作境界にしない。旧--green名は--accentへ改称し、drag-over/選択/入力/トースト/欠損avatarもsemantic rolesを使う。Status greenとtype色は保持。

入力境界はtoolbar/detail-dialogの高詳細度ルールにもinput-borderを適用する。小avatarの画像失敗時はavatar-fallback-bg/ink（selected面とink）で頭文字を表示し、旧緑＋白文字は使わない。

タイトルのインライン入力は三辺透明＋下線の構成を維持し、その下線にinput-borderを適用する。focus outlineは青で表示する。 鉛筆編集のEscapeは今回の編集だけを取り消す。開始時がcanonicalタイトルなら、編集中の同期で得た同Issueの最新タイトルへ戻す。開始前に受け入れた未保存タイトルがあればその下書きを戻し、タイトルの競合だけを最新値と再評価する。本文・Status等の下書き/競合には触れず、取消で保存しない。取消anchorは接続元・Issue・詳細sessionに所属し、閉じる/切替/公開失効で破棄する。

GitHubの既知の視覚表現で認知負荷を下げ、操作はチーム向けに改善する。全面コピーはしない。担当者は現在の候補一覧＋avatarタイルを維持し、不特定ユーザー検索に戻さない。候補外の既存担当者や未編集値は勝手に削除しない。

担当者の選択checkはタイル内の右上2px、13pxの円に収め、負のoffsetを使わない。名前の右余白を確保し、候補grid内4pxの余白で最上段/端のfocus ringも切らない。

通常のclean/syncing/savedは文章・バッジ・toast・live regionで通知しない。正常な入力・選択は背景GETや保存POST中にも続けられ、送信後の下書きを保持する。明示保存ボタンの有効状態・処理中の短い表示、変更破棄とdirty-close確認は残す。エラー/競合/結果不明/オフライン等の対処が必要な時だけ理由と回復操作を示す。初回空画面や媒体のskeletonは別用途として維持。本文・タイトル・コメントの送信意図は維持し、離散項目だけは選択時に自動保存する。

関連PRはタイトル下・本文上の文脈欄に、状態アイコン＋#番号＋タイトルの丸いリンクで置く。GitHubの正式なclosing/manual linkのみ、固定repoの公開PRのみを扱い、新しいタブで開く。本文とは独立して取得し、空は欄を隠し、取得不可には再試行を示す。 同じ接続元の公開失効は、要求元の詳細を閉じた/別Issueへ移った後でも全体を即時消去する。別接続元の古い失効は無効とし、古い成功/通常失敗も新しい詳細へ混ぜない。open/draft/merged/closed-unmergedを区別し、StatusやIssue完了判定へ混入させない。

アイコンは[GitHub Octicons](https://primer.style/octicons/) 19.42.0（MIT）をビルド時に必要16個だけ抽出する。Lucideのvanilla/tree-shakingも比較したが、今回のGitHub慣例とPR状態表現に合うOcticonsを選ぶ。人気を無欠陥の保証とはしない。runtime CDN/React移行/全icon bundleは不要。共通Iconは16px viewBox・fill currentColor、IconButtonは32px以上、Kbdは22px四方・同一line-height。Macは⌘/Return、その他はCtrl/Enter。更新時もSVGを文字に置換せず、button-local busyと回転（reduced-motionで停止）、disabled、accessible nameを保つ。

限定disclosure: parse5 8.0.1（MIT）の非DOMパーサーとLezerのコード範囲で、対応するdetails終端まで抽出する。native details/summaryを新規生成し、元属性はopen真偽だけ移す。summaryは安全なplain text（強調等は文字だけ）、内部は開いた時に既存Markdown/media/diagramルートで描画する。閉じた本文はstringのまま、閉じると媒体/図を破棄する。明示openは初期展開。欠けたsummary/終端、過度なネスト（4段階）/件数（20）は原文fallback。汎用HTMLの許可範囲を増やさず、style/on*/id/name/form/iframeや外部callbackを通さない。raw Markdownは変更せず、toggleだけでdirtyにならない。

ライブ内リンクは通常クリックで編集、MacはCmd+click、その他はCtrl+clickで安全なHTTP(S) URLを新タブへ開く。hover/カーソル時に小さな開くリンクを出し、修飾キーを知らなくても操作可能にする。URLは構文木とMarkdown参照定義から解決し、code/画像/危険protocolでは移動しない。raw・undoを変更しない。

操作tooltipはFloating UI DOM 1.8.0（MIT）のcomputePosition/autoUpdateで配置。hover/focus開始に待ち時間を設けず、濃い中立面と白文字のcompact表示。triggerとtooltip間の120ms close猶予でpointer移動を許し、tooltip上で保持する。aria-describedbyと独立したaccessible name、Escape dismiss、新hover/focus周期まで再表示抑制、scroll/click/close cleanupを共通化。native titleは同じ操作要素から除去する。F8は本文/補助操作内のみ、IME・修飾キー・repeat・closing時は無効。既存保存と全画面shortcutは不変。

限定HTMLの耐入力性: details深さ4/件数20に加え、全HTMLノード深さ64・2000個を上限に反復走査し、深いdivやsummaryでも再帰stackを消費せず原文fallbackにする。

セル内付箋の位置はセッション内のみ保持。描画済みscope・検索/担当filter・PBI ID・列のkeyで記録し、詳細から戻る時、同期、resizeでも実際に可視範囲と交差する付箋IDと上端offsetをanchorとして復元する。4枚pageの先頭ではなく中間scroll位置も保持する。消えた場合は同時に見えていた同セルの生存ID、次いで旧位置を範囲内に収める。Status移動後は現在の列の同Issueへfocusを戻す。 ドラッグ保存はIssue単位に所属し、別IssueはPOST待機中でも続けて移動できる。同Issueの投稿中だけdragを止め、保存中のcursorとaria-busy・アクセシブル名で伝える。付箋tooltipは出さない。canonical ACK後は全体GETの終了を待たず再操作でき、次の保存はそのACKのrevision/fingerprint/statusを基準にする。 明示的なSprint表示範囲の切替中だけはdragを一時停止し、表示と送信範囲を一致させる。 通常再取得も採用済みの表示選択を明示し、破棄された切替応答が次の範囲を変えない。失敗時は対象の楽観Statusだけを戻して下書きと結果確認導線を保持し、別Issueを止めず自動再送しない。Doneの結果不明・部分失敗の個別確認契約は変えない。GETは読み取り専用のlockと世代で管理し、楽観移動より古い応答や保存中の上書きを捨てる。別IssueのACKやGETで進行中のnative dragのDOMを置換せず、終了後に一度描画する。ただし公開失効は即時消去する。位置のためにfilterを解除しない。Page Up/Downとキーボードでの上下操作は、表示した先頭付箋へfocusを移しEnterで詳細を開ける。上下ボタン/Page Up/Downにより、長タイトルの内部scroll以外からも続きを操作できる。通常wheelはnative scroll/chaining、drag近傍auto-scrollは同PBIの有効な移動先だけ。4枚以下は従来の配置を保つ。

PBI自身のStory pointsは任意の後読込情報。担当者行の右端と詳細サイド欄に小さな`0.1`等の数字だけを表示し、ink/selected/lineを共有する。11px・16px行高・4px角丸で、警告色や強調順位を値で変えない。8/13も正常値。未設定・非公開・未接続・取得失敗は空欄とし、placeholder、警告、必須チェックを追加しない。Taskからの合算や推測はしない。追加応答はバッジだけ更新し、タイトル・担当者・ゲージ・セルscroll・編集中の原文を再構築しない。初回表示や詳細を待たせない。詳細サイド欄ではStory pointsのラベルと0.1/1/2/3/5/8/13・解除を選べる。値の確認前は編集欄を出さない。選択したポイントだけを自動保存patchへ含め、本文・タイトルを便乗送信せず、既存の未知数値を未操作で消さない。canonical org field 49067031のみを更新し、公開定義を保存前後に確認する。Appの権限が不足する場合は機能を省略し、ボード本体を止めない。

保存失敗の下書きが現在のmilestone/filter外になった場合、filterを変更せず、画面外の復元導線から読み取り専用の原文と選択値を確認・コピーできる。既知の非公開化では保存entryごと消去し、復活させない。送信中・未解決entryはページ終了警告の対象とし、確認済み成功だけなら警告しない。カード移動の失敗は対象Issueの変更fieldだけ戻し、他Issueの確認済み保存結果を全snapshotで巻き戻さない。

完了操作はStatusだけでなく対象IssueのClosed到達までを保存意図として保持する。Status成功・Close既知失敗は再取得で黙って成功扱いせず、明示的な「完了処理を再試行」を出す。状態差分がなくてもこの操作はstatus=完了を送る。結果不明・永続fenceはGET成功で解除しない。既にDone/Closedが確認できた既知失敗は重複Closeしない。

Story points後読込の整合性: 同じ公開scope・同じPBI集合の再取得中は確認済み値を保持し、stateオブジェクトの置換だけで消さない。完了応答は要求集合単位の置換として扱い、数値/null/キー欠落を区別する。欠落・失敗を古い数値で隠さず、空projectionは公開field失効の可能性として全消去。保存ackは対象PBIの世代だけ進め、先行GETのそのPBIの古値だけ拒否し、他PBIの結果は受け取る。確認済み保存直後のboard読取では、全対象の値が既知かつ45秒未満なら重複SP要求を省く。通常poll/focus、scope/集合変更、未取得・期限超過では改めて確認する。進行中の同scope要求は共有し、初回boardや本文を待たせない。

ヘルプは「選ぶ変更と、書く変更」「列とステータス」「Demo goalを直したいとき」の3項目に限定する。見出し、太字、短い対応表と余白で強弱を付け、最大PBI数・全画面F・Escape等の既存UIから分かる説明は繰り返さない。機能やshortcutは削除しない。内部構造・宣伝・正常同期状態を常設説明しない。

公開field失効の空応答は読取世代も進める。失効前に送信した保存の遅いackは値を再投入できず、値が未確認の後続Story points保存はPOST前に停止する。正常な保存結果自体と、現在その値を公開表示できることを分離する。

初回Story pointsは、type:PBIの通常ビューではProjectのPBI queryへ同梱する。Project独自のnumberではなく、linked `ProjectV2ItemIssueFieldValue.issueFieldValue`を参照し、正本Issue field/PVTF ID・NUMBER・ALLを開始/終了に確認する。本文/担当/Statusと同じboard応答から数字を表示し、追加の全PBI後読込を要求しない。共有snapshotにもfieldの公開性をguard keyへ含め、失効時に古い数字を再利用しない。型不正・欠落は未設定と区別して省略、正規field確認下のnullだけ未設定とする。通常経路以外の既存fallbackは後読込契約を保持。任意fieldのGraphQL schema/権限エラーは、その値を含まないbase queryへ戻してboard自体を維持する。

同梱SPの共有snapshotはboardと同じ元fetchedAt/最大60秒であり、最新取得済みの値と偽らない。直後のfresh boardで更新する。初期cached表示時間とfresh完了時間は運用記録で分ける。field公開性は再利用の前後にlive確認する。新しい値専用TTLや永続キャッシュは導入しない。

同梱boardの古い応答を保存世代で破棄する時も、明示的なfield公開失効/空projectionだけは優先して消去し読取世代を進める。古いboard本文・Statusは採用しない。後続のfresh GETが失敗しても、失効した値や選択肢を残さない。

## 作業見積とバーンダウン

PBI配下の非PBI Issueに任意の見積時間（h）を持つ。種類名を列挙せず正式親子関係で対象を決め、PBI自身のStory pointsと換算・合算しない。詳細はStory pointsと共通の選択ボタン（0.5 / 1 / 2 / 3 / 4 / 5 / 6 / 8 / 12h、未設定）。クリック・Space・Enterで選び、その項目だけ200ms集約autosaveする。GitHub正本は引き続き0〜1000の有限数値であり、既存の0・1.5・13等は現在値の選択肢として保持し、丸めない。未設定を0と表示しない。

ボード右端3.5%のhoverと明示ボタンから右overlayを開く。操作ボタンとツールバー内はhover対象から外し、操作の途中でチャートを開かない。ボードの寸法は変えず、Issue詳細・drag中は自動表示しない。チャートmodule/APIは表示時だけ遅延取得。赤の実線は「最新scopeの全体見積から、観測時に完了していた対象の最新見積を控除した残量」で、実消費時間ではない。未見積件数・JST観測時刻と範囲変更を小さく併記。Sprint 9は利用者が明示した2026-10-21/22/23/26/27/28の学校6日を保持し、表示軸は保存された学校日を等間隔にし、学校日のみを日付ラベルにする。学校日間の実観測はJST暦日の日数比で内挿した位置に置き、点のtitle/ariaに元の日付・時刻を残す。最初の学校日前・最後の学校日後の観測は描画だけ除外し、保存履歴は維持する。学校日程はスプリント単位で調整でき、未来スプリントの平日は提案に留める。進行中Sprintの青い理想線は現在の対象全体見積から学校日indexに沿って最終学校日の0へ引き、途中の学校日外観測でも折れ曲げず直線にする。追加・再見積は最初の学校日の開始値から引き直す。最初・最後の学校日より外には青を延長せず、scope変更で再計算する。正式な終了境界を過ぎたSprintは、境界より前の最後の保存観測を「最終記録」と元時刻付きで表示し、青線もその記録の全体見積を参照する。繰越によるscope離脱を完了の0と見せない。終了前の記録がなければ「残り：—」「記録なし」とし、現在scopeが空でも保存済みの過去赤線を消さない。保存済みの赤い観測を補完・書換しない。表示時は最新scope/見積で再計算し、保存記録が不足する日は空白にする。最初の学校日の中空の開始基準点は青と同じ全体見積（実測ではない）とし、初日の実観測も同じxに残す。履歴開始前は空白、取得失敗をゼロに変えない。Escape/backdropとfocus復帰を維持。詳細な正本・観測契約はdocs/BURNDOWN.md。

時間選択は本文・タイトルを便乗保存しない。本文・タイトルは従来の明示Save/Cmd/Ctrl+Enterで保存する。選択中・送信中も他の選択や詳細を閉じる操作は可能で、後続最新意図を同Issueの単一flightに直列化する。数値入力専用validation/IME処理は不要となるため除去し、本文・タイトルのIME保護を維持する。

ボード上の数値入力（2026-11-30、#64）: リファインメントとスプリントプランニングでは、PBI の SP と作業の見積 h を決めたその場で書く。そのため、詳細の選択ボタンとは別に、ボードから数値を打って保存できるようにする。詳細を 1 件ずつ開く往復をなくすのが目的。詳細側の選択ボタンと 200ms 集約 autosave は変えない。

- 入口: PBI 行の「SP」小ボタンは ＋付箋・▲▼ と同じく、hover・focus のときだけ幅を取る。未設定の SP に常設の placeholder は置かない（Story points の節の「未設定は空欄」を保つ）。表示中の数字バッジを押しても同じ入力欄が開く。全画面（デイリーの表示）では入口を出さない。付箋の見積 h は見た目を変えずに button にする。書ける付箋だけ押すと入力欄が開き、書けない付箋（未取得・非公開・対象外・保存確認中）は aria-disabled とし、押すと従来どおり詳細が開く。付箋内に tooltip は出さない。
- 入力欄はボードの外に浮かせる小さな欄（`#estimate-popover`）。ボードの再描画で打ちかけの値が消えないようにするため。スクロール・再描画の後は入力元の隣へ置き直し、入力元が消えたら閉じる。Enter で確定、Esc で取消、空欄で未設定に戻す。外へフォーカスが移ったら取消とし、打ちかけの値を黙って保存しない。IME 変換中の Enter・Esc は確定に使わない。
- 保存前の検証はサーバーの validateMutation と同じ範囲に限る（SP は 0.1・1・2・3・5・8・13、h は 0〜1000 の有限数）。負数・数字以外・範囲外は送らずに欄の中で知らせる。全角数字と h／時間の後置は受け付け、丸めない。開いている間に値が変わっていたら送らずに知らせる。
- 送るのは対象の 1 項目と前提値だけで、詳細と同じ Issue 別の保存 job（自動再送なし・同 Issue 1 flight）を通す。成功の通知は正規の保存結果を確かめたときだけ出す。競合・結果不明・部分保存はボード外の「保存を確認」に残し、確認が済むまでその Issue はボードから書けない。

親 PBI の付け替え（2026-11-30、#65、ADR 024）: タスクの詳細の右欄、見積時間の下に「親 PBI」を置く。プランニングやデイリーで親の誤りに気付いたその場で直し、行の進捗・残り h・バーンダウンの数字を正しく保つため。native select（表示中の Sprint の開いた PBI、「#番号 題（いまの親）」）と「付け替える」ボタンで、選んだだけでは送らない（取り違えた選択で実 Issue の親子を変えないため）。欄の幅で切れる題は title で全文を出す。説明は 12px muted で 1 行。直接の親が表示中の PBI でない・本文などの未保存の変更がある・保存の確認が残っているときは押せず、理由を同じ説明行に出す。保存は他の項目と同じ Issue 別の保存 job で、競合・部分保存（親なしで残った）・結果不明は詳細のエラーとボード外の「保存を確認」に残し、自動再送しない。PBI の詳細には出さない。

開いているバーンダウンだけ、時間/Statusの保存確定または集計scopeの実変更で再取得する。ボードが同じSprintまたは全Sprintを監視する場合、同じJST日の無関係な本文/title変更では追加要求しない。異なるSprintを独立表示した場合は既存の45秒可視wake・復帰で再検証し、JST日跨ぎは対象一致にかかわらず確認する。別timerは増やさず、閉じたパネル・非表示タブの受動wakeでは追加要求しない。保存/集計変更で先行履歴GETがある場合は古い描画を無効化し、その応答の完了後に一度だけ新しい読取を行う。受動wakeだけなら進行中GETを無効化せず、完了後の検証時刻・対象・可視性を再評価する。サーバーの旧singleflightへ再合流しないため、描画破棄と通信完了を区別する。

バーンダウン再訪は同スプリントの前回観測をメモリから即表示し、背後で最新確認する。通常の再読込で図を消さない。取得失敗は前回観測時刻と短いエラーを残す。公開失効・認証失効・対象scope変更ではキャッシュを消す。最大12スプリントのメモリのみ、localStorage等へ保存しない。初回boardの通信は増やさない。

完了はStatus「完了」またはIssue CLOSED/COMPLETED。ただし「見送り」またはCLOSED/NOT_PLANNED・DUPLICATEはcancelとして対象合計から除き、完了成果に数えない。原文やGitHubの状態をチャートが変更することはない。日程変更は履歴DOの限定設定（競合revision/リクエスト識別/公開確認）で、Issue値と観測履歴は変更しない。

同じ集計・観測・日程の背景応答では図DOMを再生成せず、観測時刻だけ更新する。展開中の内訳や選択操作を通常の再取得でリセットしない。

日程の明示保存中も入力は継続できる。成功応答は送信した日程だけを確認済みにし、送信後に変更した下書きは保持する。次の明示保存は確認済みrevisionを使い、追記を自動送信しない。

日程の下書き・revision・保存中状態・エラーはスプリントごとに分離し、別スプリントへ切り替えても取り違えない。遅い保存応答は送信元だけに反映し、切替先の取得失敗でも既知の日程を保つ。赤線は表示軸上で隣り合う観測済み日だけを結び、学校日外の実観測があっても中間の未観測学校日を線で補間しない。

バーンダウンはdesktopで右70vw、狭い画面では全幅。学校日程の入口はheader右上の閉じるボタン隣に置き、42px以上の日付を持つ小型panelで開く。下書きはpanelを閉じても保持し、保存は小さな明示ボタンで行う。Escapeは日程panel、chartの順に閉じ、日程の明示closeは入口へfocusを戻す。外click・Tabで離れた場合は新しいfocusを奪わない。操作方法や計測定義の長い説明は常設せず、理想/実際のlegend、記録なし、失敗状態は残す。登場はIssue drawerと同じtransform/opacityの動きを360ms ease-outへ調整し、reduced-motionでは即表示する。

主値の下に、デイリー用の 1 行「残り 2 学校日 · 理想の線より 3.4h 多い」を置く（2026-11-30、#103）。デイリーで「このままで終わるか」を、図の目盛りを読んで暗算せずに数字で言えるようにするため。残りの学校日は保存された学校日程のうち今日（JST）以降の日数（今日を含む。最終学校日は「今日が最終学校日」）。理想は青線と同じ定義（最初の学校日に全体見積、最終学校日に 0、学校日 index に沿った直線、学校日外の日は暦日の比で内挿）で、今日の位置の値を 0.1h に丸めて比べ、差が無ければ「理想の線どおり」。値は主値と同じ集計（ボードで表示中の PBI に絞った図ならその値）。進行中の表示で、日程が 2 日以上あり、見積済みの作業があり、今日が最初〜最終学校日のときだけ出し、終わった Sprint（最終記録）・日程なし・開始前・期間後には出さない（推測しない）。15px/600 の ink で主値の次に強く、遅れ・先行は色でなく語で示す（良し悪しを色で決めつけない）。aria/title に理想の値と残りを文で入れる。図と同じ `/api/burndown` の応答だけを使い、読み取りを増やさない。

バーンダウンのheader右上（学校日程の左）に「画像をコピー」を置く（2026-11-29、#41）。図が表示されている時だけ出す。表示中の図（ボードで表示中のPBIに絞った同じSVG）に、スプリント名・「残り：Nh」・凡例を足した1枚を、テーマに関係なく白地の明るい配色・2倍解像度のPNGにしてクリップボードへ入れる。レビューのスライドへ貼るためで、外部CSS・フォント・追加の通信を使わない（blob画像をcanvasへ描くだけ）。結果はheader下のstatusに文で出し、失敗時はクリップボード許可を確かめるよう案内する。

学校日程は月表示カレンダーから1日ずつ独立して選択・解除する。範囲ドラッグや日付書式の入力は用意しない。月送り、選択数、選択チェック、明瞭なfocusとキーボード移動を備え、選択は明示保存まで下書き。未設定（空・revision 0）のスプリントで日程を初めて開いた時だけ、JSTの今日から期日までの平日を未保存候補にする。開始日が判明したと主張せず、過去/期日不明/180日超/候補60日超は空から選ぶ。祝日・休講は自動推測しない。保存済み空日程、既存のSprint9学校6日、操作済み下書きは候補で上書きしない。月と下書きはスプリント別に保ち、再open/refresh/保存中の追記を維持する。新しいcalendar moduleもバーンダウン初回表示まで読み込まない。

バーンダウンの主値は「残り：61h」の形式。「観測の内訳」の展開表は表示しないが、履歴の保管・整合性と観測時刻は維持する。操作バーの未見積強調は初期OFFの閲覧補助。公開確認済みの末端作業で見積がnullの付箋だけ、独立した1pxの静的輪郭と、利用者が比較デモで選択したA「ふわっとハロー」で示す。1.5秒 ease-in-out で全辺の光を同時に opacity 0.2→0.8→0.2 と呼吸させ、周回する小さな光は使わない。選択済みAの雰囲気を維持しつつ、より明確に目立つよう装飾を外側へ強める。静的1px cueは維持し、外側2px ringとblur14px/spread9px/accent100%のshadowを用いる。速さや文字面積は変えず、知覚的な強度が厳密に3倍になるとの保証はしない。狭い2×2では隣の紙面へ光が流入しないよう外側余白内へ制限する。overflow viewport端では外側shadowもclipされるが、細い内側の輪郭は維持し、光のために文字面積を削らない。タイトル・avatar・h・紙面は動かさず、透明な中心と外側の光だけを描く。太い内枠・白いinset・面を覆うbadgeは使わず、種類の背景色を保つ。追加library・JSの毎frame処理・全付箋へのwill-changeは不要。表示中の付箋だけ動かし、overflow外・drag中・document.hiddenではpauseし、静的cueは消さない。reduced-motionでは静止した輪郭を残す。footerの未設定欄は塗り背景のない簡潔な「未見積」textへ切り替え、UのON/OFFで文字・avatar・hのboxやpadding・layout占有を変えない。未設定というデータ状態は変えない。通常の再取得中も直前に公開確認できたnullの輪郭を保ち、取得結果・失効時に更新する。0・未取得・非公開・PBI・親作業は未見積扱いにしない。Uキーは入力/IME/dialog/修飾キー中に発火させず、reduced-motionでは静止した輪郭にする。明示的に強調をONにした時だけ、表示PBI行の付箋（隠れたoverflowページも含む）の見積対象を全て確認でき、未見積が0件なら「未見積もりのタスクは0件です」と一時表示する。読取中・古い表示・未取得・対象不明では0件を断定しない。保存・値の推定・追加API読取は行わない。

SP 未設定の PBI 行（2026-11-30、#102）: U で強調を ON にしている間、公開確認済みで Story points が null の PBI 行にも、タスクと同じ accent の内側 2px の静的な枠（box-shadow inset）と読み上げ用の「Story points 未設定」を付ける。リファインメントで見積もる PBI を 6 行の空欄から目で探していたため（見出しの「未設定 n件」では、どの PBI か分からない）。0・未取得・非公開・確認できない PBI と見送り・取消の PBI には付けない。枠は動かさず、行の文字・SP 欄の幅・レイアウトを変えないので、reduced-motion でもそのまま、全画面（閲覧モード）でも出す。SP を扱うボードでは、0 件の一時表示は表示中の PBI 行の SP が全て確かめられ、タスクと PBI の両方が 0 件のときだけ「未見積もりのタスクと Story points 未設定の PBI は0件です」と出す。SP を扱わないボードは従来どおり「未見積もりのタスクは0件です」。保存・追加の API 読取はしない。

受け入れ条件 未記入の PBI（2026-12-01、#132）: U で強調を ON にしている間、#129 の「受け入れ条件 未記入」を出している PBI の Demo goal 欄にも、SP 未設定の PBI 行と同じ accent の内側 2px の静的な枠を付ける。リファインメントで埋める欄（作業の見積・PBI の SP・受け入れ条件）を U 一つで全部光らせるため。muted の「未記入」は静かで 6 行の中から探す必要があり、U を押しても 3 つ目の抜けだけ光らなかった。対象は #129 と同じ条件（サンプル表示・共有スナップショットの間、見送り・取消の PBI では付けない）。枠は動かさず、欄の文字・幅・レイアウトを変えない。読み上げは「未記入」のボタン名がすでに伝えるので足さない。0 件の一時表示は、表示中の PBI 行の受け入れ条件も全て書かれているときだけ出し、文言に含める（「未見積もりのタスクと受け入れ条件 未記入の PBI は0件です」、SP を扱うボードでは「未見積もりのタスク、Story points 未設定・受け入れ条件 未記入の PBI は0件です」）。保存・追加の API 読取はしない。

未見積motionの性能検証は同じfixture/DOMのOFFとONを6・24・94枚で比較し、実timelineの振幅、紙面pixel不変、resize、drag/画面外/非表示pauseとともにCIへ記録する。94枚はstress条件であり実利用件数の測定ではない。旧周回方式のoffset-distance/transform数値はdocs/UI-MOTION-REGRESSION.mdに履歴として残し、A方式の性能と混同しない。全端末60fps・一律高速化・実GPU合成を主張せず、確認できた環境と絶対負荷を分けて報告する。恣意的な対象間引きで強調を途切れさせない。

## 操作選択・Issue state（2026-10-28）

操作バーの担当者・Sprint・表示密度は、同じ36pxのtriggerとsurface/line/accent/softを使うselect-only comboboxへ段階的に強化する。既存selectを値とchangeの正本として残し、初回boardを追加APIやmodule完了で待たせない。候補はavatar・名前/login・checkで識別し、全担当者の選択と未割当を含む既存filter意味を変えない。閉じた候補のavatarは初回openまで読み込まない。Arrow/Home/End/typeaheadは候補だけ移動し、Enter/Spaceで確定、Escapeは取消、Tabは閉じて次へ進む。disabled候補を飛ばし、open中に候補集合が変われば閉じて誤選択を避ける。公開失効では非表示だけでなく旧候補DOMを消す。[WAI-ARIA APG select-only combobox](https://www.w3.org/WAI/ARIA/apg/patterns/combobox/examples/combobox-select-only/)を参照しつつ、assistive technologyの実機全組合せを検証済みとはしない。

担当者の候補には、その人が担当する作業の残りの見積時間を名前・loginの下に11px muted・等幅数字で添える（「残り 6h · 未見積 1件」、2026-11-30、#52）。デイリーやスプリント途中で「誰に残りが寄っているか」を、担当者ごとに絞り込んで付箋の h を足さずに見るため。対象と完了の定義はPBI行の残りhと同じで、数える範囲は担当者の絞り込みと同じ管理中のPBI（ページ外を含む）。複数担当の作業は各人に全量を数え、割り振りを推測しない。見積が公開確認できない間・対象不明や値の未取得が1件でもある人・対象作業が無い人には添えない（0hと断定しない）。closed triggerの幅を変えないよう、選択中の表示には添えない。値だけの変化では候補一覧を作り直さず書き換えるだけにし、開いた一覧を閉じない（候補集合の変化で閉じる決まりは維持）。追加のAPI読取はしない。残りの後に同じ行で「 · 完了 3/5件」（完了した作業数 / 担当する作業数、2026-11-30、#78）を添える。誰がどこまで終えたかを、担当者で絞り込んで完了列の付箋を数えずに見るため。対象と完了の定義はレビュー用まとめの完了件数（#76）と同じ関数で数え、未見積の作業も件数に入れる。行を分けないのは候補の高さを増やさず、残りと完了を1人1行で見比べるため。残りhを添えない人には件数も添えない。

表示selectorは1〜6件/ページ（初期6）と明示的な「全体一覧」を選ぶ。通常は表示pageだけをDOMに置く。全体一覧で7件以上なら小型付箋2枚横並びを1組とし、残りも同じセルの上下送り/Page Up/Downで到達できる。リストには置換しない。avatar/hと最低1行のtitleを保ち、最低row80pxを下回る件数ではboard内だけ縦scrollとsticky列見出しを使う。9/12の全体表示は両基準viewportで実画素を確認する。通常6行以下の4枚2×2・title3行の契約は維持する。Story pointsの同梱projectionは追加通信なし、旧fallbackだけ6件ずつ・同source最大2通信で集約し、公開失効/古いepochから値を復活させない。

修飾なしN/Pキーは1・2・3・4・5・6・全体一覧の順で切り替える。Nは1段減らし、Pは1段増やす。Pで6件から全体一覧へ、Nで全体一覧から6件へ戻り、Nの1件/Pの全体一覧は上限下限として何もしない（循環しない）。6件のtooltipは「N：減らす / P：全体一覧」、全体一覧は「N：6件 / P：上限」とする。旧Allから最後の通常件数へ戻る挙動は利用者の最新指示で置換する。件数は管理membershipと別のscope別rows設定に保存する。行数変更時はfocus中のPBI/付箋のlane、次に旧先頭PBIをanchorとし、新pageでもそのPBIを画面内に残す（同じ先頭位置の保証ではない）。All往復もanchorを保持、消えた場合だけ旧index近傍へ。残るfocusを奪わず、消えた場合はboardへ戻す。

下部前/次に加えboard focusの左右キーと横優位wheelを維持。1つの慣性gestureは1ページだけ、端で循環しない。入力/IME・修飾キー・repeat・処理済みイベント・dialog/popover・ドラッグ中はN/Pを発火させない。縦scroll/native内側横scrollは奪わず、背景GET/resizeで選んだ件数を戻さない。実OS IME/Mac trackpadとsynthetic browser検証は区別し、前者は未実施。

利用者がA「ふわっとハロー」を選択済みのため、比較デモの入口・遅延module/CSS・専用dialogは撤去する。本番の強調ON/OFFとUキーは維持し、選択用の恒久UIや保存データは増やさない。

詳細上端のIssue番号は16pxの文字だけのnative buttonとし、追加アイコン・説明tooltipは置かない。表示番号と一致する固定repoのcanonical Issue URLだけをクリック/Enter/Spaceでコピーする。URL未確認は無効化してariaで伝え、clipboard成功後だけ番号の横に一時的なチェックと「コピーしました」をdialog内live statusで2秒表示し、拒否時も同じ場所で失敗を伝える。常設コピーアイコンは追加せず、番号・×・見出しの位置は変えない。再クリックで表示timerを更新し、Issue切替/close/公開失効/接続変更で通知と旧完了の所有権を即消去する。古い接続元・drawer sessionの完了通知は新しいIssueへ出さず、追加APIは呼ばない。

詳細のIssue stateはboardが持つcanonical GitHub state/stateReasonのみを用い、Project Statusから推測しない。Openはgreen、Closed completedはpurple、not-planned/duplicateはneutral、未知は「状態未確認」。付箋へ状態badgeを戻さない。Open/Closed表示はheaderに残し、Openの時だけ「IssueをClose」を詳細最下部の左寄せ・低強調の独立行へ出す。コメント投稿とは別行で32px離し、隣接する二者択一に見せない。チェック入り円の既存Closedアイコン、淡い紫の面と枠・濃い紫の文字で、青い投稿primaryとは別の完了操作として示す。高さ36px、keyboard focusを保ち、送信中/再試行でもiconと文言を維持する。赤いdanger表現や追加アニメーション/APIは用いない。クローズ時に未保存本文・タイトル・Project Statusを便乗送信しない。既存のIssue単位保存queue/DO/request ID/revision/fingerprintと公開scope guardを通り、state/reasonもpreflight比較する。POST中は同Issueの追加closeを止めるがdrawerは閉じられる。成功のcanonical CLOSEDと送信した理由（省略時COMPLETED）を確認してから表示し、失敗・競合・結果不明は保持して勝手に再送しない。状態確認GETだけで未知結果のfenceを解除せず、公開失効時は古いstate DOMも消す。既存Done→close、他Issue並行保存、未見積の確認済null・0h区別は変更しない。

headerの13px Issue state文字・icon・輪郭はdark専用の局所tokenを使い、Open #7ee787／completed #bc8cff／neutral・状態未確認 #b7bfccとする。dark surface #232730との文字contrastは順に9.73／5.93／8.07:1。ライトの既存green／purple／gray、Project Status共通token、下部の独立したClose actionの配色は変更しない。canonical文言・iconを残し、色だけで状態を伝えない。

## PBIの優先順：Projectの共有手動順（2026-10-31）

- 優先順の正本は GitHub Project 3 の共有手動順。view 16 の上からの順を、
  ビュー固有のソート設定ではなく Project 全体の `POSITION ASC` として取得する。
  数値「優先順位」と選択式「優先度」は過去値であり、取得・比較・表示・保存に使わない。
  今回の監査でも旧フィールドの参照や採番同期処理は存在しなかった。
- 全 `ProjectV2.items` リクエストで `orderBy:{field:POSITION,direction:ASC}` を明示する。
  `hasNextPage` と `endCursor` によるページ順を保持し、並列で取得した詳細を
  Project の索引順へ戻す。view のフィルター、マイルストーン、手選択は集合の絞り込みで、
  残った PBI の相対順を変更しない。top N はその後の先頭 N 件。
- 手選択の保存順は優先順ではなく選択対象の記録。画面内の密度・選択・スクロールや
  付箋の移動から共有手動順は更新しない。ドラッグによる既存の Status 変更は
  引き続き Status のみを更新する。旧フィールドへの同期はない。
- 共有手動順を書き換える入口は、PBI 行の ▲▼ と Alt+↑/↓ だけ（2026-11-29、ADR 023）。
  リファインメントで Project 画面へ移らずに済ませるため。表示中の隣の PBI と 1 つずつ入れ替え、
  `updateProjectV2ItemPosition` を Project 全体で 1 つの Durable Object 経由で送る。
  表示中の順を前提として送り、Project の順と違えば動かさず競合を返す。結果不明は自動再送しない。
  ▲▼ は＋付箋と同じく hover・focus のときだけ幅を取り、全画面表示では出さない。
  ドラッグでの並べ替えは付箋の Status ドラッグと取り違えやすいため設けない。
- フィルターを適用できない既存の全体取得経路では、正式な子Issueをまとめるための
  Project 外の親 PBI が末尾に補助表示されることがある。その親には Project の順位は
  存在しない（`projectItemId:null`）。Issue 番号などによる代替順位ではない。
- 重複した項目、循環カーソル、不完全な応答は失敗として扱い、旧数値へ切り替えない。
  更新失敗時は既存の前回表示・未更新表示を維持し、再取得を案内する。
  GitHub は複数ページにまたがる原子的なスナップショットを保証していないため、
  取得中の並べ替えをすべて検出できる保証はない。順序が疑わしければ操作が落ち着いてから
  「最新を取得」を行う。重複検出だけで完全な同時点整合性を保証するものではない。
- 通常の「最新を取得」は新たに GitHub を取得する。初期表示には最大60秒の既存スナップショットを
  利用する場合があるが、直ちに最新取得へ進む。初回描画が必ず最新の順序とは限らない。
- 本体の変更は PR #884 でマージ済み（`500cd7aa7f9ba4f8d769d64c44c07097f0e3df85`）。
  [ADR 0024](https://github.com/engineer-first/idea-boost/blob/develop/docs/adr/0024-pbi-shared-manual-order.md)、
  [GitHub公式 ProjectV2.items / ProjectV2ItemOrder](https://docs.github.com/en/graphql/reference/projects#projectv2) を参照。

### Close理由の分割ボタン

「IssueをClose」は淡い紫の低強調を維持し、毎回completedとして送信する。隣接する36px以上の三角ボタンから上方向の小さなメニューを開き、「見送りとしてClose」「重複としてClose」をその場限りの操作として実行する。選択を主ボタンに記憶しない。参考画像のチェック付きcompleted選択肢は主ボタンと重複するため省き、重複先入力・関連づけのサブ画面は追加しない。duplicateはGitHubのnative reasonであり、not_plannedやlabelで代用しない。

メニューは上下矢印/Home/End、Enter/Spaceで操作できる。Escapeはメニューだけを閉じて三角へfocusを戻し、Tab/Shift+Tabは三角を起点に次/前の操作へ進み、外クリックは移動先のfocusを奪わない。Issue切替・drawer終了・公開失効・保存開始で閉じる。同Issue送信中は主ボタンと三角の両方を無効にし、既存のqueueと結果不明fenceを共有する。既知失敗後は再取得してから理由を選び直せるが、主ボタンは再試行時もcompleted。既に閉じたIssueの理由やreopen後の正本理由を推測・上書きしない。GitHubに選択理由が反映されたと確認できない応答を成功表示しない。

重複として閉じたIssueも見送りと同様、見積対象（全体・残り・未見積）と完了成果から除外する。Project Statusの同期を待たず正本stateReasonを使い、既存の保存済み過去観測は書き換えない。

## チームの付箋の棚と Issue 化（2026-11-25）

- 棚はボードの左に置く Issue にならない仕事の一言メモ（ADR 016）。紙の付箋の淡い黄と細いテープで、ボードの Issue 付箋（type 色）と区別する。全画面（F）では隠す。
- 未完了の付箋には、hover・focus のときだけ「Issue に」（11px の枠付き小ボタン）と「×」を出す。キーボードでは付箋の上で `I`。常設にしないのは、棚の幅（約 240px）で本文の行を削らないため。 操作ボタンの並び（メモ・PBI・Issue に・×）は付箋の右上に重ね（付箋と同じ紙の色の下地）、見えない間は幅を取らない（2026-11-25、ボタンが増えて一言が数文字ずつ折り返したため）。 hover・focus の間は 1 行目の右側がボタンに隠れるが、離せば全文が見え、読み上げは付箋の aria-label に全文がある。
- 「Issue に」は、ボードを背後に残す幅 720px の中くらいのダイアログを開く（ADR 019）。全画面 88% のドロワーにしないのは、どの PBI の下に置くかをボードを見ながら決める短い作業だから。
  - 上から: 元の付箋の本文 → エラー（赤の枠と文言。色だけにしない）→ 種類（Task / PBI の radio、各 1 行の説明）→ タイトル → 親 PBI と Status（横並び、PBI では Status だけ）→ 種類ごとの欄 → 記述ルールへのリンク → 「キャンセル」「Issue を作る」。
  - 必須欄は見出しの横に赤い「必須」の文字。空のまま作ろうとすると、欄の枠を赤にして `aria-invalid` を付け、エラーに欄の名前を書き、その欄へ移る。
  - 欄の例文は `placeholder` と小さな説明文（12px・muted）に置き、値として入れない（記述ルールの「例文を value で入力済みにしない」と同じ）。
  - 作成中は主ボタンを「作成中…」にして無効化し、ダイアログに `aria-busy`。結果不明のときは主ボタンを無効のままにし、GitHub の Issue 一覧へのリンクを添える。
- 作った付箋は済みの欄へ移り、本文の下に `Issue #番号` のリンク（12px・accent・600）を付ける。棚の状態行にも「Issue #番号 を作り、付箋を済みにしました。」をリンク付きで出す。部分保存は同じ行を赤の文言で出し、済んでいない段を名前で書く。
- 関係する PBI（ADR 020）: 棚の一言入力の下に「関係する PBI」の小さな選択（11px の見出し・高さ 24px）。付箋には本文の下に `#番号 題`（11px・muted、折り返す）を出す。題は付箋に持たせず、ボードの読み取りから引く。選び直しは付箋の上の `P` か hover の「PBI」ボタンで、付箋の中に一覧（最大 6 行）を開き、Enter・クリックで決め、Escape で取り消す。
- AI の提案付箋（#117）: AI が `note_propose` に Why の下書き（memo）と関係する PBI を添えたときは、本文の下に「関係する PBI（AI の案）: #番号 題」（11px・muted）と、「Why（AI の下書き）」の見出し（11px/600・muted）＋本文の先頭 3 行（12px・行高 1.5・改行を保つ）を出す。採用前に AI が書いたものと文字で分かり、採用か却下かを判断できる量に絞る（全文は採用後のメモで読む）。採用するとそのまま付箋の関係する PBI・メモになり、Issue にする画面の親 PBI・Why の初期値になる。却下すれば残らない。
- 詳しいメモ（ADR 021）: 一言の下に「メモ」（11px・muted の summary）として折りたたみ、開くと 12px・行高 1.5 で改行どおりに出す（高さ 240px を超えたらその中でスクロール）。書くときは付箋の幅いっぱいに 5 行の欄を開き、下に「⌘/Ctrl+Enter で保存・Escape で取り消し」（11px・muted）を添える。一言は短いまま大きく見せ、長い文はメモへ分ける。
- PBI 左セルの「＋付箋」（11px の枠付き小ボタン）は担当者名と Story points の間に置き、hover・focus のときだけ幅を戻して見せる（見えない間は幅 0 で担当者名を削らず、Story points にも重ねない。hover の間だけ担当者名が少し短くなる）。左セルの最小構成（タイトル・担当者・進捗）を常設の操作で崩さないため。付箋が無効・全画面・Close 済みの PBI では出さない。押しても詳細は開かない。

- PBI 左セルの「＋タスク」（ADR 025）は「＋付箋」の隣に同じ形で置き、hover・focus のときだけ幅を戻す。付箋の棚の有無に依らず出し、Close 済み・全画面では出さない。押すと付箋の Issue 化と同じ幅 720px のダイアログ（種類の radio は無い。タイトル → 親 PBI と Status → Why → How → 作業完了条件 → 補足）を開く。プランニングで PBI を分解するとき、棚を経由せずにボードの上で 1 手で作るため。成功は画面下の通知、部分保存・結果不明はダイアログ内の赤の文言で出す。▲▼・＋付箋・＋タスクが並ぶと、棚を開いた 1920 では hover の間だけ担当者名が 1 文字程度まで縮む（離せば戻る。＋付箋と同じ許容）。

## Sprint の目標（2026-12-01、#119）

- 操作バーの「現在：Sprint N」と期間の右に小さな文字ボタン「目標」（11px/600、accent の文字・line の枠）を置き、どこからでも `G` で同じダイアログを開く。デイリーは操作バーを畳んだ全画面で 1 人の画面を共有するため、ボタンだけでなくキーで開ける。入力中・IME 変換中・ドラッグ中・他のダイアログの表示中・Ctrl/Meta/Alt/Shift 付きでは反応しない。
- ダイアログ（幅 760px）は見出し「Sprint N の目標」、期間（13px muted）、本文（18px・1.7 行高、左に 4px の accent 帯、改行を保つ）、下に「GitHub の milestone の説明をそのまま表示しています。」（12px muted）と「GitHub で書く ↗」（milestone の編集画面）。画面共有で読み上げるので本文はボードより大きくする。
- 本文は現在 Sprint の milestone の説明から HTML コメント（割当メタデータ）を除いた原文。要約・推測・Markdown の解釈はせず、テキストとして出す（4000 字で切り「…」）。チームは目標・デモする成果を milestone の説明に書いているが、ボードには番号と期間しか無く、デイリーで目標を見るのに別タブを開いていたため。
- 書くのは GitHub の milestone だけで、ボードからは書かない（説明には割当メタデータが同居し、書込み経路と競合検出を増やさないため）。値は既存の `/api/current-sprint` が読んでいる milestone カタログの description から作り、GitHub の読み取りは増やさない。
- 説明が空なら「この Sprint の milestone に目標が書かれていません。」、現在 Sprint が無い・確認できない・確認中はその旨を muted で出し（帯は line 色）、推測しない。

## スプリントレビュー用まとめ（2026-11-29）

- 操作バーの「レビュー用まとめ」で、ボードを背後に残す幅 960px のダイアログを開く。対象はボードで表示中の PBI（バーンダウンと同じ集合。Close 済みは「管理するPBI」で含める）。スライド（共有ドライブのレビューテンプレート）に載せる順に、数字 4 つ（PBI 件数・計画 SP・今回のベロシティ・前回のベロシティ）→ PBI 一覧（#番号・担当・SP・状態・タスク完了）→ デモゴールと受け入れ基準（本文の「ユーザーに提供する体験」）→ 残ったタスクと理由 →（見積があれば担当者別の残り）→ 反省を並べる。
- Sprint の目標（2026-12-01、#122）: 数字（と途中で増えた・抜けた作業）の下、PBI 一覧の前に「Sprint の目標」の節を置き、現在 Sprint の milestone の説明（#119 の目標ダイアログと同じ原文）を 15px・1.6 行高、左に 4px の accent 帯、改行を保って出す。スプリントレビューは目標をどこまで達成したかを確かめる場だが、まとめに目標が無く、ダイアログや GitHub を別に開いてスライドへ書き写していたため。PBI 一覧の前に置くのは、目標を読んでから成果（PBI と数字）を見比べる順にするため。説明が空なら「この Sprint の milestone に目標が書かれていません」を muted・帯を line 色で出す。過去の Sprint を選んだ・現在 Sprint なし・確認中・サンプル表示では節ごと出さない（推測しない）。画面・HTML・Markdown の 3 つに同じ位置で入る。値は既存の `/api/current-sprint` の goal で、GitHub の読み取り・書き込みは増やさない。
- 読み取りだけ。GitHub へは書かない。残った理由は人が書く欄で、同じタブ・同じスコープの間だけ残す（保存先を増やさない。公開範囲の失効で消す）。
- 反省（2026-11-30、#66）: 末尾に「良かったこと」「次に変えること」の 2 欄（複数行の textarea を横に 2 列、14px・1.6 行高、ラベルは数字欄と同じ muted の小見出し）を置く。スライドの最後の 1 枚を別に書いていたため。理由と同じく人が書く欄で、GitHub へは書かず、同じタブ・同じスコープの間だけ残し、表示範囲の変更と公開範囲の失効で消す。HTML と Markdown の両方の末尾に「反省」節として入り、空の欄は「（記入）」。
- 前回決めた「次に変えること」（2026-11-30、#115）: 「反省」の 2 欄の上に、前回の Sprint（前回のベロシティと同じ選び方＝レビュー中の Sprint より前の直近の終わった Sprint）で同じボード（データ元・Project・view が同じ。Milestone の選択は Sprint ごとに変わるので問わない）に書いた「次に変えること」を読み取り専用で置く。見出しは「前回（Sprint N）に決めた「次に変えること」」（数字欄と同じ muted の小見出し）、本文 14px・1.6 行高で改行を保ち、左に 4px の accent 帯を付けて入力欄と見分ける。下に 12px muted で「この端末で書いた分だけを表示します。」。レトロで前回の Try をやれたかを確かめずに新しい Try を書き、同じ改善が繰り返し出ていたため。保存はこれまでどおりこの端末の localStorage（表示範囲 × Sprint、直近 4 件）を読むだけで、GitHub へは書かず読み取りも増やさない。前回の Sprint が分からない（`/api/velocity` が読めない・終わった Sprint が無い）・この端末に記入が無いときは節ごと出さない（推測しない）。HTML と Markdown の「反省」節の先頭にも同じ見出しで入る。
- 前回のベロシティは、サーバー（`/api/velocity`）が割当メタデータ v2 の Sprint のうち期間が終わった直近 3 つについて、milestone の CLOSED/COMPLETED の PBI の Story points を Project の公開 Issue field から読んで合計し、レビュー中の Sprint より前の直近の値で欄を埋める（期日当日や終わった Sprint を選んで開いても、その Sprint 自身を「前回」にしない）。欄の下に「Sprint N の完了 PBI（自動）」、まとめの数字の下に古い順の推移を出す。SP 未設定の完了 PBI がある Sprint は合計を出すが自動では埋めない（未設定を 0 として貼らせない）。milestone の所属は読む時点のもので数える。直前の PBI は view 16（is:open）から外れているため、ボードのデータでは出せないので別の読み取りにしている。
- 読めないとき（SP の読み取りが無効・公開確認の失敗・応答の形が違う）は 0 にせず「取得できません（手入力）」と出し、欄は手入力のまま残す。人が書き換えた値は、後から届いた自動の値で上書きしない。
- 完了・見送りの数え方はバーンダウンと同じ。見送りの PBI は計画にもベロシティにも数えない。SP 未設定を 0 にせず件数で示す。ページ外（ボードの 1 画面の行数より多く選んだ PBI）も同じ集合に入れ、ボード読み取りに同梱された SP をそのまま使う（追加の読み取りはしない。個別読み取りの旧経路は表示中ページだけ読むので、ページ外は確認できない扱いになる）。公開確認済みの「未設定」と、読めていない「確認できない」を分ける。確認できない PBI が 1 件でもあれば計画と今回のベロシティは「確認できません」とし、件数を添える（部分和をスライドへ貼らせない。2026-11-30、#68）。表の SP は「—」。
- 「コピー」は 1 つだけ。スライドへ貼ると表になる HTML と、Issue コメントや AI へ渡す Markdown を同じクリップボードに載せる。結果はダイアログ内の status に文で出す。
- ボードを画像でコピー（2026-12-01、#118）: 「コピー」の左に通常ボタン「ボードを画像でコピー」を置く。スライドの「ボードのスクショ」を OS のスクリーンショットで撮ると、ダーク表示・ツールバー・ページ送りの途中が写り込み、切り抜きも要ったため。まとめと同じ PBI の集合（ページ外を含む）× ボードの 4 列を、担当者の絞り込み・全画面・ページ送りに関係なく全作業から 1 枚に描く。幅 1440 の SVG（見出しに Sprint 名・期間と PBI 件数・計画/完了 SP。PBI 列 380px に「#番号 題名」最大 3 行と SP・状態・タスク完了。列見出しに件数。各セルは「#番号 題名」1 行を、付箋色＝Issue type の固定対応の帯で並べる）を、バーンダウンと同じ svgToPng で白地・2 倍の PNG にする。1 セル 4 枚を超えたら先頭 3 件と「ほか N件（計 M件）」にし、行の高さを揃えて 6 PBI で 1440×約 920 に収める（1920 幅のスライドで本文 14px 以上）。通信・GitHub への書き込みはせず、結果と失敗（バーンダウンと同じ文言）は同じ status に出す。公開範囲の失効でまとめが消えたら描かない。
- ベロシティを画像でコピー（2026-12-01、#125）: 「ボードを画像でコピー」の右に通常ボタン「ベロシティを画像でコピー」を置く。スライドの「前回と今回のベロシティ」を毎回表計算で棒グラフに描き直していたため。前回のベロシティと同じ選び方の終わった Sprint（最大 3 件、レビュー中の Sprint より前）を古い順に、最後に今回（まとめの「今回のベロシティ」と同じ値）を濃い青 #3159C9 で、過去は淡い青 #8AA4D6 で並べた 960×540（16:9）の SVG を、svgToPng で白地・2 倍の PNG にする。棒の上に「N SP」、下に Sprint 名。取得できない Sprint は棒を描かず「取得できません」、SP を確認できない今回は「確認できません」、SP 未設定の完了 PBI がある Sprint は「SP 未設定 N件」を添え、0 や推測で埋めない。終わった Sprint の値を読み込み中・取得できないときは押せない。既に読んだ値だけで描き、通信・GitHub への書き込みはしない。結果と失敗はボード画像と同じ status に出す。
- PBI の担当（2026-11-30、#74）: PBI 一覧の PBI 名の右に「担当」列を置く。スプリントレビューでは PBI ごとに誰が担当したかを話すが、ボードの PBI 行を見ながらスライドへ手で書き写していたため。値はボードの PBI 行と同じ PBI 自身の担当者で、子 Task や author から推測しない。複数は「・」で並べ、担当が無ければ「未割り当て」、担当者を読めていない PBI は「—」（未割り当てと断定しない）。列は幅 160px を目安に名前の区切りで折り返し、PBI 名の幅を奪わない。画面・HTML・Markdown の 3 つに同じ内容を出す。追加の API 読取はしない。
- 残りの見積時間（2026-11-30、#54）: PBI 一覧に「残り h」列（「12 / 16h（未見積 1件）」、残り / 全体）を足し、残ったタスクの後に「担当者別の残り（見積）」を残りの多い順に並べる（14px、名前と値の 2 列を最大幅 480px、値は等幅数字。下に「複数担当の作業は各人に全量を数える。」を 12px muted）。レビューで「どの PBI に・誰に残りが寄っているか」をスライドへ貼るのに、ボードの PBI 行と担当者候補を手で書き写していたため。値はボードの PBI 行の残り h（#40）と担当者候補（#52）と同じ関数から受け取り、数え方を二重に持たない。断定できない PBI は「—」、人は「確認できません」とし、確認できない人は末尾に置く。見積フィールドが無い・公開確認中・サンプル表示では列も節も出さない（0h と断定しない）。画面・HTML・Markdown の 3 つに同じ内容を出す。
- 担当者別の完了件数（2026-11-30、#76）: 「担当者別の残り（見積）」の各人の値の後に「・完了 3/5件」（完了した作業数 / 担当する作業数）を足す。レビューで「誰が何件終えたか」を話すのに、担当者で絞り込んだ付箋を数えて書き写していたため。対象と完了の定義は担当者別の残りと同じ関数で数え（末端作業・見送り/取消を除く・Status「完了」か CLOSED/COMPLETED）、未見積の作業も件数には入れる。複数担当は各人に 1 件。確認できない人は今どおり「確認できません」で件数も断定しない。節を分けず同じ行に並べるのは、残りと完了を 1 人 1 行で見比べられるようにし、スライドの 1 枚に収めるため。追加の API 読取はしない。
- 途中で増えた作業（2026-11-30、#82）: 数字 4 つの下に 1 行で「途中で増えた作業 3件（PBI 1件・タスク 2件）#12 #15 …」（13px、#番号は Issue へのリンク）と、その下に 12px muted で数え方の説明を置く。レビューで計画との差や残った理由を話すのに、Issue を 1 件ずつ開いて作成日を見ていたため。数えるのは表示中の PBI とその下の作業（見送り・取消を除く）のうち、Issue の作成日時が現在 Sprint の開始以降（開始ちょうどを含む）のもの。Sprint へ入れた時刻は GitHub から読めないので、開始前に起票して途中で入れた作業は含まないと画面に書き、推測で足さない。起票日時を読めない作業があれば「N件以上」と件数を添え、1 件も読めなければ「確認できません」。開始が分かる現在 Sprint のときだけ出し、過去の Sprint を選んだとき・現在 Sprint なし・サンプル表示では出さない（0件と断定しない）。画面・HTML・Markdown の数字の節に同じ内容を出す。作成日時は既存のボード読み取りに `createdAt` を足して取り、新しい読み取り経路・書き込みは作らない。独立した数字カードにしないのは、#番号の並びを数字の横に置けず、4 枚のカードの幅を崩すため。
- 途中で Sprint に入れた作業（2026-11-30、#85）: #82 は起票日時だけで数えたため、プランニング後に既存の Issue を Sprint へ入れた作業が漏れ、計画との差を小さく見せていた。タスクはバーンダウンの記録（ADR 012）で「Sprint 初日（学校日程があれば開始以降の最初の学校日）の最後の記録に無く、今は Sprint にある末端作業」で数える。初日のプランニングで入れた作業は計画に含まれる。記録はまとめを開いた後に届くので、届くまでは #82 の数え方と説明のまま出し、届いたら 1 行と説明・コピーの元を同じ数え方に差し替える（理由・反省の入力は作り直さない）。見出しは「途中で増えた作業（PBI は Sprint 開始以降に起票・タスクは初日 M/D の記録に無かったもの）」。初日の記録が無く後の日と比べたときはその日付を書き、記録が無い・壊れている・まとめの現在 Sprint と記録の Sprint が違うときは記録を使わない。PBI は記録に一覧が無いので起票日時のまま（作業の無い PBI を「途中で入った」と誤って数えないため）。記録は `GET /api/burndown` の `entered` を読み、新しい GitHub 読み取り・書き込み・保存は作らない。
- 途中で抜けた作業（2026-11-30、#91）: 「途中で増えた作業」の下に同じ体裁で「途中で抜けた作業 3件（別の Sprint へ 1件・見送り・取消 1件・Sprint 外 1件）#13→Sprint 11 #12」を出す。レビューで計画との差を話すとき、増えた分しか見えず、プランニングで約束して途中で外した作業を Issue の履歴から探していたため。数えるのはバーンダウンの記録（#85 と同じ基準の日＝初日の最後の記録）で Sprint にあった末端作業（見送り・取消を除く）のうち、今は別の Sprint・見送り/取消・観測に無い（Milestone や Project から外したなど）もの。記録の差でしか分からないので、記録が届いたときだけ出し、届く前・記録が無い・別 Sprint の記録・過去の Sprint では出さない（0件と断定しない）。初日より後に入れて抜いた作業と PBI は記録の差に現れないので含まないと画面に書く。#番号は応答の表示にだけ載せ（観測の snapshot には保存しない）、観測に無くなった作業は番号が分からないので件数だけ数える。移った先は「→Sprint 11」とリンクの後ろに添える。画面・HTML・Markdown に同じ内容を出す。
- 操作バーの時計アイコン（Y、初期 OFF）で、前の学校日の最終観測から変わった付箋に印を付ける。付箋の地色は変えず、左端の 4px の accent 帯と、担当者の右の短い語（移動・完了・追加、11px/600 の枠付き）で示す。語の aria/tooltip に前日の Status を入れる。集計は折りたためる操作バーではなく PBI 列の見出しに「11/27→ 移動3・完了2」の形で出し（0 件の種類は省く）、表示中の付箋だけ数える。前の学校日は学校日程から選び、日程が無ければ今日より前で最後に観測した日。その日の観測が無い・保存 summary と合わないときは「11/27 は未観測」と出して印を付けない（変化なしと断定しない）。観測はバーンダウンと同じ `/api/burndown` の `daily` で、切替を押したときだけ 1 回読む。ボードの定期同期では読み直さない。デイリースクラムで 1 人が画面を共有して昨日からの変化を口頭で探していたため。
- 同じ切替で、Doing・Wait の列にあり、前の学校日とその前の学校日の最終観測でも今と同じ Status の付箋（2 学校日以上動いていない）に「停滞 N日」の語を付ける（2026-11-30、#97）。デイリーで「困りごと」を本人が言わなくても拾えるようにするため。N は前の学校日から遡って観測が続いた学校日の数で、観測の欠けた日より前は推測しない。動いた印ではないので左端の帯は付けず、語は橙（`status-orange`、白との比 5.03。dark では #FFA657）で accent の移動・完了・追加と区別する。aria/tooltip は「作業中 のまま 3 学校日（11/25 の観測から変化なし）」。集計は同じ見出しに「停滞N」で足す。ToDo・Done、完了・見送り・取消、前の学校日から動いた付箋には付けない。値は `comments=1` の `daily.stale` で、保存済みの日次 snapshot を直近 6 学校日まで 1 回の batch get で読んで数える（GitHub の読み取りは増やさない）。
- 同じ切替で、前の学校日が終わった後（JST）に最終コメントが付いた付箋は、コメントの吹き出しを accent の枠にして「新」を添える（集計は「移動1・コメント2」と並べ、Status の印と同じ付箋に付いてもよい）。4 件のセルで Issue 番号の行が隠れても見えるよう下段に置き、一覧の小型付箋は avatar・h・title を優先して吹き出しを出さないままにし、左端の帯と見出しの集計で示す。吹き出しが無い（件数を読めていない）付箋は「コメント」の語の印にする。判定は GitHub の最終コメントの作成時刻だけで、本文は読まない。基準を前の学校日の最終観測にしないのは、日ごとの記録が Status の変わったときにしか書き直されず、その日のコメントが印に入るかが他の付箋の動きで揺れるため。最終コメントの時刻は切替を押したときの `/api/burndown?comments=1` だけで読み、ボードの定期同期とバーンダウン表示の読み取りは増やさない。1 件でも読めなければ「コメントは読めません」と出し、0 件と断定しない。コメント数だけでは昨日から議論が動いた作業が分からず、デイリーで見落としていたため。
- `A` / `Shift+A`（2026-11-30、#94）で担当者の絞り込みを次の人・前の人へ送る。デイリーで 1 人が画面を共有し、話す人が変わるたびにツールバーの担当者を開いて名前を探していたため。送る順は担当者の選択肢の並びのまま（ツールバーで見える順と一致させる）で、表示中の PBI の作業に担当として出てくる人だけを回る（作業の無い候補者で空のボードを映さない）。最後の人の次は「全員」に戻る。送るたびに通知へ「担当者: 名前（2/5人目）」を出し、ツールバーの見た目は変えず、案内はヘルプと aria-keyshortcuts に置く。担当者の trigger に tooltip は足さない（focus 中に出た tooltip が、開いた候補一覧を閉じる Escape を先に消費し、2 回押さないと閉じなくなるため）。入力中・ダイアログ/一覧の表示中・IME 変換中・ドラッグ中・Ctrl/Meta/Alt 付きでは反応しない。表示の絞り込みだけで GitHub へは書かず、読み取りも増やさない。
- 担当者の絞り込みの「未割り当て」（2026-12-01、#127）: デイリーで「まだ誰も持っていない作業」を、6 PBI × 4 列の付箋を目で追わずに見つけ、その場で担当を決めるため。表示中の PBI（ページ外を含む、担当者の絞り込みと同じ範囲）に担当者の居ない作業があるときだけ、選択肢の末尾に「○ 未割り当て」を出す（無いのに選べると空のボードになるため。選んでいる間は残す）。候補には人と同じ計算で「残り Nh · 完了 n/m件」を添える。`A` では人を回った後・「全員」の前に送り、通知は「担当者: 未割り当て」、人の「N/M人目」の M には数えない。値は login に使えない「:」を含む `:unassigned` で、実在の login と衝突しない。表示の絞り込みだけで、読み取りも増やさない。

## 会議まとめ（2026-11-22）

議事録・文字起こしを、見たい時だけAIで整理して一枚で見せる補助機能（ADR 015）。ボードの主役を奪わないよう、ツールバーの「会議まとめ」（M）からだけ開き、常設パネル・通知・自動生成は置かない。

ドロワーはIssueエディターと同じ右端88%・左12%にボードの文脈を残す。上段一行に「議事録から選ぶ／貼り付け」・日付・「文字起こしも読む」・主操作「AIで整理」・閉じる。結果は見出し（日付・入力範囲・AIによる整理）→一行の要旨→2〜3文の概要→原文リンクとMarkdownコピー、の順で上に置く。

本体は「決まったこと」「次にやること」「未決・持ち越し」の3列。列は上辺3pxの印で区別し、色は決定=status-green、やること=accent、未決=status-orange。見出しの文字と件数で意味を伝え、色だけに頼らない。各項目は14px/1.7の本文に、12pxの小チップ（要確認・担当・期限・PBI番号・話題名）と文字起こし時刻のリンクを続ける。担当が記録に無い時は破線の「担当未定」を出し、推測で埋めない。「要確認」はorangeの輪郭＋12%の淡い内側（Statusチップと同じ作り）。

文字起こしを読んだ時だけ、「会議の流れ」を横一列の時刻＋短いラベルで示す。続く「話題」は340px以上の自動gridのカードで、状態チップ（結論あり=green／未決=orange／共有=gray）、題、要約、要点、PBIチップ、根拠時刻を置く。話題カードと3列の項目は、hover/focusで同じ話題をselected面とaccent境界で相互に強調し、項目の話題名チップから該当カードへ移る。PBIチップはドロワーを閉じてボードと同じエディターを開く。

読み込み中は結果領域をaria-busyにし、経過秒数だけを示す（架空の進捗率は出さない）。7秒以降は待ち時間の目安を添える。失敗は理由と「もう一度整理する」を出し、自動で再送しない。AIが未設定・議事録リポジトリ未承認の時は、ボタンを無効にするか貼り付けへ切り替え、理由を一文で示す。公開モードではボタンごと出さない。結果の末尾に「AIが記録から整理した内容。担当・期限・決定は原文で確認」と生成モデル・時刻を常に添える。

アニメーションはドロワーの出入りと強調の180msのみ、reduced-motionで止める。トークンは既存のink/muted/line/surface/selected/accent/status-*だけを使い、ダークモードも同じ役割で切り替わる。
