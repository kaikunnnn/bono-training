-- =============================================================================
-- 会員のメールアドレス変更の記録（rebono #388）
-- 作成日: 2026-12-10
--
-- なぜ:
--   会員がメールアドレスを変えたら、Stripe の顧客メールも新しいアドレスに合わせる必要がある
--   （古いままだと、古いアドレスで登録した別人がメールの一致で結びつくおそれ・領収書が古いアドレスへ行く）。
--   合わせる処理（Edge Function sync-customer-email）が一度失敗しても、あとからやり直せるように、
--   「変わった」という事実を DB に残す。画面以外（管理画面・API）で変わった場合も漏らさないよう、
--   auth.users のメール列の更新をトリガーで拾う。
--
-- 変えること（足すだけ）:
--   1. email_change_events … 1回の変更につき1行。Stripe に合わせ終えた時刻・オーナーに知らせた時刻を持つ
--   2. record_email_change() と auth.users のトリガー … メール列が変わったら1行足す
--      ★トリガーは決して失敗させない（失敗するとメール変更そのものが止まる）。足せなかったら warning だけ出す
--
-- 権限・RLS: member_mail の表と同じ。RLS を有効にし、ポリシーは作らない（service_role だけが読み書き）。
-- 適用前の環境でも、アプリ（/account・/auth/confirm）は表が無いことを許して動く。
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.email_change_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  old_email text,
  new_email text,
  changed_at timestamptz NOT NULL DEFAULT now(),
  stripe_synced_at timestamptz NULL,
  owner_notified_at timestamptz NULL,
  attempts integer NOT NULL DEFAULT 0,
  last_attempt_at timestamptz NULL,
  last_error text NULL
);

CREATE INDEX IF NOT EXISTS email_change_events_pending_idx
  ON public.email_change_events (user_id)
  WHERE stripe_synced_at IS NULL;

CREATE INDEX IF NOT EXISTS email_change_events_unnotified_idx
  ON public.email_change_events (changed_at)
  WHERE owner_notified_at IS NULL;

COMMENT ON TABLE public.email_change_events IS
  '会員のメールアドレス変更の記録（#388）。Stripe の顧客メールを合わせ終えたか・オーナーに知らせたかを持つ。service_role だけが読み書き';

ALTER TABLE public.email_change_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.email_change_events FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.record_email_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.email IS DISTINCT FROM OLD.email AND OLD.email IS NOT NULL AND OLD.email <> '' THEN
    BEGIN
      INSERT INTO public.email_change_events (user_id, old_email, new_email)
      VALUES (NEW.id, OLD.email, NEW.email);
    EXCEPTION WHEN OTHERS THEN
      -- メール変更そのものは止めない
      RAISE WARNING 'record_email_change failed: %', SQLERRM;
    END;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.record_email_change() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS on_auth_user_email_changed ON auth.users;
CREATE TRIGGER on_auth_user_email_changed
  AFTER UPDATE OF email ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.record_email_change();
