"use server";

import { cookies } from "next/headers";
import { revalidatePath, revalidateTag } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { checkDeletionEligibility, requestStripeClose } from "@/lib/account-deletion/check";
import {
  deleteAccountData,
  prepareAccountDeletion,
  type PreparedAccountDeletion,
} from "@/lib/account-deletion/delete-data";
import { createSanityAnonymizer } from "@/lib/account-deletion/sanity";
import { notifyDeletionFailure, recordDeletionEvent } from "@/lib/account-deletion/ops";
import { runAccountDeletion, type DeleteAccountResult } from "@/lib/account-deletion/run";

/**
 * アカウント削除（rebono #219）。ログイン中の本人だけを消す。引数に user_id は取らない。
 * acceptForfeit: 解約予約済みの人が「残り期間が無くなり、返金されない」ことに同意したか
 */
export async function deleteAccount(
  confirmText: string,
  acceptForfeit = false,
): Promise<DeleteAccountResult> {
  const supabase = await createClient();
  const admin = createAdminClient();
  // 認証サーバーで確かめた本人（getVerifiedUserId で入る）。メールはログに出さない
  let verifiedEmail: string | null = null;

  const accessToken = async () => (await supabase.auth.getSession()).data.session?.access_token ?? null;

  const result = await runAccountDeletion(
    { confirmText, acceptForfeit: acceptForfeit === true },
    {
      async getVerifiedUserId() {
        // getUser は認証サーバーへ問い合わせる（cookie の中身をそのまま信じない）
        const { data, error } = await supabase.auth.getUser();
        if (error || !data.user) return null;
        verifiedEmail = data.user.email ?? null;
        return data.user.id;
      },
      async checkEligibility(userId) {
        return checkDeletionEligibility({ admin, userId, accessToken: await accessToken() });
      },
      // Edge Function がトークンの本人を確かめて、その人の Stripe だけを後始末する
      async closeStripe(_userId, { acceptForfeit }) {
        return requestStripeClose(await accessToken(), acceptForfeit);
      },
      async prepareData(userId) {
        if (!admin) throw new Error("admin client is not configured");
        return prepareAccountDeletion(
          { userId, email: verifiedEmail },
          { admin, sanity: createSanityAnonymizer() },
        );
      },
      async deleteData(userId, prepared) {
        if (!admin) throw new Error("admin client is not configured");
        await deleteAccountData(
          { userId, email: verifiedEmail },
          { admin, sanity: createSanityAnonymizer() },
          prepared as PreparedAccountDeletion,
        );
      },
      recordOutcome: (userId, outcome, failedStep, details) =>
        recordDeletionEvent(admin, userId, outcome, failedStep, details),
      notifyFailure: notifyDeletionFailure,
      async signOut() {
        await supabase.auth.signOut({ scope: "local" }).catch(() => undefined);
        // 認証ユーザーが消えた後はサインアウトが失敗することがあるので、Supabase の cookie を直接消す
        const store = await cookies();
        for (const c of store.getAll()) {
          if (c.name.startsWith("sb-")) store.delete(c.name);
        }
      },
    },
  );

  if (result.ok) {
    revalidatePath("/", "layout");
    // 掲示板の一覧・詳細に残った名前・アイコンを消す（プロフィール変更の伝播と同じ）
    revalidatePath("/questions");
    revalidateTag("questions", "max");
  }
  return result;
}
