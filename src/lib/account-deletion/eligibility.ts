/**
 * アカウント削除の可否（rebono #219）。純粋関数と型だけ。どこからでも import できる。
 *
 * 削除できるのは「Stripe に終わっていない契約が無い」かつ「DB でも有料が続いていない」ときだけ。
 * 例外として、解約予約済み（cancel_at_period_end=true）の契約だけが残っている人は、本人が
 * 「残り期間が無くなり、返金されない」ことに同意すれば、即時解約してから削除できる（cancel_required。
 * 2026-12-04 オーナー決定）。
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
  /** 解約予約済み。同意のうえで即時解約してから削除できる。endsAt は本来の利用期間の終わり */
  | { status: "cancel_required"; endsAt: string | null }
  /**
   * 削除できない。needsContact は、解約予約済みの契約がメールアドレスだけで見つかった（この会員に
   * 紐づいていない）Stripe 顧客にあり、本人のものと確かめられないので、お問い合わせに案内するとき
   */
  | { status: "blocked"; reason: DeletionBlockReason; endsAt: string | null; needsContact?: boolean }
  | { status: "unknown" };

/** Edge Function account-deletion-check の応答（成功時） */
export interface StripeCheckResult {
  deletable: boolean;
  reason: "none" | DeletionBlockReason;
  endsAt: string | null;
  /** 解約予約済みの契約だけが残っていて、即時解約すれば削除できる */
  cancelable: boolean;
  /**
   * 解約予約済みの契約だけが残っているが、メール検索だけで見つかった（DB でこの会員に紐づいていない）
   * 顧客の契約がある。即時解約せず、お問い合わせに案内する
   */
  needsSupport: boolean;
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
    return b.reason === "none"
      ? { deletable: true, reason: "none", endsAt: null, cancelable: false, needsSupport: false }
      : null;
  }
  if (typeof b.reason !== "string" || !BLOCK_REASONS.includes(b.reason)) return null;
  // cancelable は解約予約のときだけ意味を持つ。true 以外（古い関数で項目が無い等）は false に倒す
  const needsSupport = b.reason === "cancel_scheduled" && b.needsSupport === true;
  // 両方 true は関数の不具合。即時解約に進ませない
  const cancelable = b.reason === "cancel_scheduled" && b.cancelable === true && !needsSupport;
  return {
    deletable: false,
    reason: b.reason as DeletionBlockReason,
    endsAt,
    cancelable,
    needsSupport,
  };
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
    // 解約予約済みの契約だけが残っている。即時解約は削除の直前に Edge Function が Stripe を読み直して行う
    // （DB は解約予約の反映が遅れていることがあるので、ここでは Stripe を正とする）
    if (stripe.reason === "cancel_scheduled" && stripe.cancelable) {
      return { status: "cancel_required", endsAt: stripe.endsAt };
    }
    // メールアドレスだけで見つかった顧客の解約予約は、本人のものと確かめられないので、お問い合わせに案内する
    if (stripe.reason === "cancel_scheduled" && stripe.needsSupport) {
      return { status: "blocked", reason: "cancel_scheduled", endsAt: stripe.endsAt, needsContact: true };
    }
    return { status: "blocked", reason: stripe.reason, endsAt: stripe.endsAt };
  }

  // Stripe では終わっていても、DB が予約なしの有料のままなら止める（同期ズレのときは運営が確認する）。
  // DB が「解約予約済み」のままなのは、即時解約の後に Webhook の反映が遅れているだけなので止めない
  // （削除の途中で失敗して、もう一度押したときなど）
  const activeRow = dbRows.find(
    (r) => r.is_active === true && !(r.cancel_at_period_end || r.cancel_at),
  );
  if (activeRow) {
    return { status: "blocked", reason: "active", endsAt: null };
  }

  return { status: "deletable" };
}

/** 確認入力欄に入れてもらう文字 */
export const DELETE_CONFIRM_TEXT = "削除";

/** 退会後の投稿・コメントに出す名前 */
export const WITHDRAWN_USER_NAME = "退会したユーザー";
