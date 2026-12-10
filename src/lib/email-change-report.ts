/**
 * メールアドレス変更（#388）のオーナー向け報告の文面。純粋関数のみ。
 * 送り先・送り方は src/app/api/cron/email-change-sync/route.ts。
 * 名前・アドレスはオーナーの DM にだけ出し、運用チャンネルには件数だけ出す。
 */

export interface EmailChangeReportRow {
  user_id: string;
  old_email: string | null;
  new_email: string | null;
  changed_at: string;
  stripe_synced_at: string | null;
  attempts: number;
}

function day(iso: string): string {
  // 日本時間の M/D
  const d = new Date(new Date(iso).getTime() + 9 * 60 * 60 * 1000);
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
}

/** DM 用（アドレスつき） */
export function renderEmailChangeDm(changed: EmailChangeReportRow[], unsynced: EmailChangeReportRow[]): string | null {
  const parts: string[] = [];
  if (changed.length > 0) {
    parts.push(
      `:email: *会員がメールアドレスを変えました*（${changed.length}件）\n` +
        changed
          .map((r) => `・${day(r.changed_at)} ${r.old_email ?? "?"} → ${r.new_email ?? "?"}${r.stripe_synced_at ? "" : "（Stripe はまだ古いまま）"}`)
          .join("\n") +
        "\n連絡済みの一覧（contacted.json）に古いアドレスがあれば、新しいアドレスに直してください。",
    );
  }
  if (unsynced.length > 0) {
    parts.push(
      `:warning: *Stripe の顧客メールを合わせられていない会員*（${unsynced.length}件。毎日やり直しています）\n` +
        unsynced
          .map(
            (r) =>
              `・${day(r.changed_at)} ${r.new_email ?? "?"}（user_id ${r.user_id}${r.attempts > 0 ? `、${r.attempts}回失敗` : "、同期の仕組みに届いていません"}）`,
          )
          .join("\n") +
        "\nStripe ダッシュボードでこの会員の顧客メールを新しいアドレスに直してください。",
    );
  }
  return parts.length > 0 ? parts.join("\n\n") : null;
}

/** 運用チャンネル用（件数だけ。アドレス・名前は出さない） */
export function renderEmailChangeOps(changed: number, unsynced: number): string | null {
  if (changed === 0 && unsynced === 0) return null;
  const lines = [":email: *メールアドレス変更*"];
  if (changed > 0) lines.push(`• 変えた会員: ${changed}人（アドレスはカイクンの DM に出します。DM が未設定です）`);
  if (unsynced > 0) lines.push(`• Stripe の顧客メールを合わせられていない会員: ${unsynced}人（毎日やり直しています）`);
  return lines.join("\n");
}

/** 合わせられないまま、知らせるべき行（変わってから1時間以上たったもの） */
export function staleUnsynced<T extends { changed_at: string }>(rows: T[], now: Date): T[] {
  return rows.filter((r) => now.getTime() - new Date(r.changed_at).getTime() >= 60 * 60 * 1000);
}
