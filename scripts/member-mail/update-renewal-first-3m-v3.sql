-- =============================================================================
-- 更新前の声かけ（renewal_first_3m）の見た目を整える（本番の版2 → 版3）。2026-12-09 オーナー決定
--
-- 言葉は版2（2026-12-08 オーナー決定）から1文字も変えない。変えるのは書き方だけ:
--   - 【次回の更新日】【スキルアップの進め方を相談できます】を見出し（## ）にする（ほかの自動メールと同じ）
--   - 予約のリンク（URL がむき出しだった）を、横いっぱいのボタン「30分の相談を予約する」にする
--     （本文に「ボタン：[文字](URL)」と書く。content.ts の決まり。色はサイトの主ボタンと同じ深い緑）
--
-- ★本番への実行・承認はオーナーが行う（このファイルはマイグレーションではない。supabase db push では当たらない）
-- ★実行は、アプリ側（「ボタン：」を読める版。このファイルを足した PR）が本番に出たあとだけ。
--   前の版のアプリは「ボタン：」を読めず、文字のまま表示してしまう。
--
-- このSQLがすること:
--   - 件名・プレヘッダー・本文を書きかえる（standing_key = 'renewal_first_3m' の1行だけ。版2のときだけ当たる）
--   - 文面が変わるとトリガーが content_version を1つ上げ、承認（approved_version）を外す＝版3は承認し直すまで誰にも送らない
--   - スイッチ（standing_mode・scheduled_at）・ラベルは変えない
--
-- 2026-12-09 時点の本番: 全体 owner / 種類 renewal all / この文面 owner（版2・承認済み）。
--   会員にはまだ1通も送っていない（オーナー確認の1通だけ）。update-renewal-first-3m-v2.sql の 1.〜6. は済み。
--
-- 版3を本番に出す手順（1つずつ、前の段を確かめてから次へ）:
--   1. アプリ（この SQL を足した PR）を本番に出し、デプロイと本番のエラー（Vercel の runtime errors）を確かめる
--      ★2. 以降の SQL は必ずこのあと
--   2. この UPDATE を実行し、版と中身を確かめる（版2のときだけ当たる。UPDATE 0 なら版が違う＝止めて確かめる）
--        SELECT content_version, approved_version, standing_mode, subject, preheader, body
--          FROM public.member_mail_campaigns WHERE standing_key = 'renewal_first_3m';
--      → content_version が 3、approved_version が NULL（未承認）、本文が下の文面どおりであること
--   3. 承認する（版の番号を指定する。見た版と違う版は承認されない）
--        SELECT public.member_mail_approve_campaign(id, 3)
--          FROM public.member_mail_campaigns WHERE standing_key = 'renewal_first_3m';
--   4. オーナーにだけ1通（スイッチは今の owner のままでよい。オーナー確認の1通は版ごとに1回なので、翌朝 8:00 JST に版3が届く）
--      → スマホ・PC（Gmail・iPhone のメール）で、見出しとボタンの見え方、ボタンを押してログアウト状態で予約のページが開くかを見る
--   このあとは update-renewal-first-3m-v2.sql の 7.（人数だけを3朝数える）から続ける（番号はそちらのまま）
--
--   止めるとき（v2 と同じ）:
--        UPDATE public.member_mail_campaigns SET standing_mode = 'off' WHERE standing_key = 'renewal_first_3m';  -- この文面だけ
-- =============================================================================

UPDATE public.member_mail_campaigns
   SET subject = '【お知らせ】次回更新日とスキルアップ相談のご案内',
       preheader = '',
       body = $body$こんにちは、カイクンです🙋
更新日とご案内のお知らせです。

## 次回の更新日

{{renewal_date}}

## スキルアップの進め方を相談できます

デザインをもっと上達させたい、現場で活躍できる力をつけたい。
そんな目標に向けて、あなたに合ったスキルアップの計画を一緒に立てます（30分・無料・オンライン）。

予約のときに、今の悩みや状態を少しだけ教えてください。それをもとに、どのレッスンをどの順で進めるといいかを考えておきます。
「次は何に取り組もうかな」くらいの段階でも大丈夫です。気軽にどうぞ。

ボタン：[30分の相談を予約する](https://cal.com/takumikai/skillup-30)

BONO　カイクン$body$
 WHERE standing_key = 'renewal_first_3m'
   AND content_version = 2;
