/**
 * 会員メール（#264）の「対象を選ぶ処理」。
 *
 * 種類ごとに「候補の取り方」と「除外条件の並び」を持つ。除外条件は上から順に見て、最初に当たった理由で数える。
 * スライス1で作るのは週1回のメルマガ（weekly）だけ。②③④は TARGETS に1つ足し、除外条件を並べるだけで作れる形にしている。
 *   例（スライス3以降）: 解約予約中を除く → excludeCancelScheduled を並べる / 連絡済み(#254) → 新しい Exclusion を足す
 */
import { jstDateString, jstDayStart, jstDaysBetween, jstWeekStart, tenureBucket } from "./dates";
import { isLearningEvent, type LessonIndex } from "./learned";
import {
  CATEGORY_OF_KIND,
  type ProgressEvent,
  WEEKLY_CAP_CATEGORIES,
  type Campaign,
  type ContractRow,
  type CountSummary,
  type MailCategory,
  type MailKind,
  type MailMode,
  type MailStore,
  type MemberCandidate,
  type StandingKey,
} from "./types";

export interface ExclusionContext {
  category: MailCategory;
  unsubscribed: Set<string>;
  suppressed: Set<string>;
  /** 今週（日本時間の月曜から）すでに会員向けのお知らせ系を受け取った人 */
  mailedThisWeek: Set<string>;
  now: Date;
  /** 常設の文面だけ: テスト用アカウント */
  testAccounts?: Set<string>;
  /** 常設の文面だけ: 学習の決まり（StandingTargetDefinition.learning）で外す人と、その理由 */
  learningReasons?: Map<string, string>;
  /** 常設の文面だけ: 14日で常設の文面をもう上限まで受け取った人 */
  standingCapped?: Set<string>;
  /** 常設の文面だけ（CONSULT_BOOKED_EXCLUDED_KEYS）: 30分相談を予約していて取り消していない人 */
  consultBooked?: Set<string>;
  /** 更新前の声かけだけ: 今の更新が契約の初回の更新ではない人 */
  notFirstRenewal?: Set<string>;
  /** 更新前の声かけだけ: 新サイトに一度もログインしていない人 */
  neverSignedIn?: Set<string>;
  /** 更新前の声かけだけ（MANUAL_HOLD_EXCLUDED_KEYS）: オーナーが送る日の前30日以内に個別に連絡した人 */
  manualHolds?: Set<string>;
}

export interface Exclusion {
  /** 送信の記録・人数に残す理由（英小文字。個人情報を入れない） */
  reason: string;
  excludes(candidate: MemberCandidate, ctx: ExclusionContext): boolean;
  /** 人によって理由が変わる除外だけ（例: 学習の決まり）。無ければ reason */
  reasonOf?(candidate: MemberCandidate, ctx: ExclusionContext): string;
}

export const excludeSuppressed: Exclusion = {
  reason: "suppressed",
  excludes: (c, ctx) => ctx.suppressed.has(c.userId),
};

export const excludeUnsubscribed: Exclusion = {
  reason: "unsubscribed",
  excludes: (c, ctx) => ctx.unsubscribed.has(c.userId),
};

/** 会員のお知らせ系は合わせて週1通まで（264 §5-9） */
export const excludeWeeklyCap: Exclusion = {
  reason: "weekly_cap",
  excludes: (c, ctx) => ctx.mailedThisWeek.has(c.userId),
};

/** 解約予約中（cancel_at_period_end か cancel_at あり。②③で使う。①のメルマガは解約予約中にも送る＝268 決定） */
export const excludeCancelScheduled: Exclusion = {
  reason: "cancel_scheduled",
  excludes: (c) => c.cancelAtPeriodEnd || Boolean(c.cancelAt),
};

export interface TargetDefinition {
  kind: MailKind;
  listCandidates(store: MailStore): Promise<MemberCandidate[]>;
  exclusions: readonly Exclusion[];
  /** 週の上限に数える種類か */
  countsTowardWeeklyCap: boolean;
  /** 送る直前に、まだ対象か確かめる（例: 契約が終わっていないか）。配信停止・届かない・週の上限は送る処理が共通で見る */
  stillEligible(store: MailStore, userId: string): Promise<boolean>;
}

/** ① 週1回のメルマガ: 課金中の会員全員（解約予約中も含む）。配信停止・届かない人・今週もう1通受け取った人を除く */
export const WEEKLY_TARGET: TargetDefinition = {
  kind: "weekly",
  listCandidates: (store) => store.listPaidMembers(),
  stillEligible: (store, userId) => store.isPaidMember(userId),
  exclusions: [excludeSuppressed, excludeUnsubscribed, excludeWeeklyCap],
  countsTowardWeeklyCap: true,
};

/**
 * 新着・イベントのお知らせ（#366 スライス1）: 当面は週1回のメルマガと同じ相手・同じ除外（課金中の会員・週1通まで）。
 * 登録だけの人を足すとき（スライス5）は、ここに候補の取り方とテスト用アカウントの除外を足す
 */
export const NEWS_TARGET: TargetDefinition = {
  ...WEEKLY_TARGET,
  kind: "news",
};

export const TARGETS: Partial<Record<MailKind, TargetDefinition>> = {
  weekly: WEEKLY_TARGET,
  news: NEWS_TARGET,
};

