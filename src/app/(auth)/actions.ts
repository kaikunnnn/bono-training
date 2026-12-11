"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { translateAuthError } from "@/lib/auth-error-messages";
import { reportAuthError } from "@/lib/monitoring";
import { sanitizeRedirect } from "@/lib/safe-redirect";
import { buildPostSignupTarget } from "@/lib/auth-signup-target";
import { linkExistingStripeSubscriptionBestEffort } from "@/lib/link-stripe-subscription";
import { settlePasswordAfterConfirm } from "@/lib/auth-confirm-password";
import { PASSWORD_TOO_SHORT_MESSAGE, isPasswordLongEnough } from "@/lib/auth-password";
import {
  buildAcquisitionTouchRow,
  classifySupabaseSignupError,
  parseTouchPayloadJson,
} from "@/lib/acquisition/acquisition-utils";
import { insertAcquisitionTouch, insertSignupFailure } from "@/lib/acquisition/store";

export interface AuthResult {
  error?: string;
  success?: boolean;
  /**
   * メール確認が要る設定（Supabase の Confirm email が有効）で登録した時に true。
   * セッションはまだ無いので、画面側で「確認メールを送りました」を出す
   */
  needsEmailConfirmation?: boolean;
  /** ログインしようとしたが、メールアドレスの確認がまだ済んでいない */
  emailNotConfirmed?: boolean;
}

/**
 * 確認メールのリンクに入れる戻り先（{{ .RedirectTo }}）。
 * 標準テンプレート（{{ .ConfirmationURL }}）なら /auth/callback がコードを受け取り next へ、
 * 推奨テンプレート（/auth/confirm?...&redirect_to={{ .RedirectTo }}）なら /auth/confirm が next を取り出す
 */
function buildEmailRedirectTo(redirectTo: string | null): string {
  const next = buildPostSignupTarget(redirectTo);
  return `${process.env.NEXT_PUBLIC_SITE_URL}/auth/callback?next=${encodeURIComponent(next)}`;
}

/** ネットワーク・接続エラーをわかりやすいメッセージに変換 */
function translateConnectionError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);

  // 開発者向けのヒントは開発環境だけで出す（本番の利用者に見せない）
  if (process.env.NODE_ENV !== "production") {
    if (msg.includes("fetch failed") || msg.includes("ECONNREFUSED")) {
      return "サーバーに接続できません。開発環境の場合は Supabase が起動しているか確認してください（npx supabase start）";
    }
    return `接続エラーが発生しました: ${msg}`;
  }

  return "通信がうまくいきませんでした。時間をおいて、もう一度お試しください。";
}

/** Supabase Auth がメールの送信数の上限で断った時のコード */
const EMAIL_RATE_LIMIT_CODE = "over_email_send_rate_limit";

/**
 * メール送信を伴う操作（登録・確認メールの再送・パスワード再設定）の失敗を記録する。
 * 送信数の上限に当たった時は、Slack の運用通知で見分けられる種類（email_rate_limited）にする（#385）
 */
async function reportEmailSendingError(
  fallbackType: "signup_failed" | "signup_confirmation_resend_failed" | "password_reset_failed",
  error: { code?: string; message: string },
  email: string,
  path: string
): Promise<void> {
  const rateLimited = error.code === EMAIL_RATE_LIMIT_CODE;
  await reportAuthError({
    type: rateLimited ? "email_rate_limited" : fallbackType,
    email,
    message: rateLimited ? `${error.code}: ${error.message}（${fallbackType}）` : error.message,
    path,
  });
}

export async function signIn(formData: FormData): Promise<AuthResult> {
  const email = formData.get("email") as string;
  const password = formData.get("password") as string;
  const redirectTo = formData.get("redirectTo") as string | null;

  if (!email || !password) {
    return { error: "メールアドレスとパスワードを入力してください" };
  }

  try {
    const supabase = await createClient();

    const { error } = await supabase.auth.signInWithPassword({
      email,
      password,
    });

    if (error) {
      // メール未確認は利用者が次にやること（確認メール）がはっきりしているので、障害として通知しない
      if (error.code === "email_not_confirmed") {
        return { error: translateAuthError(error.message), emailNotConfirmed: true };
      }
      await reportAuthError({
        type: "login_failed",
        email,
        message: error.message,
        path: "/login",
      });
      return { error: translateAuthError(error.message) };
    }
  } catch (err) {
    return { error: translateConnectionError(err) };
  }

  revalidatePath("/", "layout");
  redirect(sanitizeRedirect(redirectTo));
}

