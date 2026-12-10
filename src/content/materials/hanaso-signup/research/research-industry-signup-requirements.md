# 新規登録フロー 必須対応リサーチ（一次情報ベース）

Oct 30, 2026

## サマリー

**結論：登録フローで「確実にやらないといけない」ことは、画面ごとの決まりより、ストアの規約と法令の決まりのほうが多いです。** 特に次の7つは、原文で明記されています。

| # | 必ずやること | 根拠 | 詳しい章 |
| --- | --- | --- | --- |
| 1 | Googleログインを置くなら、iOSでSign in with Appleも置く | Apple 4.8 | 画面1 |
| 2 | アカウントを作れるなら、アプリ内から削除を始められる。Androidは、Webの削除ページも用意する | Apple 5.1.1(v)、Google Play | 全画面で共通（D） |
| 3 | プライバシーポリシーへのリンクを、アプリ内とストアに置く。データを集める前に同意を取り、撤回も同じくらい簡単にできるようにする | Apple 5.1.1(i)(ii)、Google Play、GDPR 7条 | 全画面で共通（B） |
| 4 | 生年月日を聞くなら、最低年齢と、それ未満のときの動きを決める。EUは16歳未満、米国は13歳未満に、保護者の同意が要る | GDPR 8条、COPPA | 画面3 |
| 5 | 写真は、許可の理由文を書いて求める。写真を受け付けるアプリとして、通報・ブロック・不適切な画像を防ぐ仕組みを用意する | Apple 5.1.1(ii)、1.2、Google Play | 画面3 |
| 6 | メール認証のリンクに、有効期限を付ける | GOV.UK（原文がmust） | メール認証 |
| 7 | エラーは、間違いの項目を示し、文字で説明する。色だけで示さない | WCAG 3.3.1（レベルA） | 全画面で共通（A） |

**確認できたことのうち、判断が分かれるもの**

- Appleは、「個人情報の入力を必須にできるのは、アプリの中核機能に直接関係する場合だけ」と書いています（5.1.1(v)）。顔写真を必須にするのは、この文言に照らして、説明が要ります。禁止という原文はありません。
- パスワードの最小文字数は、出典同士で数字が違います（GOV.UKは8、NISTは15）。「次へ」ボタンを押せなくするかも、出典同士で結論が違います（HIGと旧Material）。
- メールの確認は、本人確認でも年齢確認でもありません（GOV.UK）。

**あなたが決めること（私の整理です。原文が答えを出していない点）**

- パスワードを使うか、メールだけ（パスワードなし）にするか
- 顔写真を必須にするか。するなら、「中核機能に当たる理由」を何と説明するか
- 最低年齢は何歳にするか。それ未満で登録しようとした人を、断るか、保護者の同意を取るか
- メール確認が終わるまで、アプリを使わせないか。使わせながら確認を促すか
- 「興味・関心」を、登録の最後に聞くか、最初の画面に入ってから聞くか

**確認できなかったこと**は、国ごとの法令、同意画面の作り方、Material Design 3の現行版などです。章末の「確認できていないこと」を見てください。

## この調査の前提と、出典の基準

**結論：根拠は、Apple・Google・W3C・NIST・EU・米FTC・英国政府のデザインシステムの原文だけです。個人ブログとまとめ記事は使っていません。**

**使った出典（すべて原文のページを開いて確認）**

