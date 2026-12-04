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

/** 一覧で読んだサブスク。どの顧客から読んだかを持つ */
type ListedSubscription = StripeSubscription & { customer: string };

/** DB（stripe_customers / user_subscriptions）でこの会員に紐づく顧客ID */
function dbLinkedIds(dbCustomerIds: Iterable<string | null | undefined>): Set<string> {
  const ids = new Set<string>();
  for (const id of dbCustomerIds) if (id && id.startsWith("cus_")) ids.add(id);
  return ids;
}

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
    retrieve(id: string): Promise<{ status: string; cancel_at_period_end?: boolean | null }>;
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
): Promise<ListedSubscription[]> {
  const subscriptions: ListedSubscription[] = [];
  for (const customer of customerIds) {
    const page = await stripe.subscriptions.list({ customer, status: "all", limit: 100 });
    assertComplete(page, "subscriptions");
    for (const s of page.data) {
      subscriptions.push({
        customer,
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

/**
 * 確認の結果。
 * - cancelable: 解約予約済みの契約だけが残っていて、どれも DB でこの会員に紐づく顧客のもの（即時解約すれば削除できる）
 * - needsSupport: 解約予約済みの契約だけが残っているが、メール検索だけで見つかった（DB で紐づいていない）顧客の
 *   契約がある。本人のものと確かめられないので即時解約しない。お問い合わせに案内する
 */
export type StripeCheckResponse = StripeDeletionEligibility & {
  cancelable: boolean;
  needsSupport: boolean;
};

/** 終わっていない契約のうち、DB でこの会員に紐づいていない顧客のものがあるか */
function hasEmailOnlyRemaining(remaining: ListedSubscription[], linked: Set<string>): boolean {
  return remaining.some((s) => !linked.has(s.customer));
}

export async function checkStripeEligibility(
  stripe: StripeLike,
  email: string | null | undefined,
  dbCustomerIds: Iterable<string | null | undefined>,
): Promise<{ result: StripeCheckResponse; customers: number; subscriptions: number }> {
  const linked = dbLinkedIds(dbCustomerIds);
  const customerIds = await collectCustomerIds(stripe, email, linked);
  const subscriptions = await listSubscriptions(stripe, customerIds);
  const classified = classifyStripeSubscriptions(subscriptions);
  const scheduledOnly =
    classified.reason === "cancel_scheduled" && canCancelForDeletion(subscriptions);
  const emailOnly = hasEmailOnlyRemaining(
    subscriptions.filter((s) => !isEndedSubscription(s)),
    linked,
  );
  return {
    result: {
      ...classified,
      cancelable: scheduledOnly && !emailOnly,
      needsSupport: scheduledOnly && emailOnly,
    },
    customers: customerIds.size,
    subscriptions: subscriptions.length,
  };
}

export type CloseStripeResult =
  | {
      outcome: "done";
      /** 今回即時解約した契約 */
      canceledSubscriptionIds: string[];
      expiredCheckouts: number;
      customers: number;
    }
  | { outcome: "not_allowed"; reason: DeletionBlockReason }
  /**
   * 解約予約済みの契約が、メール検索だけで見つかった（DB でこの会員に紐づいていない）顧客にある。
   * 本人のものと確かめられないので解約しない（本番はメール確認が無効で、他人のメールでも登録できるため）
   */
  | { outcome: "needs_support" }
  /** 解約する契約があるのに、本人の同意（acceptForfeit: true）が届いていない */
  | { outcome: "consent_required" }
  /** 本人の顧客として集めた顧客が、DB で別の会員に紐づいている（他人の契約を解約しうる） */
  | { outcome: "customer_conflict"; customers: number };

export interface CloseStripeInput {
  email: string | null | undefined;
  dbCustomerIds: Iterable<string | null | undefined>;
  /** 「残り期間が無くなり、返金されない」への本人の同意 */
  acceptForfeit: boolean;
  /** 渡した顧客IDのうち、DB で本人以外の会員に紐づいているもの */
  customersOwnedByOthers(customerIds: string[]): Promise<string[]>;
}

/**
 * 削除の前の Stripe の後始末（rebono #219）。何度実行しても同じ結果になる。
 *
 * 1. 本人の顧客（collectCustomerIds）を集め、どれかが DB で別の会員に紐づいていれば何もせず customer_conflict
 *    （同じメールで別の会員の顧客を拾って解約するのを防ぐ。運営が確認する）
 * 2. 全サブスクを読み、終わっていない契約があってそのすべてが「解約予約済み（cancel_at_period_end=true）」で
 *    なければ、何もせず not_allowed（予約なしの active・past_due・unpaid・trialing など）
 * 2b. 終わっていない契約に、メール検索だけで見つかった（DB でこの会員に紐づいていない）顧客のものがあれば、
 *    何もせず needs_support（お問い合わせに案内し、運営に知らせる）
 * 3. 解約する契約があるのに同意が無ければ、何もせず consent_required
 * 4. 解約する契約を1件ずつ retrieve し直し、今も解約予約済みでなければ何もせず not_allowed
 *    （読んだ後に予約が取り消された等）
 * 5. 開いている Checkout セッションを失効させる（削除の後に支払われて、会員のいない契約ができるのを防ぐ）
 * 6. 解約予約済みの契約を即時解約する（日割りなし・請求書なし＝残り期間の返金なし）。印
 *    （cancellation_details.comment）を付け、Webhook が解約完了メールを送らないようにする。すでに解約済みなら成功扱い
 * 7. 読み直して、終わっていない契約・開いている Checkout が残っていないことを確かめる。残っていれば例外
 *
 * 解約・失効させるのは、DB（stripe_customers / user_subscriptions）でこの会員に紐づく顧客のものだけ。
 * メール検索で見つかった顧客は、読んで「止める側」に使うだけで、書き込みはしない。
 */
export async function closeStripeForDeletion(
  stripe: StripeCloseLike,
  input: CloseStripeInput,
): Promise<CloseStripeResult> {
  const linked = dbLinkedIds(input.dbCustomerIds);
  const customerIds = await collectCustomerIds(stripe, input.email, linked);

  // 1) 別の会員に紐づく顧客が混ざっていないか
  const others = await input.customersOwnedByOthers([...customerIds]);
  if (others.length > 0) return { outcome: "customer_conflict", customers: others.length };

  // 2) 解約してよい契約だけが残っているか
  const subscriptions = await listSubscriptions(stripe, customerIds);
  const remaining = subscriptions.filter((s) => !isEndedSubscription(s));
  if (remaining.length > 0 && !canCancelForDeletion(remaining)) {
    const classified = classifyStripeSubscriptions(remaining);
    return {
      outcome: "not_allowed",
      reason: classified.deletable ? "unpaid" : classified.reason,
    };
  }

  // 2b) 解約してよいのは、DB でこの会員に紐づく顧客の契約だけ。メール検索だけで見つかった顧客の契約は
  //     本人のものと確かめられない（本番はメール確認が無効で、他人のメールでも登録できる）ので、何もせず止める
  if (hasEmailOnlyRemaining(remaining, linked)) return { outcome: "needs_support" };

  // 3) 同意
  if (remaining.length > 0 && input.acceptForfeit !== true) return { outcome: "consent_required" };

  // 4) 解約の直前に読み直す（何も変える前に、全部そろって解約予約済みかを確かめる）
  const targets: string[] = [];
  for (const sub of remaining) {
    const fresh = await stripe.subscriptions.retrieve(sub.id);
    if (isEndedSubscription(fresh)) continue;
    if (!isCancelableForDeletion(fresh)) {
      const classified = classifyStripeSubscriptions([fresh]);
      return {
        outcome: "not_allowed",
        reason: classified.deletable ? "unpaid" : classified.reason,
      };
    }
    targets.push(sub.id);
  }

  // 5) 開いている Checkout を失効させる（DB でこの会員に紐づく顧客のものだけ）
  let expiredCheckouts = 0;
  for (const customer of linked) {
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

  // 6) 即時解約
  const canceledSubscriptionIds: string[] = [];
  for (const id of targets) {
    try {
      await stripe.subscriptions.cancel(id, {
        prorate: false,
        invoice_now: false,
        cancellation_details: { comment: ACCOUNT_DELETION_CANCEL_COMMENT },
      });
      canceledSubscriptionIds.push(id);
    } catch {
      // すでに解約済み（resource_missing）などは、状態を読み直して判断する
      const now = await stripe.subscriptions.retrieve(id).catch(() => null);
      if (!now || !isEndedSubscription(now)) throw new EligibilityCheckError("cancel_failed");
      canceledSubscriptionIds.push(id);
    }
  }

  // 7) 読み直して確かめる
  const after = await listSubscriptions(stripe, customerIds);
  if (after.some((s) => !isEndedSubscription(s))) {
    throw new EligibilityCheckError("subscriptions_remaining");
  }
  for (const customer of linked) {
    const open = await stripe.checkout.sessions.list({ customer, status: "open", limit: 100 });
    if (open.data.length > 0) throw new EligibilityCheckError("checkout_remaining");
  }

  return {
    outcome: "done",
    canceledSubscriptionIds,
    expiredCheckouts,
    customers: customerIds.size,
  };
}

/** Stripe の customer.subscription.deleted が、削除のための即時解約によるものか（Webhook で使う） */
export function isAccountDeletionCancellation(subscription: {
  cancellation_details?: { comment?: string | null } | null;
} | null | undefined): boolean {
  return subscription?.cancellation_details?.comment === ACCOUNT_DELETION_CANCEL_COMMENT;
}
