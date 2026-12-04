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
  -- 削除のために即時解約した Stripe の契約ID（解約後に削除が失敗したとき、運営が「契約は解約済み」と分かるように）
  stripe_canceled_subscription_ids text[] NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS account_deletion_events_user_idx
  ON public.account_deletion_events (user_id, created_at DESC);

ALTER TABLE public.account_deletion_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.account_deletion_events FROM anon, authenticated;

-- -----------------------------------------------------------------------------
-- 削除の事前確認（読むだけ）: この DB で削除を始めてよいか
--   - question_comments.user_id が NULL 可で、auth.users への外部キーが SET NULL だけ
--     （20261204000000 が当たっている。当たっていないと、取り消せない Stripe の即時解約の後で
--       コメントの匿名化が NOT NULL 違反で止まる）
--   - この表（account_deletion_events）がある（この関数がこのマイグレーションで作られる＝あると分かる）
-- サイト側は、Stripe の即時解約より前にこれを呼び、true でなければ何も変えずに止まる。
-- 関数が無い（このマイグレーション未適用）も、呼び出しのエラーで止まる。
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.account_deletion_schema_ready()
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT
    EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'question_comments'
        AND column_name = 'user_id' AND is_nullable = 'YES'
    )
    AND EXISTS (
      SELECT 1 FROM pg_catalog.pg_constraint c
      WHERE c.conrelid = 'public.question_comments'::regclass AND c.contype = 'f'
        AND c.confrelid = 'auth.users'::regclass
    )
    AND NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_constraint c
      WHERE c.conrelid = 'public.question_comments'::regclass AND c.contype = 'f'
        AND c.confrelid = 'auth.users'::regclass AND c.confdeltype <> 'n'
    );
$$;

REVOKE ALL ON FUNCTION public.account_deletion_schema_ready() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.account_deletion_schema_ready() TO service_role;
