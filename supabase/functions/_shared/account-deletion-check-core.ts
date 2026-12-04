/**
 * account-deletion-check の中身（rebono #219）。外部 import を持たず、Stripe とDBは引数で受け取る
 * （deno test でオフラインに確かめられるようにするため）。
 *
 * 見る Stripe 顧客:
 * - DB に記録された顧客ID（stripe_customers / user_subscriptions。今の環境の行だけ）
 * - 同じメールの顧客。customers.list は即時に反映されるが大文字小文字を区別する。
 *   customers.search は大文字小文字を区別しない（2026-12-04 にテストモードで確認）が、反映に数秒〜1分の
 *   遅れがある。旧サイトで作られた「Foo@Example.com」のような顧客を拾うため、両方を合わせる
 * どこかで全件を取り切れない（has_more）・読めないときは例外にして、呼び出し側で「確認できない」にする。
 */
import {
  classifyStripeSubscriptions,
  type StripeDeletionEligibility,
  type SubscriptionLike,
} from "./account-deletion-eligibility.ts";

export type StripeEnvironment = "test" | "live";

/** STRIPE_MODE を検証する。live / test 以外（未設定を含む）は null（推測でテスト環境を見ない） */
export function parseStripeMode(value: string | undefined | null): StripeEnvironment | null {
  return value === "live" || value === "test" ? value : null;
}

interface ListPage<T> {
  data: T[];
  has_more: boolean;
}

/** 使う Stripe の機能だけ */
export interface StripeLike {
  customers: {
    list(params: { email: string; limit: number }): Promise<ListPage<{ id: string }>>;
    search(params: { query: string; limit: number }): Promise<ListPage<{ id: string }>>;
  };
  subscriptions: {
    list(params: { customer: string; status: "all"; limit: number }): Promise<
      ListPage<SubscriptionLike>
    >;
  };
}

export class EligibilityCheckError extends Error {
  constructor(code: string) {
    super(code);
    this.name = "EligibilityCheckError";
  }
}

/** Stripe の検索クエリの文字列に入れるための escape（\ と ' の前に \ を付ける） */
export function escapeSearchValue(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

function assertComplete(page: { has_more: boolean }, what: string): void {
  if (page.has_more) throw new EligibilityCheckError(`too_many_${what}`);
}

export async function collectCustomerIds(
  stripe: StripeLike,
  email: string | null | undefined,
  dbCustomerIds: Iterable<string | null | undefined>,
): Promise<Set<string>> {
  const ids = new Set<string>();
  for (const id of dbCustomerIds) {
    if (id && id.startsWith("cus_")) ids.add(id);
  }

  const trimmed = email?.trim();
  if (trimmed) {
    const listed = await stripe.customers.list({ email: trimmed, limit: 100 });
    assertComplete(listed, "customers");
    for (const c of listed.data) ids.add(c.id);

    const searched = await stripe.customers.search({
      query: `email:'${escapeSearchValue(trimmed.toLowerCase())}'`,
      limit: 100,
    });
    assertComplete(searched, "customers");
    for (const c of searched.data) ids.add(c.id);
  }
  return ids;
}

export async function checkStripeEligibility(
  stripe: StripeLike,
  email: string | null | undefined,
  dbCustomerIds: Iterable<string | null | undefined>,
): Promise<{ result: StripeDeletionEligibility; customers: number; subscriptions: number }> {
  const customerIds = await collectCustomerIds(stripe, email, dbCustomerIds);
  const subscriptions: SubscriptionLike[] = [];
  for (const customer of customerIds) {
    const page = await stripe.subscriptions.list({ customer, status: "all", limit: 100 });
    assertComplete(page, "subscriptions");
    for (const s of page.data) {
      subscriptions.push({
        status: s.status,
        cancel_at_period_end: s.cancel_at_period_end,
        cancel_at: s.cancel_at,
        current_period_end: s.current_period_end,
      });
    }
  }
  return {
    result: classifyStripeSubscriptions(subscriptions),
    customers: customerIds.size,
    subscriptions: subscriptions.length,
  };
}
