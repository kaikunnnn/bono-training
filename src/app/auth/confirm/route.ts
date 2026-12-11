import { createClient } from "@/lib/supabase/server";
import { NextResponse, type NextRequest } from "next/server";
import type { EmailOtpType } from "@supabase/supabase-js";
import { reportAuthError } from "@/lib/monitoring";
import { resolveConfirmNext } from "@/lib/auth-signup-target";
import { sanitizeRedirect } from "@/lib/safe-redirect";
import { linkExistingStripeSubscriptionBestEffort } from "@/lib/link-stripe-subscription";
import { settlePasswordAfterConfirm } from "@/lib/auth-confirm-password";
import {
  EMAIL_CHANGE_STATUS_PARAM,
  EMAIL_CHANGE_TOKEN_COOKIE,
  EMAIL_CHANGE_TOKEN_COOKIE_MAX_AGE,
  EMAIL_CHANGE_TOKEN_COOKIE_PATH,
  emailChangeVerifyOutcome,
  isPlausibleTokenHash,
} from "@/lib/email-change";
import { syncStripeCustomerEmail } from "@/lib/services/stripe-email-sync";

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

  // メールアドレス変更（#388）は、開いただけでは確定しない。確認ページでボタンを押したとき（POST）に確定する。
  // メールのリンクを自動で開く仕組み（迷惑メール対策の事前チェック等）や、打ち間違いで届いた他人が
  // うっかり開いただけで変わらないようにするため
  // 確認用の値は URL に残さず、短い期限の httpOnly cookie に移す（GA・履歴に送らないため）
  if (type === "email_change") {
    const res = NextResponse.redirect(new URL("/auth/email-change", request.url));
    if (isPlausibleTokenHash(tokenHash)) {
      res.cookies.set(EMAIL_CHANGE_TOKEN_COOKIE, tokenHash, {
        httpOnly: true,
        secure: new URL(request.url).protocol === "https:",
        sameSite: "lax",
        path: EMAIL_CHANGE_TOKEN_COOKIE_PATH,
        maxAge: EMAIL_CHANGE_TOKEN_COOKIE_MAX_AGE,
      });
    }
    return res;
  }

  // 行き先は URL から誰でも入れられるので内部パスだけ通す（外のサイトへ飛ばせないように）
  const next = resolveConfirmNext(request.url);
  const params = new URLSearchParams({ token_hash: tokenHash, type, next });
  return NextResponse.redirect(new URL(`/auth/verify-email?${params.toString()}`, request.url));
}

/**
 * POST は2つのボタンから届く。
 * - /auth/verify-email（登録の確認・パスワード再設定など）: フォームに token_hash が入っている
 * - /auth/email-change（メールアドレス変更 #388）: フォームは空で、確認用の値は cookie にある
 */
export async function POST(request: NextRequest) {
  let form: FormData | null = null;
  try {
    form = await request.formData();
  } catch {
    form = null;
  }
  if (form?.has("token_hash")) {
    return confirmOtpFromForm(request, form);
  }
  return confirmEmailChange(request);
}

/** 確認ボタン（/auth/verify-email）の POST で、メールのトークンを確かめる（rebono #385） */
async function confirmOtpFromForm(request: Request, form: FormData) {
  const tokenHash = form.get("token_hash");
  const type = form.get("type");
  const next = sanitizeRedirect(typeof form.get("next") === "string" ? (form.get("next") as string) : null);

  if (typeof tokenHash !== "string" || !tokenHash || typeof type !== "string" || !isOtpType(type)) {
    return redirectAfterPost("/login?error=invalid_token", request);
  }
  // メールアドレス変更は cookie を使う専用の流れ（confirmEmailChange）だけで確定する
  if (type === "email_change") {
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

/**
 * メールアドレス変更の確定（#388）。/auth/email-change の確認ページのボタンから POST で呼ばれる。
 * 303 で /account に戻し、結果を ?email_change=done|pending_other|error で伝える。
 */
async function confirmEmailChange(request: NextRequest) {
  // 確認用の値は GET で入れた cookie から読む。1回使ったら（成否にかかわらず）消す
  const tokenHash = request.cookies.get(EMAIL_CHANGE_TOKEN_COOKIE)?.value;
  const back = (status: string) => {
    const res = NextResponse.redirect(new URL(`/account?${EMAIL_CHANGE_STATUS_PARAM}=${status}`, request.url), 303);
    res.cookies.set(EMAIL_CHANGE_TOKEN_COOKIE, "", { path: EMAIL_CHANGE_TOKEN_COOKIE_PATH, maxAge: 0 });
    return res;
  };

  if (!isPlausibleTokenHash(tokenHash)) {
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
