-- =============================================================================
-- 会員メール: お知らせ（news）の下書きを1つだけ入れる関数（#366 スライス2）
-- 作成日: 2026-12-01
-- 関連: rebono/issues/366_新規コンテンツとイベントのお知らせメール_定期.md（スライス2）
--       土台: 20261201000000_member_mail_news_release.sql（news の種類・全員に送る許可）
--
-- なぜ: 毎週ネタを集めて下書きを作るエージェント（scripts/news-mail/register-draft.ts）に渡す本番の権限を、
--       「news の下書きの行を入れる」だけに絞るため。承認・許可・送る時刻・スイッチには、この関数からは触れない。
--
-- member_mail_create_news_draft(p_label, p_subject, p_preheader, p_body) → uuid
--   - kind='news' の文面を1行入れる。approved_version / release_version / scheduled_at は入れない
--     （承認・許可は外れた状態で入る。既存のトリガーが INSERT で外す）
--   - news の下書き（承認か許可が今の版に無く、まだ全員分を書き出していない文面）がすでにあれば、作らずにその id を返す
--     （二重登録の防止。同時に呼ばれても1つにするため、関数の中で鍵をかける）
--   - label・subject・body が空なら例外
--   - 同じ label がすでにあれば一意制約（kind, label）で例外
--   - 実行できるのは service_role だけ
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
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('member_mail_create_news_draft'));

  SELECT id INTO v_id
    FROM public.member_mail_campaigns
   WHERE kind = 'news'
     AND standing_key IS NULL
     AND enqueued_at IS NULL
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

REVOKE ALL ON FUNCTION public.member_mail_create_news_draft(text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.member_mail_create_news_draft(text, text, text, text) TO service_role;
