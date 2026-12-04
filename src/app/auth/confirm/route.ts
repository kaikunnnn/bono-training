import { createClient } from "@/lib/supabase/server";
import { NextResponse } from "next/server";
import type { EmailOtpType } from "@supabase/supabase-js";
import { reportAuthError } from "@/lib/monitoring";
import { resolveConfirmNext } from "@/lib/auth-signup-target";
import { linkExistingStripeSubscriptionBestEffort } from "@/lib/link-stripe-subscription";

/**
 * PKCE対応のメール確認エンドポイント
 * メールテンプレートから {{ .SiteURL }}/auth/confirm?token_hash=xxx&type=recovery 形式で呼ばれる
 * Supabaseの /auth/v1/verify を経由せず、アプリ側で直接トークンを検証する
 *
 * 登録確認メール（Confirm signup）は
 *   {{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=email&redirect_to={{ .RedirectTo }}
 * の形で来る。redirect_to から確認後の行き先（プランを選んで来た人なら決済画面）を取り出す。
 * 開いた端末に関係なく確認できる（PKCE の code と違い、登録したブラウザでなくても通る）
 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const tokenHash = searchParams.get("token_hash");
  const type = searchParams.get("type") as EmailOtpType | null;
  // 行き先は URL から誰でも入れられるので内部パスだけ通す（外のサイトへ飛ばせないように）
  const next = resolveConfirmNext(request.url);

  if (!tokenHash || !type) {
    return NextResponse.redirect(
      new URL("/login?error=invalid_token", request.url)
    );
  }

  const supabase = await createClient();

  const { error } = await supabase.auth.verifyOtp({
    token_hash: tokenHash,
    type,
  });

  if (error) {
    // 期限切れ・使用済みのリンク（otp_expired）は利用者側の事情（二度押し・メールの自動チェック等）なので
    // 障害として通知しない。確認メールが必須になると件数が増えるため分ける（#385）
    if (error.code === "otp_expired") {
      console.warn(`[auth/confirm] リンク期限切れ・使用済み: ${error.message}`);
      return NextResponse.redirect(
        new URL("/login?error=verification_failed", request.url)
      );
    }
    await reportAuthError({
      type: "otp_verification_failed",
      message: error.message,
      path: "/auth/confirm",
    });
    return NextResponse.redirect(
      new URL("/login?error=verification_failed", request.url)
    );
  }

  // メールの持ち主だと確かめられた時点で、既存のStripe契約を紐づける（/auth/callback と同じ。best-effort）
  await linkExistingStripeSubscriptionBestEffort(supabase, "auth/confirm");

  // 検証成功：タイプに応じてリダイレクト
  if (type === "recovery") {
    return NextResponse.redirect(
      new URL("/auth/update-password", request.url)
    );
  }

  // signup / email 等はホームへ
  return NextResponse.redirect(new URL(next, request.url));
}
