-- =============================================================================
-- 更新前の声かけ（renewal_first_3m）の文面を、2026-12-08 オーナー決定の版に差し替える（本番の版1 → 版2）
--
-- ★2026-12-09: 1.〜6. は済み。見た目を整えた版3は update-renewal-first-3m-v3.sql（その手順のあと、ここの 7. から続ける）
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
-- ★版2を本番に出す手順は、ここだけが正（番号もここだけで振る。PR の説明・item 47 の報告はこの番号を使う。
--   register-renewal-first-3m.sql の手順は版1を最初に入れたときの記録）。1つずつ、前の段を確かめてから次へ。
--   スイッチは「全体（member_mail_settings.mode）・種類（member_mail_kind_settings）・この文面（standing_mode）」のいちばん弱いものが効く。
--   2026-12-08 時点の本番: 全体 count / 種類 renewal count・signup count・weekly / news / comeback / winback off /
--   この文面 count（版1・承認済み・scheduled_at あり）。kind = renewal の文面はこの1行だけ
--
--   1. アプリ（この SQL を足した PR）を本番に出し、デプロイと本番のエラー（Vercel の runtime errors）を確かめる
--      ★2. 以降の SQL は必ずこのあと。前の版のアプリは {{renewal_date}} を仮の文字として扱い、承認しても送らない
--   2. 失敗の知らせの届き先を確かめる（値は見ない。有無だけ）
--        vercel env ls production | grep -E 'SLACK_OPS_WEBHOOK_URL|SLACK_OWNER_DM_WEBHOOK_URL'
--      → SLACK_OPS_WEBHOOK_URL が有ること（失敗・止めた知らせの届き先。2026-12-08 は有）。
--        SLACK_OWNER_DM_WEBHOOK_URL が無いあいだは、毎朝の人数・送った人の知らせは Slack に出ない（2026-12-08 は無）→ 7. と 12. は DB を読む
--   3. この UPDATE を実行し、版と中身を確かめる（版1のときだけ当たる。UPDATE 0 なら版が違う＝止めて確かめる）
--        SELECT content_version, approved_version, standing_mode, subject, preheader, body
--          FROM public.member_mail_campaigns WHERE standing_key = 'renewal_first_3m';
--      → content_version が 2、approved_version が NULL（未承認）、本文が決めた文面どおりであること
--   4. 承認する（版の番号を指定する。見た版と違う版は承認されない）
--        SELECT public.member_mail_approve_campaign(id, 2)
--          FROM public.member_mail_campaigns WHERE standing_key = 'renewal_first_3m';
--   5. 連絡済みの一覧を同期する（オーナーのローカルの contacted.json。12/8 に手で送った4人は 2026-12-08 の日付で入れてある）
--        npx tsx scripts/member-mail/sync-manual-holds.ts          … dry-run。「一致しなかった」「読めなかった」が 0 であること
--        npx tsx scripts/member-mail/sync-manual-holds.ts --apply
--   6. オーナーにだけ1通（翌朝 8:00 JST に届く。日付はオーナーの契約の更新日、無ければ今日 + 21日）
--        UPDATE public.member_mail_settings SET mode = 'owner' WHERE id = 1;
--        UPDATE public.member_mail_kind_settings SET mode = 'all' WHERE kind = 'renewal';
--        UPDATE public.member_mail_campaigns SET standing_mode = 'owner' WHERE standing_key = 'renewal_first_3m';
--      → 全体を owner にしても、ほかの種類は種類のスイッチ（off / count）のまま動かない
--      → スマホ・PC の見え方、ログアウト状態で予約のリンク、返信が返信先に届くか、ヘッダー・URL に種類の名前が出ないかを見る
--   7. 人数だけを3朝数える（送らない。全体・種類は 6. のままでよい）
--        UPDATE public.member_mail_campaigns SET standing_mode = 'count' WHERE standing_key = 'renewal_first_3m';
--      毎朝（8:00 JST の実行のあと）:
--        SELECT last_count, last_counted_at FROM public.member_mail_campaigns WHERE standing_key = 'renewal_first_3m';
--      → 同じ条件の確認スクリプト（読むだけ）で出した人数・外した理由と一致すること
--      → その朝の候補全員の更新日（current_period_end）を、Stripe 本番の契約の current_period_end と1人ずつ突き合わせる（GET だけ）。
--        ずれが1人でもあれば先へ進まない
--      → 最初の全員の朝の人数の見積もり: 候補の窓は毎朝「更新の21・20・19日前」の3日分なので、
--        all に上げた最初の朝は、その朝の窓に入る人（直前の数える朝の will_send とほぼ同じ人数）にまとめて届く。
--        3朝の will_send の最大と、member_mail_settings.daily_limit を比べ、上限を超えないことを確かめる
--   8. all に上げる直前に、連絡済みの一覧をもう一度同期する（5. と同じ。手で送った4人が表に入っていることを dry-run の件数で確かめる）
--   9. この文面の、まだ送っていない全員分の行が 0 であること（数える朝に行は作られないはず。残っていれば上げた瞬間に送られる）
--        SELECT count(*) FROM public.member_mail_deliveries d
--          JOIN public.member_mail_campaigns c ON c.id = d.campaign_id
--         WHERE c.standing_key = 'renewal_first_3m' AND d.audience = 'all'
--           AND d.status IN ('queued', 'processing', 'sending', 'needs_review');
--  10. ほかの種類のスイッチを読み直す（weekly / news / comeback / winback が off、signup が count のままか）
--        SELECT kind, mode FROM public.member_mail_kind_settings ORDER BY kind;
--      ★全体を all にしたあとは、ほかの種類のスイッチを1つ上げるだけで、その種類の会員にすぐ届く（全体での歯止めが無くなる）
--  11. 全員に送る（scheduled_at は入れ直さない）
--        UPDATE public.member_mail_settings SET mode = 'all' WHERE id = 1;
--        UPDATE public.member_mail_campaigns SET standing_mode = 'all' WHERE standing_key = 'renewal_first_3m';
--  12. 最初の全員の朝のあと、送った結果を読む（送った・外した理由・失敗。Slack の DM が無いあいだは DB で）
--        SELECT d.status, d.reason, count(*) FROM public.member_mail_deliveries d
--          JOIN public.member_mail_campaigns c ON c.id = d.campaign_id
--         WHERE c.standing_key = 'renewal_first_3m' AND d.audience = 'all'
--         GROUP BY 1, 2 ORDER BY 1, 2;
--   止めるとき:
--        UPDATE public.member_mail_campaigns SET standing_mode = 'off' WHERE standing_key = 'renewal_first_3m';  -- この文面だけ
--        UPDATE public.member_mail_kind_settings SET mode = 'off' WHERE kind = 'renewal';                       -- renewal の種類ごと
--        UPDATE public.member_mail_settings SET mode = 'count' WHERE id = 1;                                    -- 全体（ほかの種類も止まる）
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
 WHERE standing_key = 'renewal_first_3m'
   AND content_version = 1;
