import "server-only";

/**
 * 「BONOを最初に知ったのはどこですか」（rebono issue #389）の DB 読み書き（service_role）。
 * テーブル: supabase/migrations/20261212000000_create_first_heard_answers.sql
 *
 * - どの関数も例外を投げない（記録の失敗で入会直後の画面を止めない）
 * - テーブルが無い・書けないときは「出さない」（保存できない質問は聞かない）
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { getAcquisitionClient } from "./store";
import {
  FIRST_HEARD_ANSWER_WINDOW_MS,
  type FirstHeardAnswer,
} from "./first-heard-utils";

export const FIRST_HEARD_TABLE = "first_heard_answers";

function warn(what: string, err: unknown): void {
  const code =
    err && typeof err === "object" && "code" in err ? String((err as { code: unknown }).code) : "";
  console.warn(`[first-heard] ${what} failed${code ? ` (${code})` : ""}`);
}

/**
 * 質問を出す前に1行作る。新しく作れたときだけ true（= 今回出してよい）。
 * 既に行がある人（答えた人・前に出して答えなかった人）は false。
 */
export async function claimFirstHeardQuestion(
  userId: string,
  optionOrder: FirstHeardAnswer[],
  client: SupabaseClient | null = getAcquisitionClient()
): Promise<boolean> {
  if (!client) return false;
  try {
    const { data, error } = await client
      .from(FIRST_HEARD_TABLE)
      .upsert(
        { user_id: userId, option_order: optionOrder },
        { onConflict: "user_id", ignoreDuplicates: true }
      )
      .select("id");
    if (error) throw error;
    return Array.isArray(data) && data.length > 0;
  } catch (err) {
    warn(`claim ${FIRST_HEARD_TABLE}`, err);
    return false;
  }
}

/**
 * 答えを入れる。出してから一定時間内だけ（同じ画面の中での選び直しは上書き）。
 */
export async function saveFirstHeardAnswer(
  userId: string,
  answer: FirstHeardAnswer,
  client: SupabaseClient | null = getAcquisitionClient(),
  now: Date = new Date()
): Promise<boolean> {
  if (!client) return false;
  try {
    const since = new Date(now.getTime() - FIRST_HEARD_ANSWER_WINDOW_MS).toISOString();
    const { data, error } = await client
      .from(FIRST_HEARD_TABLE)
      .update({ answer, answered_at: now.toISOString() })
      .eq("user_id", userId)
      .gte("shown_at", since)
      .select("id");
    if (error) throw error;
    return Array.isArray(data) && data.length > 0;
  } catch (err) {
    warn(`update ${FIRST_HEARD_TABLE}`, err);
    return false;
  }
}
