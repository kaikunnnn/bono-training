import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * S3-B: 認証確定後、既存Stripe契約を link-stripe-subscription Edge Function で
 * 自動リンクする（旧サイト契約者の新メール/新規登録対策）。
 * best-effort: Stripe API 呼び出しの失敗がサインアップ/ログイン体験を壊さないよう、
 * 例外は握りつぶしてログのみに留める。
 *
 * メールアドレスで契約を名寄せするため、「メールの持ち主だと確かめられた直後」
 * （/auth/callback のコード交換、/auth/confirm のトークン確認、登録時の確認コード入力）にだけ呼ぶ。
 */
export async function linkExistingStripeSubscriptionBestEffort(
  supabase: SupabaseClient,
  source: string
): Promise<void> {
  try {
    const {
      data: { session },
    } = await supabase.auth.getSession();
    if (!session?.access_token) return;

    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    if (!supabaseUrl) return;

    await fetch(`${supabaseUrl}/functions/v1/link-stripe-subscription`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${session.access_token}`,
      },
      body: JSON.stringify({}),
    });
  } catch (err) {
    // best-effort: ログのみ
    console.error(`[${source}] link-stripe-subscription 呼び出し失敗:`, err);
  }
}