// =============================================================================
// 常設の文面（327-D〜）: 毎日、条件に合った人だけを送信の記録に足す
// =============================================================================
//
// 1回分の文面（weekly）との違い:
// - 対象の書き出しを1回で終わらせない（enqueued_at を使わない）。毎日、その日に条件に合った人だけを足す
// - 1人に1回だけは、送信の記録の一意制約（campaign_id, user_id WHERE audience='all'）と、
//   1つの standing_key に文面が1つだけ（DB の一意インデックス）で守る
// - campaign.scheduledAt は「仕組みを有効にした時刻」。それより後に入会した人だけが対象（過去の入会者にさかのぼらない）
// - 文面ごとに「入会からの日数」「除外条件」「学習の決まり（learning）」を持つ。
//   新しい文面は STANDING_TARGETS に1つ足すだけで、選ぶ処理・送る直前の見直しは共通のまま
// - 常設の文面どうしは、日本時間の日付で2日以上あける（送る日の範囲で守る。テスト: standing-ef.test.ts）

/** 入会から何日でも、常設の文面は合わせて14日で最大3通まで（327 の決まりごと） */
export const STANDING_CAP_WINDOW_DAYS = 14;
export const STANDING_CAP_MAX = 3;

export const excludeTestAccount: Exclusion = {
  reason: "test_account",
  excludes: (c, ctx) => Boolean(ctx.testAccounts?.has(c.userId)),
};

/**
 * 学習の決まり（StandingTargetDefinition.learning）に当たった人。理由は決まりごとに違う
 * （例: learned＝学んだので外す / not_learned＝まだ学んでいないので外す / learned_recently＝最近学んだので外す）
 */
export const excludeByLearning: Exclusion = {
  reason: "learned",
  excludes: (c, ctx) => Boolean(ctx.learningReasons?.has(c.userId)),
  reasonOf: (c, ctx) => ctx.learningReasons?.get(c.userId) ?? "learned",
};

/** 以前の名前（327-D）。中身は excludeByLearning と同じ */
export const excludeLearned = excludeByLearning;

export const excludeStandingCap: Exclusion = {
  reason: "standing_cap",
  excludes: (c, ctx) => Boolean(ctx.standingCapped?.has(c.userId)),
};

// ----- 30分相談（Cal.com）を予約した人（327-F） -----

/**
 * 30分相談を予約した人（取り消していない予約がある人）を外す常設の文面。
 * どちらも冒頭で相談に誘う文面なので、もう予約した人には送らない。
 * 327-E（onboarding_day5）は相談に触れないので入れない。
 * ★外す文面を変えるときは、この並びだけを変える（除外条件の並び・選ぶとき・送る直前の見直しは、ここから決まる）
 */
export const CONSULT_BOOKED_EXCLUDED_KEYS: readonly StandingKey[] = ["onboarding_day2", "onboarding_day9"];

export function excludesConsultBooked(key: StandingKey): boolean {
  return CONSULT_BOOKED_EXCLUDED_KEYS.includes(key);
}

/** 予約の記録（member_mail_consult_bookings）は src/app/api/webhooks/calcom で書く。突き合わせは user_id かアカウントのアドレス */
export const excludeConsultBooked: Exclusion = {
  reason: "consult_booked",
  excludes: (c, ctx) => Boolean(ctx.consultBooked?.has(c.userId)),
};

/** 予約の記録が読めない（表が無い＝マイグレーション前・DB の失敗）。送らない側に倒すための印 */
export class ConsultBookingsUnavailableError extends Error {
  constructor() {
    super("consult_bookings_unavailable");
    this.name = "ConsultBookingsUnavailableError";
  }
}

/**
 * 予約した人を読む。失敗は ConsultBookingsUnavailableError にそろえる。
 * ログには store の失敗の文言（"... failed: <エラーコード>"。store.ts の fail が作る。アドレスを含まない）だけを出す
 */
export async function loadConsultBooked(store: MailStore, userIds: readonly string[]): Promise<Set<string>> {
  if (userIds.length === 0) return new Set();
  try {
    return await store.listConsultBookedUserIds(userIds);
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown";
    console.error("[member-mail] consult bookings read failed:", /^[a-z ]+ failed: [A-Za-z0-9_]+$/.test(message) ? message : "unknown");
    throw new ConsultBookingsUnavailableError();
  }
}

/** 常設の文面の除外条件の並び。相談の予約で外す文面だけ、学習の決まりより前に excludeConsultBooked を入れる */
function standingExclusions(key: StandingKey): readonly Exclusion[] {
  return [
    excludeSuppressed,
    excludeUnsubscribed,
    excludeTestAccount,
    ...(excludesConsultBooked(key) ? [excludeConsultBooked] : []),
    excludeByLearning,
    excludeStandingCap,
  ];
}

// ----- 学習の決まり（「学んだ」の数え方は learned.ts。分析側 #274 と同じ） -----

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * 学習の決まりの1つ。「since(入会日, 今) 以降に学んだか」で外すかを決める。
 * - excludeWhen: "learned" … その期間に学んでいたら外す / "not_learned" … その期間に学んでいなければ外す
 * - 決まりは上から順に見て、最初に当たった理由で外す
 * 「学んだ」の数え始めは、どの決まりでも入会日（日本時間0時）より前にはしない（課金前の無料の学習は数えない）
 */
export interface LearningCheck {
  reason: string;
  excludeWhen: "learned" | "not_learned";
  since(joinedAt: Date, now: Date): Date;
}

export interface LearningRule {
  checks: readonly LearningCheck[];
}

/** 327-D: 入会してから学んだ人は外す */
export const LEARNING_RULE_NOT_YET_LEARNED: LearningRule = {
  checks: [{ reason: "learned", excludeWhen: "learned", since: (joinedAt) => learningSince(joinedAt) }],
};

/** 327-E のリマインダー: 最近学んだかを見る日数（今日を含まず、日本時間の0時から） */
export const REMINDER_QUIET_DAYS = 3;
/**
 * 327-E: 入会してから1回は学んだ人だけ。ただし直近 REMINDER_QUIET_DAYS 日（日本時間の「今日の0時 − 3日」から今まで）に
 * 学んでいたら外す（まだ学んでいない人は 2日後・9日後の案内のほうで扱う）
 */
