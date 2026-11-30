import "server-only";
import type { AlertReason, AttemptLog } from "./groq-call";

/**
 * AIチャットが止まりそうなときの運用アラート（Slack）。
 *
 * - 宛先は SLACK_OPS_WEBHOOK_URL のみ。未設定なら送らない。
 *   ★メンバー向けの SLACK_WEBHOOK_URL には絶対にフォールバックしない（質問chへの誤爆防止。slack-welcome/ops-alert.ts と同じ方針）
 * - 送るのはモデル名・HTTP の番号・Groq のエラーコードだけ。会員のメール・ID・質問の中身は入れない。
 * - 同じ種類のアラートは 1時間に1回まで。
 *   覚えておく場所はサーバーのメモリなので、Vercel のサーバーが複数同時に動いたり入れ替わったりすると
 *   1時間に数回届くことはある（取りこぼしよりは良い、という割り切り）。
 */

export const ALERT_COOLDOWN_MS = 60 * 60 * 1000;

const REASON_TEXT: Record<AlertReason, string> = {
  model_gone: "AIのモデルが見つかりません（提供終了・名前違いの可能性）。GROQ_MODEL / GROQ_FALLBACK_MODEL を見直してください",
  auth: "Groq のキーが無効です（401）。Vercel の GROQ_API_KEY を確認してください",
  all_failed: "1つ目のモデルも予備のモデルも使えず、会員に「使えません」を出しました",
  too_large: "1回に送る量が Groq の1分あたり上限を超えました（413）。コンテンツ一覧や履歴の上限を見直してください",
  bad_request: "Groq が送った中身を受け付けません（400 など）。モデルとパラメータの組み合わせを確認してください",
};

const lastSentAt = new Map<AlertReason, number>();

/** テスト用: 「最後に送った時刻」を忘れる */
export function resetAiChatAlertCooldown(): void {
  lastSentAt.clear();
}

export async function notifyAiChatOps(
  reasons: AlertReason[],
  attempts: AttemptLog[],
  now: number = Date.now()
): Promise<void> {
  const due = [...new Set(reasons)].filter((r) => {
    const last = lastSentAt.get(r);
    return last === undefined || now - last >= ALERT_COOLDOWN_MS;
  });
  if (due.length === 0) return;

  const webhookUrl = process.env.SLACK_OPS_WEBHOOK_URL;
  if (!webhookUrl) {
    console.warn("[ai-chat] SLACK_OPS_WEBHOOK_URL not configured, skipping ops alert", due);
    return;
  }
  for (const r of due) lastSentAt.set(r, now);

  const reasonLines = due.map((r) => `• ${REASON_TEXT[r]}`).join("\n");
  const attemptLines = attempts
    .map(
      (a) =>
        `• \`${a.model}\`: ${a.failure.type}${a.failure.status ? ` / HTTP ${a.failure.status}` : ""}${
          a.failure.code ? ` / ${a.failure.code}` : ""
        }`
    )
    .join("\n");
  const text =
    `:warning: AIチャット（/api/ai-chat）で問題が起きています\n${reasonLines}` +
    (attemptLines ? `\n試したモデル:\n${attemptLines}` : "") +
    `\n同じ種類の通知は1時間に1回までです。Vercel のログで [ai-chat] を確認してください。`;

  try {
    await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
    });
  } catch (error) {
    console.error("[ai-chat] failed to send ops alert:", error instanceof Error ? error.message : "unknown");
  }
}