export async function signUp(formData: FormData): Promise<AuthResult> {
  const email = formData.get("email") as string;
  const password = formData.get("password") as string;
  const confirmPassword = formData.get("confirmPassword") as string;
  const redirectTo = formData.get("redirectTo") as string | null;
  // 入口の記録（#378）: 最初に来た経路・直前に来た経路・端末・試行番号。サーバーで整形し直す
  const touch = parseTouchPayloadJson(formData.get("touch"));

  if (!email || !password) {
    return { error: "メールアドレスとパスワードを入力してください" };
  }

  if (password !== confirmPassword) {
    return { error: "パスワードが一致しません" };
  }

  if (!isPasswordLongEnough(password)) {
    await insertSignupFailure({
      reason: "password_too_short",
      stage: "server",
      attemptId: touch.attemptId,
      hasPlan: touch.hasPlan,
    });
    return { error: PASSWORD_TOO_SHORT_MESSAGE };
  }

  let newUserId: string | null = null;
  let needsEmailConfirmation = false;
  try {
    const supabase = await createClient();

    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: {
        emailRedirectTo: buildEmailRedirectTo(redirectTo),
      },
    });

    if (error) {
      await reportEmailSendingError("signup_failed", error, email, "/signup");
      await insertSignupFailure({
        reason: classifySupabaseSignupError(error.code, error.message),
        stage: "server",
        attemptId: touch.attemptId,
        hasPlan: touch.hasPlan,
      });
      return { error: translateAuthError(error.message) };
    }
    // メール確認が要る設定ではセッションが返らない。確認が済むまでログインした扱いにしない
    needsEmailConfirmation = !data.session;
    // 既に登録済みのアドレスだと、存在を漏らさないためエラーにならず identities が空のユーザーが返る。
    // その id は実在しないので入口の記録には使わない
    const isExistingAddress = (data.user?.identities?.length ?? 0) === 0;
    newUserId = isExistingAddress ? null : (data.user?.id ?? null);
  } catch (err) {
    // Supabase に届かなかった登録も数えられるように記録する（#321 S5）
    await reportAuthError({
      type: "signup_failed",
      email,
      message: `connection: ${err instanceof Error ? err.message : String(err)}`,
      path: "/signup",
    });
    await insertSignupFailure({
      reason: "connection",
      stage: "server",
      attemptId: touch.attemptId,
      hasPlan: touch.hasPlan,
    });
    return { error: translateConnectionError(err) };
  }

  // 登録できた人の入口を1行残す（#378）。失敗しても登録は止めない（insert は例外を投げない）。
  // redirect() は例外で動くので、その前に書く
  if (newUserId) {
    await insertAcquisitionTouch(buildAcquisitionTouchRow(newUserId, "signup", touch));
  }

  // メール確認が要る設定: 画面に「確認メールを送りました」を出す。
  // 着地（signup=1 / welcome=1）は確認が済んだあと（確認コード入力 or 確認リンク）に行う
  if (needsEmailConfirmation) {
    return { needsEmailConfirmation: true };
  }

  // 登録成功後、自動ログインしてリダイレクト
  revalidatePath("/", "layout");

  // 通常のsignup（intentなし）のみ、着地先に welcome フラグを付ける。
  // 着地ページ側の WelcomeToast がこれを検知して歓迎トーストを一度だけ表示する。
  // intentフロー（redirectTo に intent_plan を含む）では登録直後に自動でStripe
  // Checkout へ遷移するためトーストが見えない/一瞬で流れる → フラグを付けない。
  // 注意: redirect() は NEXT_REDIRECT を throw して動作するため try/catch の外で呼ぶ。
  // オープンリダイレクト対策（F-5）: 外部URLは "/" に落とす。内部パス+queryは保持。
  // GA4 sign_up（#213 A1）: 新規作成の着地だけに `signup=1` を付け、SignUpTracker が
  // 1回だけ送って消す。ログインには付かないので二重発火しない。intentフローも計測する。
  redirect(buildPostSignupTarget(redirectTo));
}

/**
 * 登録の確認コード（確認メールに書いた6桁などの数字）で、メールアドレスの確認を済ませてログインする。
 * 確認メールのリンクを開けない時（別の端末で読んでいる等）でも、登録した画面のまま先へ進めるようにする。
 * 成功したら登録直後と同じ着地先（プランを選んで来た人は決済画面）へ移動する。
 *
 * password: 登録画面・ログイン画面でこの人が入れたパスワード。確認が済んだらこれを設定し直す
 * （未確認のアドレスへの再登録では Supabase がパスワードを書き換えないため。#385）
 */
