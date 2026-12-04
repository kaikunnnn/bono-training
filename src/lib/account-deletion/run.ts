import { DELETE_CONFIRM_TEXT, type AccountDeletionEligibility } from "./eligibility";

/**
 * アカウント削除の受付（rebono #219）。依存を外から渡す形にしてテストできるようにしている。
 *
 * 消す相手は「サーバーで確認したログイン中の本人」だけ。画面から user_id は受け取らない。
 * 課金状態は画面の表示を信用せず、ここでもう一度確認する。
 *
 * 順番（rebono #219・2026-12-04 オーナー決定）:
 * 1. 本人確認 → 確認の文字 → 課金状態
 * 2. 解約予約済み（cancel_required）なら「残り期間が無くなり、返金されない」への同意が必要
 * 3. 事前確認（何も変えない）: DB のマイグレーション・Sanity の dryRun・Storage の読み取り。
 *    取り消せない Stripe の即時解約より前に済ませる。失敗したら、契約にもデータにも触れずに止める
 * 4. Stripe の後始末（解約予約済みの契約の即時解約・開いている Checkout の失効）。Edge Function が
 *    Stripe を読み直して行う。成功を確かめられなければ、何も消さずに止める
 * 5. DB とアカウントを消す。ここで失敗したら、契約を解約済みかどうかを記録・知らせ・会員向けの文言に出す
 */

export type DeleteAccountResult =
  | { ok: true }
  | {
      ok: false;
      error:
        | "unauthenticated"
        | "confirm_mismatch"
        | "consent_required"
        | "not_eligible"
        | "check_unavailable"
        | "prepare_failed"
        | "stripe_failed"
        | "needs_support"
        | "failed";
      message: string;
    };

/**
 * Stripe の後始末の結果
 * - ok: 済んだ。canceledSubscriptionIds は今回即時解約した契約
 * - not_allowed: 予約なしの有料などが残っていて、何もしなかった
 * - consent_required: 解約する契約があるのに同意が届いていない。何もしなかった
 * - conflict: 同じメールの顧客が別の会員に紐づいている。何もしなかった（運営が確認する）
 * - needs_support: メールアドレスだけで見つかった（この会員に紐づいていない）顧客に解約予約済みの契約がある。
 *   本人のものと確かめられないので解約せず、何もしなかった（お問い合わせに案内し、運営が確認する）
 * - failed: 失敗・確かめられない
 */
export type StripeCloseResult =
  | { status: "ok"; canceledSubscriptionIds: string[] }
  | { status: "not_allowed" | "consent_required" | "conflict" | "needs_support" | "failed" };

export interface DeletionEventDetails {
  /** 削除のために即時解約した Stripe の契約ID */
  canceledSubscriptionIds?: string[];
}

export interface RunAccountDeletionDeps {
  /** 認証サーバーに問い合わせて本人を確かめる（cookie のセッションを鵜呑みにしない） */
  getVerifiedUserId(): Promise<string | null>;
  checkEligibility(userId: string): Promise<AccountDeletionEligibility>;
  /** 事前確認（何も変えない）。通らなければ例外（.step に手順名） */
  prepareData(userId: string): Promise<unknown>;
  /** 削除の直前の Stripe の後始末（account-deletion-cancel）。ok のときだけ DB とアカウントを消す */
  closeStripe(userId: string, options: { acceptForfeit: boolean }): Promise<StripeCloseResult>;
  /** prepared は prepareData の戻り値 */
  deleteData(userId: string, prepared: unknown): Promise<void>;
  signOut(): Promise<void>;
  /** 削除の記録（いつ・どの user_id・結果・解約した契約）。失敗しても結果は変えない */
  recordOutcome?(
    userId: string,
    outcome: "completed" | "failed",
    failedStep: string | null,
    details?: DeletionEventDetails,
  ): Promise<void>;
  /** 失敗を運営に知らせる。失敗しても結果は変えない */
  notifyFailure?(userId: string, failedStep: string, details?: DeletionEventDetails): Promise<void>;
  log?(message: string): void;
}

/** delete-data の AccountDeletionError.step（それ以外の例外は unknown） */
function stepOf(err: unknown): string {
  const step = err && typeof err === "object" && "step" in err ? (err as { step: unknown }).step : null;
  return typeof step === "string" && step.length > 0 ? step.slice(0, 100) : "unknown";
}

async function quietly(fn: (() => Promise<void>) | undefined): Promise<void> {
  if (!fn) return;
  try {
    await fn();
  } catch {
    // 記録・知らせの失敗で削除の結果は変えない
  }
}

const NOT_ELIGIBLE_MESSAGE =
  "有料プランのご契約が続いているため、削除できません。先にプランを解約してください。";

const NEEDS_SUPPORT_MESSAGE =
  "ご契約の確認が必要なため、削除していません（ご契約もそのままです）。お手数ですが、お問い合わせください。";

