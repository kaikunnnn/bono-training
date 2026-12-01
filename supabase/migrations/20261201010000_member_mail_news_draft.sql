-- =============================================================================
-- 会員メール: お知らせ（news）の下書きを入れる・直す・見送りで閉じる関数（#366 スライス2）
-- 作成日: 2026-12-01
-- 関連: rebono/issues/366_新規コンテンツとイベントのお知らせメール_定期.md（スライス2）
--       土台: 20261201000000_member_mail_news_release.sql（news の種類・全員に送る許可・closed_at）
--
-- 運用（2026-12-01 決定）: 毎週ネタを集めて文面を書くエージェントには本番の鍵を渡さない。
--   エージェントは文面ファイルを書くだけ。本番に書くのはオーナーが `!` で実行する2本のコマンドだけ:
--     A. scripts/news-mail/prepare.ts … 下書きの登録（または上書き）→ 見るための承認（版番号つき）→ オーナーにだけ実物 → 全員なら何人か
--     B. scripts/news-mail/decide.ts release … 全員に送る許可（版番号つき・次の送る枠）
--   下の関数は、その A が使う。承認・許可・送る時刻・スイッチには、この関数からは触れない。
--
-- 「下書き」= kind='news' の1回分の文面で、閉じておらず（closed_at IS NULL）、まだ全員分を書き出しておらず、
--             今の版に承認か許可のどちらかが無いもの。
--
-- 1. member_mail_create_news_draft(p_label, p_subject, p_preheader, p_body) → uuid
--      news の文面を1行入れる。approved_version / release_version / scheduled_at は入れない。
--      下書きがすでにあれば、作らずにその id を返す（二重登録の防止。同時に呼ばれても1つにするため関数の中で鍵をかける）。
--      label・subject・body が空なら例外。同じ label がすでにあれば一意制約（kind, label）で例外。
-- 2. member_mail_replace_news_draft(p_campaign_id, p_label, p_subject, p_preheader, p_body) → integer（上書き後の版）
--      下書き（全員に送る許可がまだのもの）の文面を新しい文面で上書きする。文面が変われば版が上がり、承認・許可は外れる（既存のトリガー）。
--      下書きでない（許可済み・書き出し済み・閉じた・news でない）なら NULL。
-- 3. member_mail_close_news_draft(p_campaign_id) → boolean
--      下書き・許可済みでまだ書き出していない news の文面を「見送り」として閉じる（closed_at を入れ、許可も外れる）。
--      オーナーにだけ実物を送ったあとでも閉じられる。書き出し済み・閉じ済み・news でないなら false。
-- 実行できるのは、どれも service_role だけ。
--
-- 戻し方（このマイグレーションを取り消すとき）:
--   DROP FUNCTION IF EXISTS public.member_mail_create_news_draft(text, text, text, text);
--   DROP FUNCTION IF EXISTS public.member_mail_replace_news_draft(uuid, text, text, text, text);
--   DROP FUNCTION IF EXISTS public.member_mail_close_news_draft(uuid);
--   （入れた下書きの行は残る。要らなければ: DELETE FROM public.member_mail_campaigns WHERE kind = 'news' AND enqueued_at IS NULL;）
-- =============================================================================

CREATE OR REPLACE FUNCTION public.member_mail_create_news_draft(
  p_label text,
  p_subject text,
  p_preheader text,
  p_body text
)
RETURNS uuid
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_id uuid;
BEGIN
  IF COALESCE(pg_catalog.btrim(p_label), '') = ''
     OR COALESCE(pg_catalog.btrim(p_subject), '') = ''
     OR COALESCE(pg_catalog.btrim(p_body), '') = '' THEN
    RAISE EXCEPTION 'label・subject・body は空にできません' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  -- 同時に2つ呼ばれても下書きが2つにならないように（トランザクションの終わりまで）
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('member_mail_news_draft'));

  SELECT id INTO v_id
    FROM public.member_mail_campaigns
   WHERE kind = 'news'
     AND standing_key IS NULL
     AND enqueued_at IS NULL
     AND closed_at IS NULL
     AND (approved_version IS DISTINCT FROM content_version
          OR release_version IS DISTINCT FROM content_version)
   ORDER BY created_at ASC
   LIMIT 1;
  IF v_id IS NOT NULL THEN
    RETURN v_id; -- 既存の下書き（作らない）
  END IF;

  INSERT INTO public.member_mail_campaigns (kind, label, subject, preheader, body)
  VALUES ('news', pg_catalog.btrim(p_label), p_subject, COALESCE(p_preheader, ''), p_body)
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.member_mail_replace_news_draft(
  p_campaign_id uuid,
  p_label text,
  p_subject text,
  p_preheader text,
  p_body text
)
RETURNS integer
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_version integer;
BEGIN
  IF COALESCE(pg_catalog.btrim(p_label), '') = ''
     OR COALESCE(pg_catalog.btrim(p_subject), '') = ''
     OR COALESCE(pg_catalog.btrim(p_body), '') = '' THEN
    RAISE EXCEPTION 'label・subject・body は空にできません' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('member_mail_news_draft'));
  UPDATE public.member_mail_campaigns
     SET label = pg_catalog.btrim(p_label),
         subject = p_subject,
         preheader = COALESCE(p_preheader, ''),
         body = p_body
   WHERE id = p_campaign_id
     AND kind = 'news'
     AND standing_key IS NULL
     AND enqueued_at IS NULL
     AND closed_at IS NULL
     -- 全員に送る許可が付いた文面は上書きしない（先に閉じるか、許可を外してから）
     AND release_version IS DISTINCT FROM content_version
  RETURNING content_version INTO v_version;
  RETURN v_version; -- 下書きでなければ NULL
END;
$$;

CREATE OR REPLACE FUNCTION public.member_mail_close_news_draft(p_campaign_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_id uuid;
BEGIN
  UPDATE public.member_mail_campaigns
     SET closed_at = pg_catalog.now(),
         release_version = NULL,
         released_at = NULL
   WHERE id = p_campaign_id
     AND kind = 'news'
     AND standing_key IS NULL
     AND enqueued_at IS NULL
     AND closed_at IS NULL
  RETURNING id INTO v_id;
  RETURN v_id IS NOT NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.member_mail_create_news_draft(text, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.member_mail_replace_news_draft(uuid, text, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.member_mail_close_news_draft(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.member_mail_create_news_draft(text, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.member_mail_replace_news_draft(uuid, text, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.member_mail_close_news_draft(uuid) TO service_role;
