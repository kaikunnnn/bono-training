import "server-only";

/**
 * 新規課金の原因が分かる記録（rebono issue #378）の DB 書き込み（service_role）。
 * テーブル: supabase/migrations/20261203000000_create_acquisition_records.sql
 *
 * - どの関数も例外を投げない（記録の失敗で登録・決済を止めない）。結果は boolean
 * - 未ログインでも書ける口（登録の失敗）は、直近1時間の行数で上限を掛ける
 * - 決済ボタンの記録は、同じ人の10分以内の2回目を書かない（連打・再試行）
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type {
  AcquisitionTouchRow,
  SignupFailureReason,
  SignupFailureStage,
} from "./acquisition-utils";

export const TOUCHES_TABLE = "acquisition_touches";
export const FAILURES_TABLE = "signup_failures";

/** 登録の失敗: 直近1時間にこの行数を超えたら書かない（乱用で DB を埋めさせない） */
export const SIGNUP_FAILURE_HOURLY_CAP = 300;
/** 決済ボタン: 同じ人のこの時間内の2回目は書かない */
export const CHECKOUT_DEDUP_MS = 10 * 60 * 1000;

let cached: SupabaseClient | null | undefined;

export function getAcquisitionClient(): SupabaseClient | null {
  if (cached !== undefined) return cached;
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  cached =
    url && key
      ? createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })
      : null;
  return cached;
}

function warn(what: string, err: unknown): void {
  // 個人情報は出さない（テーブル名とエラーコードだけ）
  const code =
    err && typeof err === "object" && "code" in err ? String((err as { code: unknown }).code) : "";
  console.warn(`[acquisition] ${what} failed${code ? ` (${code})` : ""}`);
}

export async function insertAcquisitionTouch(
  row: AcquisitionTouchRow,
  client: SupabaseClient | null = getAcquisitionClient(),
  now: Date = new Date()
): Promise<boolean> {
  if (!client) return false;
  try {
    if (row.event === "checkout_start") {
      const since = new Date(now.getTime() - CHECKOUT_DEDUP_MS).toISOString();
      const { count, error } = await client
        .from(TOUCHES_TABLE)
        .select("id", { count: "exact", head: true })
        .eq("user_id", row.user_id)
        .eq("event", "checkout_start")
        .gte("created_at", since);
      if (error) throw error;
      if ((count ?? 0) > 0) return false;
    }
    const { error } = await client.from(TOUCHES_TABLE).insert(row);
    if (error) throw error;
    return true;
  } catch (err) {
    warn(`insert ${TOUCHES_TABLE}`, err);
    return false;
  }
}

export interface SignupFailureInput {
  reason: SignupFailureReason;
  stage: SignupFailureStage;
  attemptId: string | null;
  hasPlan: boolean;
}

export async function insertSignupFailure(
  input: SignupFailureInput,
  client: SupabaseClient | null = getAcquisitionClient(),
  now: Date = new Date()
): Promise<boolean> {
  if (!client) return false;
  try {
    const since = new Date(now.getTime() - 60 * 60 * 1000).toISOString();
    const { count, error: countError } = await client
      .from(FAILURES_TABLE)
      .select("id", { count: "exact", head: true })
      .gte("occurred_at", since);
    if (countError) throw countError;
    if ((count ?? 0) >= SIGNUP_FAILURE_HOURLY_CAP) return false;

    // 同じ試行・同じ理由は1行（同じ人が同じ失敗を繰り返しても人数がふくらまない）
    if (input.attemptId) {
      const { count: dup, error: dupError } = await client
        .from(FAILURES_TABLE)
        .select("id", { count: "exact", head: true })
        .eq("attempt_id", input.attemptId)
        .eq("reason", input.reason);
      if (dupError) throw dupError;
      if ((dup ?? 0) > 0) return false;
    }

    const { error } = await client.from(FAILURES_TABLE).insert({
      reason: input.reason,
      stage: input.stage,
      attempt_id: input.attemptId,
      has_plan: input.hasPlan,
    });
    if (error) throw error;
    return true;
  } catch (err) {
    warn(`insert ${FAILURES_TABLE}`, err);
    return false;
  }
}