export async function runAccountDeletion(
  input: { confirmText: string; acceptForfeit?: boolean },
  deps: RunAccountDeletionDeps,
): Promise<DeleteAccountResult> {
  const log = deps.log ?? ((m: string) => console.log(m));
  const acceptForfeit = input.acceptForfeit === true;

  const fail = async (
    userId: string,
    step: string,
    details: DeletionEventDetails | undefined,
  ): Promise<void> => {
    log(`[account-deletion] failed user=${userId} step=${step}`);
    await quietly(deps.recordOutcome && (() => deps.recordOutcome!(userId, "failed", step, details)));
    await quietly(deps.notifyFailure && (() => deps.notifyFailure!(userId, step, details)));
  };

  const userId = await deps.getVerifiedUserId();
  if (!userId) {
    return { ok: false, error: "unauthenticated", message: "ログインし直してから、もう一度お試しください。" };
  }

  if ((input.confirmText ?? "").trim() !== DELETE_CONFIRM_TEXT) {
    return {
      ok: false,
      error: "confirm_mismatch",
      message: `確認のため「${DELETE_CONFIRM_TEXT}」と入力してください。`,
    };
  }

  const eligibility = await deps.checkEligibility(userId);
  if (eligibility.status === "unknown") {
    log(`[account-deletion] blocked: check unavailable user=${userId}`);
    return {
      ok: false,
      error: "check_unavailable",
      message:
        "ご契約の状態を確認できなかったため、削除できませんでした。時間をおいてもう一度お試しいただくか、お問い合わせください。",
    };
  }
  if (eligibility.status === "blocked") {
    log(`[account-deletion] blocked: ${eligibility.reason} user=${userId}`);
    if (eligibility.needsContact) {
      await fail(userId, "stripe_needs_support", undefined);
      return { ok: false, error: "needs_support", message: NEEDS_SUPPORT_MESSAGE };
    }
    return { ok: false, error: "not_eligible", message: NOT_ELIGIBLE_MESSAGE };
  }
  if (eligibility.status === "cancel_required" && !acceptForfeit) {
    return {
      ok: false,
      error: "consent_required",
      message: "残りのご利用期間が無くなり、返金されないことを確認のうえ、チェックを入れてください。",
    };
  }

  // 事前確認（何も変えない）。取り消せない即時解約より前に済ませる
  let prepared: unknown;
  try {
    prepared = await deps.prepareData(userId);
  } catch (err) {
    await fail(userId, `prepare:${stepOf(err)}`, undefined);
    return {
      ok: false,
      error: "prepare_failed",
      message:
        "削除の準備で問題が起きたため、削除していません（ご契約もそのままです）。時間をおいてもう一度お試しいただくか、お問い合わせください。",
    };
  }

  // Stripe の後始末。成功を確かめられたときだけ先へ進む（失敗したら何も消さない）
  let close: StripeCloseResult;
  try {
    close = await deps.closeStripe(userId, { acceptForfeit });
  } catch {
    close = { status: "failed" };
  }
  if (close.status === "not_allowed") {
    log(`[account-deletion] blocked at stripe close user=${userId}`);
    return { ok: false, error: "not_eligible", message: NOT_ELIGIBLE_MESSAGE };
  }
  if (close.status === "consent_required") {
    return {
      ok: false,
      error: "consent_required",
      message:
        "ご契約の状態が変わりました。ページを開き直し、残りのご利用期間と返金についての確認にチェックを入れてください。",
    };
  }
  if (close.status === "needs_support") {
    await fail(userId, "stripe_needs_support", undefined);
    return { ok: false, error: "needs_support", message: NEEDS_SUPPORT_MESSAGE };
  }
  if (close.status !== "ok") {
    await fail(userId, close.status === "conflict" ? "stripe_customer_conflict" : "stripe_close", undefined);
    return {
      ok: false,
      error: "stripe_failed",
      message:
        "ご契約の確認・解約の処理を終えられなかったため、アカウントは削除していません。時間をおいてもう一度お試しいただくか、お問い合わせください。",
    };
  }
  const canceled = close.canceledSubscriptionIds;
  const details: DeletionEventDetails | undefined =
    canceled.length > 0 ? { canceledSubscriptionIds: canceled } : undefined;

  try {
    await deps.deleteData(userId, prepared);
  } catch (err) {
    await fail(userId, stepOf(err), details);
    return {
      ok: false,
      error: "failed",
      message:
        canceled.length > 0
          ? "ご契約の解約は完了しました（これ以上の請求はありません）が、アカウントの削除の途中で問題が起きました。もう一度お試しいただくか、お問い合わせください（途中まで消えた情報は元に戻りません）。"
          : "削除の途中で問題が起きました。もう一度お試しいただくか、お問い合わせください（途中まで消えた情報は元に戻りません）。",
    };
  }

  log(`[account-deletion] completed user=${userId}`);
  await quietly(deps.recordOutcome && (() => deps.recordOutcome!(userId, "completed", null, details)));
  // 認証ユーザーは消えているので、サインアウトの失敗は無視して cookie だけ確実に消す
  try {
    await deps.signOut();
  } catch {
    // noop
  }
  return { ok: true };
}
