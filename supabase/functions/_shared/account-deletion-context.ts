/**
 * アカウント削除の Edge Function（account-deletion-check / account-deletion-cancel）に共通の入口（rebono #219）
 *
 * - STRIPE_MODE が live / test 以外（未設定を含む）なら 500。推測でどちらかの Stripe を見ない
 * - 呼べるのはログイン中の本人だけ（Authorization の会員トークンを auth.getUser で検証する）
 * - メール確認が済んでいない会員は 403（同じメールの Stripe 顧客を「本人のもの」と見なす根拠が無いため。
 *   メール検索を使わずに通すと契約を見落とすので、確認も後始末もしない＝削除できない）
 * - DB に記録された本人の Stripe 顧客ID（stripe_customers / user_subscriptions。今の環境の行だけ）を読む
 * - 顧客ID が別の会員に紐づいていないかを調べる関数を渡す（後始末の側で、他人の契約を解約しないために使う）
 * - サイトのサーバーから呼ぶだけでブラウザからは呼ばないので、CORS の許可ヘッダーは返さない
 * - 失敗はすべて 500。ログに出すのは user_id とエラーの種類だけ（メールアドレス・鍵・Stripe のエラー文は出さない）
 *
 * 管理者キーは PR #307 の _shared/supabase-keys.ts から読む（新しい secret キー優先、無ければ legacy）。
 * #307 のマージ後の main を取り込んでからデプロイすること（取り込む前はこの import が解決できない）。
 */
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { getSupabaseSecretKey } from "./supabase-keys.ts";
import { createStripeClient } from "./stripe-helpers.ts";
import {
  EligibilityCheckError,
  parseStripeMode,
  type StripeEnvironment,
} from "./account-deletion-check-core.ts";

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export interface AccountDeletionContext {
  userId: string;
  email: string | undefined;
  environment: StripeEnvironment;
  dbCustomerIds: Array<string | null | undefined>;
  /** 渡した顧客IDのうち、DB で本人以外の会員に紐づいているもの */
  customersOwnedByOthers(customerIds: string[]): Promise<string[]>;
  /** リクエストの本文（JSON でなければ {}） */
  body: Record<string, unknown>;
  /** _shared/stripe-helpers.ts の Stripe クライアント。使う側で必要な形に絞って使う */
  stripe: unknown;
}

/** ログに出してよいエラーの種類（Stripe・DB のエラー文はメール等を含みうるので出さない） */
function errorKind(error: unknown): string {
  if (error instanceof EligibilityCheckError) return error.message; // 自分で付けたコード
  if (error && typeof error === "object") {
    const e = error as { type?: unknown; code?: unknown; name?: unknown };
    const parts = [e.type, e.code, e.name].filter((v) => typeof v === "string" && v.length < 60);
    if (parts.length > 0) return parts.join("/");
  }
  return "unknown";
}

export function serveAccountDeletion(
  name: string,
  handler: (ctx: AccountDeletionContext) => Promise<Response>,
): void {
  Deno.serve(async (req) => {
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
    if (!user.email_confirmed_at) {
      console.warn(`[${name}] email not confirmed`, { userId: user.id });
      return json({ error: "email_unconfirmed" }, 403);
    }

    let body: Record<string, unknown> = {};
    try {
      const parsed = await req.json();
      if (parsed && typeof parsed === "object") body = parsed as Record<string, unknown>;
    } catch {
      // 本文なし・JSON でない → {}
    }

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
      if (customersError || subsError) throw new EligibilityCheckError("db_read_failed");
      const dbCustomerIds = [...(customers ?? []), ...(subsRows ?? [])].map(
        (row) => (row as { stripe_customer_id?: string | null }).stripe_customer_id,
      );

      const customersOwnedByOthers = async (ids: string[]): Promise<string[]> => {
        if (ids.length === 0) return [];
        const [a, b] = await Promise.all([
          supabase
            .from("stripe_customers")
            .select("stripe_customer_id, user_id")
            .in("stripe_customer_id", ids)
            .eq("environment", environment),
          supabase
            .from("user_subscriptions")
            .select("stripe_customer_id, user_id")
            .in("stripe_customer_id", ids)
            .eq("environment", environment),
        ]);
        if (a.error || b.error) throw new EligibilityCheckError("db_read_failed");
        const others = new Set<string>();
        for (const row of [...(a.data ?? []), ...(b.data ?? [])] as Array<{
          stripe_customer_id: string | null;
          user_id: string | null;
        }>) {
          if (row.stripe_customer_id && row.user_id && row.user_id !== user.id) {
            others.add(row.stripe_customer_id);
          }
        }
        return [...others];
      };

      return await handler({
        userId: user.id,
        email: user.email,
        environment,
        dbCustomerIds,
        customersOwnedByOthers,
        body,
        stripe: createStripeClient(environment),
      });
    } catch (error) {
      console.error(`[${name}] failed`, { userId: user.id, kind: errorKind(error) });
      return json({ error: "failed" }, 500);
    }
  });
}
