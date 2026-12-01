-- =============================================================================
-- 会員メール: お知らせ用の種類 news と「全員に送る許可」を足す（#366 スライス1）
-- 作成日: 2026-12-01
-- 関連: rebono/issues/366_新規コンテンツとイベントのお知らせメール_定期.md（スライス1）
--       土台: 20261123000000_create_member_mail.sql / 20261125090715_member_mail_standing_campaigns.sql
--
-- なぜ: 今は承認（approved_version）が「見るため」と「全員に送る」を兼ねている。
--       実物を見るために承認すると、種類のスイッチが all なら次の月・火の実行で全員に送られてしまう。
--       また、送り始め（scheduled_at）から7日を過ぎた文面は黙って拾われない（承認が遅れると消える）。
--
-- 変えること:
--   1. 種類 news（新着・イベントのお知らせ）を、種類のスイッチと文面の kind の決まりに足す。スイッチは off で入れる。
--      （member_mail_deliveries.kind には決まりが無いので触らない）
--   2. member_mail_campaigns.release_version / released_at（全員に送ってよい版と、許可した時刻）
--        1回分の文面（standing_key なし）を全員（audience=all）に書き出す・送るのは、
--        approved_version = content_version かつ release_version = content_version のときだけ（アプリ側で見る）。
--        オーナーだけに送るのは今までどおり承認だけでよい。常設の文面（standing_key あり）では見ない。
--      member_mail_campaigns.closed_at（下書きを「見送り」として閉じた時刻。#366 スライス2）
--        閉じた文面は許可が外れ、許可も下書きの登録（20261201010000）の「既存の下書き」にも数えない。
--   3. 文面を直すと release_version も外れる（既存のトリガー関数を置き換え。承認が外れる決まりはそのまま）。
--      承認と違う版の release_version は残さない（承認を手で外したときも一緒に外れる）。閉じた文面にも残さない。
--      release_version を付ける・変える UPDATE は、下の許可の関数（と埋め戻し）の中からだけ通す。
--      関数がトランザクションの中だけの印（member_mail.releasing = 文面のID）を立て、トリガーがそれを確かめる。
--      直接 UPDATE で付けようとすると例外にする（外す＝NULL にするのは、いつでもできる）。
--   4. member_mail_release_campaign(p_campaign_id, p_expected_version, p_scheduled_at)
--        見た版（p_expected_version）が今の版で、承認済みの閉じていない1回分の文面のときだけ、
--        release_version と送り始めの時刻（scheduled_at）を入れる。できなければ NULL を返す。
--        送り始めの時刻は許可のときに入れる（許可の前は NULL のままにして、7日の窓に入れない）。
--        送り始めの時刻が今より前なら断る（許可が遅れて黙って送られない・送り切れないことを防ぐ。
--        遅れたときは scripts/news-mail/decide.ts が次の送る枠＝次の月曜 8:00 日本時間を出し直す）。
--   5. 埋め戻し: すでに全員分を書き出した1回分の文面（承認済み）には、今の版の release_version を入れる。
--        送りかけの weekly の残りの行が、この変更で止まらないようにするため（書き出し前の文面は、許可し直すまで全員に送らない）。
--        関数にして1回だけ呼び、すぐ消す（あとから誰も呼べないように）。2026-12-01 の本番の確認では対象0行。
--
-- 権限・RLS: 新しい関数は既存の承認の関数と同じく service_role だけが実行できる。表の権限は変わらない。
-- アプリ側は release_version の列が無い（このマイグレーションの前）とき、1回分の文面を全員には送らない。
-- ★当てる順番: このマイグレーション → アプリ（逆だと1回分の文面がすべて全員に送られなくなる）。
--
-- 戻し方（このマイグレーションを取り消すとき。先にアプリを #366 の前に戻してから。news の文面と送信の記録があれば先に消すか kind を変える）:
--   BEGIN;
--   DROP FUNCTION IF EXISTS public.member_mail_release_campaign(uuid, integer, timestamptz);
--   -- トリガー関数は 20261123000000_create_member_mail.sql の member_mail_campaigns_before_write をそのまま当て直す
--   ALTER TABLE public.member_mail_campaigns DROP COLUMN IF EXISTS release_version, DROP COLUMN IF EXISTS released_at, DROP COLUMN IF EXISTS closed_at;
--   DELETE FROM public.member_mail_kind_settings WHERE kind = 'news';
--   ALTER TABLE public.member_mail_kind_settings DROP CONSTRAINT member_mail_kind_settings_kind_check,
--     ADD CONSTRAINT member_mail_kind_settings_kind_check CHECK (kind IN ('weekly', 'comeback', 'renewal', 'signup', 'winback'));
--   ALTER TABLE public.member_mail_campaigns DROP CONSTRAINT member_mail_campaigns_kind_check,
--     ADD CONSTRAINT member_mail_campaigns_kind_check CHECK (kind IN ('weekly', 'comeback', 'renewal', 'signup', 'winback'));
--   COMMIT;
-- =============================================================================

