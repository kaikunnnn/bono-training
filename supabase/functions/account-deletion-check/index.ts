/**
 * account-deletion-check — アカウント削除の前に、Stripe に終わっていない契約が無いかを読む（rebono #219）
 *
 * - 読むだけ。Stripe にも DB にも書き込まない
 * - 呼べるのはログイン中の本人だけ（Authorization の会員トークンを auth.getUser で検証する）
 * - 見る Stripe 顧客: stripe_customers ＋ user_subscriptions の顧客ID ＋ 同じメールで Stripe を検索して
 *   見つかる顧客（旧サイトの契約を拾うため）。その全サブスク（status=all）で判定する
 * - Stripe・DB の読み取りに失敗したら 500 を返す。サイト側は「確認できない＝削除しない」に倒す
 * - ログにメールアドレス・鍵を出さない
 *
 * 管理者キーは PR #307 の _shared/supabase-keys.ts から読む（新しい secret キー優先、無ければ legacy）。
 * #307 のマージ後にデプロイすること。
 */
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { getSupabaseSecretKey } from "../_shared/supabase-keys.ts";
import { createStripeClient, type StripeEnvironment } from "../_shared/stripe-helpers.ts";
import {
  classifyStripeSubscriptions,
  type SubscriptionLike,
} from "../_shared/account-deletion-eligibility.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const ENVIRONMENT = (Deno.env.get("STRIPE_MODE") || "test") as StripeEnvironment;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return json({ error: "unauthorized" }, 401);

  const supabase = createClient(Deno.env.get("SUPABASE_URL") ?? "", getSupabaseSecretKey(), {
    auth: { persistSession: false },
  });

  const { data: userData, error: userError } = await supabase.auth.getUser(token);
  const user = userData?.user;
  if (userError || !user) return json({ error: "unauthorized" }, 401);

  try {
    // 1) DB に記録された顧客ID
    const customerIds = new Set<string>();
    const [{ data: customers, error: customersError }, { data: subsRows, error: subsError }] =
      await Promise.all([
        supabase.from("stripe_customers").select("stripe_customer_id").eq("user_id", user.id),
        supabase.from("user_subscriptions").select("stripe_customer_id").eq("user_id", user.id),
      ]);
    if (customersError || subsError) throw new Error("db_read_failed");
    for (const row of [...(customers ?? []), ...(subsRows ?? [])]) {
      const id = (row as { stripe_customer_id?: string | null }).stripe_customer_id;
      if (id && id.startsWith("cus_")) customerIds.add(id);
    }

    const stripe = createStripeClient(ENVIRONMENT);

    // 2) 同じメールの顧客（旧サイトで作られた顧客など、DB に紐付いていないもの）
    if (user.email) {
      const found = await stripe.customers.list({ email: user.email, limit: 100 });
      for (const c of found.data) customerIds.add(c.id);
    }

    // 3) 全顧客の全サブスク
    const subscriptions: SubscriptionLike[] = [];
    for (const customer of customerIds) {
      // 100件を超える顧客はいない想定だが、超えたら確認しきれないので止める
      const list = await stripe.subscriptions.list({ customer, status: "all", limit: 100 });
      if (list.has_more) throw new Error("too_many_subscriptions");
      for (const s of list.data) {
        subscriptions.push({
          status: s.status,
          cancel_at_period_end: s.cancel_at_period_end,
          cancel_at: s.cancel_at,
          current_period_end: s.current_period_end,
        });
      }
    }

    const result = classifyStripeSubscriptions(subscriptions);
    console.log("[account-deletion-check]", {
      userId: user.id,
      customers: customerIds.size,
      subscriptions: subscriptions.length,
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