| 種類 | 出典 | 何に使ったか |
| --- | --- | --- |
| ストアの規約 | [Apple App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/)、[Google Play ポリシー](https://support.google.com/googleplay/android-developer/answer/9888076) | 審査で落ちる条件 |
| OSのデザイン指針 | [Apple HIG](https://developer.apple.com/design/human-interface-guidelines/managing-accounts)、[Material Design（旧版）](https://m1.material.io/patterns/errors.html) | 画面の作り方 |
| デザインシステム | [GOV.UK Design System](https://design-system.service.gov.uk/patterns/create-accounts)（英国政府） | 登録、メール確認、パスワード、エラー文の型 |
| 規格 | [WCAG 2.2](https://www.w3.org/TR/WCAG22/)（W3C）、[NIST SP 800-63B-4](https://pages.nist.gov/800-63-4/sp800-63b/authenticators/) | アクセシビリティ、パスワード、確認コード |
| 法令 | [GDPR（EUR-Lex）](https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX%3A02016R0679-20160504)、[米FTC COPPA FAQ](https://www.ftc.gov/business-guidance/resources/complying-coppa-frequently-asked-questions) | 同意、年齢、情報提供 |
| UX調査機関 | [Nielsen Norman Group](https://www.nngroup.com/articles/error-message-guidelines/) | エラー文（要約部分のみ） |

**使わなかったもの**：個人・企業の技術ブログ、解説サイト、AIによる要約サイト、Apple開発者フォーラムの投稿。検索で出ても、運営元の原文ページを開き直して使いました。

**各項目の強さの印（原文の言い回しに合わせています）**

| 印 | 意味 |
| --- | --- |
| 必須 | 規約・法令の原文が must / shall / 「審査に通らない」と書いている |
| 規格 | WCAGなどの適合条件。適合を目指すなら必須。適合が法的に必要かは国で違う |
| 推奨 | 原文が should / prefer / 命令形の指針として書いている |
| 解釈 | 原文は直接書いていない。私の読み |

**この調査の限界**

- 私は弁護士ではありません。法令は、重点にする国で専門家に確認してください。
- 規約は変わります。確認日は2026年10月30日です。
- GOV.UKは、英国政府のWebサービス向けです。モバイルアプリ専用ではありません。ただし、登録・メール確認・エラー文は、公開されているデザインシステムの中で最も根拠が示されている型です。
- 前回のレポートで「要確認」にしていたAppleのアカウント削除の規則は、今回、Apple公式の規約原文に**現在も載っている**ことを確認しました。

## 画面1：メールとGoogleでのアカウント作成

**結論：最大の必須事項は、Googleログインを置くなら、iOSでSign in with Appleも置くことです。** 置かないと、Appleの審査に通りません。

**ログイン方法の並べ方**

| # | やること | 強さ | 根拠（原文の要点） |
| --- | --- | --- | --- |
| 1 | iOSで、Googleログインと「Appleの条件を満たす同等のログイン」を両方置く。Sign in with Appleが、この条件を満たす | 必須 | [Apple 4.8](https://developer.apple.com/app-store/review/guidelines/)：Google Sign-Inなどでメインのアカウントを作るアプリは、「名前とメールだけを集める」「メールを非公開にできる」「同意なしに広告目的で行動を集めない」の3条件を満たす別のログインも、同等の選択肢として出さなければならない。例外は、自社のアカウントだけを使う場合 |
| 2 | Appleのボタンを、他のログインボタンより小さくしない。スクロールしないと見えない位置に置かない | 推奨 | [HIG：Sign in with Apple](https://developer.apple.com/design/human-interface-guidelines/sign-in-with-apple)「Prominently display」 |
| 3 | ボタンの文字で、方法の名前を書く（「Googleで続ける」「Appleで続ける」）。「ログイン」だけにしない | 推奨 | [HIG：アカウント管理](https://developer.apple.com/design/human-interface-guidelines/managing-accounts)「Always identify the authentication method」 |
| 4 | AppleやGoogleで来た人に、パスワードを求めない。Appleの匿名メールを選んだ人に、別のメールを求めない | 推奨 | HIG：Sign in with Apple「Don't ask people to supply a password」「Avoid asking for a personal email address…」 |
| 5 | 登録の途中で、同じ情報を2回入力させない | 推奨 | [GOV.UK：アカウント作成](https://design-system.service.gov.uk/patterns/create-accounts)。WCAG 2.2の新しい基準3.3.7「Redundant Entry」もレベルAです（[W3C](https://www.w3.org/TR/WCAG22/)。条文は今回開いていません） |
| 6 | 「アカウントを作る」と「ログイン」の違いを、はっきり見せる | 推奨 | GOV.UK：アカウント作成 |
| 7 | アカウントが必要な理由と、得られることを、短く書く | 推奨 | HIG：アカウント管理「Explain the benefits of creating an account」 |

**メールアドレスの入力欄**

| # | やること | 強さ | 根拠 |
| --- | --- | --- | --- |
| 1 | メール用のキーボードを出す。自動入力を許可する。スペルチェックを切る。貼り付けを許可する | 推奨 | [GOV.UK：メールアドレス](https://design-system.service.gov.uk/patterns/email-addresses) |
| 2 | 入力欄の目的（メール、名前、誕生日など）を、システムが読み取れるようにする | 規格 | [WCAG 1.3.5 Identify Input Purpose（レベルAA）](https://www.w3.org/WAI/WCAG22/Understanding/identify-input-purpose.html) |
| 3 | 254文字まで入れられる。画面に30文字以上見える幅にする | 推奨 | GOV.UK：メールアドレス |
| 4 | 形式エラーの文は「name@example.comのような形式で入力してください」の型にする | 推奨 | GOV.UK：メールアドレス「Enter an email address in the correct format, like name@example.com」（日本語は私の訳） |
| 5 | よくある綴りミス（hotmailをhomtailなど）は、警告だけ出して、進ませる | 推奨 | GOV.UK：メールアドレス |
| 6 | メールを2回入力させるのは、ユーザー調査で効果が出たときだけ | 推奨 | GOV.UK：メールアドレス |

**パスワードを使う場合（使うかどうかは、まだ決まっていません）**

| # | やること | 強さ | 根拠 |
| --- | --- | --- | --- |
| 1 | 最小の文字数を決める。**出典同士で数字が違います**。GOV.UKは8文字以上。NISTは、パスワードだけで認証するなら15文字以上。8文字は、多要素認証の一部として使う場合だけ | 規格 / 推奨 | [NIST SP 800-63B-4](https://pages.nist.gov/800-63-4/sp800-63b/authenticators/)「SHALL」、[GOV.UK：パスワード](https://design-system.service.gov.uk/patterns/passwords) |
| 2 | 最大の文字数で制限しない。制限するなら、64文字以上まで許可する | 規格 / 推奨 | NIST「SHOULD permit … at least 64」、GOV.UK「do not set a maximum length」 |
| 3 | 「大文字と記号を必ず入れる」のような条件は付けない | 規格 | NIST「SHALL NOT impose other composition rules」 |
| 4 | パスワードマネージャーと自動入力を使えるようにする。貼り付けも許可する | 規格 | NIST「SHALL allow the use of password managers and autofill」「SHOULD permit … paste」 |
| 5 | よく使われる弱いパスワードを拒否し、拒否した理由を伝える | 規格 | NIST「SHALL compare … against a blocklist」「SHALL provide the reason for rejection」 |
| 6 | パスワードの表示/非表示を切り替えられるようにする | 規格 | NIST「SHOULD offer an option to display the password」 |
| 7 | パスワード欄に、あらかじめ値を入れておかない | 推奨 | [HIG：データ入力](https://developer.apple.com/design/human-interface-guidelines/entering-data)「Never prepopulate a password field」 |
| 8 | Sign in with Appleを使わない場合は、パスワードよりパスキーを優先する。パスワードを使い続けるなら、2要素認証を必須にする | 推奨 | HIG：アカウント管理 |

**ボット対策（CAPTCHAなど）を入れる場合**

- 文字の書き写しや計算のような「頭を使うテスト」だけに頼ってはいけません。別の方法を用意するか、「物の見分け」タイプにします。【規格】[WCAG 3.3.8 Accessible Authentication（レベルAA）](https://w3c.github.io/wcag/understanding/accessible-authentication)
- GOV.UKは、CAPTCHAを避けるよう書いています。【推奨】GOV.UK：アカウント作成
- 解釈：前回、あなたがHelloTalkで見た「絵を順番にタップする」検証は、「物の見分け」タイプです。WCAGの例外に当たる可能性があります。ただし、別の方法を用意するべきかは、原文を読んだ限り、確認できていません。

## メールアドレスの認証

**結論：認証リンク（またはコード）に、有効期限を付けることが、原文で「must」とされています。** その他は、再送・アドレス修正・エラー説明が、そろって推奨です。

この章の主な根拠は、[GOV.UK：メールアドレスの確認](https://design-system.service.gov.uk/patterns/confirm-an-email-address)です。

| # | やること | 強さ | 根拠（原文の要点） |
| --- | --- | --- | --- |
| 1 | 認証メールのリンクに、有効期限を付ける | 必須 | 「You must set an expiry date on the email you send」 |
| 2 | リンクを、使った後・新しいリンクを送った後・メールを変更した後に、無効にする | 推奨 | 「expire the link when it's been used once / superseded / the email address has changed」 |
| 3 | 「認証メールを再送する」ボタンを置く | 推奨 | 「You should let users resend」 |
| 4 | メールアドレスを間違えた人が、変更してやり直せる | 推奨 | 「change their email address and confirm that instead」 |
| 5 | 期限切れ・使用済みのリンクを押したときは、理由を説明する | 推奨 | 「explain that it's expired, and why」 |
| 6 | 送信先のアドレスを画面に見せ、「メール内のリンクを押す」と伝える | 推奨 | GOV.UK：エラー処理の記述 |
| 7 | 迷惑メールに入ることと、送信の遅れを考えて、画面を作る | 推奨 | GOV.UK：「emails being marked as spam, and delays」に注意 |
| 8 | コード方式にするなら、コードを貼り付け・自動入力できるようにする。手で写し取ることだけを求めない | 規格 | [WCAG 3.3.8（レベルAA）](https://w3c.github.io/wcag/understanding/accessible-authentication)：ワンタイムコードは貼り付け・自動入力ができること |

**まちがえやすい点（原文に明記）**

- メールの確認は、本人確認でも年齢確認でもありません。GOV.UKは、確認でわかるのは「確認した時点で、そのアドレスにアクセスできたこと」だけだと言い切っています。（あなたの前の質問への答えともつながります）
- Sign in with Appleで来た人は、メール確認の手順を飛ばせると、AppleのHIGが説明しています。（[HIG：Sign in with Apple](https://developer.apple.com/design/human-interface-guidelines/sign-in-with-apple)）Googleログインで同じ扱いにできるかは、今回の出典では確認できていません。

**数字（有効時間、コードの桁数、試行回数）について**

- GOV.UKのページには、数字が書かれていませんでした。「どれくらいの期限か」は、決める必要があります。
- NIST SP 800-63B-4は、ログイン認証のために、メール以外の経路（SMSなど）で送るコードについて、10分以内、6桁以上、1回だけ有効、と定めています。しかし、**メールアドレスを確認するコードは、この規定の対象外**と、原文に明記されています。参考値としては使えますが、強制の数字ではありません。（[NIST SP 800-63B-4](https://pages.nist.gov/800-63-4/sp800-63b/authenticators/)）

**確認をいつ求めるか（私の整理）**

GOV.UKは、確認完了までサービスを使わせない「ブロック型」と、使わせながら確認を促す「非ブロック型」を分けて説明しています。どちらが正しいとは言っていません。非ブロック型は「全員が確認するとは限らない」と注意しています。ここはあなたが決める点です。

## 画面2：母語、学びたい言語、レベル

**結論：この画面だけの、権威ある規則は見つかりませんでした。守るべきは、全画面で共通のフォームの決まりです。** この画面に当てはめると次のとおりです。

| # | やること | 強さ | 根拠（原文の要点） |
| --- | --- | --- | --- |
| 1 | 各項目に、ラベルか説明を付ける。任意の項目も同じ | 規格 | [WCAG 3.3.2 Labels or Instructions（レベルA）](https://www.w3.org/WAI/WCAG22/Understanding/labels-or-instructions.html)：「The criterion applies to all form fields, whether they're required or optional.」 |
| 2 | 文字を打つより、選択肢から選ばせる | 推奨 | [HIG：データ入力](https://developer.apple.com/design/human-interface-guidelines/entering-data)「When possible, offer choices instead of requiring text entry」 |
| 3 | 端末から取れる情報は、聞かない | 推奨 | HIG：データ入力「Don’t ask people to enter information that you can gather automatically」 |
| 4 | 必須の入力であることを、はっきり伝える | 推奨 | HIG：データ入力「make sure people understand that they must provide the required data before they can proceed」 |
| 5 | 母語・学習言語・レベルを必須にしてよい | 解釈 | [Apple 5.1.1(v)](https://developer.apple.com/app-store/review/guidelines/)は、「アプリの中核機能に直接関係する場合」に限って、個人情報の入力を必須にできると書いています。言語交換では、この3つがマッチングの中核なので、必須にしても、説明がつくと読めます（この読みは私の解釈です） |

**確認できなかったこと**

- 「レベル」の段階の分け方や、言葉の定義（例：CEFRのA1〜C2）は、今回の出典では確認できていません。外部の基準を使うかは、あなたが決める点です。
- 「母語」を複数選べるか、同じ言語を母語と学習言語の両方に選べるか、という画面の作りについて、権威ある出典は見つけられませんでした。

## 画面3：顔写真と生年月日

**結論：ここが、登録で最も規則が多い画面です。作る前に決めることが3つあります。最低年齢、それ未満のときの動き、顔写真を必須にする理由です。**

**生年月日**

| # | やること | 強さ | 根拠（原文の要点） |
| --- | --- | --- | --- |
| 1 | 最低年齢を決める。EUは16歳未満、米国は13歳未満の子どもの個人情報に、保護者の同意が要る。国ごとの年齢は、表で管理する | 必須（法令） | [GDPR 8条](https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX%3A02016R0679-20160504)：「至少16歳」。加盟国は、13歳を下限に引き下げ可。英国版は13歳（[legislation.gov.uk](https://www.legislation.gov.uk/eur/2016/679/article/8)）。[米FTCのCOPPA FAQ](https://www.ftc.gov/business-guidance/resources/complying-coppa-frequently-asked-questions)：13歳未満は、「verifiable parental consent」が必要 |
| 2 | 年齢を聞くときは、「何歳以上か」を示さない、中立の聞き方にする | 推奨 | COPPA FAQ D.7「you should ask age information in a neutral manner」 |
| 3 | 13歳未満とわかったときの動きを決める。一般向けサービスは、保護者の同意を取るか、その子の情報を削除する。一般向けサービスは、利用を断ることもできる | 必須（法令） | COPPA FAQ H.6「or delete the child's information」、H.3 |
| 4 | 年齢の確認技術を使う場合は、確認の目的だけに使う。必要な期間だけ保管し、すぐ削除する | 条件付き | [FTCの方針表明（2026年2月25日）](https://www.ftc.gov/news-events/news/press-releases/2026/02/ftc-issues-coppa-policy-statement-incentivize-use-age-verification-technologies-protect-children)：この条件を満たす事業者には、COPPAの執行をしないという方針 |
| 5 | 生年月日を聞く目的と、法的な根拠を、聞くときに示す。必須であることも、はっきり伝える | 必須（法令）/ 推奨 | [GDPR 13条](https://www.legislation.gov.uk/eur/2016/679/article/13/adopted)：個人情報を取得するときに、目的と根拠を示す。[HIG：Sign in with Apple](https://developer.apple.com/design/human-interface-guidelines/sign-in-with-apple)：生年月日などが必須なら、「必ず入力すること」を伝える |
| 6 | 入力欄は、日・月・年の3つの数字欄にする。自動入力の目的（誕生日）を宾言する | 推奨 / 規格 | [GOV.UKの日付入力部品](https://components.publishing.service.gov.uk/component-guide/date_input)。[WCAG 1.3.5（AA）](https://www.w3.org/WAI/WCAG22/Understanding/identify-input-purpose.html)が、誕生日（bday）を入力目的の一つに挙げている。モバイルの日付ピッカーとの比較は、今回の出典では確認できていない |

**顔写真**

| # | やること | 強さ | 根拠（原文の要点） |
| --- | --- | --- | --- |
| 1 | 写真を選ばせるときは、OS標準のピッカーを使う。写真ライブラリ全体へのアクセスは求めない | iOSは推奨、Androidは必須 | [Apple 5.1.1(iii)](https://developer.apple.com/app-store/review/guidelines/)：「Where possible, use the out-of-process picker…」。[Google Playの写真・動画権限ポリシー](https://support.google.com/googleplay/android-developer/answer/16935362)：ピッカーで足りないときだけ、READ\_MEDIA\_IMAGESを求められる |
| 2 | カメラで撮らせるなら、カメラの許可を、撮影を始める場面で求める。起動直後に求めない | 推奨 | [HIG：プライバシー](https://developer.apple.com/design/human-interface-guidelines/privacy)「Avoid requesting permission at launch」 |
| 3 | 許可を求める理由の文を、具体的に、完全に書く | 必須 | Apple 5.1.1(ii)：「Ensure your purpose strings clearly and completely describe your use of the data」。HIGは、能動態の1文を勧めている |
| 4 | 許可の前に説明画面を出すなら、ボタンは1つ。「続ける」「次へ」と書き、「許可」とは書かない。キャンセルを置かない | 推奨 | HIG：プライバシー「Include only one button…」 |
| 5 | 許可しなかった人にも、代わりの方法を用意する（ライブラリから選ぶ、など） | iOSは推奨、Androidは必須 | Apple 5.1.1(iv)：「Where possible, provide alternative solutions」。Google Play：「you must make a reasonable effort to accommodate users who do not grant broad access」 |
| 6 | 写真のアップロードを、関係のない許可（マイクなど）とセットにしない | 必須 | Apple 5.1.1(iv)の例：写真を投稿できるアプリは、マイクを要求してはならない |
| 7 | 顔写真を**必須**にするなら、「中核機能に直接関係する」理由を用意する | 必須（条文）、適用は解釈 | Apple 5.1.1(v)：「Apps may not require users to enter personal information to function, except when directly relevant to the core functionality of the app or required by law.」。解釈：必須にすると、審査で理由を説明する場面がありうる。前回の調査では、Tandemが写真を必須にしていることを確認済みです（二次情報）。審査を通るかは確認できていません |
| 8 | 写真を受け付けるアプリとして、不適切な画像を防ぐ仕組み、通報、ブロック、連絡先の公開を用意する | 必須 | Apple 1.2：ユーザーが投稿できるアプリは、「filtering」「report」「block」「published contact information」の4つを含める |
| 9 | 写真を、誰に、いつまで見せるかを、登録で示す | 必須（法令） | GDPR 13条：目的、受け取る相手（recipients）、保存期間を示す |
| 10 | カメラや写真のAPIで得た顔のデータを、マーケティング、広告、利用データの分析に使わない | 必須 | Apple 5.1.2(vi)：「depth and/or facial mapping tools (such as ARKit, Camera APIs, or Photo APIs)」のデータは、「marketing, advertising or use-based data mining」に使えない |

**確認できていないこと**

- 顔写真を、顔認証や年齢の推定に使う場合の規則（GDPRの「生体データ」など）。今回は原文を開いていません。
- 「顔写真を必須にする」ことを、規約や法令が明確に禁じるという原文は、見つかりませんでした。禁止されているわけでも、許可されているわけでもありません。
- モバイルで、生年月日にどの入力部品を使うべきか。

## 画面4：興味・関心

**結論：原文が向いている方向は、「任意にして、飛ばせて、使い道を伝える」です。** 必須にする理由は、今回の出典からは見つかりませんでした。

| # | やること | 強さ | 根拠（原文の要点） |
| --- | --- | --- | --- |
| 1 | 「任意」であることと、答える利点を伝える | 推奨 | [HIG：Sign in with Apple](https://developer.apple.com/design/human-interface-guidelines/sign-in-with-apple)「make sure people know the request is optional and help them understand the benefits」 |
| 2 | 答えなかった人を、アカウントの利用や機能から除外しない | 推奨 | HIG：同じページ「don't prevent them from accessing their account or using all the features」 |
| 3 | 集めた目的（マッチング）を、集めるときに示す | 必須（法令） | [GDPR 13条](https://www.legislation.gov.uk/eur/2016/679/article/13/adopted)：個人情報を取得するときに、目的を示す |
| 4 | マッチング以外の目的（広告など）に使い回すなら、あらためて同意を取る | 必須 | [Apple 5.1.2(ii)](https://developer.apple.com/app-store/review/guidelines/)：「Data collected for one purpose may not be repurposed without further consent」 |
| 5 | 集めた情報を、第三者（サードパーティのAIを含む）に渡すなら、渡すことを明示し、明確な許可を取る | 必須 | Apple 5.1.2(i)：「clearly disclose where personal data will be shared with third parties, including with third-party AI, and obtain explicit permission」 |
| 6 | 選択肢から選べる形にする | 推奨 | [HIG：データ入力](https://developer.apple.com/design/human-interface-guidelines/entering-data)「offer choices instead of requiring text entry」 |

**私の整理（解釈）**

- 興味は、「アプリを動かすために必要な情報」ではなく、「マッチングを良くする情報」です。だから、任意にすると、Apple 5.1.1(v)の「個人情報を必須にしない」にも引っかかりません。
- HIGは、任意のデータは、「アプリを使い始めてから」聞くことを勧めています（Sign in with Appleの章の文脈）。登録の最後に置くか、最初の画面に入ってから聞くかは、あなたが決める点です。

**確認できていないこと**

- 選択肢や自由入力から、宗教・政治・性的指向などがわかる場合の扱い（GDPRの「特別カテゴリ」など）。今回は条文を開いていません。

## 全画面で共通：エラー、同意、削除

**結論：「必ずやる」ことは、ここにいちばん多いです。特に、プライバシーポリシー、同意、アカウント削除は、ストアの審査で落とされることがあります。**

**A. エラー表現**

| # | やること | 強さ | 根拠（原文の要点） |
| --- | --- | --- | --- |
| 1 | 間違いのある項目を特定し、何が間違いかを「文字で」説明する。色だけで示さない | 規格 | [WCAG 3.3.1 Error Identification（レベルA）](https://www.w3.org/WAI/WCAG20/Understanding/error-identification)：「the item that is in error is identified and the error is described to the user in text」 |
| 2 | エラーを、項目のすぐ下に出す。エラーが複数あるときは、画面の上にまとめを出す | 推奨 | [GOV.UK：エラーメッセージ](https://design-system.service.gov.uk/components/error-message)、[Material（旧版）](https://m1.material.io/patterns/errors.html) |
| 3 | エラー文に、「何が起きたか」と「どう直すか」を書く | 推奨 | GOV.UK、Material、[NN/g](https://www.nngroup.com/articles/error-message-guidelines/)（「polite, precise, and constructive」） |
| 4 | 入力した内容を消さない | 推奨 | GOV.UK「Do not clear any form fields」、Material「Preserve as much user-entered input as possible」 |
| 5 | 「必須です」だけの文を避ける。空、長すぎ、形式違いなど、原因ごとに文を分ける | 推奨 | GOV.UK「Avoid general messages such as 'This field is required'」 |
| 6 | 利用者のせいにしない言い方にする | 推奨 | GOV.UK：「you forgot」「invalid」「oops」などを避ける。Material「do not imply that they are the user's fault」。この2つは英語の規則。日本語の言い回しは、自社で決める必要があります |
| 7 | スクリーンリーダーが、エラー文の前に「エラー」と読むようにする | 推奨 | GOV.UK：見えない「Error:」の接頭辞 |
| 8 | 項目を入力し終えた時点で検証する。入力中は、エラーを出さない | 推奨 | [HIG：データ入力](https://developer.apple.com/design/human-interface-guidelines/entering-data)「Dynamically validate field values」、Material「Show error text only after user interaction」 |
| 9 | 「次へ」ボタンを、必須項目が埋まるまで押せなくするか。**出典同士で結論が違います** | 出典の食い違い | HIG：「make the button available only after people enter the data you require」。Material（旧版）：「The Submit button should be enabled by default」。どちらを採るかは、あなたが決めます |

**B. 同意とプライバシー**

| # | やること | 強さ | 根拠（原文の要点） |
| --- | --- | --- | --- |
| 1 | プライバシーポリシーへのリンクを、ストアの登録情報と、アプリ内の分かりやすい場所の両方に置く（登録画面に置くのが自然です。この部分は解釈） | 必須 | [Apple 5.1.1(i)](https://developer.apple.com/app-store/review/guidelines/)「easily accessible manner」、[Google Play](https://support.google.com/googleplay/android-developer/answer/9888076)「in-app privacy policy link or text」 |
| 2 | ポリシーに、このことを書く。集めるデータ、集め方、すべての用途、第三者（SDKを含む）が同等の保護をすること、保管と削除の方針、同意の撤回と削除請求の方法 | 必須 | Apple 5.1.1(i) |
| 3 | ポリシーのURLは、公開され、常に開け、地域制限がないこと | 必須 | Google Play「active, publicly accessible and non-geofenced URL」 |
| 4 | データを集める前に同意を取る。撤回の方法を、分かりやすく用意する | 必須 | Apple 5.1.1(ii)、[GDPR 7条](https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX%3A02016R0679-20160504)「It shall be as easy to withdraw as to give consent」 |
| 5 | 同意の依頼を、他の内容と見分けられる形にする。同意したことを、後から示せるように記録する | 必須（法令） | GDPR 7条(1)(2)：「able to demonstrate」「clearly distinguishable」 |
| 6 | サービスに必要のないデータ処理への同意を、サービス利用の条件にしない | 必須（法令） | GDPR 7条(4)：「utmost account shall be taken」 |
| 7 | 利用者が想像しないデータの扱いをするなら、通常の利用中に出るアプリ内の説明を、収集より前に出す。ポリシーの中だけに書かない | 必須（該当する場合） | Google Play：「Must be displayed in the normal usage of the app」「Cannot only be placed in a privacy policy」 |
| 8 | 個人情報を集めるときに、次を示す。運営者と連絡先、目的と法的根拠、受け取る相手、保存期間、閲覧・訂正・削除の権利、同意の撤回権、苦情の申立権、提供が必須かどうか | 必須（EU） | [GDPR 13条](https://www.legislation.gov.uk/eur/2016/679/article/13/adopted)。他の国の法は、今回確認していません |
| 9 | 通知、位置情報、トラッキングの許可を、アプリを使う条件にしない。登録を続けるために通知をオンにさせることはできない | 必須 | [Apple 5.1.2(i)](https://developer.apple.com/app-store/review/guidelines/)：「may not require users to enable system functionalities (such as push notifications, location services, tracking)」 |

**C. アクセシビリティ**

- このレポートの「規格」の印は、WCAG 2.2の適合条件です。WCAG 2.2は、2024年12月12日にW3C勧告になっています。（[W3C](https://www.w3.org/TR/WCAG22/)）
- モバイルアプリへの当てはめ方を示すガイドは、W3Cの「草案ノート」（2025年5月6日版）です。確定した規格ではありません。（[WCAG2Mobile](https://www.w3.org/TR/wcag2mobile-22/)）
- 適合が法的に必要かは、国で違います。今回は確認していません。

**D. アカウント削除（登録を作ると、セットで必要になります）**

| # | やること | 強さ | 根拠（原文の要点） |
| --- | --- | --- | --- |
| 1 | アカウントを作れるアプリは、アプリの中から、削除を始められるようにする | 必須 | [Apple 5.1.1(v)](https://developer.apple.com/help/app-review/guideline-reference/5-1-1-account-deletion)、[Google Play](https://support.google.com/googleplay/android-developer/answer/13327111) |
| 2 | 「停止」や「無効化」だけでは不十分。アカウントの記録と、関連する個人データの削除を用意する | 必須 | Apple「only offering to temporarily deactivate or disable an account is insufficient」。Google「“freezing” … does not qualify」 |
| 3 | 削除の入口を、見つけやすい場所（アカウント設定など）に置く | 必須 | Apple「Make the account deletion option easy to find」、Google「readily discoverable」 |
| 4 | Android：Webでも削除を依頼できるページを用意し、Play Consoleに登録する。Data safetyフォームにも回答する | 必須 | Google Play「provide a web link resource where users can request app account deletion」 |
| 5 | 電話、メール、チャットでの問い合わせを、削除の条件にしない（高規制業種を除く） | 必須 | Apple 5.1.1(v)のガイド：「should not require people to make a phone call, send an email, use a chat support flow」。同じガイドは、「削除を不必要に難しくするアプリは審査に通らない」とも書いています。「apps that make it unnecessarily difficult … will not pass review」 |
| 6 | 地域に関係なく、全員が削除できるようにする | 必須 | Apple：「Everyone should be able to delete their accounts, regardless of where they're located」 |
| 7 | 法令で一部のデータを残すなら、何を残すかを伝える | 必須 | Google「clearly inform users about your data retention practices」、Apple「let people know」 |
| 8 | 削除に時間がかかるなら、いつ終わるかを伝え、終わったときに知らせる | 推奨 | [HIG：アカウント管理](https://developer.apple.com/design/human-interface-guidelines/managing-accounts)「Tell people when account deletion will complete, and notify them when it’s finished」 |
| 9 | Sign in with Appleで作ったアカウントは、削除時に、Appleのトークンを失効させる | HIGに記載 | HIGの開発者向け注記：「you revoke the associated tokens when they delete their account」 |
| 10 | アプリ内課金があるなら、削除しても課金は止まらないこと、解約の方法を伝える | 推奨 | HIG：アカウント管理、Apple 5.1.1(v)のガイド |

## 確認できていないこと

このレポートの穴です。使う前に、ここを埋める必要があります。

| 未確認のこと | なぜ問題か | 埋め方 |
| --- | --- | --- |
| Material Design 3（現行版）の本文 | 開けたのは旧版（Material 1）のエラーのページだけ。Androidの最新の指針が、反映されていない | m3.material.ioを直接開いて確認する |
| NN/gのエラーメッセージの記事の本文 | 開けたのは要約だけ | 記事の全文と、フォーム設計の記事を読む |
| HIGの日付ピッカー、選択部品 | 生年月日と言語選択の部品の選び方について、原文の根拠がない | HIGとMaterialの部品のページを開く |
| 国ごとの法令 | 日本の個人情報保護法、EU各国の最低年齢、米国の州法、韓国、中国など。GDPRは7、8、13、17条の一部だけ。GDPR 9条（特別カテゴリ）と、COPPA規則の本文は未読 | 重点にする国を決め、その国の法令と、専門家の確認を取る |
| メール認証の数字（有効時間、桁数、試行回数） | GOV.UKもNISTも、メール確認の強制の数字を示していない | 自社で決める。NISTの10分・6桁を参考値にするのも一つ |
| 利用規約・ポリシーへの同意の取り方 | チェックボックスが必要か、「登録することで同意したことになる」という表示でよいか。この点を直接決めている原文は、今回開いた資料になかった | 法務の確認。各国の監督機関のガイドを読む |
| 顔写真を必須にすることの審査での扱い | Apple 5.1.1(v)の文言は確認したが、実際の審査の扱いは確認できていない | App Reviewに問い合わせる。審査の経験がある人に聞く |
| 「すでに登録済み」のメールを入れたときのエラー文 | アカウントの有無を相手に知られない扱いについて、今回は原文を読んでいない（GOV.UKは、ログイン時の規則だけ） | OWASPなどのセキュリティ標準を開く |
| Googleでログインした人のメール確認の要否、Googleのボタン規定 | Appleについては確認したが、Google側の親文は開いていない | Googleの開発者向けページを開く |
| WCAGの3.3.3、3.3.7、2.5.8の条文 | レベルと名前は確認したが、条文は未読。また、3.3.8の「理解」ページは、ページ内で「草案」と表示されていた（規格本体は、勧告になっている） | [WCAG 2.2の本文](https://www.w3.org/TR/WCAG22/)を、最後まで読む |
| Google Playの「1回だけの写真選択」の扱い | プロフィール写真のような「一度だけの利用」について、ページに直接の記述がなかった | Play Consoleのヘルプを続けて読む |
| 国をまたいだモバイル用の表示（右から左、文字の長さ、国ごとの名前の順番） | グローバルに展開するなら必要。今回は調べていない | 追加の調査が必要 |

## 出典

確認日は2026年10月30日です。ここに並べたのは、すべてページを開いて原文を確認したものです。検索結果の抜粋だけを根拠にしたものは、ありません。

**Apple**

- [App Review Guidelines（4.8、5.1.1、5.1.2、1.2、1.3、一部の5.1.4）](https://developer.apple.com/app-store/review/guidelines/)
- [App Review：5.1.1(v) アカウント削除のガイド](https://developer.apple.com/help/app-review/guideline-reference/5-1-1-account-deletion)
- [HIG：Managing accounts](https://developer.apple.com/design/human-interface-guidelines/managing-accounts)
- [HIG：Sign in with Apple](https://developer.apple.com/design/human-interface-guidelines/sign-in-with-apple)
- [HIG：Entering data](https://developer.apple.com/design/human-interface-guidelines/entering-data)
- [HIG：Privacy](https://developer.apple.com/design/human-interface-guidelines/privacy)

**Google / Android**

- [Google Play：User Data ポリシー](https://support.google.com/googleplay/android-developer/answer/9888076)
- [Google Play：アカウント削除の要件](https://support.google.com/googleplay/android-developer/answer/13327111)
- [Google Play：写真・動画の権限ポリシー](https://support.google.com/googleplay/android-developer/answer/16935362)
- [Material Design（旧版）：Errors](https://m1.material.io/patterns/errors.html)

**デザインシステム・調査機関**

- [GOV.UK：Create accounts](https://design-system.service.gov.uk/patterns/create-accounts)
- [GOV.UK：Confirm an email address](https://design-system.service.gov.uk/patterns/confirm-an-email-address)
- [GOV.UK：Email addresses](https://design-system.service.gov.uk/patterns/email-addresses)
- [GOV.UK：Passwords](https://design-system.service.gov.uk/patterns/passwords)
- [GOV.UK：Error message](https://design-system.service.gov.uk/components/error-message)
- [GOV.UK：Date input（公開部品ガイド）](https://components.publishing.service.gov.uk/component-guide/date_input)
- [Nielsen Norman Group：Error message guidelines（要約部分）](https://www.nngroup.com/articles/error-message-guidelines/)

**規格**

- [WCAG 2.2（W3C勧告、2024年12月12日）](https://www.w3.org/TR/WCAG22/)。ページの後半は、取得できなかった
- [WCAG 3.3.1 Error Identification（Understanding）](https://www.w3.org/WAI/WCAG20/Understanding/error-identification)
- [WCAG 3.3.2 Labels or Instructions（Understanding）](https://www.w3.org/WAI/WCAG22/Understanding/labels-or-instructions.html)
- [WCAG 1.3.5 Identify Input Purpose（Understanding）](https://www.w3.org/WAI/WCAG22/Understanding/identify-input-purpose.html)
- [WCAG 3.3.8 Accessible Authentication（Understanding）](https://w3c.github.io/wcag/understanding/accessible-authentication)
- [WCAG2Mobile（W3C草案ノート、2025年5月6日）](https://www.w3.org/TR/wcag2mobile-22/)
- [NIST SP 800-63B-4：Authenticators](https://pages.nist.gov/800-63-4/sp800-63b/authenticators/)

**法令**

- [GDPR（EUR-Lex、統合版）、7条、8条、17条](https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX%3A02016R0679-20160504)
- [GDPR 8条（英国版、legislation.gov.uk）](https://www.legislation.gov.uk/eur/2016/679/article/8)
- [GDPR 13条（成立時の原文、legislation.gov.uk）](https://www.legislation.gov.uk/eur/2016/679/article/13/adopted)
- [米FTC：COPPA FAQ](https://www.ftc.gov/business-guidance/resources/complying-coppa-frequently-asked-questions)（後半の約29,000文字は未読）
- [米FTC：年齢確認に関する方針表明（2026年2月25日）](https://www.ftc.gov/news-events/news/press-releases/2026/02/ftc-issues-coppa-policy-statement-incentivize-use-age-verification-technologies-protect-children)

**開けなかった・本文が取れなかったページ**

- Material Design 3：m3.material.ioのText fields（本文が空でした）
- Google Playの写真権限ポリシー（answer/14115180）：本文が空でした。同じ内容の別ページ（answer/16935362）を使いました
- Apple App Review Guidelinesの5.1.4の後半と、該当ページ末尾約21,000文字