export async function verifySignupCode(
  email: string,
  token: string,
  redirectTo: string | null,
  password?: string | null
): Promise<AuthResult> {
  const trimmedToken = token.trim();
  if (!email || !trimmedToken) {
    return { error: "確認コードを入力してください" };
  }

  let passwordResult: Awaited<ReturnType<typeof settlePasswordAfterConfirm>>;
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.auth.verifyOtp({
      email,
      token: trimmedToken,
      type: "email",
    });
    if (error) {
      return {
        error: "確認コードが正しくないか、有効期限が切れています。メールを確かめるか、確認メールを送り直してください。",
      };
    }
    passwordResult = await settlePasswordAfterConfirm(
      supabase,
      data.user,
      password && isPasswordLongEnough(password) ? password : null
    );
    if (passwordResult === "failed") {
      // 知らないパスワードが残ったままログインさせない
      await supabase.auth.signOut({ scope: "local" });
      return {
        error: "メールアドレスの確認はできましたが、パスワードを設定できませんでした。「パスワードを忘れた方」から設定し直してください。",
      };
    }
    // メールの持ち主だと確かめられたので、既存のStripe契約を紐づける（best-effort）
    await linkExistingStripeSubscriptionBestEffort(supabase, "verifySignupCode");
  } catch (err) {
    return { error: translateConnectionError(err) };
  }

  revalidatePath("/", "layout");
  const target = buildPostSignupTarget(redirectTo);
  if (passwordResult === "reset_required") {
    redirect(`/auth/update-password?reason=confirm&next=${encodeURIComponent(target)}`);
  }
  redirect(target);
}

/**
 * 登録の確認メールを送り直す。
 * 未確認のアドレスにだけ届く（確認済み・未登録のアドレスでもエラーにはしない = 登録の有無を漏らさない）
 */
export async function resendSignupConfirmation(
  email: string,
  redirectTo: string | null
): Promise<AuthResult> {
  if (!email) {
    return { error: "メールアドレスを入力してください" };
  }

  try {
    const supabase = await createClient();
    const { error } = await supabase.auth.resend({
      type: "signup",
      email,
      options: { emailRedirectTo: buildEmailRedirectTo(redirectTo) },
    });
    if (error) {
      await reportEmailSendingError("signup_confirmation_resend_failed", error, email, "/signup");
      return { error: translateAuthError(error.message) };
    }
  } catch (err) {
    return { error: translateConnectionError(err) };
  }

  return { success: true };
}

export async function signOut() {
  const supabase = await createClient();
  await supabase.auth.signOut();
  revalidatePath("/", "layout");
  redirect("/");
}

export async function resetPassword(email: string): Promise<AuthResult> {
  if (!email) {
    return { error: "メールアドレスを入力してください" };
  }

  try {
    const supabase = await createClient();

    const { error } = await supabase.auth.signInWithOtp({
      email,
      options: {
        shouldCreateUser: false,
      },
    });

    if (error) {
      await reportEmailSendingError("password_reset_failed", error, email, "/forgot-password");
      return { error: translateAuthError(error.message) };
    }
  } catch (err) {
    return { error: translateConnectionError(err) };
  }

  return { success: true };
}

export async function verifyEmailOtp(
  email: string,
  token: string
): Promise<AuthResult> {
  if (!email || !token) {
    return { error: "メールアドレスと確認コードを入力してください" };
  }

  try {
    const supabase = await createClient();

    const { error } = await supabase.auth.verifyOtp({
      email,
      token,
      type: "email",
    });

    if (error) {
      return {
        error: "確認コードが正しくないか、有効期限が切れています。もう一度お試しください。",
      };
    }
  } catch (err) {
    return { error: translateConnectionError(err) };
  }

  redirect("/auth/update-password");
}

// 移行ユーザーかどうかをチェックする関数
export async function checkMigratedUser(
  email: string
): Promise<{ exists: boolean; isMigrated: boolean }> {
  try {
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

    if (!supabaseUrl || !supabaseAnonKey) {
      console.error("Missing Supabase env vars");
      return { exists: false, isMigrated: false };
    }

    const response = await fetch(
      `${supabaseUrl}/functions/v1/check-migrated-user`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          // 新しい公開鍵は JWT ではないため Authorization には入れず apikey で送る。
          // check-migrated-user は verify_jwt = false（supabase/config.toml）なのでこの形で通る。
          apikey: supabaseAnonKey,
        },
        body: JSON.stringify({ email }),
      }
    );

    if (!response.ok) {
      console.error("Failed to check migrated user:", response.status);
      return { exists: false, isMigrated: false };
    }

    return await response.json();
  } catch (error) {
    console.error("Error checking migrated user:", error);
    return { exists: false, isMigrated: false };
  }
}
