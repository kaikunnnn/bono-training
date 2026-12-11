# 新規登録フロー 部品ごとのUI表現リサーチ（デザインシステム編）

Oct 30, 2026

## サマリー

**結論：新規登録の部品は、「入力欄」「ボタン」「選ぶ部品」「生年月日」「写真」「タグ」「エラー」の7種類です。数値は Carbon、ボタンの規則は Apple と Google、挙動の規則は GOV.UK が最も詳しかったです。**

- **入力欄：** 高さ 40〜48px、左右の余白 16px。ラベルは欄の外の上。placeholder はラベルの代わりにしない。フォーカスとエラーで線が 2px になる。
- **ボタン：** 押せる範囲は 44×44pt 以上。Apple と Google のボタンは、文言・色・ロゴを変えられない。
- **選ぶ部品：** 言語は検索付きドロップダウン、レベルはラジオボタン。どちらも最初に選んでおかない。
- **生年月日：** 日・月・年の3つの数字欄。エラー文の例文が用意されている。
- **写真：** 写真専用の規定は見つからず、ファイルアップローダーの規定で代用した。
- **タグ：** タグを押すと選択、もう一度押すと解除。選んだものと選んでいないものの違いをはっきりさせる。
- **エラー：** 画面上部の「まとめ」と、欄のすぐ下の赤い文字の2か所に出す。

**ホバー：** 具体的な挙動を定めた文献は、読めた範囲にありませんでした。詳しい理由は最後の節に書いています。

**確定と提案の見分け：** 「確定」はページに書いてあること、「【提案】」は私の解釈です。

## 調べた範囲と、選んだデザインシステム

**結論：Apple HIG、Carbon（IBM）、Material（Google）、GOV.UK の4つを使いました。** 数値が最も書いてあるのは Carbon です。