export const LEARNING_RULE_LEARNED_THEN_QUIET: LearningRule = {
  checks: [
    { reason: "not_learned", excludeWhen: "not_learned", since: (joinedAt) => learningSince(joinedAt) },
    {
      reason: "learned_recently",
      excludeWhen: "learned",
      since: (_joinedAt, now) => new Date(jstDayStart(now).getTime() - REMINDER_QUIET_DAYS * DAY_MS),
    },
  ],
};

/** 327-F の相談の案内: 入会日から何日目の0時（日本時間）以降の学習を見るか */
export const CONSULT_QUIET_FROM_DAY = 7;
/** 327-F: 入会7日目の0時（日本時間）から今までに学んだ人は外す。最初の1週間に学んだかは見ない */
export const LEARNING_RULE_QUIET_SINCE_DAY7: LearningRule = {
  checks: [
    {
      reason: "learned",
      excludeWhen: "learned",
      since: (joinedAt) => new Date(jstDayStart(joinedAt).getTime() + CONSULT_QUIET_FROM_DAY * DAY_MS),
    },
  ],
};

/** 学習の決まりが読む学習の記録の数え始め（どの決まりの since より前、かつ入会日の0時より前にしない） */
export function learningEventsSince(rule: LearningRule, joinedAt: Date, now: Date): Date {
  const floor = learningSince(joinedAt).getTime();
  const times = rule.checks.map((c) => Math.max(floor, c.since(joinedAt, now).getTime()));
  return new Date(Math.min(...times));
}

/**
 * 1人分の学習の記録から、学習の決まりで外す理由を返す（外さないなら null）。純粋関数。
 * events はその人の行だけでなくてもよい（userId で絞る）。
 */
export function learningExclusionReason(
  rule: LearningRule,
  userId: string,
  events: readonly ProgressEvent[],
  lessonIndex: LessonIndex,
  joinedAt: Date,
  now: Date,
): string | null {
  const floor = learningSince(joinedAt).getTime();
  const learnedAt = events
    .filter((e) => e.userId === userId && e.occurredAt.getTime() >= floor && isLearningEvent(e, lessonIndex))
    .map((e) => e.occurredAt.getTime());
  for (const check of rule.checks) {
    const since = Math.max(floor, check.since(joinedAt, now).getTime());
    const learned = learnedAt.some((t) => t >= since);
    if (check.excludeWhen === "learned" ? learned : !learned) return check.reason;
  }
  return null;
}

interface StandingTargetCommon {
  key: StandingKey;
  kind: MailKind;
  /**
   * 送る日から何日あとまで送ってよいか。0 ならその日だけ。
   * 範囲の中の毎朝、その日に条件に合った人を選ぶ（取りこぼしの救済だけでなく、その朝に条件に合った人も入る）。
   * 送る直前にもこの範囲を見直す（スイッチを止めて戻した行が何週間もあとに届かないように）
   */
  catchUpDays: number;
  exclusions: readonly Exclusion[];
  /** 学習の決まり（exclusions の excludeByLearning が使う。送る直前の見直しも同じ決まりを見る） */
  learning: LearningRule;
}

/** 入会日（今の Stripe 契約の最初の課金日）から数える常設の文面（327-D〜F） */
export interface JoinStandingTargetDefinition extends StandingTargetCommon {
  anchor: "join";
  /** 入会日（日本時間）から何日後の朝に送るか。入会日が0 */
  sendOnDay: number;
}

/**
 * 次の更新日（user_subscriptions.current_period_end）から数える常設の文面（renewal_first_3m）。
 * 有効にした時刻（scheduled_at）より前の入会者も対象（さかのぼる）。送る日の範囲を過ぎた人には送らない
 */
export interface RenewalStandingTargetDefinition extends StandingTargetCommon {
  anchor: "renewal";
  /** 更新日（日本時間）の何日前の朝に送るか。catchUpDays 日あと（更新日に近づく側）まで送ってよい */
  daysBeforeRenewal: number;
  /** 対象のプランの期間（user_subscriptions.duration。月） */
  planDuration: number;
}

export type StandingTargetDefinition = JoinStandingTargetDefinition | RenewalStandingTargetDefinition;

/**
 * 327-D はじめの案内: 入会の2日後の朝（日本時間）に、入会してからまだ「学んだ」がない人へ1回だけ。
 * 2日後の朝の実行が失敗したときだけ、3日後の朝に送る（それより後は送らない）。
 */
export const ONBOARDING_DAY2_TARGET: JoinStandingTargetDefinition = {
  anchor: "join",
  key: "onboarding_day2",
  kind: "signup",
  sendOnDay: 2,
  catchUpDays: 1,
  exclusions: standingExclusions("onboarding_day2"),
  learning: LEARNING_RULE_NOT_YET_LEARNED,
};

/**
 * 327-E 「続きをデザインしよう」のリマインダー: 入会の5日後の朝（日本時間）。6日後の朝まで。
 * 入会してから1回は学んだが、日本時間の「今日の0時の3日前」から今までに学んでいない人へ1回だけ。
 * おすすめの記事は出さない。まだ学んでいない人は外す（2日後・9日後の案内で扱う）
 */
export const ONBOARDING_DAY5_TARGET: JoinStandingTargetDefinition = {
  anchor: "join",
  key: "onboarding_day5",
  kind: "signup",
  sendOnDay: 5,
  catchUpDays: 1,
  exclusions: standingExclusions("onboarding_day5"),
  learning: LEARNING_RULE_LEARNED_THEN_QUIET,
};

