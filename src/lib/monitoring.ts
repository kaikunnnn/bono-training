import "server-only";
import { maskEmail, maskEmailsInText } from "@/lib/log-redact";

export type AuthEventType =
  | "login_failed"
  | "signup_failed"
  // 登録ボタンを押したが、サーバーとの通信そのものが失敗した（ブラウザ側で検知）
  | "signup_request_failed"
  | "password_reset_failed"
  // 登録の確認メールの送り直しに失敗した
  | "signup_confirmation_resend_failed"
  // メールの送信数の上限（over_email_send_rate_limit）に当たった。登録・再設定のメールが届かなくなる
  | "email_rate_limited"
  | "otp_verification_failed"
  // メール変更の確認リンクの失敗（使用済み・期限切れが大半。会員の画面で案内するので Slack には送らない）
  | "email_change_verification_failed"
  | "callback_failed"
  | "password_update_failed"
  // メール変更後に Stripe の顧客メールを合わせられなかった（#388）。オーナーが手で直す必要がある
  | "stripe_email_sync_failed";

interface AuthErrorEvent {
  type: AuthEventType;
  email?: string;
  message: string;
  path: string;
}

// OTP/コールバック失敗はシステムバグを示すため即時通知
const CRITICAL_TYPES: AuthEventType[] = [
  "otp_verification_failed",
  "callback_failed",
  // 上限に当たっている間は新規登録の確認メールが届かない＝登録が止まる。すぐ気づけるように通知する（#385）
  "email_rate_limited",
  "stripe_email_sync_failed",
];

export async function reportAuthError(event: AuthErrorEvent): Promise<void> {
  // ログ・Slack にメールアドレスをそのまま残さない（rebono #381）。
  // 誰の失敗かの目星は伏せ字（例: t***@gmail.com）と時刻でつける。
  const maskedEmail = event.email ? maskEmail(event.email) : null;
  const maskedMessage = maskEmailsInText(event.message);

  console.error(
    JSON.stringify({
      level: "error",
      category: "auth",
      type: event.type,
      email: maskedEmail ?? "unknown",
      message: maskedMessage,
      path: event.path,
      timestamp: new Date().toISOString(),
    })
  );

  // 運用アラート用 webhook（未設定なら旧chにフォールバックし、取りこぼしを防ぐ）
  const webhookUrl =
    process.env.SLACK_OPS_WEBHOOK_URL || process.env.SLACK_WEBHOOK_URL;
  if (!webhookUrl || !CRITICAL_TYPES.includes(event.type)) return;

  try {
    await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text:
          `🚨 *認証エラー検知* \`${event.type}\`\n` +
          `メール: ${maskedEmail ?? "不明"}\n` +
          `エラー: ${maskedMessage}\n` +
          `パス: \`${event.path}\``,
      }),
    });
  } catch {
    // Slack通知失敗は無視
  }
}