| デザインシステム | 選んだ理由 | 数値が書いてあるか |
| --- | --- | --- |
| [Apple Human Interface Guidelines](https://developer.apple.com/design/human-interface-guidelines/) | iOSの公式基準。Appleでログインのボタン規則もここにある | ボタンの押せる範囲（44pt）とAppleボタンの寸法は書いてある。入力欄の高さは書いていない |
| [Carbon Design System](https://carbondesignsystem.com/) | 入力欄の高さ・余白・線の太さ・文字サイズが表で公開されている | 多い |
| [Material（Google）](https://material-web.dev/components/text-field) | Androidの公式基準。Googleでログインのボタン規則もここにある | 線の太さと幅は書いてある。高さは読めたページに無かった |
| [GOV.UK Design System](https://design-system.service.gov.uk/) | 文言と挙動の規則が細かく、実際に触れる例がある | 高さの数値は無い。挙動の規則が中心 |

**読めなかったもの（正直に書きます）**

- Material 3 の公式デザイン面（m3.material.io）は、このセッションでは本文が読めませんでした。そのため、Material の数値は Android 公式の GitHub 文書と Material Web の文書から取っています。
- ホバーの具体的な数値（色の濃さなど）は、読めたページのどれにも書いてありませんでした。分かった範囲は、各節に正直に書きます。

**画像について：** この文書に画像そのものは貼れません。各システムが公開している図のURLを載せています。図のURLは各ページの中身から読み取ったものです。私の環境からは開けなかったので、クリックして見られるかは確認できていません。開けないものがあれば、教えてください。

## テキスト入力（メール、パスワードなど）

**結論：入力欄の高さは 40〜48px が基準で、ラベルは欄の外の上に置き、エラーは赤い線と文字で出します。** 数値は Carbon の仕様表が根拠です。

### 数値（確定：Carbon の仕様表）

| 項目 | 値 | 出典 |
| --- | --- | --- |
| 高さ（大） | 48px | [Carbon 仕様](https://carbondesignsystem.com/components/text-input/specifications) |
| 高さ（中） | 40px | 同上 |
| 高さ（小） | 32px | 同上 |
| 左右の余白（欄の中） | 16px | 同上 |
| ラベルと欄のすき間 | 8px | 同上 |
| 補助文字と欄のすき間 | 4px | 同上 |
| 線の太さ（普段） | 下線 1px | 同上 |
| 線の太さ（フォーカス中） | 2px | 同上 |
| 線の太さ（エラー） | 2px | 同上 |
| 文字サイズ：ラベル／補助文字／エラー文 | 12px | 同上 |
| 文字サイズ：入力した文字 | 14px | 同上 |
| Android の線の太さ | 普段 1dp、フォーカス中 2dp | [Material Android](https://github.com/material-components/material-components-android/blob/f394903fd3552f9331bbc772f26be879c9515696/docs/components/TextField.md) |
| Android の幅 | 最小 56dp（ラベル無し）／88dp（ラベル有り）、最大 488dp | 同上 |

### 状態ごとの見え方と動き

| 状態 | 起きること | 出典 |
| --- | --- | --- |
| 普段 | ラベルは文字色、欄は背景色、下線は濃いめのグレー | Carbon |
| フォーカス | 線が 2px になり、フォーカス色になる | Carbon、Material |
| エラー | 線が 2px の赤になり、赤いアイコンと赤い文字が出る。補助文字はエラー文に入れ替わる | Carbon、Material |
| 入力不可 | 文字が薄くなる。下線が消える | Carbon |
| ホバー | **入力欄そのものの規定は読めたページに無かった**。Carbon で規定があるのはパスワードの目のアイコンだけ | Carbon |

### ラベルと補助文字の規則（確定）

- ラベルは欄の外の上に置く。「Labels… above the input」（[GOV.UK](https://design-system.service.gov.uk/components/text-input)）
- 「placeholder は、ラベルの代わりにしない。大事な情報も入れない」（[Carbon](https://carbondesignsystem.com/components/text-input/usage/)）
- GOV.UK は、placeholder を使うな（消える、読み上げが不安定、コントラスト不足）と書いている。
- ラベル末尾にコロンを付けない（Carbon、GOV.UK）。
- 補助文字は欄の下に出し続け、エラーの間だけエラー文に入れ替える（Carbon、Material）。
- 補助文字は短い1文で、句点を付けない。リンクを入れない（GOV.UK）。
- コピー＆ペーストを禁止しない（GOV.UK）。パスワード欄でも同じ考え方です。

### 入力の種類ごとの設定

- メール欄：メール用キーボードを出す（[Apple HIG](https://developer.apple.com/design/human-interface-guidelines/text-fields.md)）。自動入力のための属性を付ける（GOV.UK、WCAG 2.2 の 1.3.5）。
- パスワード欄：伏せ字の専用欄を使う（Apple HIG）。表示と非表示を切り替える目のアイコンを付ける（Material、Carbon）。
- 右端の「消す」ボタン：iOSでは入力欄の右端に出す（Apple HIG）。Android では入力があるときだけ出す（Material）。
- メール欄は、別の欄に移ったときに確認する。ユーザー名とパスワードは、移る前に確認する（Apple HIG）。

### 実際に見られる図と、触れる例

- Carbon の状態一覧の図：[text-input-style-states-fixed.png](https://s3.us-south.cloud-object-storage.appdomain.cloud/cxp-prod-payload-cms/text-input-style-states-fixed.png)
- Carbon の寸法の図：[text-input-style-size-1.png](https://s3.us-south.cloud-object-storage.appdomain.cloud/cxp-prod-payload-cms/text-input-style-size-1.png)
- Carbon の構造の図：[text-input-style-structure-fixed.png](https://s3.us-south.cloud-object-storage.appdomain.cloud/cxp-prod-payload-cms/text-input-style-structure-fixed.png)
- Carbon のパスワード欄の状態の図：[text-input-password-style-states-fixed.png](https://s3.us-south.cloud-object-storage.appdomain.cloud/cxp-prod-payload-cms/text-input-password-style-states-fixed.png)
- Material（Android）のエラー例：[textfields\_error.png](https://github.com/material-components/material-components-android/raw/f394903fd3552f9331bbc772f26be879c9515696/docs/components/assets/textfields/textfields_error.png)
- Material（Android）の部品の名前の図：[textfields\_filled\_anatomy.png](https://github.com/material-components/material-components-android/raw/f394903fd3552f9331bbc772f26be879c9515696/docs/components/assets/textfields/textfields_filled_anatomy.png)
- Material Web の触れるデモ：[text-field stories](https://material-web.dev/components/text-field/stories/)
- GOV.UK の触れる例（エラー付き）：[Errors](https://design-system.service.gov.uk/components/text-input/error/)
- GOV.UK の触れる例（補助文字付き）：[Hint text](https://design-system.service.gov.uk/components/text-input/input-hint-text/)

### 提案（私の解釈）

- 新規登録は片手のスマホで入力する場面が多いので、高さは 48px（大）を勧めます。根拠は、押せる範囲が 44pt 以上というApple HIGのボタン規則を、入力欄にも当てはめた私の判断です。入力欄そのものにこの数値を求める文献は読めていません。

## ボタンと、Google／Appleでログインのボタン

**結論：AppleとGoogleのボタンは、各社が色・文言・余白を決めています。自分で考えるところは大きさと並べ方だけです。**

### 普通のボタン（確定：Apple HIG）

- 押せる範囲は 44×44pt 以上。「a button needs a hit region of at least 44x44 pt」（[Apple HIG: Buttons](https://developer.apple.com/design/human-interface-guidelines/buttons.md)）
- 自作のボタンは「押した状態」を必ず付ける。「Without a press state, a button can feel unresponsive」
- 目立つボタンは1画面に1〜2個。「Keep the number of prominent buttons to one or two per view」
- 選ぶべきボタンは、大きさではなく色やスタイルで強調する。「Use style — not size」
- 時間がかかる処理では、ボタンの中にクルクルを出す。ラベルも「Checkout」→「Checking out…」と変えられる（iOS）。図：[button-activity-indicator-visible](https://developer.apple.com/design/human-interface-guidelines/images/com.apple.HIG/button-activity-indicator-visible~dark@2x.png)
- ボタンの文言は、動詞で始める。例として「Add to Cart」が挙げられている。

### Appleでログイン（確定：[Apple HIG: Sign in with Apple](https://developer.apple.com/design/human-interface-guidelines/sign-in-with-apple.md)）

| 項目 | 規定 |
| --- | --- |
| 文言 | 「Sign in with Apple」「Sign up with Apple」「Continue with Apple」の3つだけ |
| 色 | 黒、白、白（枠線付き）。負けないコントラストの背景に置く。白は暗い背景、黒と白（枠線付き）は明るい背景 |
| 最小サイズ | 幅 140pt、高さ 30pt、ボタンのまわりの余白はボタンの高さの 1/10 |
| おすすめの高さ | iOS で 44pt。「44 points tall, which is the default (and recommended) button height in iOS」 |
| 文字と高さの比 | 文字の大きさは高さの 43%。例：高さ 44pt なら文字 19pt、高さ 56pt なら文字 24pt |
| 角丸 | 　初期値は丸角。自分のアプリのボタンに合わせて、直角かカプセル型まで変えられる |
| 大きさの比べ方 | 他のログインボタンより小さくしない。スクロールしないと見えない位置に置かない |
| 自作するとき | Apple公式のロゴ素材を使う。文言やロゴの色は変えない。ロゴと文字はどちらも黒かどちらも白 |

見られる図：

- [ボタンの3つの文言（Sign in with）](https://developer.apple.com/design/human-interface-guidelines/images/com.apple.HIG/apple-account-sign-in-with@2x.png)
- [黒のボタンを明るい背景に置く正しい例](https://developer.apple.com/design/human-interface-guidelines/images/com.apple.HIG/apple-account-black-yes@2x.png)
- [角丸の3段階](https://developer.apple.com/design/human-interface-guidelines/images/com.apple.HIG/apple-account-default-corner-radii@2x.png)
- [高さ 44pt と文字 19pt の比率の図](https://developer.apple.com/design/human-interface-guidelines/images/com.apple.HIG/left-aligned-correct-proportions-2~dark@2x.png)
- 触れるプレビュー：[Sign in with Apple button（Apple公式）](https://appleid.apple.com/signinwithapple/button)

### Googleでログイン（確定：[Google のブランディングガイドライン](https://developers.google.com/identity/branding-guidelines)）

| 項目 | 規定 |
| --- | --- |
| 文言 | 「Sign in with Google」「Sign up with Google」「Continue with Google」。「Google」だけは不可 |
| テーマ | Light（塗り #FFFFFF、枠線 #747775 1px）、Dark（塗り #131314、枠線 #8E918F 1px）、Neutral（塗り #F2F2F2、枠線無し） |
| 文字 | Google Sans Medium、14/20 |
| 形 | 長方形かカプセル型。ロゴだけのボタンもある |
| 余白（Android・Web） | ロゴの左 12px、ロゴの右 10px、文字の右 12px |
| 余白（iOS） | ロゴの左 16px、ロゴの右 12px、文字の右 16px |
| ロゴ | G の色と大きさを変えられない |
| 拡大縮小 | 自由。ただし縦横比を変えてロゴを伸ばさない |

見られる図：

- [標準の白ボタン](https://developers.google.com/static/identity/gsi/web/images/standard-button-white.png)
- [ダークのカプセル型](https://developers.google.com/static/identity/gsi/web/images/outline_dark_pill.png)
- [Android・Webの余白の図](https://developers.google.com/static/identity/images/branding_guide_android_web_spec.png)
- [iOSの余白の図](https://developers.google.com/static/identity/images/branding_guide_ios_spec.png)
- [ボタン素材一式（zip）](https://developers.google.com/static/identity/images/signin-assets.zip)

**読めなかったこと：** Google のページには、ボタンの最小サイズと、ホバー・押した状態・無効状態の規定が書いていませんでした。この部分は、自分のアプリのボタンの状態と合わせるのが無難です（提案）。

### 並べ方

- **確定：** Appleでログインのボタンは、他のログインボタンより小さくしない。スクロールなしで見える位置に置く。
- **確定：** Googleでログインを出すときは、Appleでログインと同等の方法も出す（App Store Review Guideline 4.8）。
- **提案：** ボタンの高さを一緣に揃える（44〜48px）。ロゴの左余白は各社の規定で違う（Google 16px、Appleはロゴ素材に余白が入っている）。Appleは「ロゴを揃えるために左余白を調整してよい」と書いているので、ロゴの縦線を揃えることはできます。

## 選ぶ部品（言語の選択、レベルの選択）

**結論：言語は「検索できるドロップダウン」、レベルは「ラジオボタン」を基本にし、最初は何も選ばれていない状態にします。**

### 言語の選択：ドロップダウン（確定：[Carbon Dropdown](https://carbondesignsystem.com/components/dropdown/usage/)）

- いくつかの選択肢から1つを選ぶときに使う。「Use a dropdown when the user needs to select one option from a list of predefined options」
- 選択肢が2つのときは使わない。
- リストは 6番目の選択肢からスクロールを始める。「We recommend starting a scroll at the sixth option」
- 長いリストは絞り込み（検索）を付ける。「Use filtering to narrow down a long list」
- キーボード操作：Tab でフィールドを選び、上下キーで選択肢を移動。フィールドか外をクリックすると閉じる。
- プレースホルダーは任意。選ばれていないときの表示に使える。
- 選択肢の中に装飾用の画像やアイコンは入れない。「Never use decorative images or icons within a dropdown」

このページには図のURLがありませんでした。触れるデモは Carbon の Storybook にありますが、URLを確認できたわけではありません。

### レベルの選択：ラジオボタン（確定：[Carbon Radio button](https://carbondesignsystem.com/components/radio-button/usage/)、[GOV.UK Radios](https://design-system.service.gov.uk/components/radios/)）

- 1つだけ選ぶときに使う。複数選べるならチェックボックス。
- **最初に選んでおかない。** Carbon：「By default, no option will be preselected」。GOV.UK：「Do not pre-select radio options」（見落としや、間違った答えの送信を防ぐ）
- ラベルはボタンの右に置く（左から右に読む言語）。
- 選択肢は短く、比べやすくする。「concise, easy to compare options」
- 説明がいる選択肢は、「選べるタイル（selectable tile）」を検討する（Carbon）。
- 選択肢をアルファベット順に並べる（GOV.UK）。レベルのように順番があるものにこの規則をそのまま当てるかは、文献に書いていません。ここは私の判断です。
- エラー文：選ばれていないとき、「Select …」で始める（GOV.UK）。例：「Select your level」のような形。
- ホバー：Carbon のページには記述がありません。状態は「focus, disabled, read-only, error, warning」のときに決めてある。

見られる図と、触れる例：

- Carbon：[ラジオボタンの状態](https://s3.us-south.cloud-object-storage.appdomain.cloud/cxp-prod-payload-cms/radio-button-style-2.png)
- Carbon：[クリックできる範囲](https://s3.us-south.cloud-object-storage.appdomain.cloud/cxp-prod-payload-cms/radio-button-usage-10.png)
- Carbon：[フォーム内の余白](https://s3.us-south.cloud-object-storage.appdomain.cloud/cxp-prod-payload-cms/radio-button-usage-6.png)
- GOV.UK：[ラジオボタン（基本）](https://design-system.service.gov.uk/components/radios/default/)
- GOV.UK：[ラジオボタン（エラー）](https://design-system.service.gov.uk/components/radios/error/)

### 提案（私の解釈）

- 言語は数十個あるので、「検索付きドロップダウン」を勧めます。根拠は Carbon の「6番目からスクロール」「長いリストは絞り込み」です。
- レベルは、「初級」「中級」などの説明文を付けたいときは「選べるタイル」を使うのが Carbon の考え方に沿います。このアプリでのレベル表示の具体案は、文献に無いので、あなたが決めるところです。

**読めなかったもの：** Apple HIG のピッカー、セグメントコントロール、Material のメニューとラジオボタンのページは、このセッションで読めませんでした。チェックボックス（同意など）の規定もここにはありません。

## 生年月日の入力と、顔写真の追加

**結論：生年月日は「日・月・年」の3つの数字欄。写真は「ボタンで選ぶ」方式で、形式とサイズの制限を先に伝えます。**

### 生年月日（確定：[GOV.UK Date input](https://design-system.service.gov.uk/components/date-input/)）

| 項目 | 規定 |
| --- | --- |
| 形 | 「Day」「Month」「Year」の3つの欄。この順番。「fieldset」でまとめ、「legend」で説明する |
| 欄の幅 | 日・月は2桁分、年は4桁分 |
| 補助文字 | 例：「For example, 31 3 1980」。例の日付は、質問に対して正しい日付にする |
| 自動入力の属性 | `bday-day`、`bday-month`、`bday-year`（WCAG 2.2 の 1.3.5 に必要） |
| エラー：未入力 | 「Enter your date of birth」 |
| エラー：一部空 | 「Date of birth must include a month」「Year must include 4 numbers」 |
| エラー：実在しない日 | 「Date of birth must be a real date」 |
| エラー：未来の日 | 「Date of birth must be in the past」 |
| 赤い枠の付け方 | 日付全体のエラーは3つとも赤枠。一部の欄だけのエラーはその欄だけ赤枠、メッセージに欄の名前を入れる |

見られる例：

- [生年月日（基本）](https://design-system.service.gov.uk/components/date-input/date-of-birth/)
- [エラー（日付全体）](https://design-system.service.gov.uk/components/date-input/error/)
- [エラー（1つの欄だけ）](https://design-system.service.gov.uk/components/date-input/error-single/)

**読めなかったこと：** iOS の日付ピッカー（ホイール型）についての Apple HIG のページは読めませんでした。このアプリでホイール型と数字欄のどちらが良いかを、文献で比べられていません。

**【提案】** このアプリはスマホ中心なので、数字欄にする場合は数字キーボードを出します（Apple HIG の「適切なキーボードを出す」の考え方をあてはめたものです）。年齢チェックの文言は、中立的に聞く（FTC COPPA FAQ）。「何歳未満は使えません」を先に見せると、嫌でも年齢を詐称する人が出てしまうため。

### 顔写真の追加

この用途だけを決めた部品の仕様は、読んだデザインシステムの中にありませんでした。とりあえず読めたファイルアップローダーの規定と、前回調べた許可の規則を載せます。

**確定：[Carbon File uploader](https://carbondesignsystem.com/components/file-uploader/usage)**

- ボタンで選ぶ型：「Upload one or more files by clicking an action button that prompts a file selection dialog」
- ドラッグ＆ドロップ型もあるが、スマホではボタン型を使う（ここはこのページを素直に読んだときの解釈です）。
- ファイルの形式とサイズの制限は説明文で先に伝える。「Descriptions help communicate…what file size or format limitations there are」
- アップロード中のファイルは「loading」「success」「uploaded」の3つの状態。失敗したときはそのファイルにエラー状態を出す。
- 削除：「x」アイコンを押す。キーボードでも Space か Enter で削除できる。
- ファイル全体の問題は、入力欄の下に出すインラインのエラー通知でもよい。
- サムネイルやプレビューについての記述はこのページに無かった。

**確定：写真へのアクセス許可（前回のレポートで読んだ内容）**

- Apple HIG の Privacy：その機能を初めて使うときに許可を求める。
- 詳しい表現と出典は、「必須対応リサーチ」（同じセットの research-industry-signup-requirements.md）にあります。

**【提案】**

- 写真の選択ボタンは、丸い枠の中に「写真を選ぶ」を置く形がよくありますが、この形を直接規定した文献は読めていません。
- ボタンの押せる範囲は 44×44pt 以上にする（Apple HIGのボタンの規則をあてはめたもの）。

## 興味選択のチップ、進み具合、エラー表示

**結論：興味は「選べるタグ」を並べ、進み具合は3ステップ以上のときだけ出し、エラーは「画面上部のまとめ＋欄のすぐ下」の2か所に出します。**

### 興味の選択：選べるタグ（確定：[Carbon Tag](https://carbondesignsystem-24524hn7q-carbon-design-system.vercel.app/components/tag/usage)）

このページは Carbon のプレビュー版のサイトです。公式サイトと内容が一致するかは確認していません。

- タグのどこを押しても選択状態になり、もう一度押すと解除。
- 選択されたタグと、されていないタグは、「はっきりした違い」を保つ。「Selectable tags should always remain in high contrast」
- ラベルは数語、できれば 20文字未満。
- サイズは小・中・大の3つ。中が標準。
- 6個以下なら1行に並べる。多いときは横1行並べはしない。折り返しが5行を超えるなら、別の部品を検討する。

「音楽」「旅行」などの興味は数十個になるので、折り返しが5行を超える可能性があります。そのときの代わりの部品は、読んだ範囲では指定されていません。カテゴリで区切るのは\*\*【提案】\*\*です。

**読めなかったもの：** Material 3 のチップ（filter chip）の公式ページ。

### 進み具合の表示（確定：[Carbon Progress indicator](https://carbondesignsystem.com/components/progress-indicator/usage/)）

- 使うのは、「一直線の手順で、3ステップ以上」のとき。
- ステップが3未満のときは使わない。
- 状態は7つ：完了、現在、未着手、エラー、無効、ホバー、フォーカス。
- 初期状態では「押せない」。押せる版を選べば、各ステップに戻れる。

このアプリは、登録画面が「ログイン方法→言語→生年月日と写真→興味」の約4ステップです。この規定に照らすと、進み具合の表示は使える条件を満たします。ですが「必ず出す」という記述はありません。出すかどうかは、あなたが決めるところです。

### エラー表示（確定：GOV.UK）

| 部品 | 規定 | 出典 |
| --- | --- | --- |
| エラーのまとめ | 検証エラーが1つでもあれば必ず出す。メインの一番上に置く。表示時にキーボードのフォーカスを移す。見出しは「There is a problem」。各エラーは該当の欄にリンクする | [Error summary](https://design-system.service.gov.uk/components/error-summary) |
| 欄のエラー | 質問文と補助文字の後ろに赤で出す。赤い枠でメッセージと質問を結ぶ。スクリーンリーダー用に「Error:」を隠しテキストとして付ける | [Error message](https://design-system.service.gov.uk/components/error-message/) |
| 文言 | 平易な英語、前向き、要点だけ。「何が起きたか」と「どう直すか」を書く。「An error occurred」「This field is required」のような一般的な文は避ける。「you forgot」「illegal」「prohibited」「sorry」「oops」を使わない | 同上 |

見られる例：

- [エラーのまとめ（基本）](https://design-system.service.gov.uk/components/error-summary/default/)
- [エラーのまとめ（欄へのリンク）](https://design-system.service.gov.uk/components/error-summary/linking/)
- [画面全体の例](https://design-system.service.gov.uk/components/error-summary/full-page-example/)
- [欄のエラー（基本）](https://design-system.service.gov.uk/components/error-message/default/)

**注意：** GOV.UK のエラー表示は Web ページを前提にしています。スマホアプリでは、「まとめ」を画面上部に出すかどうかを、文献が解決していません。この部分は\*\*【提案】\*\*として、最初のエラー欄へスクロールしてフォーカスを移す、という置き換えがあり得ます。

エラーが出るタイミング：

- Carbon：リアルタイム検証を使える。そうでなければ、送信時に検証する。
- Apple HIG：メール、別の欄に移ったとき。ユーザー名とパスワード、移る前。
- Material Web：送信時に制約検証をかけるのを勧める。

## 数値の一覧、触れる参考リンク、未確認、参考元

### 数値の一覧（部品ごと、確定のものだけ）

| 部品 | 数値 | 出典 |
| --- | --- | --- |
| 入力欄の高さ | 32／40／48px（小／中／大） | Carbon |
| 入力欄の左右の余白 | 16px | Carbon |
| 線の太さ | 普段 1px、フォーカス・エラー 2px（Androidは1dp・2dp） | Carbon、Material Android |
| 文字サイズ | ラベル・補助文字・エラー文 12px、入力 14px | Carbon |
| ボタンの押せる範囲 | 44×44pt 以上 | Apple HIG |
| Appleでログイン | 最小 140×30pt、おすすめ高さ 44pt、文字は高さの 43% | Apple HIG |
| Googleでログイン（iOS） | ロゴの左 16px、右 12px、文字の右 16px | Google |
| Googleでログイン（Android・Web） | ロゴの左 12px、右 10px、文字の右 12px | Google |
| 生年月日の欄幅 | 日・月 2桁分、年 4桁分 | GOV.UK |
| ドロップダウン | 6番目の選択肢からスクロール | Carbon |
| タグ | 20文字未満、6個以下なら1行 | Carbon |
| 進み具合の表示 | 3ステップ以上で使う | Carbon |

### ホバーについて（あなたの質問への答え）

**結論：ホバーの具体的な挙動を定めた文献は、読めた範囲にありませんでした。** 理由は2つです。

- このアプリは iOS と Android のスマホです。スマホにはカーソルが無いので、ホバーは主役ではありません。Apple HIG はボタンについて「押した状態」を必ず付けるように書いています。
- Material のホバーの数値（余白や透明度）は、Material 3 の公式ページが読めずに確認できませんでした。Carbon は入力欄のホバーを規定していません。

**【提案】** Web（PC）版も出すときに、ホバーを足す。スマホ版では「押したとき」「フォーカス」「エラー」「無効」の4状態を先に作ります。

### このレポートで読めなかったこと

- Material 3 の公式デザインページ（m3.material.io）。JavaScript で表示されるページで、本文を取得できませんでした。
- Apple HIG のピッカーとセグメントコントロール。このセッションの取得範囲外でした。
- Carbon のボタンの寸法ページと、チェックボックスのページ。
- 顔写真（アバター）だけを扱う部品の今いう規定。
- 実際に端末で触って確かめること。このレポートのリンク先をあなたの目で確認してください。

### 参考元（実際に開いたページ）

- [Apple HIG: Text fields](https://developer.apple.com/design/human-interface-guidelines/text-fields.md)
- [Apple HIG: Buttons](https://developer.apple.com/design/human-interface-guidelines/buttons.md)
- [Apple HIG: Sign in with Apple](https://developer.apple.com/design/human-interface-guidelines/sign-in-with-apple.md)
- [Apple HIG: Onboarding](https://developer.apple.com/design/human-interface-guidelines/onboarding.md)
- [Carbon: Text input 仕様](https://carbondesignsystem.com/components/text-input/specifications)
- [Carbon: Text input 使い方](https://carbondesignsystem.com/components/text-input/usage/)
- [Carbon: Dropdown](https://carbondesignsystem.com/components/dropdown/usage/)
- [Carbon: Radio button](https://carbondesignsystem.com/components/radio-button/usage/)
- [Carbon: File uploader](https://carbondesignsystem.com/components/file-uploader/usage)
- [Carbon: Progress indicator](https://carbondesignsystem.com/components/progress-indicator/usage/)
- [Carbon: Tag（プレビュー版サイト）](https://carbondesignsystem-24524hn7q-carbon-design-system.vercel.app/components/tag/usage)
- [Material Web: Text field](https://material-web.dev/components/text-field)
- [Material Components Android: TextField](https://github.com/material-components/material-components-android/blob/f394903fd3552f9331bbc772f26be879c9515696/docs/components/TextField.md)
- [Google: Sign in with Google ブランディング](https://developers.google.com/identity/branding-guidelines)
- [GOV.UK: Text input](https://design-system.service.gov.uk/components/text-input)
- [GOV.UK: Date input](https://design-system.service.gov.uk/components/date-input/)
- [GOV.UK: Radios](https://design-system.service.gov.uk/components/radios/)
- [GOV.UK: Error summary](https://design-system.service.gov.uk/components/error-summary)
- [GOV.UK: Error message](https://design-system.service.gov.uk/components/error-message/)

## Uber（Base Web）のフォームと選択UI

**結論：Base Web のドキュメントは部品の設定項目（プロパティ）と挙動が中心です。高さや余白のピクセル数値は、読めたページにありませんでした。** 数値は Carbon、挙動の補強は Base Web、と使い分けるのが合います。

### この節の前提

- 対象は PC の Web（React）向けです。スマホアプリ向けではありません。
- 読んだのは、古いバージョンのドキュメント（v8）です。最新版のサイトはこのセッションでは開けませんでした。最新と違う点があるかもしれません。
- GitHub のソースコード（ピクセル数値が書いてある場所）も、このセッションでは開けませんでした。
- ライセンスは MIT（[GitHub](https://github.com/uber/baseweb)）。

### フォームコントロール（ラベル・補助文字・エラー）（確定：[Form control](https://v8.baseweb.design/components/form-control)）

- ラベルは入力欄の上。「A label rendered above the input field」
- 補助文字（caption）は入力欄の下。
- エラーがあると、エラー文は補助文字の代わりに表示される。「 rendered in place of caption as an error message」
- 「成功」状態（positive）もあり、文字列を渡せば同じ場所に表示される。
- 子の部品は1つだけ。ラベルと入力欄を `htmlFor` でつなぐ。
- チェックボックスとラジオでは、ラベルは部品の右の文字。
- 必須マークの規定はこのページにありません。

Carbon と同じ考え方です（ラベル上、補助文字下、エラーで入れ替え）。ここは「2社以上が同じ」という裏付けになります。

### 入力欄（確定：[Input](https://v8.baseweb.design/components/input)）

- 「消す」ボタン（clearable）を付けられる。右端のアイコンを押すか Escape キーで消える。
- type を password にすると、右端に「表示／非表示」の切り替えボタンが自動で付く。
- 前後に文字を付けられる（例：「@」、「.com」、「$」）。
- サイズの名前と状態の例はあるが、ピクセル数値は読めなかった。

### 言語の選択：セレクト（確定：[Select](https://v8.baseweb.design/components/select)）

- 最初から、文字で絞り込める検索が有効（searchable の初期値は true）。
- 選んだ値を消すアイコンが、値があるときに出る（clearable の初期値は true）。
- Escape で値を消せる。Backspace や Delete でも選択を外せる。
- サイズは default、compact、large。
- 「Select with many options」「Select in a modal dialog」の例がある。
- エラー状態を指定できる。

Carbon の「長いリストは絞り込み」と同じ方向です。言語選択を「検索付き」にする判断を、もう1社が支持しています。

### レベルの選択：ラジオ（確定：[Radio](https://v8.baseweb.design/components/radio)）

- グループの初期値は空文字（何も選ばれていない）。
- 並べ方は縦が初期値で、横並びの例もある。
- ラベルの位置は右が初期値。上・下・左も選べる。
- グループ全体をエラー状態にできる。
- ラベルが画面に見えないときは aria-label、見えるときは aria-labelledby。

Carbon と GOV.UK と同じ「最初は選んでおかない」です。これで、3社が同じ考えになりました。

### チェックボックス（確定：[Checkbox](https://v8.baseweb.design/components/checkbox)）

- 一部だけ選んだ「中間」の状態（indeterminate）がある。
- チェックマーク型と、トグルスイッチ型を切り替えられる。トグルは「オンのときは色付き、オフのときはグレー」。
- エラー状態と無効状態がある。
- 「同意する」のような使い方の指示はこのページにありません。

### ホバー

ホバーを指定する設定項目（onMouseEnter、onMouseLeave）はラジオにありますが、ホバー時の見た目の規定は読めませんでした。ここも分からないままです。

### 見られるデモ

各ページの下部に、操作できるライブの例があります（リンク先は上の各見出しのページ）。例として、Select に「Select with many options」、Radio に「Error state」、Checkbox に「Indeterminate state」、Input に「Clearable」と「Input for passwords」があります。ライブの例の個別URLはページから取れませんでした。ページを開いて、下にスクロールしていただく形になります。

### 【提案】

- スマホでの登録では、Base Web のピクセル数値を直接使うより、Carbon と Apple の数値を基準にして、Base Web は「もう1社も同じ考え」という裏付けに使うのが安全です。
- Base Web のドキュメントには、「なぜそうするか」のデザインの理由はありません。理由は Carbon と GOV.UK の文章が詳しいです。
