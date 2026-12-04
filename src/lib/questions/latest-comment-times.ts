import "server-only";

import { createClient as createSupabaseServiceClient } from "@supabase/supabase-js";

/**
 * 掲示板の各スレッドの「最新コメント時刻」だけを読む（一覧の並び順用。#382）。
 *
 * - 一覧は「新しくコメントが付いた順」で並べる。ログインしていない人・非会員にも同じ順で見せるため、
 *   RLS（会員だけがコメントを読める）を通さず service_role で読む（board-user-stats.ts と同じパターン）。
 * - 読むのは question_id と latest_commented_at の2列だけ。コメント本文・投稿者・件数は読まない。
 *   ただし並び順のカーソル（lastActivityAt）としてブラウザに渡るので、非会員にも
 *   「各スレッドに最後にコメントが付いた時刻」は見える（オーナー判断で全員コメント順にしたため。#382）。
 *   DB のポリシーは変えていない。
 * - あえて "use server" にしない（Server Action として外から呼ばれないように server-only で閉じる）。
 * - 失敗したら空の Map を返し、並び順は公開日だけで続ける（ページは落とさない。console.error は残す）。
 */

const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

export async function getLatestCommentTimes(): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  if (!supabaseUrl || !supabaseServiceKey) {
    console.error("[getLatestCommentTimes] SUPABASE_SERVICE_ROLE_KEY が未設定のため公開日順で表示します");
    return result;
  }

  try {
    const supabase = createSupabaseServiceClient(supabaseUrl, supabaseServiceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data, error } = await supabase
      .from("question_comment_summaries")
      .select("question_id, latest_commented_at");

    if (error) {
      console.error("[getLatestCommentTimes]", error);
      return result;
    }
    for (const row of data ?? []) {
      const id = row.question_id as string | null;
      const at = row.latest_commented_at as string | null;
      if (id && at) result.set(id, at);
    }
  } catch (error) {
    console.error("[getLatestCommentTimes]", error);
  }
  return result;
}
