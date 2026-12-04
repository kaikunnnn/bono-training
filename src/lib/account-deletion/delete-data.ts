import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { WITHDRAWN_USER_NAME } from "./eligibility";

/**
 * 会員1人分のデータを消す（rebono #219）。管理者クライアントで動く。
 *
 * 2段に分かれている:
 * - prepareAccountDeletion（事前確認・何も変えない）: DB のマイグレーションが当たっているか
 *   （account_deletion_schema_ready）、Sanity の設定・読み取り・書き込みの dryRun、Storage の読み取り。
 *   取り消せない Stripe の即時解約より前に呼ぶ（run.ts）。ここで止まれば、契約にもデータにも触れていない
 * - deleteAccountData（消す）: 事前確認の結果を受け取って、
 * 掲示板コメントの匿名化 → Sanity の投稿の匿名化 → Storage のアバター → 外部キーで止まる表・
 * 外部キーの無い表の行 → auth.users（残りの表は外部キーの CASCADE / SET NULL で一緒に処理される）。
 * マイグレーション 20261204000000（user_id を NULL 可・SET NULL）が未適用なら、事前確認の schema_check で
 * 止まる（未適用のまま auth.users を消すと、古い CASCADE でコメントが消えてしまう）。念のため、消す段でも
 * コメントの匿名化を最初にしている（未適用なら NOT NULL 違反で、それ以上は何も変えずに止まる）。
 * auth.users を最後にするのは、途中で失敗しても本人がもう一度やり直せるようにするため。
 * どの段階も、もう一度実行して同じ結果になる（やり直し可能）。
 *
 * 消すもの・残すものの一覧は rebono/issues/219_アカウント削除機能_設定画面.md と PR 説明にある。
 */

/** auth.users の削除を止める（外部キーが NO ACTION）表と、外部キーが無く残ってしまう表 */
export const EXPLICIT_DELETE_TABLES = [
  "ai_chat_usage",
  "cancel_reservation_events",
  "member_mail_consult_bookings",
  "user_subscriptions",
  "subscriptions",
  "stripe_customers",
] as const;

/** 本番にだけある表（マイグレーションに無い）。ローカル等で無ければ飛ばす */
const OPTIONAL_TABLES = new Set<string>(["cancel_reservation_events"]);

export const AVATAR_BUCKET = "avatars";

export interface SanityAnonymizer {
  /**
   * 下ごしらえ: 設定・読み取り・書き込み（dryRun）が通るかを、何も変えずに確かめる。
   * 返した commit で、本人の質問・アウトプットから名前・アイコン・メール・userId を消す
   */
  prepare(userId: string): Promise<{ commit(): Promise<void> }>;
}

export interface DeleteAccountTarget {
  userId: string;
  /** 認証サーバーで確かめた本人のメール。メールだけで記録された行（相談予約）を消すのに使う */
  email: string | null;
}

export interface DeleteAccountDeps {
  admin: SupabaseClient;
  sanity: SanityAnonymizer;
}

export class AccountDeletionError extends Error {
  constructor(public readonly step: string, cause?: unknown) {
    const code =
      cause && typeof cause === "object" && "code" in cause
        ? String((cause as { code: unknown }).code)
        : "";
    super(`account deletion failed at ${step}${code ? ` (${code})` : ""}`);
    this.name = "AccountDeletionError";
  }
}

function isMissingTable(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  return error.code === "PGRST205" || error.code === "42P01";
}

/** 事前確認の結果。deleteAccountData に渡す */
export interface PreparedAccountDeletion {
  userId: string;
  sanityCommit: () => Promise<void>;
  /** avatars/{uid}/ の中のファイル名 */
  avatarFiles: string[];
}

/**
 * 事前確認（何も変えない）。どれかが通らなければ AccountDeletionError を投げる。
 * - schema_check: マイグレーション 20261204000000 / 20261204000100 が当たっているか
 * - sanity_prepare: Sanity の書き込み用の設定・読み取り・書き込みの dryRun
 * - storage_list: プロフィール画像の一覧
 */