/**
 * 327-F 30分相談の案内: 入会の9日後の朝（日本時間）。11日後の朝まで。
 * 入会7日目の0時（日本時間）から今までに学んでいない人へ1回だけ（最初の1週間に学んだかは見ない）
 */
export const ONBOARDING_DAY9_TARGET: JoinStandingTargetDefinition = {
  anchor: "join",
  key: "onboarding_day9",
  kind: "signup",
  sendOnDay: 9,
  catchUpDays: 2,
  exclusions: standingExclusions("onboarding_day9"),
  learning: LEARNING_RULE_QUIET_SINCE_DAY7,
};

// ----- 3ヶ月プランの初回の更新前の声かけ（renewal_first_3m） -----

/** 更新前の声かけ: 送る日の前何日までに「学んだ」があれば外すか（今日の0時（日本時間）から数える） */
export const RENEWAL_QUIET_DAYS = 14;
/** オーナーが個別に連絡した人を外す期間（送る日の前何日以内の連絡か。2026-12-02 オーナー決定） */
export const MANUAL_HOLD_DAYS = 30;
/** 連絡済みの表の同期がこれより古ければ（日）、カイクンの DM に知らせる */
export const MANUAL_HOLDS_STALE_DAYS = 7;
/** 初回の判定: 契約の最初の課金日 + プランの月数 と、今の更新日の差がこの日数以内なら初回 */
export const FIRST_RENEWAL_TOLERANCE_DAYS = 2;
/** 初回の判定: 同じ人の別の契約がこの日数以内に終わってから始まった契約は、つなぎ（入り直し・プラン変更）で初回ではない */
export const CONTRACT_BRIDGE_DAYS = 3;

/** 更新前の声かけ: 送る日の直前 RENEWAL_QUIET_DAYS 日（今日の0時（日本時間）から）に学んだ人は外す */
export const LEARNING_RULE_QUIET_BEFORE_RENEWAL: LearningRule = {
  checks: [
    {
      reason: "learned_recently",
      excludeWhen: "learned",
      since: (_joinedAt, now) => new Date(jstDayStart(now).getTime() - RENEWAL_QUIET_DAYS * DAY_MS),
    },
  ],
};

export const excludeNotFirstRenewal: Exclusion = {
  reason: "not_first_renewal",
  excludes: (c, ctx) => Boolean(ctx.notFirstRenewal?.has(c.userId)),
};

export const excludeNeverSignedIn: Exclusion = {
  reason: "never_signed_in",
  excludes: (c, ctx) => Boolean(ctx.neverSignedIn?.has(c.userId)),
};

export const excludeManualHold: Exclusion = {
  reason: "contacted_by_owner",
  excludes: (c, ctx) => Boolean(ctx.manualHolds?.has(c.userId)),
};

/**
 * オーナーが個別に連絡した人（member_mail_manual_holds）を外す常設の文面。
 * ★外す文面を変えるときは、この並びだけを変える
 */
export const MANUAL_HOLD_EXCLUDED_KEYS: readonly StandingKey[] = ["renewal_first_3m"];

export function excludesManualHold(key: StandingKey): boolean {
  return MANUAL_HOLD_EXCLUDED_KEYS.includes(key);
}

/** 連絡済みの表が読めない（表が無い＝マイグレーション前・DB の失敗）。送らない側に倒すための印 */
export class ManualHoldsUnavailableError extends Error {
  constructor() {
    super("manual_holds_unavailable");
    this.name = "ManualHoldsUnavailableError";
  }
}

/** 連絡済みの人を読む（送る日の前 MANUAL_HOLD_DAYS 日以内の連絡）。失敗は ManualHoldsUnavailableError にそろえる */
export async function loadManualHolds(store: MailStore, userIds: readonly string[], now: Date): Promise<Set<string>> {
  if (userIds.length === 0) return new Set();
  const sinceDay = jstDateString(new Date(jstDayStart(now).getTime() - MANUAL_HOLD_DAYS * DAY_MS));
  try {
    return await store.listManualHoldUserIds(userIds, sinceDay);
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown";
    console.error("[member-mail] manual holds read failed:", /^[a-z ]+ failed: [A-Za-z0-9_]+$/.test(message) ? message : "unknown");
    throw new ManualHoldsUnavailableError();
  }
}

/**
 * ★スイッチ: 更新前の声かけで「送る日の前14日に学んだ人」を外すか。
 *   true  … 外す（今まで・既定。2026-12-08 時点でオーナーは「最近学んだ人も含めるか」を決めていない）
 *   false … 外さない（最近学んだ人にも送る）
 * 選ぶときと送る直前の見直しの両方が RENEWAL_FIRST_3M_TARGET.exclusions を使うので、ここを変えれば両方に効く
 */
export const RENEWAL_EXCLUDE_RECENT_LEARNERS = true;

/** 更新前の声かけの除外の並び（excludeRecentLearners が false なら「学んだ」だけを抜く。ほかの順は変えない） */
export function renewalFirst3mExclusions(excludeRecentLearners: boolean): Exclusion[] {
  return [
    excludeNotFirstRenewal,
    excludeCancelScheduled,
    excludeNeverSignedIn,
    ...(excludeRecentLearners ? [excludeByLearning] : []),
    excludeManualHold,
    excludeSuppressed,
    excludeUnsubscribed,
    excludeTestAccount,
    excludeStandingCap,
  ];
}

