-- =============================================================================
-- 3ヶ月プランの初回の更新前の声かけ（更新の21日前の朝）の文面を会員メールに登録する
--
-- ★本番への登録はオーナーの判断で行う（このファイルはマイグレーションではない。supabase db push では当たらない）
-- 前提: supabase/migrations/20261125090715_member_mail_standing_campaigns.sql を当てたあと
--       （standing_key の値は ^[a-z][a-z0-9_]{0,39}$ を満たす。renewal_first_3m は通る＝この文面のためのマイグレーションは要らない）
--       20261127010837_member_mail_standing_mode.sql を当てたあと（文面ごとのスイッチ standing_mode）
--       20261203100000_member_mail_manual_holds.sql を当てたあと（連絡済みの人を外す表。当てる前は書き出さない・送らない）
--       scripts/member-mail/sync-manual-holds.ts で連絡済みの一覧を同期したあと（dry-run → --apply）
--       アプリ側（STANDING_KEYS に renewal_first_3m がある版）を本番に出したあと
--
-- 対象（src/lib/member-mail/targets.ts の RENEWAL_FIRST_3M_TARGET が正）:
--   - 3ヶ月プラン（user_subscriptions.duration = 3）の課金中の会員の、契約の初回の更新だけ。1ヶ月プランには送らない
--     初回: subscriptions の min(start_timestamp) + 3ヶ月（月末にそろえる）≒ current_period_end（±2日）で、
--           同じ人の前の契約が終わってから3日以内に始まった契約（入り直し・切り替えのつなぎ）ではないこと
--   - 次の更新日（current_period_end・日本時間の日付）の21日前の朝。取りこぼしの救済で19日前の朝まで（22日前・18日前は送らない）
--   - 外す人: 解約予約中・新サイトに一度もログインしていない・送る日の前14日に学んだ・
--             オーナーが送る日の前30日以内に個別に連絡した（member_mail_manual_holds）・
--             配信停止・届かない・テスト用アカウント・常設の文面14日3通の上限
--   - 30分相談を予約した人は外さない。お知らせ（news など）と同じ週でも送る（週1通の上限に数えない・止められない）
--
-- ★本番にはすでに行がある（2026-12-09 時点で版2）。この INSERT は何もしない。文面の差し替えは update-renewal-first-3m-v2.sql → v3.sql
--   （新しく作る環境（ローカル・別のプロジェクト）では、この INSERT で今の文面（版3と同じ本文）が入る）
-- 本文の {{renewal_date}} には、送る直前に読んだ次の更新日（日本時間の「12月11日（金）」）が1人ずつ入る。読めない人には送らない
--
-- このSQLがすること:
--   - 文面を1行入れる（kind=renewal / standing_key=renewal_first_3m）。すでにあれば何もしない
--   - scheduled_at（仕組みを有効にした時刻）は NULL のまま。NULL のあいだは誰にも何もしない
--   - 承認はしない（入れた時点では未承認。トリガーが承認を外す）
--
-- ★有効にした時刻（scheduled_at）について: この文面は「有効にした時刻より前の入会者を外す」を使わない（今いる人にもさかのぼる）。
--   scheduled_at は「NULL なら何もしない」のスイッチとしてだけ使う。3. で一度入れたら、5. で入れ直さない
--   （入れ直しても対象は変わらない。送る日の範囲を過ぎた人には、いつ有効にしても送らない）
--
-- ★版2（2026-12-08 の文面）を本番に出す手順は update-renewal-first-3m-v2.sql が正（全体のスイッチの上げ方もそこに書いてある）。
--   版3（2026-12-09・見出しとボタン）は update-renewal-first-3m-v3.sql
--   下の手順は版1を最初に入れたときのもの（記録として残す）
-- このあとの手順（本番に出すとき。1つずつ・前の段の合格条件を満たしてから次へ）:
--   ★スイッチ: 効くのは「全体（member_mail_settings.mode）・種類（member_mail_kind_settings の renewal）・
--     文面の行の standing_mode（off / count / owner / all）」のいちばん弱いもの。
--     - 上げ下げするのは種類（renewal）と文面（standing_mode）。全体は今の値のまま触らない
--     - 行は入れた時点で standing_mode = 'count'（20261127010837_member_mail_standing_mode.sql の既定）
--     - standing_mode を下げると、書き出し済みの行は送る直前に止まり、翌日まで待つ。送る日の範囲を過ぎた行は送らずに終わる
--
--   1. 文面を確かめて承認する
--        SELECT public.member_mail_approve_campaign(id, content_version)
--          FROM public.member_mail_campaigns WHERE standing_key = 'renewal_first_3m';
--   2. 全体のスイッチの今の値と、テスト用アカウントの頭・連絡済みの同期を確かめる（値はリポジトリに書かない）
--        SELECT mode, cardinality(test_email_prefixes), manual_holds_synced_at FROM public.member_mail_settings WHERE id = 1;
--      → mode が off なら何も起きない（3. は count 以上、4. は owner 以上、5. は all であること。全体はここで変えない）。manual_holds_synced_at が7日より前・NULL なら先に同期する
--   3. 人数だけ出す（送らない）。種類 renewal と文面を count にし、scheduled_at を入れる（この1回だけ）
--        UPDATE public.member_mail_kind_settings SET mode = 'count' WHERE kind = 'renewal';
--        UPDATE public.member_mail_campaigns SET standing_mode = 'count', scheduled_at = now()
--          WHERE standing_key = 'renewal_first_3m';
--      → 毎朝 8:00 JST に、その日の対象（更新の19〜21日前の3ヶ月プランの人）の人数と外した理由がカイクンの DM に出る
--        （last_count にも残る。対象が0人の日は通知が出ない）
--      ★合格条件（必須）: 3日以上続けて、理由ごとの人数（candidates・will_send・excluded_*）が、
--        ステップ0の確認スクリプト（同じ条件で数える版）と一致すること。その中に初回の人が窓に1人以上いた日を含むこと
--   4. オーナーだけに送って見た目を確かめる（種類 renewal を all に、この文面だけを owner に）
--        UPDATE public.member_mail_kind_settings SET mode = 'all' WHERE kind = 'renewal';
--        UPDATE public.member_mail_campaigns SET standing_mode = 'owner' WHERE standing_key = 'renewal_first_3m';
--      → member_mail_settings.owner_user_ids の人に、版ごとに1通
--      ★必ず見ること: Gmail の PC・スマホで見え方。リンクに ?from=email_pw が付いていること（予約サイトには付かない）。
--        届いたメールの元のソース（ヘッダー全体）を開き、種類・カテゴリの名前（renewal / comeback など）が
--        ヘッダー・URL に出ていないこと。出ていたら all に上げない
--   5. 全員に送る（scheduled_at は入れ直さない）
--        UPDATE public.member_mail_campaigns SET standing_mode = 'all' WHERE standing_key = 'renewal_first_3m';
--   止めるとき:
--        -- この文面だけ止める（書き出し済みの行も送る直前に止まる。入会直後の案内（327-D〜F）は止まらない）
--        UPDATE public.member_mail_campaigns SET standing_mode = 'off' WHERE standing_key = 'renewal_first_3m';
--        -- renewal の種類のメールをまとめて止める（非常停止）
--        UPDATE public.member_mail_kind_settings SET mode = 'off' WHERE kind = 'renewal';
-- =============================================================================

INSERT INTO public.member_mail_campaigns (kind, label, subject, preheader, body, standing_key, scheduled_at)
VALUES (
  'renewal',
  '初回の更新前の声かけ（3ヶ月プラン・更新21日前の朝）',
  '【お知らせ】次回更新日とスキルアップ相談のご案内',
  '',
  $body$こんにちは、カイクンです🙋
更新日とご案内のお知らせです。

## 次回の更新日

{{renewal_date}}

## スキルアップの進め方を相談できます

デザインをもっと上達させたい、現場で活躍できる力をつけたい。
そんな目標に向けて、あなたに合ったスキルアップの計画を一緒に立てます（30分・無料・オンライン）。

予約のときに、今の悩みや状態を少しだけ教えてください。それをもとに、どのレッスンをどの順で進めるといいかを考えておきます。
「次は何に取り組もうかな」くらいの段階でも大丈夫です。気軽にどうぞ。

ボタン：[30分の相談を予約する](https://cal.com/takumikai/skillup-30)

BONO　カイクン$body$,
  'renewal_first_3m',
  NULL
)
ON CONFLICT DO NOTHING;
