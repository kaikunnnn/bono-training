import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

/**
 * email_change_events（#388）の読み書き。service_role だけが読み書きできる表なので、サーバーでだけ使う。
 * 表がまだ無い環境（移行前）では、読み取りは「無い」として扱い、例外を投げない。
 */

export interface EmailChangeEventRow {
  id: number;
  user_id: string;
  old_email: string | null;
  new_email: string | null;
  changed_at: string;
  stripe_synced_at: string | null;
  attempts: number;
  last_error: string | null;
}

function serviceClient(): SupabaseClient | null {
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

/** この会員に、Stripe へ合わせ残しの変更があるか（読めなければ false） */
export async function hasPendingStripeEmailSync(userId: string): Promise<boolean> {
  const db = serviceClient();
  if (!db) return false;
  try {
    const { count, error } = await db
      .from("email_change_events")
      .select("id", { count: "exact", head: true })
      .eq("user_id", userId)
      .is("stripe_synced_at", null);
    return !error && (count ?? 0) > 0;
  } catch {
    return false;
  }
}

/** オーナーにまだ知らせていない変更（古い順・最大100件）。読めなければ null */
export async function listUnnotifiedEmailChanges(): Promise<EmailChangeEventRow[] | null> {
  const db = serviceClient();
  if (!db) return null;
  const { data, error } = await db
    .from("email_change_events")
    .select("id, user_id, old_email, new_email, changed_at, stripe_synced_at, attempts, last_error")
    .is("owner_notified_at", null)
    .order("changed_at", { ascending: true })
    .limit(100);
  if (error) return null;
  return (data ?? []) as EmailChangeEventRow[];
}

/** Stripe へ合わせられないまま残っている変更（古い順・最大100件）。読めなければ null */
export async function listUnsyncedEmailChanges(): Promise<EmailChangeEventRow[] | null> {
  const db = serviceClient();
  if (!db) return null;
  const { data, error } = await db
    .from("email_change_events")
    .select("id, user_id, old_email, new_email, changed_at, stripe_synced_at, attempts, last_error")
    .is("stripe_synced_at", null)
    .order("changed_at", { ascending: true })
    .limit(100);
  if (error) return null;
  return (data ?? []) as EmailChangeEventRow[];
}

export async function markOwnerNotified(ids: number[]): Promise<void> {
  const db = serviceClient();
  if (!db || ids.length === 0) return;
  await db
    .from("email_change_events")
    .update({ owner_notified_at: new Date().toISOString() })
    .in("id", ids);
}
