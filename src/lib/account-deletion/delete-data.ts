import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { WITHDRAWN_USER_NAME } from "./eligibility";

/**
 * 会員1人分のデータを消す（rebono #219）。管理者クライアントで動く。
 *
 * 順番: 下ごしらえ（Sanity の設定・読み取り・書き込みの dryRun、Storage の読み取り。ここで止まれば何も
 * 変えていない）→ 掲示板コメントの匿名化 → Sanity の投稿の匿名化 → Storage のアバター → 外部キーで止まる表・
 * 外部キーの無い表の行 → auth.users（残りの表は外部キーの CASCADE / SET NULL で一緒に処理される）。
 * コメントを最初にするのは、マイグレーション 20261204000000（user_id を NULL 可にする）が未適用の DB では
 * user_id = NULL の書き込みが NOT NULL 違反で失敗し、何も変えずに止まるようにするため（未適用のまま
 * auth.users を消すと、古い CASCADE でコメントが消えてしまう）。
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

export async function deleteAccountData(
  target: DeleteAccountTarget,
  deps: DeleteAccountDeps,
): Promise<void> {
  const { admin, sanity } = deps;
  const { userId } = target;
  if (!userId) throw new AccountDeletionError("input");

  // 0) 下ごしらえ。ここまでは何も変えない（失敗したらそのまま止まる）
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
  if (files && files.length > 0) {
    const { error: removeError } = await admin.storage
      .from(AVATAR_BUCKET)
      .remove(files.map((f) => `${userId}/${f.name}`));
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
