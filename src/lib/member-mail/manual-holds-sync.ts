/**
 * 連絡済みの一覧（オーナーのローカルの contacted.json）を member_mail_manual_holds に写すときの計算。純粋関数のみ。
 * スクリプト: scripts/member-mail/sync-manual-holds.ts（読み書き・Stripe の読み取りはそちら）
 *
 * - contacted.json の形は分析側（rebono 99_analytics/health_check/scripts/unstarted_fetch.py の load_contacted）と同じ:
 *     {"contacted": [{"email": "...", "date": "YYYY-MM-DD"}, ...]}
 *   照合はメール全体（前後の空白を除き小文字）。同じメールが2回あれば新しい日
 * - user_id の引き方も分析側と同じ道: 一覧のメール ＝ Stripe 顧客のメール → Stripe 顧客 → stripe_customers の user_id
 * - 日付が空の行は、表にもう行があればその日のまま、無ければ同期した日（日本時間）を連絡日にする
 *   （毎回「今日」にすると、週1回の同期のたびに外す期間が延び続けるため）
 * - 一覧から消えた人は表からも消す（一覧と表を同じにする）
 * ★メールアドレス・user_id は、ここで作る件数（SyncCounts）に入れない。呼ぶ側も表示しない
 */

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;

/** 照合用のメール（全体・小文字・前後空白除去）。@ が無ければ null（分析側の _email_key と同じ） */
export function emailKey(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const key = value.trim().toLowerCase();
  return key.includes("@") ? key : null;
}

export interface ParsedContacted {
  /** メール（照合用）→ 連絡日（YYYY-MM-DD。空なら ""） */
  entries: Map<string, string>;
  /** 日付が YYYY-MM-DD でも空でもない行の数（あれば書き込まない） */
  invalidDates: number;
  /** メールが読めなかった行の数 */
  invalidEmails: number;
}

/** contacted.json の中身（JSON.parse 済み）を読む。形が違えば例外（中身を含めない文言） */
export function parseContacted(data: unknown): ParsedContacted {
  const items = data && typeof data === "object" ? (data as { contacted?: unknown }).contacted : undefined;
  if (!Array.isArray(items)) throw new Error("contacted_file_shape");
  const entries = new Map<string, string>();
  let invalidDates = 0;
  let invalidEmails = 0;
  for (const item of items) {
    const key = item && typeof item === "object" ? emailKey((item as { email?: unknown }).email) : null;
    if (key === null) {
      invalidEmails += 1;
      continue;
    }
    const raw = (item as { date?: unknown }).date;
    let day = typeof raw === "string" ? raw.trim() : "";
    if (day !== "" && !YMD_RE.test(day)) {
      invalidDates += 1;
      day = "";
    }
    const cur = entries.get(key) ?? "";
    entries.set(key, day > cur ? day : cur);
  }
  return { entries, invalidDates, invalidEmails };
}

export interface SyncInput {
  contacted: ParsedContacted;
  /** Stripe 顧客ID → その顧客のメール（照合用。読めなかった顧客は入れない） */
  customerEmails: ReadonlyMap<string, string>;
  /** stripe_customers（live）の行: Stripe 顧客ID → user_id */
  customerUsers: readonly { customerId: string; userId: string }[];
  /** 今の表の中身: user_id → contacted_on（YYYY-MM-DD） */
  existing: ReadonlyMap<string, string>;
  /** 同期する日（日本時間の YYYY-MM-DD） */
  today: string;
}

export interface SyncCounts {
  listed: number;
  matched: number;
  unmatched: number;
  blankDates: number;
  invalidDates: number;
  invalidEmails: number;
  toInsert: number;
  toUpdate: number;
  toDelete: number;
  unchanged: number;
}

export interface SyncPlan {
  /** 書く行: user_id → contacted_on */
  upserts: Map<string, string>;
  /** 消す user_id（一覧から消えた人） */
  deletes: string[];
  counts: SyncCounts;
}

