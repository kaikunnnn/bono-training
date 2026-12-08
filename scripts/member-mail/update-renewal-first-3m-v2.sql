-- =============================================================================
-- 更新前の声かけ（renewal_first_3m）の文面を、2026-12-08 オーナー決定の版に差し替える（本番の版1 → 版2）
--
-- ★本番への実行・承認はオーナーが行う（このファイルはマイグレーションではない。supabase db push では当たらない）
-- ★実行は、アプリ側（{{renewal_date}} を差し込める版。このファイルを足した PR）が本番に出たあとだけ。
--   前の版のアプリは {{renewal_date}} を仮の文字として扱い、承認しても送らない（message_placeholder）。
--
-- このSQLがすること:
--   - 件名・プレヘッダー・本文を書きかえる（standing_key = 'renewal_first_3m' の1行だけ）
--   - 文面が変わるとトリガーが content_version を1つ上げ、承認（approved_version）を外す＝版2は承認し直すまで誰にも送らない
--   - スイッチ（standing_mode・scheduled_at）・ラベルは変えない
--
-- 本文の {{renewal_date}} には、送る直前に読んだ次の更新日（user_subscriptions.current_period_end の日本時間の日付と曜日。
-- 例「12月11日（金）」）が1人ずつ入る。読めない人には送らない（renewal_date_unavailable。空のまま送らない）。
-- オーナー確認用（standing_mode = owner）の1通は、オーナーの契約の更新日、無ければ「今日 + 21日」の日付が入る。
--
-- ★版2を本番に出す手順はこのファイルが正（register-renewal-first-3m.sql の手順より優先する）。1つずつ・前の段を確かめてから次へ。
--   スイッチは「全体（member_mail_settings.mode）・種類（member_mail_kind_settings）・この文面（standing_mode）」のいちばん弱いものが効く。
--   2026-12-08 時点の本番: 全体 count / 種類 renewal count・signup count・weekly / news / comeback / winback off /
--   この文面 count（版1・承認済み・scheduled_at あり）。kind = renewal の文面はこの1行だけ
--
--   0. アプリ（この SQL を足した PR）を本番に出し、デプロイと本番のエラーを確かめる
--   1. この UPDATE を実行し、版と中身を確かめる
--        SELECT content_version, approved_version, standing_mode, subject, preheader, body
--          FROM public.member_mail_campaigns WHERE standing_key = 'renewal_first_3m';
--      → content_version が1つ上がり（版1 → 2）、approved_version が NULL（未承認）、本文が決めた文面どおりであること
--   2. 承認する（版の番号を指定する。見た版と違う版は承認されない）
--        SELECT public.member_mail_approve_campaign(id, <1. で見た content_version>)
--          FROM public.member_mail_campaigns WHERE standing_key = 'renewal_first_3m';
--   3. 連絡済みの一覧を同期し直す（scripts/member-mail/sync-manual-holds.ts。dry-run → --apply）
--   4. オーナーにだけ1通（翌朝 8:00 JST に届く。日付はオーナーの契約の更新日、無ければ今日 + 21日）
--        UPDATE public.member_mail_settings SET mode = 'owner' WHERE id = 1;
--        UPDATE public.member_mail_kind_settings SET mode = 'all' WHERE kind = 'renewal';
--        UPDATE public.member_mail_campaigns SET standing_mode = 'owner' WHERE standing_key = 'renewal_first_3m';
--      → 全体を owner にしても、ほかの種類は種類のスイッチ（off / count）のまま動かない
--      → スマホ・PC の見え方、ログアウト状態で予約のリンク、返信が返信先に届くか、ヘッダー・URL に種類の名前が出ないかを見る
--   5. 人数だけを3朝数える（送らない。全体・種類は 4. のままでよい）
--        UPDATE public.member_mail_campaigns SET standing_mode = 'count' WHERE standing_key = 'renewal_first_3m';
--      → 本番に SLACK_OWNER_DM_WEBHOOK_URL が無いあいだは、人数の知らせは Slack に出ない。毎朝これを読む
--        SELECT last_count, last_counted_at FROM public.member_mail_campaigns WHERE standing_key = 'renewal_first_3m';
--   6. 全員に送る。先にほかの種類のスイッチを読み直す（weekly / news / comeback / winback が off、signup が count のままか）
--        SELECT kind, mode FROM public.member_mail_kind_settings ORDER BY kind;
--        UPDATE public.member_mail_settings SET mode = 'all' WHERE id = 1;
--        UPDATE public.member_mail_campaigns SET standing_mode = 'all' WHERE standing_key = 'renewal_first_3m';
--      → scheduled_at は入れ直さない
--   止めるとき:
--        UPDATE public.member_mail_campaigns SET standing_mode = 'off' WHERE standing_key = 'renewal_first_3m';  -- この文面だけ
--        UPDATE public.member_mail_kind_settings SET mode = 'off' WHERE kind = 'renewal';                       -- renewal の種類ごと
-- =============================================================================

UPDATE public.member_mail_campaigns
   SET subject = '【お知らせ】次回更新日とスキルアップ相談のご案内',
       preheader = '',
       body = $body$こんにちは、カイクンです🙋
更新日とご案内のお知らせです。

【次回の更新日】
{{renewal_date}}

【スキルアップの進め方を相談できます】
デザインをもっと上達させたい、現場で活躍できる力をつけたい。
そんな目標に向けて、あなたに合ったスキルアップの計画を一緒に立てます（30分・無料・オンライン）。

予約のときに、今の悩みや状態を少しだけ教えてください。それをもとに、どのレッスンをどの順で進めるといいかを考えておきます。
「次は何に取り組もうかな」くらいの段階でも大丈夫です。気軽にどうぞ。

→ 30分の相談を予約する
[https://cal.com/takumikai/skillup-30](https://cal.com/takumikai/skillup-30)

BONO　カイクン$body$
 WHERE standing_key = 'renewal_first_3m';
