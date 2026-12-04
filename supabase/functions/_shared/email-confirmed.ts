/**
 * メールアドレスの確認が済んでいるか（Stripe 契約・顧客をメールで紐づける前の守り）。
 *
 * メールで名寄せする処理（link-stripe-subscription / create-checkout の顧客解決 /
 * stripe-webhook のメール名寄せ）は、確認済みのアカウントにだけ紐づける。
 * Supabase の「Confirm email」設定に関係なく、ここで二重に守る（rebono #385）。
 *
 * 外部 import を持たない（deno test をオフラインで回すため）。
 */
export interface EmailConfirmableUser {
  email_confirmed_at?: string | null;
}

export function isEmailConfirmed(user: EmailConfirmableUser | null | undefined): boolean {
  return typeof user?.email_confirmed_at === "string" && user.email_confirmed_at.length > 0;
}
