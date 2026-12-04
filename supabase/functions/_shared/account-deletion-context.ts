/**
 * アカウント削除の Edge Function（account-deletion-check / account-deletion-cancel）に共通の入口（rebono #219）
 *
 * - STRIPE_MODE が live / test 以外（未設定を含む）なら 500。推測でどちらかの Stripe を見ない
 * - 呼べるのはログイン中の本人だけ（Authorization の会員トークンを auth.getUser で検証する）
 * - DB に記録された本人の Stripe 顧客ID（stripe_customers / user_subscriptions。今の環境の行だけ）を読む
 * - 失敗はすべて 500。ログに出すのは user_id とエラーの種類だけ（メールアドレス・鍵は出さない）
 *
 * 管理者キーは PR #307 の _shared/supabase-keys.ts から読む（新しい secret キー優先、無ければ legacy）。
 * #307 のマージ後の main を取り込んでからデプロイすること（取り込む前はこの import が解決できない）。
 */
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { getSupabaseSecretKey } from "./supabase-keys.ts";
import { createStripeClient } from "./stripe-helpers.ts";
import { parseStripeMode, type StripeEnvironment } from "./account-deletion-check-core.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

export interface AccountDeletionContext {
  userId: string;
  email: string | undefined;
  environment: StripeEnvironment;
  dbCustomerIds: Array<string | null | undefined>;
  /** _shared/stripe-helpers.ts の Stripe クライアント。使う側で必要な形に絞って使う */
  stripe: unknown;
}

export function serveAccountDeletion(
  name: string,
  handler: (ctx: AccountDeletionContext) => Promise<Response>,
): void {
  Deno.serve(async (req) => {
    if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
    if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

    const environment = parseStripeMode(Deno.env.get("STRIPE_MODE"));
    if (!environment) {
      console.error(`[${name}] STRIPE_MODE is not live/test`);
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

      return await handler({
        userId: user.id,
        email: user.email,
        environment,
        dbCustomerIds,
        stripe: createStripeClient(environment),
      });
    } catch (error) {
      console.error(`[${name}] failed`, {
        userId: user.id,
        message: error instanceof Error ? error.message : String(error),
      });
      return json({ error: "failed" }, 500);
    }
  });
}
