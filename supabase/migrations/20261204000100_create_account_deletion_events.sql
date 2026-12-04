-- =============================================================================
-- アカウント削除の最小限の記録（rebono #219）
-- 作成日: 2026-12-04
--
-- 「いつ・どの user_id を・どうなったか（完了／どの手順で失敗）」だけを残す。
-- 失敗したまま放置されたものに運営が気づき、問い合わせに「いつ削除したか」を答えるため。
-- メールアドレス・名前などは入れない。user_id は auth.users を参照しない（削除後も記録を残すため）。
-- 書き込みはサーバー（管理者キー）だけ。RLS を有効にしてポリシーは作らない（会員からは読めない）。
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.account_deletion_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('completed', 'failed')),
  -- 失敗した手順（delete-data.ts の AccountDeletionError.step）。完了なら NULL
  failed_step text NULL CHECK (failed_step IS NULL OR char_length(failed_step) <= 100),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS account_deletion_events_user_idx
  ON public.account_deletion_events (user_id, created_at DESC);

ALTER TABLE public.account_deletion_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.account_deletion_events FROM anon, authenticated;