export async function prepareAccountDeletion(
  target: DeleteAccountTarget,
  deps: DeleteAccountDeps,
): Promise<PreparedAccountDeletion> {
  const { admin, sanity } = deps;
  const { userId } = target;
  if (!userId) throw new AccountDeletionError("input");

  const { data: ready, error: readyError } = await admin.rpc("account_deletion_schema_ready");
  if (readyError || ready !== true) throw new AccountDeletionError("schema_check", readyError);

  let sanityCommit: () => Promise<void>;
  try {
    sanityCommit = (await sanity.prepare(userId)).commit;
  } catch (err) {
    throw new AccountDeletionError("sanity_prepare", err);
  }

  const { data: files, error: listError } = await admin.storage
    .from(AVATAR_BUCKET)
    .list(userId, { limit: 1000 });
  if (listError) throw new AccountDeletionError("storage_list", listError);

  return { userId, sanityCommit, avatarFiles: (files ?? []).map((f) => f.name) };
}

/**
 * 消す。prepared を渡さなければ、ここで事前確認もする（テスト・手作業でのやり直し用）
 */
export async function deleteAccountData(
  target: DeleteAccountTarget,
  deps: DeleteAccountDeps,
  prepared?: PreparedAccountDeletion,
): Promise<void> {
  const { admin } = deps;
  const { userId } = target;
  if (!userId) throw new AccountDeletionError("input");
  const ready = prepared ?? (await prepareAccountDeletion(target, deps));
  if (ready.userId !== userId) throw new AccountDeletionError("input");
  const { sanityCommit, avatarFiles } = ready;

  // 1) 掲示板コメント: 残して、名前・アイコン・user_id を外す（決定6）
  const { error: commentError } = await admin
    .from("question_comments")
    .update({ user_id: null, author_name: WITHDRAWN_USER_NAME, author_avatar_url: null })
    .eq("user_id", userId);
  if (commentError) throw new AccountDeletionError("question_comments", commentError);

  // 1b) 他の人が受け取った通知: 行は残し、差出人の名前・アイコンを消す（作成時の写しが残るため）。
  //     actor_id は auth.users の削除で SET NULL になるので、本人の行を探せるのは削除の前だけ。
  //     payload は質問タイトルとコメント本文の抜粋だけで、名前・アイコンは入らない（notifications-create.ts）
  const { error: notificationError } = await admin
    .from("notifications")
    .update({ actor_name: WITHDRAWN_USER_NAME, actor_avatar_url: null })
    .eq("actor_id", userId);
  if (notificationError) throw new AccountDeletionError("notifications_actor", notificationError);

  // 2) Sanity: 質問は残し、投稿者を「退会したユーザー」に。アウトプットはメール等を消す
  try {
    await sanityCommit();
  } catch (err) {
    throw new AccountDeletionError("sanity", err);
  }

  // 3) Storage: プロフィール画像（avatars/{uid}/）。質問・コメントの添付画像は投稿と一緒に残す
  if (avatarFiles.length > 0) {
    const { error: removeError } = await admin.storage
      .from(AVATAR_BUCKET)
      .remove(avatarFiles.map((name) => `${userId}/${name}`));
    if (removeError) throw new AccountDeletionError("storage_remove", removeError);
  }

  // 4) 外部キーで止まる表・外部キーの無い表
  for (const table of EXPLICIT_DELETE_TABLES) {
    const { error } = await admin.from(table).delete().eq("user_id", userId);
    if (error && !(OPTIONAL_TABLES.has(table) && isMissingTable(error))) {
      throw new AccountDeletionError(table, error);
    }
  }
  // 相談予約は、会員と突き合わせる前のメールだけの行もあるので、メールでも消す
  const email = target.email?.trim().toLowerCase();
  if (email) {
    const { error } = await admin
      .from("member_mail_consult_bookings")
      .delete()
      .eq("attendee_email", email);
    if (error) throw new AccountDeletionError("member_mail_consult_bookings_email", error);
  }

  // 5) 認証ユーザー本体（セッション・リフレッシュトークンも消える）。もう無ければ成功扱い
  const { error: authError } = await admin.auth.admin.deleteUser(userId);
  if (authError && authError.status !== 404) {
    throw new AccountDeletionError("auth_user", authError);
  }
}
