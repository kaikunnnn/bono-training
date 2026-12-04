import { DELETE_CONFIRM_TEXT, type AccountDeletionEligibility } from "./eligibility";

/**
 * アカウント削除の受付（rebono #219）。依存を外から渡す形にしてテストできるようにしている。
 *
 * 消す相手は「サーバーで確認したログイン中の本人」だけ。画面から user_id は受け取らない。
 * 課金状態は画面の表示を信用せず、ここでもう一度確認する。
 */

export type DeleteAccountResult =
  | { ok: true }
  | {
      ok: false;
      error: "unauthenticated" | "confirm_mismatch" | "not_eligible" | "check_unavailable" | "failed";
      message: string;
    };

export interface RunAccountDeletionDeps {
  /** 認証サーバーに問い合わせて本人を確かめる（cookie のセッションを鵜呑みにしない） */
  getVerifiedUserId(): Promise<string | null>;
  checkEligibility(userId: string): Promise<AccountDeletionEligibility>;
  deleteData(userId: string): Promise<void>;
  signOut(): Promise<void>;
  /** 削除の記録（いつ・どの user_id・結果）。失敗しても結果は変えない */
  recordOutcome?(userId: string, outcome: "completed" | "failed", failedStep: string | null): Promise<void>;
  /** 失敗を運営に知らせる。失敗しても結果は変えない */
  notifyFailure?(userId: string, failedStep: string): Promise<void>;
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

export async function runAccountDeletion(
  input: { confirmText: string },
  deps: RunAccountDeletionDeps,
): Promise<DeleteAccountResult> {
  const log = deps.log ?? ((m: string) => console.log(m));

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
    return {
      ok: false,
      error: "not_eligible",
      message: "有料プランのご契約が続いているため、削除できません。プランが終わってから削除してください。",
    };
  }

  try {
    await deps.deleteData(userId);
  } catch (err) {
    const step = stepOf(err);
    log(`[account-deletion] failed user=${userId} step=${step}`);
    await quietly(deps.recordOutcome && (() => deps.recordOutcome!(userId, "failed", step)));
    await quietly(deps.notifyFailure && (() => deps.notifyFailure!(userId, step)));
    return {
      ok: false,
      error: "failed",
      message:
        "削除の途中で問題が起きました。もう一度お試しいただくか、お問い合わせください（途中まで消えた情報は元に戻りません）。",
    };
  }

  log(`[account-deletion] completed user=${userId}`);
  await quietly(deps.recordOutcome && (() => deps.recordOutcome!(userId, "completed", null)));
  // 認証ユーザーは消えているので、サインアウトの失敗は無視して cookie だけ確実に消す
  try {
    await deps.signOut();
  } catch {
    // noop
  }
  return { ok: true };
}
