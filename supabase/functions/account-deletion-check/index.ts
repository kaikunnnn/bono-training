/**
 * account-deletion-check — アカウント削除の前に、Stripe に終わっていない契約が無いかを読む（rebono #219）
 *
 * - 読むだけ。Stripe にも DB にも書き込まない
 * - 呼べるのはログイン中の本人だけ（Authorization の会員トークンを auth.getUser で検証する）
 * - 見る顧客と判定は _shared/account-deletion-check-core.ts（DB の顧客ID＋同じメールの顧客。大文字小文字を区別しない）
 * - STRIPE_MODE が live / test 以外、Stripe・DB の読み取りに失敗、取り切れない（has_more）ときは 500。
 *   サイト側は「確認できない＝削除しない」に倒す
 * - ログにメールアドレス・鍵を出さない
 *
 * 管理者キーは PR #307 の _shared/supabase-keys.ts から読む（新しい secret キー優先、無ければ legacy）。
 * #307 のマージ後の main を取り込んでからデプロイすること（取り込む前はこの import が解決できない）。
 */
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { getSupabaseSecretKey } from "../_shared/supabase-keys.ts";
import { createStripeClient } from "../_shared/stripe-helpers.ts";
import {
  checkStripeEligibility,
  parseStripeMode,
  type StripeLike,
} from "../_shared/account-deletion-check-core.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  // どちらの Stripe を見るか分からないときは推測しない（テスト環境を見て「契約なし」と答えない）
  const environment = parseStripeMode(Deno.env.get("STRIPE_MODE"));
  if (!environment) {
    console.error("[account-deletion-check] STRIPE_MODE is not live/test");
    return json({ error: "misconfigured" }, 500);
  }

  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return json({ error: "unauthorized" }, 401);

  const supabase = createClient(Deno.env.get("SUPABASE_URL") ?? "", getSupabaseSecretKey(), {
    auth: { persistSession: false },
  });

  const { data: userData, error: userError } = await supabase.auth.getUser(token);
  const user = userData?.user;
  if (userError || !user) return json({ error: "unauthorized" }, 401);

  try {
    // DB に記録された顧客ID（今の環境の行だけ。test の顧客IDを live の Stripe で引かない）
    const [{ data: customers, error: customersError }, { data: subsRows, error: subsError }] =
      await Promise.all([
        supabase
          .from("stripe_customers")
          .select("stripe_customer_id")
          .eq("user_id", user.id)
          .eq("environment", environment),
        supabase
          .from("user_subscriptions")
          .select("stripe_customer_id")
          .eq("user_id", user.id)
          .eq("environment", environment),
      ]);
    if (customersError || subsError) throw new Error("db_read_failed");
    const dbCustomerIds = [...(customers ?? []), ...(subsRows ?? [])].map(
      (row) => (row as { stripe_customer_id?: string | null }).stripe_customer_id,
    );

    const stripe = createStripeClient(environment) as unknown as StripeLike;
    const { result, customers: customerCount, subscriptions } = await checkStripeEligibility(
      stripe,
      user.email,
      dbCustomerIds,
    );

    console.log("[account-deletion-check]", {
      userId: user.id,
      environment,
      customers: customerCount,
      subscriptions,
      deletable: result.deletable,
      reason: result.reason,
    });
    return json(result);
  } catch (error) {
    console.error("[account-deletion-check] failed", {
      userId: user.id,
      message: error instanceof Error ? error.message : String(error),
    });
    return json({ error: "check_failed" }, 500);
  }
});
