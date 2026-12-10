/**
 * sync-customer-email（#388）
 *
 * 会員がメールアドレスを変えたあと、Stripe の顧客メールを新しいアドレスに合わせる。
 * 呼び出し元: Next.js の /auth/confirm（メール変更の確認が終わった直後）。会員のアクセストークンを Bearer で渡す。
 *
 * - メールアドレスはリクエストから受け取らない。トークンから本人を確かめ、Supabase 上の今のメールを使う
 *   （他人のアドレスを Stripe に書けないように）
 * - 対象は今の環境（STRIPE_MODE）の、その会員の顧客すべて。同じメールならそのまま（何度呼んでも同じ）
 * - ログにメールアドレスは出さない
 */
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { getSupabaseSecretKey } from "../_shared/supabase-keys.ts";
import { createStripeClient, type StripeEnvironment } from "../_shared/stripe-helpers.ts";
import { syncCustomerEmail } from "../_shared/customer-email-sync.ts";

const supabase = createClient(Deno.env.get("SUPABASE_URL") as string, getSupabaseSecretKey());
const ENVIRONMENT = (Deno.env.get("STRIPE_MODE") || "test") as StripeEnvironment;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return json({ error: "no_authorization" }, 401);

  const { data: { user }, error: userError } = await supabase.auth.getUser(token);
  if (userError || !user) return json({ error: "invalid_token" }, 401);
  if (!user.email) return json({ error: "no_email" }, 400);

  const stripe = createStripeClient(ENVIRONMENT);

  try {
    const result = await syncCustomerEmail(user.email, {
      listCustomerIds: async () => {
        const [customers, subs] = await Promise.all([
          supabase.from("stripe_customers").select("stripe_customer_id")
            .eq("user_id", user.id).eq("environment", ENVIRONMENT),
          supabase.from("user_subscriptions").select("stripe_customer_id")
            .eq("user_id", user.id).eq("environment", ENVIRONMENT),
        ]);
        if (customers.error) throw new Error(`stripe_customers: ${customers.error.message}`);
        if (subs.error) throw new Error(`user_subscriptions: ${subs.error.message}`);
        return [
          ...(customers.data ?? []).map((r) => r.stripe_customer_id as string | null),
          ...(subs.data ?? []).map((r) => r.stripe_customer_id as string | null),
        ];
      },
      getCustomer: async (customerId) => {
        const c = await stripe.customers.retrieve(customerId);
        if ((c as { deleted?: boolean }).deleted) return { email: null, deleted: true };
        return { email: (c as { email: string | null }).email ?? null };
      },
      updateCustomerEmail: async (customerId, email) => {
        await stripe.customers.update(customerId, { email });
      },
    });

    console.log("[sync-customer-email]", JSON.stringify({
      userId: user.id,
      environment: ENVIRONMENT,
      updated: result.updated,
      unchanged: result.unchanged,
      skipped: result.skipped,
      failed: result.failed,
    }));

    return json(
      {
        updated: result.updated.length,
        unchanged: result.unchanged.length,
        skipped: result.skipped.length,
        failed: result.failed.length,
      },
      result.failed.length > 0 ? 502 : 200,
    );
  } catch (e) {
    console.error("[sync-customer-email] failed", JSON.stringify({
      userId: user.id,
      message: e instanceof Error ? e.message : String(e),
    }));
    return json({ error: "sync_failed" }, 500);
  }
});
