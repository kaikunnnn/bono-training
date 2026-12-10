/**
 * Stripe 顧客が「すでに別の会員のもの」かを調べる（#388 レビュー指摘）。
 *
 * なぜ要るか:
 *   メールで Stripe 顧客を探して会員に結びつける処理（create-checkout の名寄せ・既存契約の自動リンク）は、
 *   会員がメールアドレスを変えた直後に Stripe 側だけ古いアドレスが残っていると、
 *   古いアドレスで新しく登録した別人を、元の会員の Stripe 顧客に結びつけてしまう
 *   （その人がポータルで元の会員の請求や支払い方法を見られる）。
 *   stripe_customers.stripe_customer_id には一意の制約が無いので、DB では止まらない。
 *   そこで「この顧客IDを、ほかの会員がすでに持っているなら結びつけない」をここで判定する。
 *
 * - 外部 import を持たない（deno test をオフラインで回せるように）
 * - 読み取りに失敗したときは「別の会員のもの」とみなす（結びつけない側に倒す）
 */

interface QueryResult {
  data: Array<{ user_id: string | null }> | null;
  error: unknown | null;
}

interface EqChain {
  eq(column: string, value: unknown): EqChain & PromiseLike<QueryResult>;
}

export interface OwnershipClientLike {
  from(table: string): { select(columns: string): EqChain };
}

const TABLES = ["stripe_customers", "user_subscriptions"] as const;

/**
 * customerId を userId 以外の会員が持っていれば true。
 * 読み取りに失敗したときも true（結びつけない）。
 */
export async function isCustomerHeldByAnotherUser(
  client: OwnershipClientLike,
  params: { customerId: string; environment: string; userId: string },
): Promise<boolean> {
  try {
    const results = await Promise.all(
      TABLES.map((table) =>
        client
          .from(table)
          .select("user_id")
          .eq("stripe_customer_id", params.customerId)
          .eq("environment", params.environment)
      ),
    );
    for (const r of results) {
      if (r.error) return true;
      if ((r.data ?? []).some((row) => row.user_id && row.user_id !== params.userId)) return true;
    }
    return false;
  } catch {
    return true;
  }
}
