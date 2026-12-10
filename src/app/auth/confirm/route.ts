import { createClient } from "@/lib/supabase/server";
import { NextResponse } from "next/server";
import type { EmailOtpType } from "@supabase/supabase-js";
import { reportAuthError } from "@/lib/monitoring";
import { sanitizeRedirect } from "@/lib/safe-redirect";
import {
  EMAIL_CHANGE_STATUS_PARAM,
  emailChangeVerifyOutcome,
} from "@/lib/email-change";
import { syncStripeCustomerEmail } from "@/lib/services/stripe-email-sync";

/**
 * PKCE対応のメール確認エンドポイント
 * メールテンプレートから {{ .SiteURL }}/auth/confirm?token_hash=xxx&type=recovery 形式で呼ばれる
 * Supabaseの /auth/v1/verify を経由せず、アプリ側で直接トークンを検証する
 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const tokenHash = searchParams.get("token_hash");
  const type = searchParams.get("type") as EmailOtpType | null;
  // next は URL から誰でも入れられるので内部パスだけ通す（外のサイトへ飛ばせないように）
  const next = sanitizeRedirect(searchParams.get("next"));

  if (!tokenHash || !type) {
    return NextResponse.redirect(
      new URL("/login?error=invalid_token", request.url)
    );
  }

  const supabase = await createClient();

  const { data, error } = await supabase.auth.verifyOtp({
    token_hash: tokenHash,
    type,
  });

  if (error) {
    await reportAuthError({
      type: type === "email_change" ? "email_change_verification_failed" : "otp_verification_failed",
      message: error.message,
      path: "/auth/confirm",
    });
    // メール変更のリンク切れ等は、アカウント情報で「もう一度やり直す」案内を出す（未ログインならログイン後に戻る）
    if (type === "email_change") {
      return NextResponse.redirect(
        new URL(`/account?${EMAIL_CHANGE_STATUS_PARAM}=error`, request.url)
      );
    }
    return NextResponse.redirect(
      new URL("/login?error=verification_failed", request.url)
    );
  }

  // メールアドレス変更（#388）。両方のアドレスで確認する設定では、1通目ではまだ変わらずセッションも返らない
  if (type === "email_change") {
    const outcome = emailChangeVerifyOutcome({ error, session: data.session });
    if (outcome === "done" && data.session) {
      // 変わった直後に Stripe の顧客メールを合わせる（領収書・ようこそ／解約メールの宛先）。
      // 失敗しても会員の画面は止めず、運用に通知して手で直す
      const sync = await syncStripeCustomerEmail(data.session.access_token);
      if (!sync.ok) {
        await reportAuthError({
          type: "stripe_email_sync_failed",
          message: `user_id=${data.session.user.id} ${sync.message}`,
          path: "/auth/confirm",
        });
      }
    }
    return NextResponse.redirect(
      new URL(`/account?${EMAIL_CHANGE_STATUS_PARAM}=${outcome}`, request.url)
    );
  }

  // 検証成功：タイプに応じてリダイレクト
  if (type === "recovery") {
    return NextResponse.redirect(
      new URL("/auth/update-password", request.url)
    );
  }

  // signup / email 等はホームへ
  return NextResponse.redirect(new URL(next, request.url));
}
