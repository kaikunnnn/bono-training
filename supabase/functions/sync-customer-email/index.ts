/**
 * sync-customer-email（#388）
 *
 * 会員がメールアドレスを変えたあと、Stripe の顧客メールを新しいアドレスに合わせる。
 *
 * 呼び方は2つ:
 *   1. 会員本人（Authorization: Bearer <会員のアクセストークン>）
 *      呼び出し元: Next.js の /auth/confirm（変更が終わった直後）と /account（合わせ残しがあるとき）
 *      → その会員だけ合わせる
 *   2. 定期実行（Authorization: Bearer <このプロジェクトの secret キー>、body { "mode": "pending" }）
 *      呼び出し元: Next.js の /api/cron/email-change-sync（毎日）
 *      → email_change_events に合わせ残しがある会員を順に合わせる
 *      鍵の値を比べるのではなく、その鍵で管理者用の読み取りができるか（service の権限があるか）で確かめる
 *
 * - メールアドレスはリクエストから受け取らない。Supabase 上の今のメールを使う（他人のアドレスを Stripe に書けないように）
 * - 対象は今の環境（STRIPE_MODE）の、その会員の顧客すべて。同じメールならそのまま（何度呼んでも同じ）
 * - 合わせ終えたら email_change_events の行に印を付ける。失敗したら回数と理由を残す（次の定期実行でやり直す）
 * - ログにメールアドレスは出さない
 * - JWT 検証はゲートウェイでは行わない（config.toml で verify_jwt = false）。新しい secret キーは JWT ではないため。
 *   中で必ず本人か service の権限を確かめる
 */
import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { getSupabaseSecretKey } from "../_shared/supabase-keys.ts";
import { createStripeClient, type StripeEnvironment } from "../_shared/stripe-helpers.ts";
import { type CustomerEmailSyncResult, syncCustomerEmail } from "../_shared/customer-email-sync.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") as string;
const supabase = createClient(SUPABASE_URL, getSupabaseSecretKey());
const ENVIRONMENT = (Deno.env.get("STRIPE_MODE") || "test") as StripeEnvironment;
/** 定期実行1回で扱う会員の上限・あきらめる回数 */
const BATCH_LIMIT = 50;
const MAX_ATTEMPTS = 20;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** この鍵に service の権限があるか（管理者用の読み取りが通るか） */
async function hasServicePrivileges(key: string): Promise<boolean> {
  try {
    const caller = createClient(SUPABASE_URL, key, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { error } = await caller.auth.admin.listUsers({ page: 1, perPage: 1 });
    return !error;
  } catch {
    return false;
  }
}

const stripe = createStripeClient(ENVIRONMENT);

async function syncUser(userId: string, email: string): Promise<CustomerEmailSyncResult> {
  return await syncCustomerEmail(email, {
    listCustomerIds: async () => {
      const [customers, subs] = await Promise.all([
        supabase.from("stripe_customers").select("stripe_customer_id")
          .eq("user_id", userId).eq("environment", ENVIRONMENT),
        supabase.from("user_subscriptions").select("stripe_customer_id")
          .eq("user_id", userId).eq("environment", ENVIRONMENT),
      ]);
      if (customers.error) throw new Error(`stripe_customers: ${customers.error.message}`);
      if (subs.error) throw new Error(`user_subscriptions: ${subs.error.message}`);
      return [
        ...(customers.data ?? []).map((r) => r.stripe_customer_id as string | null),
        ...(subs.data ?? []).map((r) => r.stripe_customer_id as string | null),
      ];
    },
    getCustomer: async (customerId) => {
      try {
        const c = await stripe.customers.retrieve(customerId);
        if ((c as { deleted?: boolean }).deleted) return { email: null, deleted: true };
        return { email: (c as { email: string | null }).email ?? null };
      } catch (e) {
        // 見つからない顧客（消された・別環境の ID）は飛ばす。502 にしない
        if ((e as { code?: string })?.code === "resource_missing") return { email: null, deleted: true };
        throw e;
      }
    },
    updateCustomerEmail: async (customerId, newEmail) => {
      await stripe.customers.update(customerId, { email: newEmail });
    },
  });
}

/** email_change_events の合わせ残しに結果を書く。表が無い環境（移行前）では何もしない */
async function recordResult(
  db: SupabaseClient,
  userId: string,
  result: CustomerEmailSyncResult | null,
  error: string | null,
): Promise<void> {
  const now = new Date().toISOString();
  const { data: pending, error: readError } = await db
    .from("email_change_events")
    .select("id, attempts")
    .eq("user_id", userId)
    .is("stripe_synced_at", null);
  if (readError || !pending || pending.length === 0) return;
  const ok = result !== null && error === null && result.failed.length === 0;
  for (const row of pending as Array<{ id: number; attempts: number }>) {
    await db.from("email_change_events").update(
      ok
        ? { stripe_synced_at: now, last_attempt_at: now, attempts: row.attempts + 1, last_error: null }
        : {
          last_attempt_at: now,
          attempts: row.attempts + 1,
          last_error: (error ?? result?.failed.map((f) => f.reason).join("; ") ?? "unknown").slice(0, 500),
        },
    ).eq("id", row.id);
  }
}

async function processUser(userId: string, email: string) {
  try {
    const result = await syncUser(userId, email);
    await recordResult(supabase, userId, result, null);
    console.log("[sync-customer-email]", JSON.stringify({
      userId,
      environment: ENVIRONMENT,
      updated: result.updated,
      unchanged: result.unchanged,
      skipped: result.skipped,
      failed: result.failed,
    }));
    return { userId, ok: result.failed.length === 0, updated: result.updated.length, failed: result.failed.length };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    await recordResult(supabase, userId, null, message);
    console.error("[sync-customer-email] failed", JSON.stringify({ userId, message }));
    return { userId, ok: false, updated: 0, failed: 1 };
  }
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!token) return json({ error: "no_authorization" }, 401);

  let body: { mode?: string } = {};
  try {
    body = await req.json();
  } catch {
    body = {};
  }

  // 2. 定期実行: 合わせ残しのある会員を順に
  if (body.mode === "pending") {
    if (!(await hasServicePrivileges(token))) return json({ error: "forbidden" }, 403);
    const { data, error } = await supabase
      .from("email_change_events")
      .select("user_id, attempts")
      .is("stripe_synced_at", null)
      .lt("attempts", MAX_ATTEMPTS)
      .order("changed_at", { ascending: true })
      .limit(BATCH_LIMIT * 4);
    if (error) return json({ error: "events_unavailable" }, 500);
    const userIds = [...new Set((data ?? []).map((r) => r.user_id as string))].slice(0, BATCH_LIMIT);
    const results = [];
    for (const userId of userIds) {
      const { data: u, error: uError } = await supabase.auth.admin.getUserById(userId);
      const email = u?.user?.email;
      if (uError || !email) {
        await recordResult(supabase, userId, null, uError?.message ?? "no_email");
        results.push({ userId, ok: false, updated: 0, failed: 1 });
        continue;
      }
      results.push(await processUser(userId, email));
    }
    return json({
      processed: results.length,
      ok: results.filter((r) => r.ok).length,
      failed: results.filter((r) => !r.ok).length,
    });
  }

  // 1. 会員本人
  const { data: { user }, error: userError } = await supabase.auth.getUser(token);
  if (userError || !user) return json({ error: "invalid_token" }, 401);
  if (!user.email) return json({ error: "no_email" }, 400);

  const r = await processUser(user.id, user.email);
  return json({ updated: r.updated, failed: r.failed }, r.ok ? 200 : 502);
});