-- 1. 種類 news（制約は 20261123000000 で列に書いたもの。名前は PostgreSQL が付けた既定の名前）
ALTER TABLE public.member_mail_kind_settings
  DROP CONSTRAINT IF EXISTS member_mail_kind_settings_kind_check;
ALTER TABLE public.member_mail_kind_settings
  ADD CONSTRAINT member_mail_kind_settings_kind_check
    CHECK (kind IN ('weekly', 'comeback', 'renewal', 'signup', 'winback', 'news'));

ALTER TABLE public.member_mail_campaigns
  DROP CONSTRAINT IF EXISTS member_mail_campaigns_kind_check;
ALTER TABLE public.member_mail_campaigns
  ADD CONSTRAINT member_mail_campaigns_kind_check
    CHECK (kind IN ('weekly', 'comeback', 'renewal', 'signup', 'winback', 'news'));

INSERT INTO public.member_mail_kind_settings (kind, mode) VALUES ('news', 'off')
ON CONFLICT (kind) DO NOTHING;

-- 2. 全員に送ってよい版
ALTER TABLE public.member_mail_campaigns
  ADD COLUMN IF NOT EXISTS release_version integer;
ALTER TABLE public.member_mail_campaigns
  ADD COLUMN IF NOT EXISTS released_at timestamptz;

COMMENT ON COLUMN public.member_mail_campaigns.release_version IS
  '1回分の文面を全員に送ってよい版（#366）。member_mail_release_campaign() で入れる。文面を直すと外れる。常設の文面では見ない';
COMMENT ON COLUMN public.member_mail_campaigns.released_at IS
  '全員に送る許可をした時刻（#366）';

ALTER TABLE public.member_mail_campaigns
  ADD COLUMN IF NOT EXISTS closed_at timestamptz;

COMMENT ON COLUMN public.member_mail_campaigns.closed_at IS
  '下書きを見送りとして閉じた時刻（#366）。閉じた文面は全員に送る許可が付かず、下書きの二重登録防止にも数えない';

-- 3. 文面を直したら、承認と一緒に全員に送る許可も外す（20261123000000 の関数を置き換え）
CREATE OR REPLACE FUNCTION public.member_mail_campaigns_before_write()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.content_version := 1;
    NEW.approved_version := NULL;
    NEW.approved_at := NULL;
    NEW.release_version := NULL;
    NEW.released_at := NULL;
  ELSIF NEW.subject IS DISTINCT FROM OLD.subject
     OR NEW.preheader IS DISTINCT FROM OLD.preheader
     OR NEW.body IS DISTINCT FROM OLD.body
     OR NEW.kind IS DISTINCT FROM OLD.kind THEN
    -- 文面が変わったら版を上げ、承認と全員に送る許可を外す（同じ UPDATE で付けても外れる）
    NEW.content_version := OLD.content_version + 1;
    NEW.approved_version := NULL;
    NEW.approved_at := NULL;
    NEW.release_version := NULL;
    NEW.released_at := NULL;
  ELSE
    -- 版は手で書き換えさせない
    NEW.content_version := OLD.content_version;
  END IF;
  -- 全員に送る許可は、承認した今の版にだけ付く（承認を外したら・閉じたら許可も外れる）
  IF NEW.release_version IS NOT NULL
     AND (NEW.release_version IS DISTINCT FROM NEW.content_version
          OR NEW.approved_version IS DISTINCT FROM NEW.content_version
          OR NEW.closed_at IS NOT NULL) THEN
    NEW.release_version := NULL;
    NEW.released_at := NULL;
  END IF;
  -- 許可を付ける・変えるのは許可の関数の中からだけ（関数が立てる印で確かめる。直接 UPDATE では付けられない）
  IF TG_OP = 'UPDATE'
     AND NEW.release_version IS NOT NULL
     AND NEW.release_version IS DISTINCT FROM OLD.release_version
     AND COALESCE(pg_catalog.current_setting('member_mail.releasing', true), '') IS DISTINCT FROM NEW.id::text THEN
    RAISE EXCEPTION 'release_version は member_mail_release_campaign() でだけ付けられます'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  NEW.updated_at := pg_catalog.now();
  RETURN NEW;
