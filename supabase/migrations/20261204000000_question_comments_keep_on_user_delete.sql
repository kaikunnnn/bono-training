-- =============================================================================
-- 掲示板コメントを、投稿者のアカウント削除後も残す（rebono #219 決定6）
-- 作成日: 2026-12-04
--
-- これまで: question_comments.user_id は auth.users を ON DELETE CASCADE で参照しており、
--   会員がアカウントを削除するとコメント（他の人への回答を含む）も消えていた。
-- これから: user_id を NULL にして行は残す。名前・アイコンはアカウント削除の処理
--   （src/lib/account-deletion/delete-data.ts）で「退会したユーザー」・NULL に書き換える。
--
-- RLS は user_id = auth.uid() で本人を判定しているので、NULL の行は誰の「自分のコメント」にもならない
-- （編集・削除できない）。閲覧のポリシーは変わらない。
-- 制約の付け替えだけで行の書き換えは無いので、ロックは短い。
-- 本番の制約名がローカルと違っても確実に外せるよう、名前は決め打ちせず pg_constraint から引く。
-- =============================================================================

ALTER TABLE public.question_comments
  ALTER COLUMN user_id DROP NOT NULL;

-- question_comments.user_id から auth.users への外部キーを、名前に関係なく全部外す
DO $$
DECLARE
  fk record;
BEGIN
  FOR fk IN
    SELECT c.conname
    FROM pg_constraint c
    WHERE c.conrelid = 'public.question_comments'::regclass
      AND c.contype = 'f'
      AND c.confrelid = 'auth.users'::regclass
      AND c.conkey = ARRAY[(
        SELECT a.attnum FROM pg_attribute a
        WHERE a.attrelid = 'public.question_comments'::regclass AND a.attname = 'user_id'
      )]
  LOOP
    EXECUTE format('ALTER TABLE public.question_comments DROP CONSTRAINT %I', fk.conname);
  END LOOP;
END $$;

ALTER TABLE public.question_comments
  ADD CONSTRAINT question_comments_user_id_fkey
  FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE SET NULL;
