import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  combineEligibility,
  parseStripeCheckResult,
  type AccountDeletionEligibility,
  type StripeCheckResult,
  type SubscriptionRow,
} from "./eligibility";

const CHECK_TIMEOUT_MS = 10_000;

/** Edge Function account-deletion-check を本人のトークンで呼ぶ。失敗はすべて null */
export async function fetchStripeCheck(accessToken: string): Promise<StripeCheckResult | null> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey || !accessToken) return null;

  try {
    const res = await fetch(`${url}/functions/v1/account-deletion-check`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        apikey: anonKey,
        "Content-Type": "application/json",
      },
      body: "{}",
      cache: "no-store",
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
    if (!res.ok) {
      console.warn(`[account-deletion] stripe check failed (status ${res.status})`);
      return null;
    }
    return parseStripeCheckResult(await res.json());
  } catch (err) {
    console.warn(
      `[account-deletion] stripe check threw (${err instanceof Error ? err.name : "unknown"})`,
    );
    return null;
  }
}

const CLOSE_TIMEOUT_MS = 30_000;

/**
 * 削除の直前の Stripe の後始末を、Edge Function account-deletion-cancel に本人のトークンで頼む。
 * 解約予約済みの契約の即時解約と、開いている Checkout の失効。何度呼んでも同じ結果になる。
 * - ok: 後始末が済み、終わっていない契約は無い（このときだけ DB とアカウントを消してよい）
 * - not_allowed: 予約なしの有料などが残っていて、何もしなかった
 * - failed: 失敗・通信エラー・未デプロイ。何が済んだか分からないので、何も消さない
 */
export async function requestStripeClose(
  accessToken: string | null,
): Promise<"ok" | "not_allowed" | "failed"> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey || !accessToken) return "failed";

  try {
    const res = await fetch(`${url}/functions/v1/account-deletion-cancel`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        apikey: anonKey,
        "Content-Type": "application/json",
      },
      body: "{}",
      cache: "no-store",
      signal: AbortSignal.timeout(CLOSE_TIMEOUT_MS),
    });
    const body = (await res.json().catch(() => null)) as { ok?: unknown; error?: unknown } | null;
    if (res.status === 409 && body?.error === "not_allowed") return "not_allowed";
    if (res.ok && body?.ok === true) return "ok";
    console.warn(`[account-deletion] stripe close failed (status ${res.status})`);
    return "failed";
  } catch (err) {
    console.warn(
      `[account-deletion] stripe close threw (${err instanceof Error ? err.name : "unknown"})`,
    );
    return "failed";
  }
}

/** DB の課金行（全環境）を管理者クライアントで読む。失敗は null */
export async function fetchSubscriptionRows(
  admin: SupabaseClient,
  userId: string,
): Promise<SubscriptionRow[] | null> {
  const { data, error } = await admin
    .from("user_subscriptions")
    .select("is_active, cancel_at_period_end, cancel_at, current_period_end")
    .eq("user_id", userId);
  if (error) {
    console.warn(`[account-deletion] subscription read failed (${error.code ?? ""})`);
    return null;
  }
  return (data ?? []) as SubscriptionRow[];
}

export async function checkDeletionEligibility(params: {
  admin: SupabaseClient | null;
  userId: string;
  accessToken: string | null;
}): Promise<AccountDeletionEligibility> {
  const { admin, userId, accessToken } = params;
  if (!admin || !accessToken) return { status: "unknown" };
  const [stripe, rows] = await Promise.all([
    fetchStripeCheck(accessToken),
    fetchSubscriptionRows(admin, userId),
  ]);
  return combineEligibility(stripe, rows);
}
