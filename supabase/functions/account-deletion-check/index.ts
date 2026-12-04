/**
 * account-deletion-check — アカウント削除の前に、Stripe に終わっていない契約が無いかを読む（rebono #219）
 *
 * - 読むだけ。Stripe にも DB にも書き込まない
 * - 入口（本人確認・STRIPE_MODE・DB の顧客ID）は _shared/account-deletion-context.ts
 * - 見る顧客と判定は _shared/account-deletion-check-core.ts（DB の顧客ID＋同じメールの顧客。大文字小文字を区別しない）
 * - 応答の cancelable=true は「解約予約済みの契約だけが残っていて、本人が同意すれば
 *   account-deletion-cancel で即時解約してから削除できる」
 * - 読み取りに失敗、取り切れない（has_more）ときは 500。サイト側は「確認できない＝削除しない」に倒す
 */
import { json, serveAccountDeletion } from "../_shared/account-deletion-context.ts";
import { checkStripeEligibility, type StripeLike } from "../_shared/account-deletion-check-core.ts";

serveAccountDeletion("account-deletion-check", async (ctx) => {
  const { result, customers, subscriptions } = await checkStripeEligibility(
    ctx.stripe as StripeLike,
    ctx.email,
    ctx.dbCustomerIds,
  );
  console.log("[account-deletion-check]", {
    userId: ctx.userId,
    environment: ctx.environment,
    customers,
    subscriptions,
    deletable: result.deletable,
    reason: result.reason,
    cancelable: result.cancelable,
  });
  return json(result);
});
