/**
 * account-deletion-cancel — アカウント削除の直前に、Stripe の後始末をする（rebono #219）
 *
 * - 解約予約済み（cancel_at_period_end=true）の契約を即時解約する（日割りなし・請求書なし＝残り期間の返金なし。
 *   2026-12-04 オーナー決定）。予約なしの active・past_due・unpaid・trialing などが残っていれば何もせず 409
 * - 解約する契約があるのに、本文に acceptForfeit: true（残り期間・返金なしへの本人の同意）が無ければ何もせず 409
 * - 本人の顧客が DB で別の会員に紐づいていれば何もせず 409 customer_conflict（運営が確認する）
 * - 解約・失効させるのは DB（stripe_customers / user_subscriptions）でこの会員に紐づく顧客のものだけ。
 *   メール検索だけで見つかった顧客に解約予約済みの契約があれば、何もせず 409 needs_support（本番はメール確認が
 *   無効で、他人のメールでも登録できるため。サイト側がお問い合わせに案内し、運営に知らせる）
 * - 紐づく顧客の、開いている Checkout セッションを失効させる（削除の後に支払われるのを防ぐ）
 * - 何度実行しても同じ結果（すでに解約済み・契約なしなら成功扱い）
 * - 入口（本人確認・メール確認・STRIPE_MODE・DB の顧客ID）は _shared/account-deletion-context.ts。中身は
 *   _shared/account-deletion-check-core.ts の closeStripeForDeletion
 * - サイト側は、この関数が 200 を返したときだけ DB とアカウントを消す（それ以外は何も消さない）
 */
import { json, serveAccountDeletion } from "../_shared/account-deletion-context.ts";
import {
  closeStripeForDeletion,
  type StripeCloseLike,
} from "../_shared/account-deletion-check-core.ts";

serveAccountDeletion("account-deletion-cancel", async (ctx) => {
  const result = await closeStripeForDeletion(ctx.stripe as StripeCloseLike, {
    email: ctx.email,
    dbCustomerIds: ctx.dbCustomerIds,
    acceptForfeit: ctx.body.acceptForfeit === true,
    customersOwnedByOthers: ctx.customersOwnedByOthers,
  });
  console.log("[account-deletion-cancel]", {
    userId: ctx.userId,
    environment: ctx.environment,
    outcome: result.outcome,
    ...(result.outcome === "done"
      ? {
          canceled: result.canceledSubscriptionIds.length,
          expiredCheckouts: result.expiredCheckouts,
          customers: result.customers,
        }
      : {}),
    ...(result.outcome === "not_allowed" ? { reason: result.reason } : {}),
  });

  switch (result.outcome) {
    case "not_allowed":
      return json({ ok: false, error: "not_allowed", reason: result.reason }, 409);
    case "consent_required":
      return json({ ok: false, error: "consent_required" }, 409);
    case "customer_conflict":
      return json({ ok: false, error: "customer_conflict" }, 409);
    case "needs_support":
      return json({ ok: false, error: "needs_support" }, 409);
    case "done":
      return json({
        ok: true,
        canceledSubscriptionIds: result.canceledSubscriptionIds,
        expiredCheckouts: result.expiredCheckouts,
      });
  }
});
