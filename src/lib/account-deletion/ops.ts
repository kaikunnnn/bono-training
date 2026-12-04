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

/** メールだけで見つかった顧客に解約予約済みの契約があって止めたときの手順名 */
export const NEEDS_SUPPORT_STEP = "stripe_needs_support";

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
    failedStep === NEEDS_SUPPORT_STEP
      ? `:warning: アカウント削除を止めました（手順: \`${failedStep}\`）\n` +
        `• user_id: \`${userId}\`\n` +
        `• この会員に紐づいていない（メールアドレスが同じだけの）Stripe 顧客に、解約予約済みの契約があります。` +
        `本人のものか確かめられないので、解約も削除もしていません\n` +
        `• 会員には「お問い合わせください」と出ています。本人確認のうえ、運営が契約と削除を扱ってください\n` +
        `• 記録: account_deletion_events。対応手順: rebono/issues/219_アカウント削除機能_設定画面.md`
      : `:warning: アカウント削除が途中で止まりました（手順: \`${failedStep}\`）\n` +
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

/**
 * 削除ページを開いた時点で「お問い合わせが必要」と分かったときに、記録して運営に知らせる。
 * ページを開くたびに知らせないよう、同じ会員の同じ記録が直近24時間にあれば何もしない。ベストエフォート
 */
export async function notifyNeedsSupportOnce(admin: SupabaseClient | null, userId: string): Promise<void> {
  if (!admin) return;
  try {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const { data, error } = await admin
      .from("account_deletion_events")
      .select("id")
      .eq("user_id", userId)
      .eq("failed_step", NEEDS_SUPPORT_STEP)
      .gte("created_at", since)
      .limit(1);
    if (error || (data && data.length > 0)) return;
    await recordDeletionEvent(admin, userId, "failed", NEEDS_SUPPORT_STEP);
    await notifyDeletionFailure(userId, NEEDS_SUPPORT_STEP);
  } catch {
    console.warn("[account-deletion] needs-support alert threw");
  }
}
