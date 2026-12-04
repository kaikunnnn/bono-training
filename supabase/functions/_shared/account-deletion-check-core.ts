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
  canCancelForDeletion,
  classifyStripeSubscriptions,
  isCancelableForDeletion,
  isEndedSubscription,
  type DeletionBlockReason,
  type StripeDeletionEligibility,
  type SubscriptionLike,
} from "./account-deletion-eligibility.ts";

/** 削除のための即時解約に付ける印（Stripe の管理画面・Webhook で見分けるため） */
export const ACCOUNT_DELETION_CANCEL_COMMENT = "bono_account_deletion";

export type StripeEnvironment = "test" | "live";

/** STRIPE_MODE を検証する。live / test 以外（未設定を含む）は null（推測でテスト環境を見ない） */
export function parseStripeMode(value: string | undefined | null): StripeEnvironment | null {
  return value === "live" || value === "test" ? value : null;
}

interface ListPage<T> {
  data: T[];
  has_more: boolean;
}

/** Stripe のサブスク（使う項目だけ） */
export type StripeSubscription = SubscriptionLike & { id: string };

/** 使う Stripe の機能だけ（読むだけ） */
export interface StripeLike {
  customers: {
    list(params: { email: string; limit: number }): Promise<ListPage<{ id: string }>>;
    search(params: { query: string; limit: number }): Promise<ListPage<{ id: string }>>;
  };
  subscriptions: {
    list(params: { customer: string; status: "all"; limit: number }): Promise<
      ListPage<StripeSubscription>
    >;
  };
}

/** 削除の前の Stripe の後始末で使う機能（即時解約・Checkout の失効） */
export interface StripeCloseLike extends StripeLike {
  subscriptions: StripeLike["subscriptions"] & {
    cancel(
      id: string,
      params: {
        prorate: false;
        invoice_now: false;
        cancellation_details: { comment: string };
      },
    ): Promise<{ status: string }>;
    retrieve(id: string): Promise<{ status: string }>;
  };
  checkout: {
    sessions: {
      list(params: { customer: string; status: "open"; limit: number }): Promise<
        ListPage<{ id: string }>
      >;
      expire(id: string): Promise<{ status: string }>;
    };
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

async function listSubscriptions(
  stripe: StripeLike,
  customerIds: Iterable<string>,
): Promise<StripeSubscription[]> {
  const subscriptions: StripeSubscription[] = [];
  for (const customer of customerIds) {
    const page = await stripe.subscriptions.list({ customer, status: "all", limit: 100 });
    assertComplete(page, "subscriptions");
    for (const s of page.data) {
      subscriptions.push({
        id: s.id,
        status: s.status,
        cancel_at_period_end: s.cancel_at_period_end,
        cancel_at: s.cancel_at,
        current_period_end: s.current_period_end,
      });
    }
  }
  return subscriptions;
}

/** 確認の結果。cancelable は「解約予約済みの契約だけが残っていて、即時解約すれば削除できる」 */
export type StripeCheckResponse = StripeDeletionEligibility & { cancelable: boolean };

export async function checkStripeEligibility(
  stripe: StripeLike,
  email: string | null | undefined,
  dbCustomerIds: Iterable<string | null | undefined>,
): Promise<{ result: StripeCheckResponse; customers: number; subscriptions: number }> {
  const customerIds = await collectCustomerIds(stripe, email, dbCustomerIds);
  const subscriptions = await listSubscriptions(stripe, customerIds);
  const classified = classifyStripeSubscriptions(subscriptions);
  return {
    result: {
      ...classified,
      cancelable: classified.reason === "cancel_scheduled" && canCancelForDeletion(subscriptions),
    },
    customers: customerIds.size,
    subscriptions: subscriptions.length,
  };
}

export type CloseStripeResult =
  | { outcome: "done"; canceled: number; expiredCheckouts: number; customers: number }
  | { outcome: "not_allowed"; reason: DeletionBlockReason };

/**
 * 削除の前の Stripe の後始末（rebono #219）。何度実行しても同じ結果になる。
 *
 * 1. 本人の顧客（collectCustomerIds）の全サブスクを読む
 * 2. 終わっていない契約があり、そのすべてが「解約予約済み（cancel_at_period_end=true）」でなければ、
 *    何もせず not_allowed（予約なしの active・past_due・unpaid・trialing など）
 * 3. 開いている Checkout セッションを失効させる（削除の後に支払われて、会員のいない契約ができるのを防ぐ）
 * 4. 解約予約済みの契約を即時解約する（日割りなし・請求書なし＝残り期間の返金なし）。すでに解約済みなら成功扱い
 * 5. 読み直して、終わっていない契約・開いている Checkout が残っていないことを確かめる。残っていれば例外
 *
 * 触るのは、1 で集めた本人の顧客に紐づくサブスク・セッションだけ。
 */
export async function closeStripeForDeletion(
  stripe: StripeCloseLike,
  email: string | null | undefined,
  dbCustomerIds: Iterable<string | null | undefined>,
): Promise<CloseStripeResult> {
  const customerIds = await collectCustomerIds(stripe, email, dbCustomerIds);
  const subscriptions = await listSubscriptions(stripe, customerIds);
  const remaining = subscriptions.filter((s) => !isEndedSubscription(s));

  if (remaining.length > 0 && !canCancelForDeletion(remaining)) {
    const classified = classifyStripeSubscriptions(remaining);
    return {
      outcome: "not_allowed",
      reason: classified.deletable ? "unpaid" : classified.reason,
    };
  }

  // 3) 開いている Checkout を失効させる
  let expiredCheckouts = 0;
  for (const customer of customerIds) {
    const open = await stripe.checkout.sessions.list({ customer, status: "open", limit: 100 });
    assertComplete(open, "checkout_sessions");
    for (const session of open.data) {
      try {
        await stripe.checkout.sessions.expire(session.id);
        expiredCheckouts++;
      } catch {
        // 同時に失効・完了した等。下の読み直しで確かめる
      }
    }
  }

  // 4) 解約予約済みの契約を即時解約する
  let canceled = 0;
  for (const sub of remaining) {
    if (!isCancelableForDeletion(sub)) continue; // 上で弾いているので来ない（念のため）
    try {
      await stripe.subscriptions.cancel(sub.id, {
        prorate: false,
        invoice_now: false,
        cancellation_details: { comment: ACCOUNT_DELETION_CANCEL_COMMENT },
      });
      canceled++;
    } catch {
      // すでに解約済み（resource_missing）などは、状態を読み直して判断する
      const now = await stripe.subscriptions.retrieve(sub.id).catch(() => null);
      if (!now || !isEndedSubscription(now)) throw new EligibilityCheckError("cancel_failed");
    }
  }

  // 5) 読み直して確かめる
  const after = await listSubscriptions(stripe, customerIds);
  if (after.some((s) => !isEndedSubscription(s))) {
    throw new EligibilityCheckError("subscriptions_remaining");
  }
  for (const customer of customerIds) {
    const open = await stripe.checkout.sessions.list({ customer, status: "open", limit: 100 });
    if (open.data.length > 0) throw new EligibilityCheckError("checkout_remaining");
  }

  return { outcome: "done", canceled, expiredCheckouts, customers: customerIds.size };
}
