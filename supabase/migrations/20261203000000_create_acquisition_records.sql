-- =============================================================================
-- 新規課金の原因が分かる記録（rebono issue #378）
-- 作成日: 2026-12-03
--
-- 目的:
--   新規課金1件ごとに「最初に来た経路・直前に来た経路」と、登録の失敗の理由を、
--   14日で消えない場所に人数で数えられる形で残す。
--   課金の経路（create-checkout / stripe-webhook / user_subscriptions）には触らない。
--
-- 個人情報:
--   acquisition_touches は user_id（集計で Stripe の新規課金とつなぐため）と、パス・印・参照元ホスト名・
--   日時・端末の粗い区分だけ。signup_failures は理由・試行番号（ブラウザで作った乱数）・プランの有無・日時だけ。
--   メールアドレス・IP・User-Agent は持たない。値はアプリ（src/lib/acquisition/acquisition-utils.ts）で整形済み。
--
-- 権限:
--   RLS 有効・ポリシーなし。読み書きはサーバーの service_role だけ（anon / authenticated からは見えない）。
--
-- 退会: user_id は ON DELETE SET NULL（行は残し、過去の人数が後から変わらないようにする）。
-- 保存期間: 未定（rebono #378 Q2）。消す仕組みは別途。
-- 適用順: どちらが先でもよい。テーブルが無い間は記録が失敗するだけで、登録・決済は止まらない。
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.acquisition_touches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  event text NOT NULL CHECK (event IN ('signup', 'checkout_start')),
  attempt_id text CHECK (attempt_id IS NULL OR char_length(attempt_id) <= 64),
  has_plan boolean NOT NULL DEFAULT false,
  device text CHECK (device IS NULL OR device IN ('in_app', 'ios_safari', 'android', 'desktop', 'other')),
  first_touch_path text CHECK (first_touch_path IS NULL OR (char_length(first_touch_path) <= 200 AND left(first_touch_path, 1) = '/')),
  first_touch_yt text CHECK (first_touch_yt IS NULL OR char_length(first_touch_yt) <= 64),
  first_touch_utm_source text CHECK (first_touch_utm_source IS NULL OR char_length(first_touch_utm_source) <= 100),
  first_touch_utm_medium text CHECK (first_touch_utm_medium IS NULL OR char_length(first_touch_utm_medium) <= 100),
  first_touch_utm_campaign text CHECK (first_touch_utm_campaign IS NULL OR char_length(first_touch_utm_campaign) <= 100),
  first_touch_utm_content text CHECK (first_touch_utm_content IS NULL OR char_length(first_touch_utm_content) <= 100),
  first_touch_utm_term text CHECK (first_touch_utm_term IS NULL OR char_length(first_touch_utm_term) <= 100),
  first_touch_referrer_host text CHECK (first_touch_referrer_host IS NULL OR char_length(first_touch_referrer_host) <= 100),
  first_touch_at timestamptz,
  last_touch_path text CHECK (last_touch_path IS NULL OR (char_length(last_touch_path) <= 200 AND left(last_touch_path, 1) = '/')),
  last_touch_yt text CHECK (last_touch_yt IS NULL OR char_length(last_touch_yt) <= 64),
  last_touch_utm_source text CHECK (last_touch_utm_source IS NULL OR char_length(last_touch_utm_source) <= 100),
  last_touch_utm_medium text CHECK (last_touch_utm_medium IS NULL OR char_length(last_touch_utm_medium) <= 100),
  last_touch_utm_campaign text CHECK (last_touch_utm_campaign IS NULL OR char_length(last_touch_utm_campaign) <= 100),
  last_touch_utm_content text CHECK (last_touch_utm_content IS NULL OR char_length(last_touch_utm_content) <= 100),
  last_touch_utm_term text CHECK (last_touch_utm_term IS NULL OR char_length(last_touch_utm_term) <= 100),
  last_touch_referrer_host text CHECK (last_touch_referrer_host IS NULL OR char_length(last_touch_referrer_host) <= 100),
  last_touch_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS acquisition_touches_user_event_created_idx
  ON public.acquisition_touches (user_id, event, created_at DESC);
CREATE INDEX IF NOT EXISTS acquisition_touches_created_idx
  ON public.acquisition_touches (created_at);

ALTER TABLE public.acquisition_touches ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE public.acquisition_touches IS
  '登録・決済ボタンの時点の流入経路（最初/直前）。service_role のみ。rebono #378';

CREATE TABLE IF NOT EXISTS public.signup_failures (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  attempt_id text CHECK (attempt_id IS NULL OR char_length(attempt_id) <= 64),
  reason text NOT NULL CHECK (reason IN (
    'password_too_short', 'invalid_email', 'invalid_password', 'already_registered',
    'rate_limited', 'connection', 'server_other'
  )),
  stage text NOT NULL CHECK (stage IN ('browser', 'server')),
  has_plan boolean NOT NULL DEFAULT false
);

CREATE INDEX IF NOT EXISTS signup_failures_occurred_idx
  ON public.signup_failures (occurred_at);
CREATE INDEX IF NOT EXISTS signup_failures_attempt_idx
  ON public.signup_failures (attempt_id, reason);

ALTER TABLE public.signup_failures ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE public.signup_failures IS
  '登録の失敗の理由（メール・IPなし）。試行番号で同じ人の失敗→成功をつなぐ。service_role のみ。rebono #378';

-- 健康チェックの読み取り専用ロール（本番のみ）に SELECT と読み取りポリシーを付ける。
-- 既存の hc_readonly_select パターン（20261001000000_create_member_activity_events.sql）と同じ。
-- ロールが無い環境（ローカル）では何もしない。
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'health_check_readonly') THEN
    GRANT SELECT ON public.acquisition_touches TO health_check_readonly;
    DROP POLICY IF EXISTS "hc_readonly_select" ON public.acquisition_touches;
    CREATE POLICY "hc_readonly_select"
      ON public.acquisition_touches FOR SELECT TO health_check_readonly
      USING (true);

    GRANT SELECT ON public.signup_failures TO health_check_readonly;
    DROP POLICY IF EXISTS "hc_readonly_select" ON public.signup_failures;
    CREATE POLICY "hc_readonly_select"
      ON public.signup_failures FOR SELECT TO health_check_readonly
      USING (true);
  END IF;
END $$;