/**
 * 3ヶ月プランの初回の更新の21日前の朝（日本時間）。取りこぼしの救済で19日前の朝まで（22日前・18日前は送らない）。
 * 対象・除外（上から順に、最初に当たった理由で数える）:
 *   候補: 課金中・3ヶ月プラン（duration=3）・次の更新日が送る日の範囲に入る人（1ヶ月プランは候補にしない）
 *   1. 初回の更新でない（not_first_renewal）
 *   2. 解約予約中（cancel_scheduled）
 *   3. 新サイトに一度もログインしていない（never_signed_in）
 *   4. 送る日の直前14日に学んだ（learned_recently。「学んだ」はほかの常設の文面と同じ数え方。
 *      RENEWAL_EXCLUDE_RECENT_LEARNERS が false なら外さない）
 *   5. オーナーが送る日の前30日以内に個別に連絡した（contacted_by_owner）
 *   6. 共通: 届かない・配信停止（comeback）・テスト用アカウント・常設の文面14日3通まで
 * 30分相談を予約した人は外さない。週1通の上限は見ない・数えない（WEEKLY_CAP_EXEMPT_KINDS）
 */
export const RENEWAL_FIRST_3M_TARGET: RenewalStandingTargetDefinition = {
  anchor: "renewal",
  key: "renewal_first_3m",
  kind: "renewal",
  daysBeforeRenewal: 21,
  catchUpDays: 2,
  planDuration: 3,
  exclusions: renewalFirst3mExclusions(RENEWAL_EXCLUDE_RECENT_LEARNERS),
  learning: LEARNING_RULE_QUIET_BEFORE_RENEWAL,
};

export const STANDING_TARGETS: Record<StandingKey, StandingTargetDefinition> = {
  onboarding_day2: ONBOARDING_DAY2_TARGET,
  onboarding_day5: ONBOARDING_DAY5_TARGET,
  onboarding_day9: ONBOARDING_DAY9_TARGET,
  renewal_first_3m: RENEWAL_FIRST_3M_TARGET,
};

/** 常設の文面どうしの間を、日本時間の日付で何日以上あけるか（送る日の範囲で守る。テストで確かめる） */
export const STANDING_MIN_GAP_DAYS = 2;

/**
 * 入会日（今の Stripe 契約の最初の課金日）と有効にした時刻から、今日が送る日か。
 * 入会日は store.listContractStartsSince / getContractStart の説明のとおり。
 * アカウントの古さは見ない（新規＝Stripe の新規課金の全員。出戻りで新しく契約した人も入る＝オーナー決定）
 */
export function isStandingDue(
  def: JoinStandingTargetDefinition,
  joinedAt: Date | null,
  activatedAt: Date | null,
  now: Date,
): boolean {
  if (!joinedAt || !activatedAt) return false;
  if (joinedAt.getTime() < activatedAt.getTime()) return false; // 有効にする前の入会者にはさかのぼらない
  const days = jstDaysBetween(joinedAt, now);
  return days >= def.sendOnDay && days <= def.sendOnDay + def.catchUpDays;
}

/**
 * 更新前の声かけ: 次の更新日（日本時間の日付）と有効にした時刻から、今日が送る日か。
 * 更新日の daysBeforeRenewal 日前〜(daysBeforeRenewal - catchUpDays) 日前の朝だけ。
 * 有効にした時刻より前の入会者にもさかのぼる（有効にした時刻は「NULL なら何もしない」にだけ使う）
 */
export function isRenewalDue(
  def: RenewalStandingTargetDefinition,
  currentPeriodEnd: Date | null,
  activatedAt: Date | null,
  now: Date,
): boolean {
  if (!currentPeriodEnd || !activatedAt) return false;
  const daysBefore = jstDaysBetween(now, currentPeriodEnd);
  return daysBefore <= def.daysBeforeRenewal && daysBefore >= def.daysBeforeRenewal - def.catchUpDays;
}

/** 更新前の声かけの候補を読む範囲: 次の更新日が [今日の0時 + (前日数 - 救済日数) 日, 今日の0時 + (前日数 + 1) 日) */
export function renewalCandidateWindow(def: RenewalStandingTargetDefinition, now: Date): { from: Date; to: Date } {
  const day0 = jstDayStart(now).getTime();
  return {
    from: new Date(day0 + (def.daysBeforeRenewal - def.catchUpDays) * DAY_MS),
    to: new Date(day0 + (def.daysBeforeRenewal + 1) * DAY_MS),
  };
}

/**
 * months か月あと（Stripe の月ごとの更新と同じ: 同じ日が無い月は月末にそろえる。例 11/30 + 3か月 = 2/28）。
 * Stripe は UTC で数えるので UTC の年月日で計算する
 */
export function addMonthsClamped(at: Date, months: number): Date {
  const y = at.getUTCFullYear();
  const m = at.getUTCMonth() + months;
  const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const day = Math.min(at.getUTCDate(), lastDay);
  return new Date(
    Date.UTC(y, m, day, at.getUTCHours(), at.getUTCMinutes(), at.getUTCSeconds(), at.getUTCMilliseconds()),
  );
}

/** 契約1つの最初の課金日（その契約ID の行の min(start)）。行が無ければ null */
export function contractStartOf(stripeSubscriptionId: string, contracts: readonly ContractRow[]): Date | null {
  let first: number | null = null;
  for (const c of contracts) {
    if (c.stripeSubscriptionId !== stripeSubscriptionId) continue;
    if (first === null || c.start.getTime() < first) first = c.start.getTime();
  }
  return first === null ? null : new Date(first);
}

/**
 * 今の更新が、この契約の初回の更新か（DB だけで決める。2026-12-03 ステップ0の結果）。純粋関数。
 * - public.subscriptions にこの契約の行が無い → 初回でない
 * - 契約の最初の課金日 + months か月（月末にそろえる）と、今の更新日（current_period_end）の差が ±2日を超える → 初回でない
 *   （同じ契約で1ヶ月→3ヶ月に変えた人・2回目以降の更新はここで外れる）
 * - 同じ人の別の契約が、この契約より前に始まっていて、この契約の始まりの3日前より後に終わっている → 初回でない
 *   （入り直し・新しい契約への切り替えのつなぎ。分析側の在籍のつなぎ方と同じ。
 *    切り替えでは新しい契約を作ってから古い契約を止めるので、古い契約の終わりが新しい契約の始まりより少し後になることもある＝それも含める）
 */
