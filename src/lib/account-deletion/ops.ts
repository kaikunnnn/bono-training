import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { DeletionEventDetails } from "./run";

/**
 * アカウント削除の記録と、失敗時の運営への知らせ（rebono #219）。
 *
 * - 記録: account_deletion_events に「いつ・どの user_id・完了か／どの手順で失敗か」だけを書く
 * - 知らせ: 失敗したら SLACK_OPS_WEBHOOK_URL（運用アラート用）へ。未設定なら送らない。
 *   ★会員向けの SLACK_WEBHOOK_URL には送らない（ai-chat/ops-alert.ts と同じ方針）
 * - どちらも user_id と手順名だけ。メールアドレス・名前は入れない
 * - どちらもベストエフォート（失敗しても削除の結果は変えない）
 */

export async function recordDeletionEvent(
  admin: SupabaseClient | null,
  userId: string,
  outcome: "completed" | "failed",
  failedStep: string | null,
  details?: DeletionEventDetails,
): Promise<void> {
  if (!admin) return;
  const canceled = details?.canceledSubscriptionIds ?? [];
  const { error } = await admin.from("account_deletion_events").insert({
    user_id: userId,
    outcome,
    failed_step: failedStep,
    stripe_canceled_subscription_ids: canceled.length > 0 ? canceled : null,
  });
  if (error) console.warn(`[account-deletion] record failed (${error.code ?? ""})`);
}

export async function notifyDeletionFailure(
  userId: string,
  failedStep: string,
  details?: DeletionEventDetails,
): Promise<void> {
  const webhookUrl = process.env.SLACK_OPS_WEBHOOK_URL;
  if (!webhookUrl) {
    console.warn("[account-deletion] SLACK_OPS_WEBHOOK_URL not configured, skipping ops alert");
    return;
  }
  const canceled = details?.canceledSubscriptionIds ?? [];
  const text =
    `:warning: アカウント削除が途中で止まりました（手順: \`${failedStep}\`）\n` +
    `• user_id: \`${userId}\`\n` +
    (canceled.length > 0
      ? `• *Stripe の契約は即時解約済み*: ${canceled.map((id) => `\`${id}\``).join(", ")}（会員にもそう伝えています）\n`
      : `• Stripe の契約: このときの即時解約は無し\n`) +
    `• 会員には「もう一度お試しください」と出ています。各手順はやり直せる作りです\n` +
    `• 記録: account_deletion_events。対応手順: rebono/issues/219_アカウント削除機能_設定画面.md`;
  try {
    const res = await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) console.warn(`[account-deletion] ops alert failed (status ${res.status})`);
  } catch {
    console.warn("[account-deletion] ops alert threw");
  }
}
