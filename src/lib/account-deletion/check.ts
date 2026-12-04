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
