-- =============================================================================
-- 会員メール: オーナーが個別に連絡した人を、更新前の声かけから外すための表（renewal_first_3m）
-- 作成日: 2026-12-03
-- 関連: rebono 側の計画「3ヶ月プラン初回更新前の声かけメール」v3（ステップ1）
--       土台: 20261123000000_create_member_mail.sql（RLS・権限・外部キーの決まりを同じにする）
--       アプリ: src/lib/member-mail/targets.ts の excludeManualHold（送る日の前30日以内に連絡した人を外す）
--       同期: scripts/member-mail/sync-manual-holds.ts（オーナーのローカルの連絡済みの一覧を写す。既定は dry-run）
--
-- 変えること（足すだけ）:
--   1. member_mail_manual_holds … 1人1行（user_id が主キー）。連絡日（contacted_on・日本時間の日付）だけを持つ
--      ★メールアドレス・名前は持たない
--      会員を削除したら行も消える（auth.users の外部キー ON DELETE CASCADE。既存の member_mail の表と同じ）
--   2. member_mail_settings.manual_holds_synced_at … 最後に同期した時刻。7日以上前ならカイクンの DM に「同期が古い」と出す
--
-- 権限・RLS: 他の member_mail の表と同じ。RLS を有効にし、ポリシーは作らない。anon / authenticated からは取り上げる
--   （service_role だけが読み書き）。
-- 適用前の環境では、アプリは連絡済みの表を読めないので、更新前の声かけは書き出さない・送らない
--   （manual_holds_unavailable。送らない側に倒す）。ほかの文面（weekly・news・327-D〜F）は変わらない。
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.member_mail_manual_holds (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  contacted_on date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS member_mail_manual_holds_contacted_on_idx
  ON public.member_mail_manual_holds (contacted_on);

COMMENT ON TABLE public.member_mail_manual_holds IS
  'オーナーが個別に連絡した会員（連絡日だけ。アドレス・名前は持たない）。送る日の前30日以内に連絡した人には更新前の声かけ（renewal_first_3m）を送らない。service_role だけが読み書き';
COMMENT ON COLUMN public.member_mail_manual_holds.contacted_on IS
  '個別に連絡した日（日本時間の日付）。一覧に日付が無い人は、初めて同期した日';

ALTER TABLE public.member_mail_settings
  ADD COLUMN IF NOT EXISTS manual_holds_synced_at timestamptz NULL;

COMMENT ON COLUMN public.member_mail_settings.manual_holds_synced_at IS
  '連絡済みの表（member_mail_manual_holds）を最後に同期した時刻。7日以上前（または NULL）なら運用通知で知らせる';

ALTER TABLE public.member_mail_manual_holds ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.member_mail_manual_holds FROM anon, authenticated;
