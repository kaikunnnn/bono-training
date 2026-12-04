/**
 * アカウント削除の可否（rebono #219）。純粋関数と型だけ。どこからでも import できる。
 *
 * 削除できるのは「Stripe に終わっていない契約が無い」かつ「DB でも有料が続いていない」ときだけ。
 * どちらかが確認できなければ unknown（＝削除しない）に倒す。
 * ここは課金ルール 04 の「3段階フォールバック」をあえて使わない: 推測の値で削除を通すと、
 * 契約が残ったまま会員だけ消える（請求は続く）事故になるため。
 */

export type DeletionBlockReason =
  | "active"
  | "cancel_scheduled"
  | "trialing"
  | "unpaid"
  | "paused";

export type AccountDeletionEligibility =
  | { status: "deletable" }
  | { status: "blocked"; reason: DeletionBlockReason; endsAt: string | null }
  | { status: "unknown" };

/** Edge Function account-deletion-check の応答（成功時） */
export interface StripeCheckResult {
  deletable: boolean;
  reason: "none" | DeletionBlockReason;
  endsAt: string | null;
}

const BLOCK_REASONS: readonly string[] = [
  "active",
  "cancel_scheduled",
  "trialing",
  "unpaid",
  "paused",
];

/** Edge Function の応答を検証する。形が違えば null（＝確認できない） */
export function parseStripeCheckResult(body: unknown): StripeCheckResult | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  if (typeof b.deletable !== "boolean") return null;
  const endsAt = typeof b.endsAt === "string" ? b.endsAt : null;
  if (b.deletable) {
    return b.reason === "none" ? { deletable: true, reason: "none", endsAt: null } : null;
  }
  if (typeof b.reason !== "string" || !BLOCK_REASONS.includes(b.reason)) return null;
  return { deletable: false, reason: b.reason as DeletionBlockReason, endsAt };
}

/** DB の user_subscriptions の行（判定に使う列だけ） */
export interface SubscriptionRow {
  is_active: boolean | null;
  cancel_at_period_end: boolean | null;
  cancel_at: string | null;
  current_period_end: string | null;
}

/**
 * 2つの確認結果を合わせる。
 * @param stripe Edge Function の結果。null は確認できなかった
 * @param dbRows DB の課金行（全環境）。null は読めなかった
 */
export function combineEligibility(
  stripe: StripeCheckResult | null,
  dbRows: SubscriptionRow[] | null,
): AccountDeletionEligibility {
  if (!stripe || !dbRows) return { status: "unknown" };

  if (!stripe.deletable && stripe.reason !== "none") {
    return { status: "blocked", reason: stripe.reason, endsAt: stripe.endsAt };
  }

  // Stripe では終わっていても、DB が有料扱いのままなら止める（同期ズレのときは運営が確認する）
  const activeRow = dbRows.find((r) => r.is_active === true);
  if (activeRow) {
    const scheduled = Boolean(activeRow.cancel_at_period_end || activeRow.cancel_at);
    return {
      status: "blocked",
      reason: scheduled ? "cancel_scheduled" : "active",
      endsAt: scheduled ? (activeRow.cancel_at ?? activeRow.current_period_end) : null,
    };
  }

  return { status: "deletable" };
}

/** 確認入力欄に入れてもらう文字 */
export const DELETE_CONFIRM_TEXT = "削除";

/** 退会後の投稿・コメントに出す名前 */
export const WITHDRAWN_USER_NAME = "退会したユーザー";
