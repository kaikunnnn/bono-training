/**
 * stripe-webhook が会員の行・契約の行を書くときの小さな決まり（rebono issue #381）。
 *
 * 1. 解約日時（user_subscriptions.canceled_at）は、会員を有効（is_active=true）にする時だけ消す。
 *    再入会した会員に前回の解約日時が残らないようにする。支払い待ち（incomplete）や未払いの時は消さない。
 * 2. 支払い完了（invoice.paid）で会員を有効に戻すのは、Stripe の契約が active / trialing の時だけ。
 *    解約済み（canceled 等）の契約の請求が後から払われても、解約した会員を有効に戻さない。
 * 3. subscriptions 表（契約ごとの記録）には、同じ契約の行がすでにあれば足さない。
 *    課金完了と契約の作成の両方が行を足していたため、同じ契約が2行になり、
 *    支払い完了で請求書 ID を書くと一意制約（subscriptions_stripe_invoice_id_key）で弾かれていた。
 *
 * import を持たない純粋モジュール（deno test をオフラインで回せる）。
 */

/** 会員を有効にしてよい Stripe の契約の状態 */
export const ACTIVATING_SUBSCRIPTION_STATUSES = ["active", "trialing"] as const;

export function isActivatingStatus(status: unknown): boolean {
  return (
    typeof status === "string" &&
    (ACTIVATING_SUBSCRIPTION_STATUSES as readonly string[]).includes(status)
  );
}

/**
 * is_active を true で書くパッチにだけ `canceled_at: null` を足す。
 * is_active が無い（既存値を保つ）・false のパッチはそのまま返す。
 * 課金完了では「未払いなら is_active を外す」処理の後に呼ぶこと。
 */
export function withCanceledAtCleared<T extends { is_active?: boolean }>(
  patch: T
): T & { canceled_at?: null } {
  if (patch.is_active === true) return { ...patch, canceled_at: null };
  return patch;
}

/**
 * 支払い完了で user_subscriptions に足す「有効にする」部分。
 * 取り直した契約が active / trialing なら有効にして解約日時を消す。それ以外は何も足さない
 * （有効・無効は今の値のまま。解約済みの会員を有効に戻さない）。
 */
export function invoicePaidActivationPatch(
  subscriptionStatus: unknown
): { is_active?: true; canceled_at?: null } {
  if (isActivatingStatus(subscriptionStatus)) return { is_active: true, canceled_at: null };
  return {};
}

// ---------------------------------------------------------------------------
// subscriptions 表に同じ契約の行を2つ作らない
// ---------------------------------------------------------------------------

/** 使う分だけの Supabase クライアントの形（テストで偽物に差し替える） */
export interface SubscriptionRowsDb {
  from(table: string): {
    select(columns: string): {
      eq(column: string, value: unknown): {
        eq(column: string, value: unknown): {
          limit(count: number): PromiseLike<{ data: unknown[] | null; error: unknown }>;
        };
      };
    };
    insert(row: Record<string, unknown>): PromiseLike<{ error: unknown }>;
  };
}

export interface SubscriptionRowInput {
  user_id: string;
  stripe_subscription_id: string;
  start_timestamp: string;
  end_timestamp: string;
  plan_members: boolean;
  environment: string;
}

export type EnsureSubscriptionRowResult =
  | { status: "exists" }
  | { status: "inserted"; checkError?: unknown }
  | { status: "insert_failed"; error: unknown; checkError?: unknown };

/**
 * 同じ契約（stripe_subscription_id + environment）の行が無いときだけ足す。
 * - 確認は limit(1) で件数を見る（すでに2行あっても「ある」と判断できる）
 * - 確認に失敗したら、以前と同じく足しに行く（会員の行の更新は先に終わっているので止めない）
 * - 課金完了と契約の作成はほぼ同時に届くので、両方が「無い」と見て2行になることはまだあり得る。
 *   支払い完了で請求書 ID を書くのをやめたので、2行あっても害はない。
 */
export async function ensureSubscriptionRow(
  db: SubscriptionRowsDb,
  row: SubscriptionRowInput
): Promise<EnsureSubscriptionRowResult> {
  let checkError: unknown = undefined;
  try {
    const { data, error } = await db
      .from("subscriptions")
      .select("id")
      .eq("stripe_subscription_id", row.stripe_subscription_id)
      .eq("environment", row.environment)
      .limit(1);
    if (error) {
      checkError = error;
    } else if (Array.isArray(data) && data.length > 0) {
      return { status: "exists" };
    }
  } catch (e) {
    checkError = e;
  }

  const { error } = await db.from("subscriptions").insert({ ...row });
  if (error) return { status: "insert_failed", error, checkError };
  return checkError === undefined ? { status: "inserted" } : { status: "inserted", checkError };
}
