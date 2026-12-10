/**
 * メールアドレス変更（/account）の純粋なロジック。Client / Server どちらからも import できる。
 *
 * 流れ
 *   1. /account で新しいアドレスを入れる → supabase.auth.updateUser({ email })
 *   2. 本番は Confirm email が無効（mailer_autoconfirm: true）。この設定だと Supabase Auth は
 *      「両方で確認」を行わず、どちらか1通のリンクで変更が終わる（supabase/auth verify.go emailChangeVerify）。
 *      そのため Secure email change はオフにし、新しいアドレスにだけ確認メールを送る。
 *      オンのまま残っていても、テンプレート（supabase/templates/email_change.html）でボタンは新しいアドレス宛てにだけ置く
 *   3. メールのリンク → /auth/confirm（GET）→ /auth/email-change の確認ページ → ボタンで POST /auth/confirm
 *      → verifyOtp → セッションが返り、メールが変わる → Stripe の顧客メールも合わせる
 *   4. 古いアドレスには Supabase の「Email address changed」お知らせが届く（email_changed_notification.html）
 *   ※ 将来 Confirm email を有効にすると「両方で確認」が効きはじめ、今のアドレス側にボタンが無いため終わらなくなる。
 *     そのときは Secure email change を無効にするか、テンプレートを見直す（#385・#388 の issue に記載）
 * 出典: https://supabase.com/docs/guides/auth/auth-email-templates
 */

/** /account?email_change=… で出す状態 */
export type EmailChangeStatus = "pending_other" | "done" | "error";

export const EMAIL_CHANGE_STATUS_PARAM = "email_change";

/**
 * 確認ページまで確認用の値（token_hash）を運ぶ cookie（#388）。
 * URL に残すとアクセス解析（GA）や履歴に送られ、使われるまで本人としてログインできる値が漏れるため、
 * /auth/confirm の GET で cookie に移して URL から外す。確定（POST）か期限切れで消える
 */
export const EMAIL_CHANGE_TOKEN_COOKIE = "bono_email_change_token";
export const EMAIL_CHANGE_TOKEN_COOKIE_PATH = "/auth";
export const EMAIL_CHANGE_TOKEN_COOKIE_MAX_AGE = 30 * 60;

/** token_hash として受け付ける形か（空・長すぎるものは捨てる） */
export function isPlausibleTokenHash(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 200;
}

/** 入力の形の確認（細かい判定は Supabase に任せる。明らかな打ち間違いだけ止める） */
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

/**
 * 新しいアドレスの確認。問題なければ null、だめなら会員に見せる文言。
 * 今と同じアドレスは Supabase がエラーを返さず何も送らないため、ここで止める
 * （止めないと「メールを送りました」と出るのに何も届かない）。
 */
export function validateNewEmail(
  currentEmail: string | null | undefined,
  input: string,
  confirmInput?: string,
): string | null {
  const next = normalizeEmail(input);
  if (!next) return "新しいメールアドレスを入力してください";
  if (!EMAIL_RE.test(next)) return "メールアドレスの形式が正しくありません";
  // 打ち間違いで他人に確認メールが届かないよう、2回入力して一致を確かめる
  if (confirmInput !== undefined && normalizeEmail(confirmInput) !== next) {
    return "確認のために入力したメールアドレスが一致しません";
  }
  if (currentEmail && normalizeEmail(currentEmail) === next) {
    return "今のメールアドレスと同じです。別のメールアドレスを入力してください";
  }
  return null;
}

interface AuthErrorLike {
  message?: string;
  code?: string;
  status?: number;
}

/**
 * updateUser({ email }) のエラーを会員向けの文言にする。
 * code（email_exists 等）を先に見て、無ければ英語の文言で判定する。
 */
export function emailChangeErrorMessage(error: AuthErrorLike | null | undefined): string {
  const code = error?.code ?? "";
  const message = error?.message ?? "";
  const lower = message.toLowerCase();

  if (code === "email_exists" || lower.includes("already been registered") || lower.includes("already registered")) {
    return "このメールアドレスは別のアカウントですでに使われています。別のメールアドレスを入力するか、お問い合わせください";
  }
  if (
    code === "over_email_send_rate_limit" ||
    code === "over_request_rate_limit" ||
    error?.status === 429 ||
    lower.includes("rate limit") ||
    lower.includes("for security purposes")
  ) {
    return "短い時間に何度も送ったため、いったん止めています。しばらく（数分〜1時間ほど）待ってから、もう一度お試しください";
  }
  if (code === "email_address_invalid" || lower.includes("invalid format") || lower.includes("email address is invalid")) {
    return "このメールアドレスは使えません。形式が正しいか確かめてください";
  }
  if (code === "session_not_found" || code === "session_expired" || lower.includes("auth session missing") || lower.includes("jwt expired")) {
    return "ログインの有効期限が切れました。もう一度ログインしてからお試しください";
  }
  return "メールアドレスの変更を受け付けられませんでした。しばらく経ってからもう一度お試しください";
}

/**
 * verifyOtp({ type: "email_change" }) の結果から、どこまで進んだかを決める。
 * - セッションが返った → 変更が終わった（done）
 * - エラーなし・セッションなし → 片方のリンクだけ押された（pending_other）
 */
export function emailChangeVerifyOutcome(result: {
  error: unknown;
  session: { access_token?: string } | null | undefined;
}): EmailChangeStatus {
  if (result.error) return "error";
  return result.session?.access_token ? "done" : "pending_other";
}

export function parseEmailChangeStatus(value: string | string[] | undefined): EmailChangeStatus | null {
  const v = Array.isArray(value) ? value[0] : value;
  return v === "pending_other" || v === "done" || v === "error" ? v : null;
}

/**
 * 確認待ちとして画面に出す新しいアドレス。送ってから24時間を過ぎたものは出さない
 * （リンクの期限が切れて、もう変わらないため。もう一度「変更」から送り直せる）
 */
export const PENDING_EMAIL_VISIBLE_MS = 24 * 60 * 60 * 1000;

export function visiblePendingEmail(
  user: { new_email?: string | null; email_change_sent_at?: string | null },
  now: Date,
): string | null {
  if (!user.new_email) return null;
  if (!user.email_change_sent_at) return user.new_email;
  const sent = new Date(user.email_change_sent_at).getTime();
  if (Number.isNaN(sent)) return user.new_email;
  return now.getTime() - sent < PENDING_EMAIL_VISIBLE_MS ? user.new_email : null;
}
