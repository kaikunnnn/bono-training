import { createClient } from "@/lib/supabase/server";
import { NextResponse } from "next/server";
import { reportAuthError } from "@/lib/monitoring";
import { sanitizeRedirect } from "@/lib/safe-redirect";
import { linkExistingStripeSubscriptionBestEffort } from "@/lib/link-stripe-subscription";
import { settlePasswordAfterConfirm } from "@/lib/auth-confirm-password";

export async function GET(request: Request) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get("code");
  // next は URL から誰でも入れられる。`${origin}${next}` の連結で "@evil" 等がホストに化けないよう内部パスだけ通す
  const next = sanitizeRedirect(searchParams.get("next"));

  if (code) {
    const supabase = await createClient();
    const { data, error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) {
      // 標準テンプレート（{{ .ConfirmationURL }}）の登録確認もここに来る。
      // 同じアドレスへの再登録のあとなら、確認した本人の知らないパスワードが残りうるので設定し直させる（#385）
      const passwordResult = await settlePasswordAfterConfirm(supabase, data.user);
      if (passwordResult === "failed") {
        await supabase.auth.signOut({ scope: "local" });
        return NextResponse.redirect(`${origin}/login?error=password_reset_needed`);
      }
      // S3-B: 認証確定時点で既存Stripe契約を自動リンク（旧サイト契約者の
      // 新メール/新規登録対策）。best-effort — 失敗してもリダイレクトは止めない。
      await linkExistingStripeSubscriptionBestEffort(supabase, "auth/callback");
      if (passwordResult === "reset_required") {
        return NextResponse.redirect(
          `${origin}/auth/update-password?reason=confirm&next=${encodeURIComponent(next)}`
        );
      }
      return NextResponse.redirect(`${origin}${next}`);
    }
    // code はあったが交換失敗 → システムバグの可能性があるため通知
    await reportAuthError({
      type: "callback_failed",
      message: `Code exchange failed: ${error.message}`,
      path: "/auth/callback",
    });
  }
  // code がない = リンク期限切れ or スキャナ消費 → ユーザー起因なので通知しない

  return NextResponse.redirect(`${origin}/login?error=link_expired`);
}
