import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

/**
 * 管理者用（RLS を通らない）Supabase クライアント。サーバー専用。
 *
 * 管理者キーをサイト側で読む場所をここ1か所に寄せるための入口（rebono #219 から使い始め）。
 * - 読む環境変数は SUPABASE_SERVICE_ROLE_KEY。PR #307 の手順書（5章）どおり、Vercel ではこの名前のまま
 *   値を新しい secret キー（sb_secret_...）へ差し替える。名前を変えるときはここだけ直せばよい
 * - 鍵の値・先頭文字はログに出さない
 * - 既存の各ファイルの直接読み（process.env.SUPABASE_SERVICE_ROLE_KEY）は、触るときに順次ここへ寄せる
 */
export function getAdminKey(): string | null {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return key && key.length > 0 ? key : null;
}

export function createAdminClient(): SupabaseClient | null {
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = getAdminKey();
  if (!url || !key) return null;
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}
