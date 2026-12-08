/**
 * カイクンの DM に出す「誰に」の名前（327-J）。
 *
 * - 名前は auth の user_metadata（display_name → name）、無ければメールアドレス
 * - 名前は会員が自由に書けるので、Slack で効く記号を無害化する（< > & はエスケープ、@ は全角に）
 * - 名前が取れなくても選ぶ・送る処理は止めない（「名前不明」にする）
 * - 多い号のために、問い合わせる前に上限で打ち切る（残りは「ほかN人」）
 * ★ここで作った文字列は通知の people にだけ入れる（ログ・記録・保存する人数には入れない）
 */
import type { MailStore } from "./types";

/** 送らなかった理由のコード → 普通の言葉 */
export const REASON_LABELS: Record<string, string> = {
  suppressed: "メールが届かないアドレス",
  unsubscribed: "メールを止めている",
  weekly_cap: "今週もう送った",
  cancel_scheduled: "解約予定",
  test_account: "テスト用アカウント",
  learned: "もう学び始めている",
  not_learned: "まだ学び始めていない",
  learned_recently: "最近学んでいる",
  standing_cap: "最近ほかの案内を送った",
  consult_booked: "30分相談を予約済み",
  not_first_renewal: "初回の更新ではない",
  never_signed_in: "新サイトに一度もログインしていない",
  contacted_by_owner: "30日以内に個別に連絡済み",
  not_3m_plan: "3ヶ月プランではなくなった",
  manual_holds_unavailable: "連絡済みの一覧を読めなかった",
  not_due: "送る日を過ぎた",
  not_eligible: "会員でなくなった",
  no_email: "アドレスが無い",
  renewal_date_unavailable: "更新日を読めなかった",
  merge_field_missing: "差し込む値が足りなかった",
};

export function reasonLabel(code: string): string {
  return REASON_LABELS[code] ?? code;
}

export const MAX_LISTED_PEOPLE = 30;
const MAX_LABEL_LENGTH = 40;
/** 1人分の名前を待つ上限（cron の60秒を食わないように。間に合わなければ「名前不明」） */
export const LABEL_TIMEOUT_MS = 3_000;

export function sanitizeLabel(raw: string): string {
  const oneLine = raw.replace(/[\r\n\t]+/g, " ").trim();
  const cut = oneLine.length > MAX_LABEL_LENGTH ? `${oneLine.slice(0, MAX_LABEL_LENGTH)}…` : oneLine;
  return cut.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/@/g, "＠");
}

/** 1人分の名前。取れなければ「名前不明」 */
export async function memberLabel(store: Pick<MailStore, "getMemberLabel">, userId: string): Promise<string> {
  if (!store.getMemberLabel) return "名前不明";
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), LABEL_TIMEOUT_MS);
    });
    const raw = await Promise.race([store.getMemberLabel(userId), timeout]);
    return raw && raw.trim() ? sanitizeLabel(raw) : "名前不明";
  } catch {
    return "名前不明";
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 複数人の行を作る。suffix は名前のうしろに付ける言葉（理由など。固定文言）。
 * 上限を超えた分は名前を引かずに「ほかN人」
 */
export async function peopleLines(
  store: Pick<MailStore, "getMemberLabel">,
  people: readonly { userId: string; suffix?: string }[],
): Promise<string[]> {
  const listed = people.slice(0, MAX_LISTED_PEOPLE);
  // まとめて並べて引く（1人ずつ待たない）
  const names = await Promise.all(listed.map((p) => memberLabel(store, p.userId)));
  const lines = listed.map((p, i) => (p.suffix ? `${names[i]} ── ${p.suffix}` : names[i]));
  if (people.length > listed.length) lines.push(`ほか${people.length - listed.length}人`);
  return lines;
}
