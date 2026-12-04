import { createClient } from "@/lib/supabase/server";
import { NextResponse } from "next/server";
import type { EmailOtpType } from "@supabase/supabase-js";
import { reportAuthError } from "@/lib/monitoring";
import { resolveConfirmNext } from "@/lib/auth-signup-target";
import { sanitizeRedirect } from "@/lib/safe-redirect";
import { linkExistingStripeSubscriptionBestEffort } from "@/lib/link-stripe-subscription";
import { settlePasswordAfterConfirm } from "@/lib/auth-confirm-password";

/**
 * メールのリンクの受け口（PKCE 対応。Supabase の /auth/v1/verify を経由せず、アプリ側でトークンを検証する）
 *
 * 登録確認メール（Confirm signup）は
 *   {{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=email&redirect_to={{ .RedirectTo }}
 * の形で来る。開いた端末に関係なく確認できる（PKCE の code と違い、登録したブラウザでなくても通る）。
 *
 * GET（リンクを開いた）では確認しない。メールの自動チェックがリンクを先に開いても確認が済まないよう、
 * 「確認する」ボタンの画面（/auth/verify-email）を出し、ボタンの POST で確認する（rebono #385）。
 */

const OTP_TYPES: readonly EmailOtpType[] = [
  "signup",
  "invite",
  "magiclink",
  "recovery",
  "email_change",
  "email",
];

function isOtpType(value: string | null): value is EmailOtpType {
  return value !== null && (OTP_TYPES as readonly string[]).includes(value);
}

/** 303: POST のあとは GET で移動させる */
function redirectAfterPost(path: string, request: Request) {
  return NextResponse.redirect(new URL(path, request.url), 303);
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const tokenHash = searchParams.get("token_hash");
  const type = searchParams.get("type");

  if (!tokenHash || !isOtpType(type)) {
    return NextResponse.redirect(new URL("/login?error=invalid_token", request.url));
  }

  // 行き先は URL から誰でも入れられるので内部パスだけ通す（外のサイトへ飛ばせないように）
  const next = resolveConfirmNext(request.url);
  const params = new URLSearchParams({ token_hash: tokenHash, type, next });
  return NextResponse.redirect(new URL(`/auth/verify-email?${params.toString()}`, request.url));
}

export async function POST(request: Request) {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return redirectAfterPost("/login?error=invalid_token", request);
  }
  const tokenHash = form.get("token_hash");
  const type = form.get("type");
  const next = sanitizeRedirect(typeof form.get("next") === "string" ? (form.get("next") as string) : null);

  if (typeof tokenHash !== "string" || !tokenHash || typeof type !== "string" || !isOtpType(type)) {
    return redirectAfterPost("/login?error=invalid_token", request);
  }

  const supabase = await createClient();

  const { data, error } = await supabase.auth.verifyOtp({
    token_hash: tokenHash,
    type,
  });

  if (error) {
    // 期限切れ・使用済みのリンク（otp_expired）は利用者側の事情（二度押し等）なので
    // 障害として通知しない。確認メールが必須になると件数が増えるため分ける（#385）
    if (error.code === "otp_expired") {
      console.warn(`[auth/confirm] リンク期限切れ・使用済み: ${error.message}`);
      return redirectAfterPost("/login?error=verification_failed", request);
    }
    await reportAuthError({
      type: "otp_verification_failed",
      message: error.message,
      path: "/auth/confirm",
    });
    return redirectAfterPost("/login?error=verification_failed", request);
  }

  if (type === "recovery") {
    return redirectAfterPost("/auth/update-password", request);
  }

  // 登録の確認: 同じアドレスへの再登録のあとなら、確認した本人の知らないパスワードが残りうるので設定し直させる
  const passwordResult =
    type === "signup" || type === "email"
      ? await settlePasswordAfterConfirm(supabase, data.user)
      : "ok";
  if (passwordResult === "failed") {
    await supabase.auth.signOut({ scope: "local" });
    return redirectAfterPost("/login?error=password_reset_needed", request);
  }

  // メールの持ち主だと確かめられた時点で、既存のStripe契約を紐づける（/auth/callback と同じ。best-effort）
  await linkExistingStripeSubscriptionBestEffort(supabase, "auth/confirm");

  if (passwordResult === "reset_required") {
    return redirectAfterPost(
      `/auth/update-password?reason=confirm&next=${encodeURIComponent(next)}`,
      request
    );
  }
  return redirectAfterPost(next, request);
}