export function isFirstRenewal(member: MemberCandidate, contracts: readonly ContractRow[], months: number): boolean {
  const subId = member.stripeSubscriptionId;
  if (!subId || !member.currentPeriodEnd) return false;
  const start = contractStartOf(subId, contracts);
  if (!start) return false;
  const expected = addMonthsClamped(start, months);
  if (Math.abs(member.currentPeriodEnd.getTime() - expected.getTime()) > FIRST_RENEWAL_TOLERANCE_DAYS * DAY_MS) {
    return false;
  }
  const bridgeFrom = start.getTime() - CONTRACT_BRIDGE_DAYS * DAY_MS;
  for (const c of contracts) {
    if (c.userId !== member.userId || c.stripeSubscriptionId === subId) continue;
    const otherStart = contractStartOf(c.stripeSubscriptionId, contracts);
    if (!otherStart || otherStart.getTime() >= start.getTime()) continue;
    if (c.end && c.end.getTime() >= bridgeFrom) return false;
  }
  return true;
}

/**
 * 更新前の声かけの除外の材料（選ぶときと送る直前の見直しで同じものを使う）。
 * 配信停止・届かない・テスト用アカウントは入れない（選ぶときは selectRenewalTargets が、送る直前は送る処理が見る）。
 * 連絡済みの表が読めなければ ManualHoldsUnavailableError を投げる
 */
async function loadRenewalContext(
  store: MailStore,
  def: RenewalStandingTargetDefinition,
  members: readonly MemberCandidate[],
  lessonIndex: LessonIndex,
  now: Date,
): Promise<Pick<ExclusionContext, "notFirstRenewal" | "neverSignedIn" | "learningReasons" | "manualHolds" | "standingCapped">> {
  const ids = members.map((m) => m.userId);
  const capSince = new Date(now.getTime() - STANDING_CAP_WINDOW_DAYS * DAY_MS);
  const [contracts, capCounts, manualHolds] = await Promise.all([
    store.listUserContracts(ids),
    store.countStandingMailsSince(capSince, ids),
    loadManualHolds(store, ids, now),
  ]);
  const notFirstRenewal = new Set<string>();
  const joinedAt = new Map<string, Date>();
  for (const m of members) {
    if (!isFirstRenewal(m, contracts, def.planDuration)) {
      notFirstRenewal.add(m.userId);
      continue;
    }
    joinedAt.set(m.userId, contractStartOf(m.stripeSubscriptionId!, contracts)!);
  }
  // 初回の人だけ、ログインと学習を読む（初回でない人は1つめの理由で外れる）
  const firsts = members.filter((m) => joinedAt.has(m.userId));
  const neverSignedIn = new Set<string>();
  for (const m of firsts) {
    if (!(await store.hasSignedIn(m.userId))) neverSignedIn.add(m.userId);
  }
  const learningReasons = new Map<string, string>();
  if (firsts.length > 0) {
    const earliest = new Date(
      Math.min(...firsts.map((m) => learningEventsSince(def.learning, joinedAt.get(m.userId)!, now).getTime())),
    );
    const events = await store.listProgressEvents(
      firsts.map((m) => m.userId),
      earliest,
    );
    for (const m of firsts) {
      const reason = learningExclusionReason(def.learning, m.userId, events, lessonIndex, joinedAt.get(m.userId)!, now);
      if (reason) learningReasons.set(m.userId, reason);
    }
  }
  const standingCapped = new Set([...capCounts].filter(([, n]) => n >= STANDING_CAP_MAX).map(([id]) => id));
  return { notFirstRenewal, neverSignedIn, learningReasons, manualHolds, standingCapped };
}

/** 更新前の声かけの対象を選ぶ（候補は3ヶ月プランで今日が送る日の人だけ。除外条件は RENEWAL_FIRST_3M_TARGET の並び） */
async function selectRenewalTargets(
  input: StandingSelectionInput & { def: RenewalStandingTargetDefinition },
): Promise<TargetSelection> {
  const { store, def, campaign, lessonIndex, testEmailPrefixes, now } = input;
  const category = CATEGORY_OF_KIND[def.kind];
  const { from, to } = renewalCandidateWindow(def, now);
  const due = (await store.listRenewalCandidates(from, to)).filter(
    (m) => m.duration === def.planDuration && isRenewalDue(def, m.currentPeriodEnd ?? null, campaign.scheduledAt ?? null, now),
  );
  if (due.length === 0) return { included: [], excluded: {}, candidates: 0 };
  const [unsubscribed, suppressed, renewalCtx] = await Promise.all([
    store.listUnsubscribedUserIds(category),
    store.listSuppressedUserIds(),
    loadRenewalContext(store, def, due, lessonIndex, now),
  ]);
  const testAccounts = await loadTestAccounts(store, due, testEmailPrefixes);
  return applyExclusions(due, def.exclusions, {
    category,
    unsubscribed,
    suppressed,
    mailedThisWeek: new Set(),
    now,
    testAccounts,
    ...renewalCtx,
  });
}

/** テスト用アカウント: アドレスは判定にだけ使い、どこにも残さない */
async function loadTestAccounts(
  store: MailStore,
  members: readonly MemberCandidate[],
  testEmailPrefixes: readonly string[],
): Promise<Set<string>> {
  const testAccounts = new Set<string>();
  if (testEmailPrefixes.length === 0) return testAccounts;
  for (const m of members) {
    const email = await store.getEmailAddress(m.userId);
    if (email && isTestAccountEmail(email, testEmailPrefixes)) testAccounts.add(m.userId);
  }
  return testAccounts;
}

