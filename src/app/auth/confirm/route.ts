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

  // メールアドレス変更（#388）は、開いただけでは確定しない。確認ページでボタンを押したとき（POST）に確定する。
  // メールのリンクを自動で開く仕組み（迷惑メール対策の事前チェック等）や、打ち間違いで届いた他人が
  // うっかり開いただけで変わらないようにするため
  if (type === "email_change") {
    const page = new URL("/auth/email-change", request.url);
    page.searchParams.set("token_hash", tokenHash);
    return NextResponse.redirect(page);
  }

  const supabase = await createClient();

  const { error } = await supabase.auth.verifyOtp({
    token_hash: tokenHash,
    type,
  });

  if (error) {
    await reportAuthError({
      type: "otp_verification_failed",
      message: error.message,
      path: "/auth/confirm",
    });
    return NextResponse.redirect(
      new URL("/login?error=verification_failed", request.url)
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

/**
 * メールアドレス変更の確定（#388）。/auth/email-change の確認ページのボタンから POST で呼ばれる。
 * 303 で /account に戻し、結果を ?email_change=done|pending_other|error で伝える。
 */
export async function POST(request: Request) {
  const form = await request.formData().catch(() => null);
  const tokenHash = form?.get("token_hash");
  const back = (status: string) =>
    NextResponse.redirect(new URL(`/account?${EMAIL_CHANGE_STATUS_PARAM}=${status}`, request.url), 303);

  if (typeof tokenHash !== "string" || tokenHash.length === 0 || tokenHash.length > 200) {
    return back("error");
  }

  const supabase = await createClient();
  const { data, error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type: "email_change" });

  if (error) {
    // 使用済み・期限切れが大半。会員の画面で案内するので Slack には送らない
    await reportAuthError({
      type: "email_change_verification_failed",
      message: error.message,
      path: "/auth/confirm",
    });
    return back("error");
  }

  // 両方のアドレスで確認する設定では、1通目ではまだ変わらずセッションも返らない
  const outcome = emailChangeVerifyOutcome({ error, session: data.session });
  if (outcome === "done" && data.session) {
    // 変わった直後に Stripe の顧客メールを合わせる（領収書・ようこそ／解約メールの宛先）。
    // 失敗しても会員の画面は止めない。合わせ残しは email_change_events に残り、
    // /account を開いたときと毎日の定期実行（/api/cron/email-change-sync）でやり直す
    const sync = await syncStripeCustomerEmail(data.session.access_token);
    if (!sync.ok) {
      await reportAuthError({
        type: "stripe_email_sync_failed",
        message: `user_id=${data.session.user.id} ${sync.message}`,
        path: "/auth/confirm",
      });
    }
  }
  return back(outcome);
}