export function planManualHoldsSync(input: SyncInput): SyncPlan {
  const { contacted, customerEmails, customerUsers, existing, today } = input;
  if (!YMD_RE.test(today)) throw new Error("invalid_today");
  const usersByEmail = new Map<string, Set<string>>();
  for (const { customerId, userId } of customerUsers) {
    const email = customerEmails.get(customerId);
    if (!email) continue;
    const set = usersByEmail.get(email) ?? new Set<string>();
    set.add(userId);
    usersByEmail.set(email, set);
  }
  const upserts = new Map<string, string>();
  let matched = 0;
  let unmatched = 0;
  let blankDates = 0;
  for (const [email, date] of contacted.entries) {
    if (date === "") blankDates += 1;
    const users = usersByEmail.get(email);
    if (!users || users.size === 0) {
      unmatched += 1;
      continue;
    }
    matched += 1;
    for (const userId of users) {
      const day = date || existing.get(userId) || today;
      const cur = upserts.get(userId) ?? "";
      upserts.set(userId, day > cur ? day : cur);
    }
  }
  let toInsert = 0;
  let toUpdate = 0;
  let unchanged = 0;
  for (const [userId, day] of upserts) {
    const cur = existing.get(userId);
    if (cur === undefined) toInsert += 1;
    else if (cur !== day) toUpdate += 1;
    else unchanged += 1;
  }
  const deletes = [...existing.keys()].filter((userId) => !upserts.has(userId));
  return {
    upserts,
    deletes,
    counts: {
      listed: contacted.entries.size,
      matched,
      unmatched,
      blankDates,
      invalidDates: contacted.invalidDates,
      invalidEmails: contacted.invalidEmails,
      toInsert,
      toUpdate,
      toDelete: deletes.length,
      unchanged,
    },
  };
}

/**
 * Stripe の顧客1件の読み取り結果の分け方（GET /v1/customers/{id}）。
 * - no_permission … 鍵に権限が無い（401/403）。そこで止める
 * - gone          … 削除済み・見つからない（404 / deleted）。誰とも一致しないだけなので、書き込みは止めない
 *                   （一致しなかった件数が0という決まりで守られる）
 * - failed        … 一時的な失敗（429・5xx・通信の失敗など）。メールが読めないと一致を取りこぼすので、書き込みを止める
 */
export type StripeCustomerRead =
  | { kind: "ok"; email: string | null }
  | { kind: "gone" }
  | { kind: "no_permission" }
  | { kind: "failed" };

export function classifyStripeCustomer(status: number, body: unknown): StripeCustomerRead {
  if (status === 401 || status === 403) return { kind: "no_permission" };
  if (status === 404) return { kind: "gone" };
  if (status < 200 || status >= 300 || !body || typeof body !== "object") return { kind: "failed" };
  const b = body as { deleted?: unknown; email?: unknown };
  if (b.deleted === true) return { kind: "gone" };
  return { kind: "ok", email: emailKey(b.email) };
}

/**
 * 書き込んでよいか。だめなら理由（件数だけの文言）。
 * 一致しなかった件数が0でなければ書かない（計画 v3 の決まり）。日付・メールが読めない行・
 * 一時的に読めなかった Stripe 顧客（classifyStripeCustomer の failed）があっても書かない。削除済みの顧客（gone）は数えない
 */
export function applyBlockReason(counts: SyncCounts, stripeFailures: number): string | null {
  if (counts.unmatched > 0) return `一致しなかった人が ${counts.unmatched} 件あります`;
  if (counts.invalidDates > 0) return `日付が YYYY-MM-DD でない行が ${counts.invalidDates} 件あります`;
  if (counts.invalidEmails > 0) return `メールが読めない行が ${counts.invalidEmails} 件あります`;
  if (stripeFailures > 0) return `Stripe の顧客を読めなかったものが ${stripeFailures} 件あります`;
  return null;
}
