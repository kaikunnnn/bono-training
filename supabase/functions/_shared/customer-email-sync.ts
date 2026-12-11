/**
 * 会員のメールアドレスが変わったときに、Stripe の顧客メールを合わせる処理（#388）。
 *
 * - 外部 import を持たない（deno test をオフラインで回せるように、Supabase・Stripe は呼び出し側から渡す）
 * - 対象の顧客は「その会員の、今の環境（test / live）の顧客すべて」。
 *   stripe_customers と user_subscriptions.stripe_customer_id は食い違うことがある（create-customer-portal 参照）ので両方から集める
 * - すでに同じメールの顧客は書き換えない（何度呼んでも同じ結果になる）
 * - メールアドレスは呼び出し側が「認証済みの本人の Supabase 上のメール」を渡す。リクエストの中身は使わない
 */

export interface CustomerEmailSyncDeps {
  /** 会員の顧客ID（重複・空を含んでよい） */
  listCustomerIds: () => Promise<Array<string | null | undefined>>;
  /** 顧客の今のメール。削除済み・見つからないときは { deleted: true } */
  getCustomer: (customerId: string) => Promise<{ email: string | null; deleted?: boolean }>;
  updateCustomerEmail: (customerId: string, email: string) => Promise<void>;
}

export interface CustomerEmailSyncResult {
  /** 書き換えた顧客ID */
  updated: string[];
  /** もう同じメールだった顧客ID */
  unchanged: string[];
  /** 削除済みで飛ばした顧客ID */
  skipped: string[];
  /** 失敗した顧客ID（理由の文言つき。メールアドレスは含めない） */
  failed: Array<{ customerId: string; reason: string }>;
}

export function uniqueCustomerIds(ids: Array<string | null | undefined>): string[] {
  const out: string[] = [];
  for (const id of ids) {
    if (typeof id !== "string") continue;
    const v = id.trim();
    if (v.startsWith("cus_") && !out.includes(v)) out.push(v);
  }
  return out;
}

function sameEmail(a: string | null, b: string): boolean {
  return (a ?? "").trim().toLowerCase() === b.trim().toLowerCase();
}

export async function syncCustomerEmail(
  email: string,
  deps: CustomerEmailSyncDeps,
): Promise<CustomerEmailSyncResult> {
  const result: CustomerEmailSyncResult = { updated: [], unchanged: [], skipped: [], failed: [] };
  const target = email.trim();
  if (!target.includes("@")) throw new Error("invalid_email");

  const ids = uniqueCustomerIds(await deps.listCustomerIds());
  for (const customerId of ids) {
    try {
      const customer = await deps.getCustomer(customerId);
      if (customer.deleted) {
        result.skipped.push(customerId);
        continue;
      }
      if (sameEmail(customer.email, target)) {
        result.unchanged.push(customerId);
        continue;
      }
      await deps.updateCustomerEmail(customerId, target);
      result.updated.push(customerId);
    } catch (e) {
      result.failed.push({ customerId, reason: e instanceof Error ? e.message : String(e) });
    }
  }
  return result;
}
