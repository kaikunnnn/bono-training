/**
 * アカウント削除の可否を、Stripe のサブスクの状態から判定する（rebono #219）。
 *
 * 【重要】
 * - 外部 import を持たない（deno test をオフラインで回し、サイト側の vitest からも読めるようにする）。
 * - 「終わっていない契約が1つでもあれば削除できない」。判定できない状態は呼び出し側で削除不可に倒す。
 * - 解約予約済み（cancel_at_period_end=true で期間が残っている）の契約だけが残っている人は、本人が
 *   同意すれば、その契約を即時解約してから削除できる（2026-12-04 オーナー決定。残り期間の返金なし）。
 *   判定は canCancelForDeletion。それ以外の状態（予約なしの active、past_due、unpaid、trialing など）は止める。
 */

/** 判定に使う Stripe サブスクの最小の形 */
export interface SubscriptionLike {
  status: string;
  cancel_at_period_end?: boolean | null;
  /** 解約予定日時（UNIX 秒）。cancel_at 指定の解約予約で入る */
  cancel_at?: number | null;
  /** 現在の期間の終わり（UNIX 秒） */
  current_period_end?: number | null;
}

/**
 * none: 終わっていない契約なし（削除できる）
 * active: 契約中（解約予約なし）
 * cancel_scheduled: 解約予約済み。endsAt まで使える
 * trialing / unpaid / paused: それぞれの状態の契約が残っている
 */
export type DeletionBlockReason =
  | "active"
  | "cancel_scheduled"
  | "trialing"
  | "unpaid"
  | "paused";

export type StripeDeletionEligibility =
  | { deletable: true; reason: "none"; endsAt: null }
  | { deletable: false; reason: DeletionBlockReason; endsAt: string | null };

/** 契約として終わっている状態。これ以外は全部「残っている」と見る */
const ENDED_STATUSES = new Set(["canceled", "incomplete_expired"]);

// 複数の契約が残っているときに、どれを理由として見せるか（強い順）
const REASON_PRIORITY: DeletionBlockReason[] = [
  "unpaid",
  "active",
  "trialing",
  "paused",
  "cancel_scheduled",
];

function toIso(unixSeconds: number | null | undefined): string | null {
  if (typeof unixSeconds !== "number" || !Number.isFinite(unixSeconds)) return null;
  return new Date(unixSeconds * 1000).toISOString();
}

function reasonOf(sub: SubscriptionLike): DeletionBlockReason {
  switch (sub.status) {
    case "active":
      return sub.cancel_at_period_end || sub.cancel_at ? "cancel_scheduled" : "active";
    case "trialing":
      return "trialing";
    case "paused":
      return "paused";
    // past_due / unpaid / incomplete と、知らない状態は「支払いの確認が取れていない」側に倒す
    default:
      return "unpaid";
  }
}

export function classifyStripeSubscriptions(
  subscriptions: SubscriptionLike[],
): StripeDeletionEligibility {
  const remaining = subscriptions.filter((s) => !ENDED_STATUSES.has(s.status));
  if (remaining.length === 0) {
    return { deletable: true, reason: "none", endsAt: null };
  }

  const reasons = remaining.map(reasonOf);
  const reason = REASON_PRIORITY.find((r) => reasons.includes(r)) ?? "unpaid";

  // 解約予約だけが残っているときは、いちばん遅い終了日を「削除できるようになる日」として返す
  let endsAt: string | null = null;
  if (reason === "cancel_scheduled") {
    const ends = remaining
      .map((s) => s.cancel_at ?? s.current_period_end ?? null)
      .filter((v): v is number => typeof v === "number");
    endsAt = ends.length > 0 ? toIso(Math.max(...ends)) : null;
  }

  return { deletable: false, reason, endsAt };
}

/** 削除のために即時解約してよい契約: active で、期間末での解約を予約済み（cancel_at_period_end=true） */
export function isCancelableForDeletion(sub: SubscriptionLike): boolean {
  return sub.status === "active" && sub.cancel_at_period_end === true;
}

/**
 * 残っている契約が1つ以上あり、そのすべてが「削除のために即時解約してよい契約」か。
 * 指定日での解約（cancel_at だけ）や、予約なしの契約が1つでも混ざれば false。
 */
export function canCancelForDeletion(subscriptions: SubscriptionLike[]): boolean {
  const remaining = subscriptions.filter((s) => !ENDED_STATUSES.has(s.status));
  return remaining.length > 0 && remaining.every(isCancelableForDeletion);
}

/** 契約として終わっているか */
export function isEndedSubscription(sub: SubscriptionLike): boolean {
  return ENDED_STATUSES.has(sub.status);
}
