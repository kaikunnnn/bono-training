import "server-only";
import { randomBytes } from "node:crypto";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { needsPasswordResetAfterConfirm } from "@/lib/auth-signup-target";

/**
 * メールの確認が済んだ直後に、パスワードを「確認した本人のもの」にそろえる（rebono #385）。
 *
 * Supabase は未確認のアドレスへの再登録でパスワードを書き換えないので、
 * 確認を済ませた人の知らないパスワードが残りうる。そこで:
 * - 確認コードの画面で本人が入れたパスワードがあれば、それを設定し直す（同じなら何もしない）
 * - 無い（メールのリンクで確認した）時は、再登録・再送のあとのアカウントに限り、
 *   推測できないパスワードに置き換えたうえで「新しいパスワードの設定」へ進ませる
 *
 * 戻り値:
 * - "ok": このまま先へ進んでよい
 * - "reset_required": /auth/update-password で設定し直してもらう
 * - "failed": パスワードをそろえられなかった（呼び出し側でログアウトさせる）
 */
export type ConfirmPasswordResult = "ok" | "reset_required" | "failed";

function unguessablePassword(): string {
  // 文字種の条件がある設定でも通るよう、英大小・数字・記号を足す
  return `${randomBytes(32).toString("base64url")}Aa1!`;
}

export async function settlePasswordAfterConfirm(
  supabase: SupabaseClient,
  user: User | null | undefined,
  typedPassword?: string | null
): Promise<ConfirmPasswordResult> {
  if (typedPassword) {
    const { error } = await supabase.auth.updateUser({ password: typedPassword });
    // 初回登録・ログイン画面からの確認では、もともと同じパスワードなので same_password になる
    if (!error || error.code === "same_password") return "ok";
    console.error(`[auth] 確認後のパスワード設定に失敗: ${error.code ?? error.message}`);
    // 設定できなかった時は、下の「置き換えて設定し直し」に回す
  } else if (!needsPasswordResetAfterConfirm(user)) {
    return "ok";
  }

  const { error } = await supabase.auth.updateUser({ password: unguessablePassword() });
  if (error) {
    console.error(`[auth] 確認後のパスワード置き換えに失敗: ${error.code ?? error.message}`);
    return "failed";
  }
  return "reset_required";
}
