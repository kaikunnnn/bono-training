/**
 * account-deletion-cancel — アカウント削除の直前に、Stripe の後始末をする（rebono #219）
 *
 * - 解約予約済み（cancel_at_period_end=true）の契約を即時解約する（日割りなし・請求書なし＝残り期間の返金なし。
 *   2026-12-04 オーナー決定）。予約なしの active・past_due・unpaid・trialing などが残っていれば何もせず 409
 * - 本人の顧客の、開いている Checkout セッションを失効させる（削除の後に支払われるのを防ぐ）
 * - 何度実行しても同じ結果（すでに解約済み・契約なしなら成功扱い）
 * - 触るのは本人の顧客（DB の顧客ID＋同じメールの顧客）に紐づくものだけ
 * - 入口（本人確認・STRIPE_MODE・DB の顧客ID）は _shared/account-deletion-context.ts。中身は
 *   _shared/account-deletion-check-core.ts の closeStripeForDeletion
 * - サイト側は、この関数が 200 を返したときだけ DB とアカウントを消す（それ以外は何も消さない）
 */
import { json, serveAccountDeletion } from "../_shared/account-deletion-context.ts";
import {
  closeStripeForDeletion,
  type StripeCloseLike,
} from "../_shared/account-deletion-check-core.ts";

serveAccountDeletion("account-deletion-cancel", async (ctx) => {
  const result = await closeStripeForDeletion(
    ctx.stripe as StripeCloseLike,
    ctx.email,
    ctx.dbCustomerIds,
  );
  console.log("[account-deletion-cancel]", { userId: ctx.userId, environment: ctx.environment, ...result });
  if (result.outcome === "not_allowed") {
    return json({ ok: false, error: "not_allowed", reason: result.reason }, 409);
  }
  return json({ ok: true, canceled: result.canceled, expiredCheckouts: result.expiredCheckouts });
});
