import "server-only";

/**
 * メールアドレス変更が終わった直後に、Stripe の顧客メールを合わせる（#388）。
 * Edge Function `sync-customer-email` を会員のアクセストークンで呼ぶ（Next.js 側に Stripe の鍵を置かない）。
 * 失敗しても例外は投げず、結果だけ返す（確認画面への移動は止めない。呼ぶ側が通知する）。
 */
export async function syncStripeCustomerEmail(
  accessToken: string,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const base = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!base) return { ok: false, message: "NEXT_PUBLIC_SUPABASE_URL is not set" };
  try {
    const res = await fetch(`${base}/functions/v1/sync-customer-email`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
      },
      body: "{}",
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) return { ok: true };
    const text = await res.text().catch(() => "");
    return { ok: false, message: `sync-customer-email ${res.status} ${text.slice(0, 200)}` };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
}