/**
 * 書き出した行が、今も送る日の範囲の中か（文面のスイッチで待たせた行を終えるかの判断に使う）。
 * 入会日から数える文面は入会日、更新前の声かけは今の更新日とプランで見る
 */
export async function isStandingRowDue(
  store: MailStore,
  def: StandingTargetDefinition,
  campaign: Campaign,
  userId: string,
  now: Date,
): Promise<boolean> {
  const member = await store.getPaidMember(userId);
  if (def.anchor === "renewal") {
    return (
      member !== null &&
      member.duration === def.planDuration &&
      isRenewalDue(def, member.currentPeriodEnd ?? null, campaign.scheduledAt ?? null, now)
    );
  }
  const joinedAt = member?.stripeSubscriptionId ? await store.getContractStart(member.stripeSubscriptionId) : null;
  return isStandingDue(def, joinedAt, campaign.scheduledAt ?? null, now);
}

/** 入会日を探す範囲（送る日＋取りこぼしの日＋1日のゆとり） */
function joinLookbackStart(def: JoinStandingTargetDefinition, now: Date): Date {
  return new Date(jstDayStart(now).getTime() - (def.sendOnDay + def.catchUpDays + 1) * 24 * 60 * 60 * 1000);
}

/** メールアドレスがテスト用アカウントの頭で始まるか（大文字・小文字を区別しない） */
export function isTestAccountEmail(email: string, prefixes: readonly string[]): boolean {
  const lower = email.trim().toLowerCase();
  return prefixes.some((p) => p.trim().length > 0 && lower.startsWith(p.trim().toLowerCase()));
}

/** 「学んだ」の数え始め: 入会日（最初の課金日）の日本時間0時（分析側の since＝課金日と同じ日単位） */
export function learningSince(joinedAt: Date): Date {
  return jstDayStart(joinedAt);
}

export interface StandingSelectionInput {
  store: MailStore;
  def: StandingTargetDefinition;
  campaign: Campaign;
  lessonIndex: LessonIndex;
  testEmailPrefixes: readonly string[];
  now: Date;
}

/** 常設の文面の対象を選ぶ（今日が送る日の人だけを候補にし、除外条件を当てる） */
export async function selectStandingTargets(input: StandingSelectionInput): Promise<TargetSelection> {
  if (input.def.anchor === "renewal") return selectRenewalTargets({ ...input, def: input.def });
  const { store, campaign, lessonIndex, testEmailPrefixes, now } = input;
  const def = input.def;
  const category = CATEGORY_OF_KIND[def.kind];
  const [members, starts] = await Promise.all([
    store.listPaidMembers(),
    store.listContractStartsSince(joinLookbackStart(def, now)),
  ]);
  // 決済が終わっていない（subscriptions に行が無い）契約は starts に入らないので対象外
  const joinedAt = new Map<string, Date>();
  for (const m of members) {
    const at = m.stripeSubscriptionId ? starts.get(m.stripeSubscriptionId) : undefined;
    if (at && isStandingDue(def, at, campaign.scheduledAt ?? null, now)) joinedAt.set(m.userId, at);
  }
  const due = members.filter((m) => joinedAt.has(m.userId));
  const empty: TargetSelection = { included: [], excluded: {}, candidates: 0 };
  if (due.length === 0) return empty;

  const ids = due.map((m) => m.userId);
  const earliest = new Date(
    Math.min(...due.map((m) => learningEventsSince(def.learning, joinedAt.get(m.userId)!, now).getTime())),
  );
  const capSince = new Date(now.getTime() - STANDING_CAP_WINDOW_DAYS * 24 * 60 * 60 * 1000);
  const [unsubscribed, suppressed, events, capCounts, consultBooked] = await Promise.all([
    store.listUnsubscribedUserIds(category),
    store.listSuppressedUserIds(),
    store.listProgressEvents(ids, earliest),
    store.countStandingMailsSince(capSince, ids),
    // 相談の予約で外す文面だけ読む（327-E は読まない）。読めなければ ConsultBookingsUnavailableError
    excludesConsultBooked(def.key) ? loadConsultBooked(store, ids) : Promise.resolve(new Set<string>()),
  ]);

  const testAccounts = await loadTestAccounts(store, due, testEmailPrefixes);
  const standingCapped = new Set([...capCounts].filter(([, n]) => n >= STANDING_CAP_MAX).map(([id]) => id));
  const learningReasons = new Map<string, string>();
  for (const m of due) {
    const reason = learningExclusionReason(def.learning, m.userId, events, lessonIndex, joinedAt.get(m.userId)!, now);
    if (reason) learningReasons.set(m.userId, reason);
  }

  return applyExclusions(due, def.exclusions, {
    category,
    unsubscribed,
    suppressed,
    mailedThisWeek: new Set(),
    now,
    testAccounts,
    learningReasons,
    standingCapped,
    consultBooked,
  });
}

/**
 * 送る直前の見直し（常設の文面・本番の送信）。送ってよければ null、だめなら理由。
 * 配信停止・届かないは送る処理が共通で見る。テスト用アカウントはアドレスを読んだあとに送る処理が見る。
 * 相談の予約（CONSULT_BOOKED_EXCLUDED_KEYS の文面だけ）が読めなければ ConsultBookingsUnavailableError を投げる。
 * 連絡済みの表（MANUAL_HOLD_EXCLUDED_KEYS の文面だけ）が読めなければ ManualHoldsUnavailableError を投げる。
 * 更新前の声かけは、選ぶときと同じ除外条件の並び（RENEWAL_FIRST_3M_TARGET.exclusions）で見直す
 */
