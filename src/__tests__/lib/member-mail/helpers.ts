// 会員メール（#264）のテスト用のインメモリ store と Resend の偽物。
// fixture のアドレスは example.invalid のみ（実在のアドレス・名前は書かない）。
import type {
  Campaign,
  ContractRow,
  ConsultBookingStatus,
  ConsultBookingStore,
  CountSummary,
  DeliveryPatch,
  DeliveryRow,
  DeliveryStatus,
  MailCategory,
  MailClient,
  MailKind,
  MailMode,
  MailSettings,
  MailStore,
  MemberCandidate,
  NewDelivery,
  OutgoingMail,
  ProgressEvent,
  SendResult,
  UnsubscribeMethod,
  UnsubscribeStore,
  WebhookApplyResult,
  WebhookStore,
} from "@/lib/member-mail/types";
import { WEEKLY_CAP_EXEMPT_KINDS } from "@/lib/member-mail/types";
import type { MailDeps } from "@/lib/member-mail/process";
import { buildLessonIndex, type LessonIndex } from "@/lib/member-mail/learned";

export const SECRET = "test-secret-0123456789abcdef0123456789";
export const SITE = "https://www.bo-no.design";

export function uid(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

export interface MemDelivery extends DeliveryRow {
  reason: string | null;
  nextAttemptAt: Date;
  claimToken: string | null;
  lockedUntil: Date | null;
  resendEmailId: string | null;
  sendingAt: Date | null;
  sentAt: Date | null;
  updatedAt: Date;
  openCount: number;
  clickCount: number;
}

export class MemStore implements MailStore, UnsubscribeStore, WebhookStore, ConsultBookingStore {
  settings: MailSettings = { mode: "all", ownerUserIds: [], dailyLimit: 80, sendHourStart: 0, sendHourEnd: 24 };
  kindModes: Record<string, MailMode> = { weekly: "all" };
  campaigns = new Map<string, Campaign>();
  counts = new Map<string, CountSummary>();
  members: MemberCandidate[] = [];
  emails = new Map<string, string>();
  unsubscribes = new Map<string, { method: UnsubscribeMethod; resubscribed: boolean }>();
  suppressed = new Map<string, string>();
  deliveries: MemDelivery[] = [];
  webhookIds = new Set<string>();
  autoStopped: string | null = null;
  lockedUntil: Date | null = null;
  /** 活動ログ（「学んだ」の判定用） */
  progress: ProgressEvent[] = [];
  /** member_mail_settings.test_email_prefixes（テストでは架空の頭だけを使う） */
  testEmailPrefixes: string[] = [];
  /**
   * public.subscriptions（live）の行: 契約ID と start_timestamp。同じ契約に複数行あってもよい。
   * userId を省くと、その契約ID を今の契約に持つ会員の行とみなす。end を省くと start + 30日
   */
  contracts: { subscriptionId: string; start: Date; end?: Date; userId?: string }[] = [];
  /** 新サイトに一度もログインしていない人（auth の last_sign_in_at が無い）。既定は全員ログイン済み */
  neverSignedIn = new Set<string>();
  /** member_mail_manual_holds（user_id → 連絡日 YYYY-MM-DD） */
  manualHolds = new Map<string, string>();
  /** member_mail_settings.manual_holds_synced_at */
  manualHoldsSyncedAt: Date | null = null;
  /** true にすると連絡済みの表が読めない（表が無い＝マイグレーション前）ふりをする */
  manualHoldsUnavailable = false;
  /** member_mail_consult_bookings（30分相談の予約。DB 関数と同じ決まり: uid ごとに1行・取り消しは戻さない） */
  consultBookings = new Map<
    string,
    { attendeeEmail: string; userId: string | null; status: ConsultBookingStatus; startTime: Date | null }
  >();
  /** true にすると予約の記録が読めない（表が無い＝マイグレーション前）ふりをする */
  consultBookingsUnavailable = false;
  /** listConsultBookedUserIds が呼ばれた回数 */
  consultBookingReads = 0;
  private seq = 0;

  private userIdByEmail(email: string): string | null {
    for (const [id, e] of this.emails) if (e.toLowerCase() === email) return id;
    return null;
  }
  async recordConsultBooking(input: {
    bookingUid: string;
    attendeeEmail: string;
    status: ConsultBookingStatus;
    startTime: Date | null;
  }): Promise<ConsultBookingStatus> {
    const email = input.attendeeEmail.trim().toLowerCase();
    const cur = this.consultBookings.get(input.bookingUid);
    const status: ConsultBookingStatus =
      cur?.status === "cancelled" || input.status === "cancelled" ? "cancelled" : "booked";
    this.consultBookings.set(input.bookingUid, {
      attendeeEmail: cur?.attendeeEmail ?? email,
      userId: cur?.userId ?? this.userIdByEmail(email),
      status,
      startTime: cur?.startTime ?? input.startTime,
    });
    return status;
  }
  async listConsultBookedUserIds(userIds: readonly string[]) {
    this.consultBookingReads += 1;
    if (this.consultBookingsUnavailable) throw new Error("consult bookings read failed: 42P01");
    const out = new Set<string>();
    for (const id of userIds) {
      const email = this.emails.get(id)?.toLowerCase() ?? null;
      for (const b of this.consultBookings.values()) {
        if (b.status === "booked" && (b.userId === id || (email !== null && b.attendeeEmail === email))) out.add(id);
      }
    }
    return out;
  }

  async getSettings() {
    return { ...this.settings };
  }
  async getKindMode(kind: MailKind) {
    return this.kindModes[kind] ?? "off";
  }
  async autoStop(reason: string) {
    this.settings.mode = "off";
    this.autoStopped = reason;
  }
  async acquireRunLock(now: Date, until: Date) {
    if (this.lockedUntil && this.lockedUntil > now) return false;
    this.lockedUntil = until;
    return true;
  }
  async releaseRunLock() {
    this.lockedUntil = null;
  }
  async getCampaign(id: string) {
    const c = this.campaigns.get(id);
    return c ? { ...c } : null;
  }
  async listDueCampaigns(now: Date) {
    return [...this.campaigns.values()].filter(
      (c) =>
        !c.standingKey &&
        // 全員に送る許可が無い文面は拾わない（#366。store.ts と同じ）
        (c.releaseVersion ?? null) !== null &&
        !c.closedAt &&
        c.scheduledAt &&
        c.scheduledAt <= now &&
        now.getTime() - c.scheduledAt.getTime() <= 7 * 86400000 &&
        !c.enqueuedAt,
    );
  }
  async listStandingCampaigns(now: Date) {
    return [...this.campaigns.values()].filter((c) => c.standingKey && c.scheduledAt && c.scheduledAt <= now);
  }
  async getPaidMember(userId: string) {
    return this.members.find((m) => m.userId === userId) ?? null;
  }
  private contractStart(id: string): Date | null {
    const starts = this.contracts.filter((c) => c.subscriptionId === id).map((c) => c.start.getTime());
    return starts.length > 0 ? new Date(Math.min(...starts)) : null;
  }
  async listContractStartsSince(since: Date) {
    const out = new Map<string, Date>();
    for (const c of this.contracts) {
      const first = this.contractStart(c.subscriptionId)!;
      if (first >= since) out.set(c.subscriptionId, first);
    }
    return out;
  }
  async getContractStart(id: string) {
    return this.contractStart(id);
  }
  async listRenewalCandidates(from: Date, to: Date) {
    return this.members.filter(
      (m) => m.duration === 3 && m.currentPeriodEnd && m.currentPeriodEnd >= from && m.currentPeriodEnd < to,
    );
  }
  async listUserContracts(userIds: readonly string[]): Promise<ContractRow[]> {
    const out: ContractRow[] = [];
    for (const c of this.contracts) {
      const userId = c.userId ?? this.members.find((m) => m.stripeSubscriptionId === c.subscriptionId)?.userId;
      if (!userId || !userIds.includes(userId)) continue;
      out.push({
        userId,
        stripeSubscriptionId: c.subscriptionId,
        start: c.start,
        end: c.end ?? new Date(c.start.getTime() + 30 * 86400000),
      });
    }
    return out;
  }
  async hasSignedIn(userId: string) {
    return !this.neverSignedIn.has(userId);
  }
  async listManualHoldUserIds(userIds: readonly string[], sinceDay: string) {
    if (this.manualHoldsUnavailable) throw new Error("manual holds read failed: 42P01");
    return new Set(userIds.filter((id) => this.manualHolds.has(id) && this.manualHolds.get(id)! >= sinceDay));
  }
  async getManualHoldsSyncedAt() {
    if (this.manualHoldsUnavailable) throw new Error("manual holds sync read failed: 42703");
    return this.manualHoldsSyncedAt;
  }
  async countStandingMailsSince(since: Date, userIds: readonly string[]) {
    const out = new Map<string, number>();
    for (const d of this.deliveries) {
      if (!userIds.includes(d.userId)) continue;
      if (!this.campaigns.get(d.campaignId)?.standingKey) continue;
      if (d.audience !== "all" || !["sending", "sent", "needs_review"].includes(d.status)) continue;
      if (!d.sendingAt || d.sendingAt < since) continue;
      out.set(d.userId, (out.get(d.userId) ?? 0) + 1);
    }
    return out;
  }
  async listProgressEvents(userIds: readonly string[], since: Date) {
    return this.progress.filter((e) => userIds.includes(e.userId) && e.occurredAt >= since && e.articleId !== null);
  }
  async getTestEmailPrefixes() {
    return [...this.testEmailPrefixes];
  }
  async markEnqueued(id: string, at: Date) {
    this.campaigns.get(id)!.enqueuedAt = at;
  }
  async saveCount(id: string, count: CountSummary, at?: Date) {
    this.counts.set(id, count);
    const c = this.campaigns.get(id);
    if (c && at) c.lastCountedAt = at;
  }
  async listPaidMembers() {
    return [...this.members];
  }
  async isPaidMember(userId: string) {
    return this.members.some((m) => m.userId === userId);
  }
  private unsubKey(userId: string, category: MailCategory) {
    return `${userId}:${category}`;
  }
  async listUnsubscribedUserIds(category: MailCategory) {
    const out = new Set<string>();
    for (const [k, v] of this.unsubscribes) {
      const [userId, cat] = k.split(":");
      if (cat === category && !v.resubscribed) out.add(userId);
    }
    return out;
  }
  async isUnsubscribed(userId: string, category: MailCategory) {
    const v = this.unsubscribes.get(this.unsubKey(userId, category));
    return Boolean(v && !v.resubscribed);
  }
  async listSuppressedUserIds() {
    return new Set(this.suppressed.keys());
  }
  async isSuppressed(userId: string) {
    return this.suppressed.has(userId);
  }
  private mailed(d: MemDelivery, since: Date, categories: readonly MailCategory[], exclude: string) {
    return (
      d.audience === "all" &&
      categories.includes(d.category) &&
      // 週1通までに数えない種類（renewal）は数えない（store.ts と同じ）
      !WEEKLY_CAP_EXEMPT_KINDS.includes(d.kind) &&
      ["sending", "sent", "needs_review"].includes(d.status) &&
      d.campaignId !== exclude &&
      d.sendingAt !== null &&
      d.sendingAt >= since
    );
  }
  async listUsersMailedSince(since: Date, categories: readonly MailCategory[], exclude: string) {
    return new Set(this.deliveries.filter((d) => this.mailed(d, since, categories, exclude)).map((d) => d.userId));
  }
  async hasMailedSince(userId: string, since: Date, categories: readonly MailCategory[], exclude: string) {
    return this.deliveries.some((d) => d.userId === userId && this.mailed(d, since, categories, exclude));
  }
  async countSentSince(since: Date) {
    return this.deliveries.filter(
      (d) => ["sending", "sent", "needs_review"].includes(d.status) && d.sendingAt && d.sendingAt >= since,
    ).length;
  }
  async insertDeliveries(rows: NewDelivery[]) {
    let n = 0;
    for (const r of rows) {
      const dup = this.deliveries.some(
        (d) =>
          d.campaignId === r.campaignId &&
          d.userId === r.userId &&
          d.audience === r.audience &&
          (r.audience === "all" || d.contentVersion === r.contentVersion),
      );
      if (dup) continue;
      this.seq += 1;
      this.deliveries.push({
        id: `d-${this.seq}`,
        ...r,
        status: "queued",
        attempts: 0,
        reason: null,
        nextAttemptAt: new Date(0),
        claimToken: null,
        lockedUntil: null,
        resendEmailId: null,
        sendingAt: null,
        sentAt: null,
        updatedAt: new Date(),
        openCount: 0,
        clickCount: 0,
      });
      n += 1;
    }
    return n;
  }
  async listDueDeliveryIds(now: Date, limit: number, campaignIds?: readonly string[], kinds?: readonly MailKind[]) {
    return this.deliveries
      .filter((d) => !campaignIds || campaignIds.includes(d.campaignId))
      .filter((d) => !kinds || kinds.includes(d.kind))
      .filter(
        (d) =>
          (d.status === "queued" && d.nextAttemptAt <= now) ||
          (d.status === "processing" && d.lockedUntil !== null && d.lockedUntil < now),
      )
      .slice(0, limit)
      .map((d) => d.id);
  }
  async listOwnerDeliveries(campaignId: string, contentVersion: number, userIds: readonly string[]) {
    return this.deliveries
      .filter(
        (d) =>
          d.campaignId === campaignId &&
          d.audience === "owner" &&
          d.contentVersion === contentVersion &&
          userIds.includes(d.userId),
      )
      .map((d) => ({ id: d.id, status: d.status }));
  }
  async claim(id: string, now: Date, lockedUntil: Date, token: string) {
    const d = this.deliveries.find((x) => x.id === id);
    if (!d) return null;
    const ok =
      (d.status === "queued" && d.nextAttemptAt <= now) ||
      (d.status === "processing" && d.lockedUntil !== null && d.lockedUntil < now);
    if (!ok) return null;
    d.status = "processing";
    d.claimToken = token;
    d.lockedUntil = lockedUntil;
    return { ...d };
  }
  async update(id: string, token: string, expected: DeliveryStatus, patch: DeliveryPatch) {
    const d = this.deliveries.find((x) => x.id === id);
    if (!d || d.claimToken !== token || d.status !== expected) return false;
    if (patch.status !== undefined) d.status = patch.status;
    if (patch.reason !== undefined) d.reason = patch.reason;
    if (patch.attempts !== undefined) d.attempts = patch.attempts;
    if (patch.nextAttemptAt !== undefined) d.nextAttemptAt = patch.nextAttemptAt;
    if (patch.resendEmailId !== undefined) d.resendEmailId = patch.resendEmailId;
    if (patch.contentVersion !== undefined) d.contentVersion = patch.contentVersion;
    if (patch.sendingAt !== undefined) d.sendingAt = patch.sendingAt;
    if (patch.sentAt !== undefined) d.sentAt = patch.sentAt;
    if (patch.release) {
      d.claimToken = null;
      d.lockedUntil = null;
    }
    d.updatedAt = new Date();
    return true;
  }
  async markStaleSending(olderThan: Date) {
    let n = 0;
    for (const d of this.deliveries) {
      if (d.status === "sending" && d.updatedAt < olderThan) {
        d.status = "needs_review";
        d.reason = "stale_sending";
        n += 1;
      }
    }
    return n;
  }
  async getEmailAddress(userId: string) {
    return this.emails.get(userId) ?? null;
  }
  async unsubscribe(userId: string, categories: readonly MailCategory[], method: UnsubscribeMethod) {
    for (const c of categories) {
      const cur = this.unsubscribes.get(this.unsubKey(userId, c));
      if (cur && !cur.resubscribed) continue;
      this.unsubscribes.set(this.unsubKey(userId, c), { method, resubscribed: false });
    }
  }
  async resubscribe(userId: string, category: MailCategory) {
    const cur = this.unsubscribes.get(this.unsubKey(userId, category));
    if (cur) cur.resubscribed = true;
  }
  async listStoppedCategories(userId: string) {
    return (["notice", "comeback", "signup", "winback"] as MailCategory[]).filter((c) => {
      const v = this.unsubscribes.get(this.unsubKey(userId, c));
      return v && !v.resubscribed;
    });
  }
  async applyEvent(input: { webhookId: string; eventType: string; resendEmailId: string }): Promise<WebhookApplyResult> {
    if (this.webhookIds.has(input.webhookId)) return "duplicate";
    this.webhookIds.add(input.webhookId);
    const d = this.deliveries.find((x) => x.resendEmailId === input.resendEmailId);
    if (!d) return "unknown";
    if (input.eventType === "email.opened") d.openCount += 1;
    if (input.eventType === "email.clicked") d.clickCount += 1;
    if (input.eventType === "email.bounced" || input.eventType === "email.complained") {
      this.suppressed.set(d.userId, input.eventType === "email.bounced" ? "bounced" : "complained");
      return "suppressed";
    }
    return "recorded";
  }
}

export class FakeMail implements MailClient {
  sent: OutgoingMail[] = [];
  next: SendResult[] = [];
  async send(mail: OutgoingMail): Promise<SendResult> {
    this.sent.push(mail);
    return this.next.shift() ?? { kind: "ok", id: `re_${this.sent.length}` };
  }
}

export function approvedCampaign(over: Partial<Campaign> = {}): Campaign {
  return {
    id: "c-1",
    kind: "weekly",
    label: "週1回のメルマガ・テスト号",
    subject: "今週のデザインレター",
    preheader: "新しいレッスンが出ました",
    body: "こんにちは。\n\n## 今週の1本\n\n[UIの基本](https://www.bo-no.design/lessons/ui-basics)を出しました。",
    contentVersion: 1,
    approvedVersion: 1,
    // 全員に送る許可（#366）も付けた状態を既定にする（許可の前を確かめるテストは null で上書きする）
    releaseVersion: 1,
    scheduledAt: new Date(0),
    enqueuedAt: null,
    standingKey: null,
    ...over,
  };
}

export function member(n: number, over: Partial<MemberCandidate> = {}): MemberCandidate {
  return {
    userId: uid(n),
    planType: "standard",
    duration: 1,
    cancelAtPeriodEnd: false,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    stripeSubscriptionId: `sub_test_${n}`,
    ...over,
  };
}

/** テスト用のレッスン（学習用1つ＋はじめかた）。ID は架空 */
export const LEARNING_LESSON = "lesson-learning-1";
export const LEARNING_ARTICLE = "article-learning-1";
export const ONBOARDING_LESSON = "mf6C7BORqP3p9w1l7txBZ6"; // 本物の「はじめかた」の _id（学習用でない扱いを確かめるため）
export const ONBOARDING_ARTICLE = "article-onboarding-1";
export function testLessonIndex(): LessonIndex {
  return buildLessonIndex([
    { lessonId: LEARNING_LESSON, articleIds: [LEARNING_ARTICLE] },
    { lessonId: ONBOARDING_LESSON, articleIds: [ONBOARDING_ARTICLE] },
  ]);
}

export function makeDeps(
  store: MemStore,
  mail: FakeMail | null,
  alerts: unknown[] = [],
  over: Partial<MailDeps> = {},
): MailDeps {
  let t = 0;
  return {
    store,
    mail,
    notifyOps: async (a) => {
      alerts.push(a);
    },
    now: () => new Date("2026-11-09T00:00:00Z"), // 月曜 9:00 JST
    newToken: () => `tok-${++t}`,
    siteUrl: SITE,
    from: "カイくん <test@mail.example.invalid>",
    replyTo: "owner@example.invalid",
    unsubscribeSecret: SECRET,
    loadLessonIndex: async () => testLessonIndex(),
    consultWebhookConfigured: true,
    ...over,
  };
}