END;
$$;

-- 4. 全員に送る許可（見た版のときだけ。承認済みの1回分の文面だけ）
CREATE OR REPLACE FUNCTION public.member_mail_release_campaign(
  p_campaign_id uuid,
  p_expected_version integer,
  p_scheduled_at timestamptz
)
RETURNS integer
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_version integer;
BEGIN
  IF p_expected_version IS NULL OR p_scheduled_at IS NULL THEN
    RETURN NULL;
  END IF;
  -- 今より前の送り始めは断る（遅れた許可で、拾われない・送り切れないまま黙って終わるのを防ぐ）
  IF p_scheduled_at < pg_catalog.now() THEN
    RETURN NULL;
  END IF;
  -- この文面の許可だけを通す印（トランザクションの中だけ。トリガーが確かめる）
  PERFORM pg_catalog.set_config('member_mail.releasing', p_campaign_id::text, true);
  UPDATE public.member_mail_campaigns
     SET release_version = content_version,
         released_at = pg_catalog.now(),
         scheduled_at = p_scheduled_at
   WHERE id = p_campaign_id
     AND content_version = p_expected_version
     AND approved_version = content_version
     AND closed_at IS NULL
     -- 常設の文面の scheduled_at は「仕組みを有効にした時刻」なので、ここでは書き換えない
     AND standing_key IS NULL
  RETURNING content_version INTO v_version;
  PERFORM pg_catalog.set_config('member_mail.releasing', '', true);
  RETURN v_version; -- 許可できなければ NULL
END;
$$;

REVOKE ALL ON FUNCTION public.member_mail_release_campaign(uuid, integer, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.member_mail_release_campaign(uuid, integer, timestamptz) TO service_role;

-- 5. 埋め戻し: すでに全員分を書き出した承認済みの1回分の文面は、今の版を許可済みにする（送りかけの残りを止めない）
-- （ローカル DB のテスト store.localdb.test.ts が、この BEGIN〜END の SQL をそのまま流して確かめる）
-- BEGIN backfill
CREATE OR REPLACE FUNCTION public.member_mail_release_enqueued_campaigns()
RETURNS integer
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_id uuid;
  v_count integer := 0;
BEGIN
  FOR v_id IN
    SELECT id FROM public.member_mail_campaigns
     WHERE standing_key IS NULL
       AND enqueued_at IS NOT NULL
       AND approved_version = content_version
       AND release_version IS NULL
       AND closed_at IS NULL
  LOOP
    PERFORM pg_catalog.set_config('member_mail.releasing', v_id::text, true);
    UPDATE public.member_mail_campaigns
       SET release_version = content_version,
           released_at = pg_catalog.now()
     WHERE id = v_id;
    v_count := v_count + 1;
  END LOOP;
  PERFORM pg_catalog.set_config('member_mail.releasing', '', true);
  RETURN v_count;
END;
$$;

SELECT public.member_mail_release_enqueued_campaigns();
DROP FUNCTION public.member_mail_release_enqueued_campaigns();
-- END backfill