export async function standingIneligibleReason(input: {
  store: MailStore;
  def: StandingTargetDefinition;
  campaign: Campaign;
  userId: string;
  lessonIndex: LessonIndex;
  now: Date;
}): Promise<string | null> {
  const { store, def, campaign, userId, lessonIndex, now } = input;
  const member = await store.getPaidMember(userId);
  if (!member) return "not_eligible";
  if (def.anchor === "renewal") {
    if (member.duration !== def.planDuration) return "not_3m_plan";
    if (!isRenewalDue(def, member.currentPeriodEnd ?? null, campaign.scheduledAt ?? null, now)) return "not_due";
    const renewalCtx = await loadRenewalContext(store, def, [member], lessonIndex, now);
    const selection = applyExclusions([member], def.exclusions, {
      category: CATEGORY_OF_KIND[def.kind],
      // 配信停止・届かない・テスト用アカウントは送る処理が共通で見る
      unsubscribed: new Set(),
      suppressed: new Set(),
      mailedThisWeek: new Set(),
      now,
      testAccounts: new Set(),
      ...renewalCtx,
    });
    return selection.excludedUsers?.[0]?.reason ?? null;
  }
  const joinedAt = member.stripeSubscriptionId ? await store.getContractStart(member.stripeSubscriptionId) : null;
  if (!joinedAt) return "not_eligible"; // 決済の記録が無い
  if (!isStandingDue(def, joinedAt, campaign.scheduledAt ?? null, now)) return "not_due";
  // 書き出したあとに相談を予約した人には送らない（選ぶときと同じ突き合わせ）
  if (excludesConsultBooked(def.key) && (await loadConsultBooked(store, [userId])).has(userId)) return "consult_booked";
  // 選ぶときと同じ学習の決まりで見直す（例: 書き出したあとに学んだ / 327-E で最近学んだ）
  const events = await store.listProgressEvents([userId], learningEventsSince(def.learning, joinedAt, now));
  const learningReason = learningExclusionReason(def.learning, userId, events, lessonIndex, joinedAt, now);
  if (learningReason) return learningReason;
  const capSince = new Date(now.getTime() - STANDING_CAP_WINDOW_DAYS * 24 * 60 * 60 * 1000);
  const counts = await store.countStandingMailsSince(capSince, [userId]);
  if ((counts.get(userId) ?? 0) >= STANDING_CAP_MAX) return "standing_cap";
  return null;
}

export interface TargetSelection {
  included: MemberCandidate[];
  excluded: Record<string, number>;
  candidates: number;
  /** 外した人と理由（327-J。カイクンの DM の報告にだけ使う。保存する人数・ログには入れない） */
  excludedUsers?: { userId: string; reason: string }[];
}

/** 候補に除外条件を当てる（純粋関数） */
export function applyExclusions(
  candidates: MemberCandidate[],
  exclusions: readonly Exclusion[],
  ctx: ExclusionContext,
): TargetSelection {
  const included: MemberCandidate[] = [];
  const excluded: Record<string, number> = {};
  const excludedUsers: { userId: string; reason: string }[] = [];
  const seen = new Set<string>();
  for (const c of candidates) {
    if (seen.has(c.userId)) continue; // 同じ人を2回数えない
    seen.add(c.userId);
    const hit = exclusions.find((e) => e.excludes(c, ctx));
    if (hit) {
      const reason = hit.reasonOf ? hit.reasonOf(c, ctx) : hit.reason;
      excluded[reason] = (excluded[reason] ?? 0) + 1;
      excludedUsers.push({ userId: c.userId, reason });
    } else {
      included.push(c);
    }
  }
  return { included, excluded, candidates: seen.size, excludedUsers };
}

/** 対象を選ぶ（DB から候補と除外の材料を読み、除外条件を当てる） */
export async function selectTargets(
  store: MailStore,
  def: TargetDefinition,
  campaignId: string,
  now: Date,
): Promise<TargetSelection> {
  const category = CATEGORY_OF_KIND[def.kind];
  const [candidates, unsubscribed, suppressed, mailedThisWeek] = await Promise.all([
    def.listCandidates(store),
    store.listUnsubscribedUserIds(category),
    store.listSuppressedUserIds(),
    def.countsTowardWeeklyCap
      ? store.listUsersMailedSince(jstWeekStart(now), WEEKLY_CAP_CATEGORIES, campaignId)
      : Promise.resolve(new Set<string>()),
  ]);
  return applyExclusions(candidates, def.exclusions, {
    category,
    unsubscribed,
    suppressed,
    mailedThisWeek,
    now,
  });
}

/** 人数だけ出す結果（名前・アドレス・user_id を含めない） */
export function summarize(
  kind: MailKind,
  mode: MailMode,
  approved: boolean,
  selection: TargetSelection,
  now: Date,
): CountSummary {
  const byPlan: Record<string, number> = {};
  const byTenure: Record<string, number> = {};
  let cancelScheduled = 0;
  for (const c of selection.included) {
    const plan = `${c.planType ?? "unknown"}_${c.duration ?? "?"}m`;
    byPlan[plan] = (byPlan[plan] ?? 0) + 1;
    const t = tenureBucket(c.createdAt, now);
    byTenure[t] = (byTenure[t] ?? 0) + 1;
    if (c.cancelAtPeriodEnd) cancelScheduled += 1;
  }
  return {
    kind,
    mode,
    approved,
    candidates: selection.candidates,
    willSend: selection.included.length,
    excluded: selection.excluded,
    byPlan,
    byTenure,
    cancelScheduled,
  };
}
