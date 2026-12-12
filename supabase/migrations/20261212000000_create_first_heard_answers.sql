-- =============================================================================
-- 「BONOを最初に知ったのはどこですか」の答え（rebono issue #389 / 項目59）
-- 作成日: 2026-12-12
--
-- 目的:
--   入会直後の画面（/subscription/success）で1問だけ聞いた答えを、アカウントと日時にひもづけて残す。
--   12月に入れた acquisition_touches（登録・決済の時点の流入経路）と user_id で突き合わせる。
--
-- 1人1行（user_id が unique）:
--   - 質問を画面に出した時点で行を作る（answer は NULL）。選んだら answer と answered_at を入れる
--   - 行がある人には二度と出さない（答えた人も、選ばずに先へ進んだ人も）
--   - answer が NULL のままの行 = 出したが答えなかった人（回答率の分母に使う）
--   - 再入会の人も、前に行があれば出さない
--
-- 選択肢の順番:
--   「覚えていない・そのほか」以外の6つは人ごとに並びを変える。出した並びを option_order に残す
--   （並び順による偏りを後から確かめられるように）。
--
-- 個人情報: user_id・選んだ選択肢のキー・並び・日時だけ。自由記述・メール・IP は持たない。
-- 権限: RLS 有効・ポリシーなし。読み書きはサーバーの service_role だけ（acquisition_touches と同じ）。
-- 退会: user_id は ON DELETE SET NULL（行は残し、過去の人数が後から変わらないようにする）。
-- 適用前にアプリを出しても、テーブルが無い間は質問が出ないだけで、入会直後の画面は壊れない。
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.first_heard_answers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid UNIQUE REFERENCES auth.users(id) ON DELETE SET NULL,
  answer text CHECK (answer IS NULL OR answer IN (
    'youtube', 'search', 'x', 'note', 'acquaintance', 'ai', 'other'
  )),
  option_order text[] CHECK (option_order IS NULL OR array_length(option_order, 1) <= 7),
  shown_at timestamptz NOT NULL DEFAULT now(),
  answered_at timestamptz,
  CHECK ((answer IS NULL) = (answered_at IS NULL))
);

CREATE INDEX IF NOT EXISTS first_heard_answers_shown_idx
  ON public.first_heard_answers (shown_at);

ALTER TABLE public.first_heard_answers ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE public.first_heard_answers IS
  '入会直後に聞いた「BONOを最初に知った場所」。1人1行・answer NULL は答えずに進んだ人。service_role のみ。rebono #389';

-- 健康チェックの読み取り専用ロール（本番のみ）に SELECT と読み取りポリシーを付ける（acquisition_touches と同じ）。
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'health_check_readonly') THEN
    GRANT SELECT ON public.first_heard_answers TO health_check_readonly;
    DROP POLICY IF EXISTS "hc_readonly_select" ON public.first_heard_answers;
    CREATE POLICY "hc_readonly_select"
      ON public.first_heard_answers FOR SELECT TO health_check_readonly
      USING (true);
  END IF;
END $$;
