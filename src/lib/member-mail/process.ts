/**
 * 会員メール（#264 スライス1）の送る処理。
 *
 * 流れ（264 §5-2・§5-5）:
 *   1. prepareCampaign: 対象を選ぶ。
 *        count（人数だけ）→ 人数を記録して運用 Slack に出す（送らない・記録の行も作らない）
 *        owner（オーナーだけ）→ オーナーの行を送信の記録に書く
 *        all（全員）→ 対象全員の行を送信の記録に書く（1回だけ）
 *   2. runSendBatch: 送信の記録から1人ずつ送る（1回に数十人まで・1日の上限・送ってよい時間帯）
 *
 * 安全策（#238 と同じ考え方。二重送信しない・分からないときは送り直さない）:
 * - 行は条件付き UPDATE ... RETURNING で確保（claim）。確保した処理だけが進める
 * - 送る直前に status=sending を永続化してから Resend に送る。Idempotency-Key は送信記録の行ID
 * - タイムアウト・5xx・応答不明 → needs_review（自動で送り直さない）。Resend が番号を覚えるのは24時間だけなので、本当の守りは記録の一意制約
 * - スイッチ・承認・配信停止・届かない・週の上限・契約は、送る1通ごとに読み直す（すぐ止まる）
 * - 承認の印がない文面は、どのモードでも送らない
 * - 1回分の文面を全員に送るのは、承認に加えて「全員に送る許可」（release_version）が今の版にあるときだけ（#366）。
 *   承認だけならオーナーにだけ送れる（sendOwnerPreview で、その文面だけをすぐ送る）
 * - ログ・記録・通知にメールアドレスを出さない（行IDと理由コードだけ）
 * - 30分相談を予約した人（327-F・targets.ts の CONSULT_BOOKED_EXCLUDED_KEYS の文面）は、選ぶときと送る直前の両方で外す
 * - オーナーが個別に連絡した人（targets.ts の MANUAL_HOLD_EXCLUDED_KEYS の文面）も、選ぶときと送る直前の両方で外す。
 *   連絡済みの表が読めなければ、書き出さない・送らない
 */
import {
  getCampaignBlockReason,
  getReleaseBlockReason,
  MergeFieldMissingError,
  mergeFieldsOf,
  mergeFieldsUsedIn,
  renderMail,
  unsubscribeHeaders,
  type MergeField,
} from "./content";
import { isWithinSendWindow, jstDayStart, jstMonthDayWeekdayLabel, jstWeekStart, nextMondayEightJst } from "./dates";
import type { LessonIndex } from "./learned";
import { peopleLines, reasonLabel } from "./member-labels";
import type { MailOpsPeople, NotifyMailOps } from "./ops-alert";
import { slackCountLines, type SlackDmDeps } from "./slack-dm";
import {
  ConsultBookingsUnavailableError,
  excludesConsultBooked,
  excludesManualHold,
  isStandingRowDue,
  isTestAccountEmail,
  ManualHoldsUnavailableError,
  MANUAL_HOLDS_STALE_DAYS,
  selectStandingTargets,
  selectTargets,
  standingIneligibleReason,
  STANDING_TARGETS,
  summarize,
  TARGETS,
} from "./targets";
import {
  CATEGORY_OF_KIND,
  isStandingKey,
  MAIL_MODES,
  WEEKLY_CAP_CATEGORIES,
  type Campaign,
  type CountSummary,
  type DeliveryPatch,
  type DeliveryRow,
  type DeliveryStatus,
  type MailClient,
  type MailKind,
  type MailMode,
  type MailStore,
  type NewDelivery,
} from "./types";
import { createUnsubscribeToken, oneClickUrl, unsubscribePageUrl } from "./unsubscribe-token";

export const LEASE_MS = 2 * 60 * 1000;
/** これより古い sending は「送れたか分からない」として needs_review にする */
export const STALE_SENDING_MS = 10 * 60 * 1000;
/** 速さ・1日の上限で断られたとき、次に試すまでの間隔 */
export const THROTTLE_RETRY_MS = 60 * 60 * 1000;

export interface MailDeps {
  store: MailStore;
  /** Resend の鍵などが無いときは null（人数だけ出すは動く・送る処理は止まる） */
  mail: MailClient | null;
  notifyOps: NotifyMailOps;
  now: () => Date;
  newToken: () => string;
  siteUrl: string;
  from: string;
  replyTo: string | null;
  unsubscribeSecret: string;
  /**
   * 「学んだ」の判定に使うレッスンと記事のつながり（Sanity）。常設の文面だけが使う。
   * 読めなければ例外を投げる（常設の文面は書き出さず・送らない）
   */
  loadLessonIndex: () => Promise<LessonIndex>;
  /** 常設の文面の Slack DM（#327-H）。送るのは route の最後の runSlackDmBatch。ここでは人数の行だけに使う */
  slackDm?: SlackDmDeps | null;
  /**
   * Cal.com の webhook の鍵（CALCOM_WEBHOOK_SECRET）が入っているか（327-F）。
   * 入っていないと相談の予約が記録されないので、予約した人を外す文面（CONSULT_BOOKED_EXCLUDED_KEYS）は
   * 人数だけ出す（count）より上では書き出さない
   */
  consultWebhookConfigured: boolean;
  /**
   * カイクンの DM（SLACK_OWNER_DM_WEBHOOK_URL）が入っているか（327-J）。
   * 入っていなければ名前を引かない（運用チャンネルには名前を出さないので、引いても捨てるだけ）
   */
  ownerReportNames?: boolean;
}

/** 全体と種類ごとのスイッチのうち、弱いほう（off < count < owner < all） */
export function effectiveMode(global: MailMode, kind: MailMode): MailMode {
  return MAIL_MODES.indexOf(global) <= MAIL_MODES.indexOf(kind) ? global : kind;
}

/**
 * 常設の文面だけ: 文面ごとのスイッチ（standing_mode）。未設定（マイグレーション前）なら count（全員には送らない）。
 * 1回分の文面（weekly など）は値があっても見ない（all）。文面が見つからなければ止める（off）
 */
export function campaignModeOf(campaign: Campaign | null): MailMode {
  if (!campaign) return "off";
  return campaign.standingKey ? (campaign.standingMode ?? "count") : "all";
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * 文面ごとのスイッチ（standing_mode）が下がったために送れない常設の文面の行。
 * - 会員の行で、送る日の範囲をもう過ぎていれば、送らずに終える（not_due。あとで上げ直しても古い行が届かない）
 * - それ以外は翌日（日本時間の0時）まで待たせる（毎回の実行で拾い直して paused を出し続けない）
 */
async function holdForCampaignMode(ctx: Ctx, campaign: Campaign, reason: string): Promise<DeliveryOutcome> {
  const { deps, row } = ctx;
  const now = deps.now();
  if (row.audience === "all" && isStandingKey(campaign.standingKey)) {
    if (!(await isStandingRowDue(deps.store, STANDING_TARGETS[campaign.standingKey], campaign, row.userId, now))) {
      return finish(ctx, { status: "skipped", reason: "not_due" }, "skipped");
    }
  }
  return backToQueue(ctx, reason, "paused", new Date(jstDayStart(now).getTime() + DAY_MS));
}

async function currentMode(store: MailStore, kind: MailKind): Promise<MailMode> {
  const settings = await store.getSettings();
  if (!settings) return "off";
  return effectiveMode(settings.mode, await store.getKindMode(kind));
}

function logEvent(event: string, extra?: Record<string, unknown>) {
  // 個人情報は出さない（行ID・理由コード・件数だけ）
  console.log(`[member-mail] ${event}`, extra ?? {});
}

// =============================================================================
// 1. 対象を選んで送信の記録に書く
// =============================================================================

export type PrepareResult =
  | { outcome: "off" }
  | { outcome: "unsupported_kind" }
  | { outcome: "counted"; count: CountSummary }
  | { outcome: "blocked"; reason: string }
  | { outcome: "enqueued"; audience: "owner" | "all"; inserted: number; count?: CountSummary }
  | { outcome: "already_enqueued" }
  /** 常設の文面: 送ってよい時間の外 / 今日はもう人数を出した */
  | { outcome: "outside_window" }
  | { outcome: "already_counted" };

export async function prepareCampaign(deps: MailDeps, campaign: Campaign): Promise<PrepareResult> {
  // 常設の文面は別の流れ（毎日、条件に合った人だけ足す）
  if (campaign.standingKey) return prepareStandingCampaign(deps, campaign);
  const { store } = deps;
  const now = deps.now();
  const settings = await store.getSettings();
  if (!settings) return { outcome: "off" };
  const mode = effectiveMode(settings.mode, await store.getKindMode(campaign.kind));
  // 全員に送る許可があるのに、スイッチが all 未満で全員に書き出さない文面は、文面ごとに1件知らせる（#366。
  // 送り始めから7日を過ぎると拾われなくなるため、黙って期限切れにしない）。count のときは人数のお知らせに書き足す
  const releasedButHeld = !campaign.enqueuedAt && mode !== "all" && isReleasedForAll(campaign);
  if (mode === "off") {
    if (releasedButHeld) await notifyReleasedButHeld(deps, campaign, mode);
    return { outcome: "off" };
  }

  const def = TARGETS[campaign.kind];
  if (!def) return { outcome: "unsupported_kind" };
  const blockReason = getCampaignBlockReason(campaign);
  const category = CATEGORY_OF_KIND[campaign.kind];

  if (mode === "count") {
    const selection = await selectTargets(store, def, campaign.id, now);
    const count = summarize(campaign.kind, mode, blockReason === null, selection, now);
    await store.saveCount(campaign.id, count, now);
    await deps.notifyOps({
      title: countedTitle(campaign.label),
      routine: true,
      counts: {
        candidates: count.candidates,
        will_send: count.willSend,
        ...prefixKeys("excluded_", count.excluded),
        cancel_scheduled: count.cancelScheduled,
      },
      note: [
        blockReason ? `文面はまだ送れない状態です（${blockReason}）。` : "文面は承認済みです。",
        releasedButHeld ? releasedButHeldNote(campaign, mode, now) : "",
      ].join(""),
      people: await selectionPeople(deps, selection, "送るとしたら"),
    });
    logEvent("counted", { campaignId: campaign.id, willSend: count.willSend });
    return { outcome: "counted", count };
  }

  // owner / all は承認済みの文面だけ（承認の印がない文面は、どのモードでも送らない）
  if (blockReason) {
    await deps.notifyOps({
      title: `文面が承認されていないため送りません（${campaign.label}）`,
      counts: { [blockReason]: 1 },
    });
    logEvent("prepare_blocked", { campaignId: campaign.id, reason: blockReason });
    return { outcome: "blocked", reason: blockReason };
  }

  if (mode === "owner") {
    const rows: NewDelivery[] = settings.ownerUserIds.map((userId) => ({
      campaignId: campaign.id,
      userId,
      kind: campaign.kind,
      category,
      audience: "owner",
      contentVersion: campaign.contentVersion,
    }));
    const inserted = rows.length > 0 ? await store.insertDeliveries(rows) : 0;
    if (releasedButHeld) await notifyReleasedButHeld(deps, campaign, mode);
    logEvent("enqueued_owner", { campaignId: campaign.id, inserted });
    return { outcome: "enqueued", audience: "owner", inserted };
  }

  // all: 対象の書き出しは1回だけ（毎回足すと、あとから入った人に古い号が届くため）
  if (campaign.enqueuedAt) return { outcome: "already_enqueued" };
  // 全員に送るのは「全員に送る許可」が今の版にあるときだけ（#366。承認は見るための印で、それだけでは全員に送らない）
  const releaseReason = getReleaseBlockReason(campaign);
  if (releaseReason) {
    await deps.notifyOps({
      title: `全員に送る許可がまだ無いため送りません（${campaign.label}）`,
      counts: { [releaseReason]: 1 },
    });
    logEvent("prepare_blocked", { campaignId: campaign.id, reason: releaseReason });
    return { outcome: "blocked", reason: releaseReason };
  }
  const selection = await selectTargets(store, def, campaign.id, now);
  const count = summarize(campaign.kind, mode, true, selection, now);
  const rows: NewDelivery[] = selection.included.map((c) => ({
    campaignId: campaign.id,
    userId: c.userId,
    kind: campaign.kind,
    category,
    audience: "all",
    contentVersion: campaign.contentVersion,
  }));
  const inserted = rows.length > 0 ? await store.insertDeliveries(rows) : 0;
  await store.saveCount(campaign.id, count, now);
  await store.markEnqueued(campaign.id, now);
  await deps.notifyOps({
    title: `全員に送る準備をしました（${campaign.label}）`,
    routine: true,
    counts: { queued: inserted, ...prefixKeys("excluded_", count.excluded) },
    people: await selectionPeople(deps, selection, "送る"),
  });
  logEvent("enqueued_all", { campaignId: campaign.id, inserted });
  return { outcome: "enqueued", audience: "all", inserted, count };
}

/**
 * 常設の文面（327-D〜）の対象を選んで送信の記録に足す。毎日の朝の実行から呼ぶ。
 *   count（人数だけ）→ その日の対象の人数を記録して運用 Slack に出す（1日1回）
 *   owner（オーナーだけ）→ オーナーの行を版ごとに1回だけ書く（見た目の確認用。対象の条件は見ない）
 *   all（全員）→ その日に条件に合った人の行を足す（1人1回は一意制約で守る）
 * 「学んだ」の判定に使う Sanity が読めなければ、書き出さない（送らない側に倒す）。
 */
export async function prepareStandingCampaign(deps: MailDeps, campaign: Campaign): Promise<PrepareResult> {
  const { store } = deps;
  const now = deps.now();
  const settings = await store.getSettings();
  if (!settings) return { outcome: "off" };
  // 全体・種類（signup / renewal）・この文面のスイッチのいちばん弱いもの（327-E/F: 文面ごとに count → owner → all と上げられる）
  const mode = effectiveMode(
    effectiveMode(settings.mode, await store.getKindMode(campaign.kind)),
    campaignModeOf(campaign),
  );
  if (mode === "off") return { outcome: "off" };
  if (!isStandingKey(campaign.standingKey)) return { outcome: "unsupported_kind" };
  const def = STANDING_TARGETS[campaign.standingKey];
  if (def.kind !== campaign.kind) return { outcome: "unsupported_kind" };
  // 朝の送ってよい時間の中でだけ選ぶ（夜中に選んで翌朝に送る、を起こさない）
  if (!isWithinSendWindow(now, settings.sendHourStart, settings.sendHourEnd)) return { outcome: "outside_window" };
  // 相談の予約で外す文面は、Cal.com の webhook の鍵が無いまま count より上げない（予約が記録されず、予約した人にも誘いが届くため）
  if (mode !== "count" && excludesConsultBooked(def.key) && !deps.consultWebhookConfigured) {
    return blockStanding(deps, campaign, "calcom_webhook_secret_unset");
  }
  const blockReason = getCampaignBlockReason(campaign);
  const category = CATEGORY_OF_KIND[campaign.kind];

  if (mode === "owner") {
    if (blockReason) return blockStanding(deps, campaign, blockReason);
    const rows: NewDelivery[] = settings.ownerUserIds.map((userId) => ({
      campaignId: campaign.id,
      userId,
      kind: campaign.kind,
      category,
      audience: "owner",
      contentVersion: campaign.contentVersion,
    }));
    const inserted = rows.length > 0 ? await store.insertDeliveries(rows) : 0;
    logEvent("enqueued_owner", { campaignId: campaign.id, inserted });
    return { outcome: "enqueued", audience: "owner", inserted };
  }

  if (mode === "count" && campaign.lastCountedAt && campaign.lastCountedAt >= jstDayStart(now)) {
    return { outcome: "already_counted" };
  }
  if (mode === "all" && blockReason) return blockStanding(deps, campaign, blockReason);

  // 連絡済みの表で外す文面: 最後に同期した時刻を読む（読めなければ書き出さない。古ければカイクンの DM に知らせる）
  let manualHoldsNote = "";
  if (excludesManualHold(def.key)) {
    let syncedAt: Date | null;
    try {
      syncedAt = await store.getManualHoldsSyncedAt();
    } catch (error) {
      const message = error instanceof Error ? error.message : "unknown";
      console.error("[member-mail] manual holds sync read failed:", /^[a-z ]+ failed: [A-Za-z0-9_]+$/.test(message) ? message : "unknown");
      return blockStanding(deps, campaign, "manual_holds_unavailable");
    }
    manualHoldsNote = manualHoldsStaleNote(syncedAt, now);
  }
  // 今日はじめての実行か（同期が古い知らせを1日1回にするため。saveCount の前に見る）
  const firstRunToday = !campaign.lastCountedAt || campaign.lastCountedAt < jstDayStart(now);

  const testEmailPrefixes = await store.getTestEmailPrefixes();
  // 本番の送信は、テスト用アカウントの設定が空なら始めない（入れ忘れでテスト用アカウントに届かないように）
  if (mode === "all" && testEmailPrefixes.length === 0) {
    return blockStanding(deps, campaign, "test_email_prefixes_unset");
  }
  let lessonIndex: LessonIndex;
  try {
    lessonIndex = await deps.loadLessonIndex();
  } catch (error) {
    console.error("[member-mail] lesson index failed:", error instanceof Error ? error.message : "unknown");
    return blockStanding(deps, campaign, "lesson_index_unavailable");
  }
  let selection: Awaited<ReturnType<typeof selectStandingTargets>>;
  try {
    selection = await selectStandingTargets({
      store,
      def,
      campaign,
      lessonIndex,
      testEmailPrefixes,
      now,
    });
  } catch (error) {
    // 30分相談の予約が読めない（表が無い＝マイグレーション前など）。予約した人に誘いを送らないよう、書き出さない
    if (error instanceof ConsultBookingsUnavailableError) {
      console.error("[member-mail] consult bookings unavailable");
      return blockStanding(deps, campaign, "consult_bookings_unavailable");
    }
    // 連絡済みの表が読めない。連絡済みの人に送らないよう、書き出さない
    if (error instanceof ManualHoldsUnavailableError) {
      console.error("[member-mail] manual holds unavailable");
      return blockStanding(deps, campaign, "manual_holds_unavailable");
    }
    throw error;
  }
  const count = summarize(campaign.kind, mode, blockReason === null, selection, now);
  await store.saveCount(campaign.id, count, now);

  // Slack の DM のスイッチが off でなければ、Slack の人数も足す（#327-H）
  const slackLines = await slackCountLines(
    deps,
    campaign.standingKey,
    selection.included.map((c) => c.userId),
    settings.ownerUserIds,
  );

  if (mode === "count") {
    // 今日が送る日の人がいなければ黙る（327-J。注意書きがある日は出す。止めた・失敗の知らせは別に出る）
    const slackWarning = Object.keys(slackLines).some((k) => k === "slack_not_configured" || k === "slack_unavailable");
    if (count.candidates === 0 && testEmailPrefixes.length > 0 && !slackWarning && !manualHoldsNote) {
      logEvent("counted", { campaignId: campaign.id, willSend: 0 });
      return { outcome: "counted", count };
    }
    await deps.notifyOps({
      title: countedTitle(campaign.label),
      routine: true,
      counts: {
        candidates: count.candidates,
        will_send: count.willSend,
        ...prefixKeys("excluded_", count.excluded),
        ...slackLines,
      },
      note: [
        blockReason ? `文面はまだ送れない状態です（${blockReason}）。` : "文面は承認済みです。",
        testEmailPrefixes.length === 0 ? "テスト用アカウントの設定（test_email_prefixes）が空なので、全員に送る前に入れてください。" : "",
        manualHoldsNote,
      ].join(""),
      people: await selectionPeople(deps, selection, "送るとしたら"),
    });
    logEvent("counted", { campaignId: campaign.id, willSend: count.willSend });
    return { outcome: "counted", count };
  }

  const rows: NewDelivery[] = selection.included.map((c) => ({
    campaignId: campaign.id,
    userId: c.userId,
    kind: campaign.kind,
    category,
    audience: "all",
    contentVersion: campaign.contentVersion,
  }));
  const inserted = rows.length > 0 ? await store.insertDeliveries(rows) : 0;
  // 同期が古い知らせは、送る人がいない日も1日1回は出す
  if (inserted > 0 || (manualHoldsNote && firstRunToday)) {
    await deps.notifyOps({
      title: `今日の対象を送る準備をしました（${campaign.label}）`,
      routine: true,
      counts: { queued: inserted, ...prefixKeys("excluded_", count.excluded), ...slackLines },
      ...(manualHoldsNote ? { note: manualHoldsNote } : {}),
      people: await selectionPeople(deps, selection, "送る"),
    });
  }
  logEvent("enqueued_standing", { campaignId: campaign.id, inserted });
  return { outcome: "enqueued", audience: "all", inserted, count };
}

/** 1回分の文面が、承認と全員に送る許可の両方を今の版に持っているか */
function isReleasedForAll(campaign: Campaign): boolean {
  return getCampaignBlockReason(campaign) === null && getReleaseBlockReason(campaign) === null;
}

/** 許可した文面が拾われなくなる時刻（送り始めから7日。store.ts の DUE_WINDOW_MS と同じ） */
const RELEASE_WINDOW_MS = 7 * DAY_MS;

/**
 * 1回分の文面を拾う（書き出す）定期の実行（vercel.json と合わせる。日本時間）。
 * 月・火は 8/9/10 時のいつもの回。水曜の 8/9/10 時は news だけ拾って送る（#366。月〜水の3日で送り切るため）
 */
export const ONE_OFF_RUN_HOURS_JST = [8, 9, 10] as const;
export function oneOffRunWeekdaysJst(kind: MailKind): readonly number[] {
  return kind === "news" ? [1, 2, 3] : [1, 2];
}
/** cron は数十秒遅れて動くことがあるので、7日の窓の終わりぎりぎりの回は数えない */
const PICKUP_MARGIN_MS = 10 * 60 * 1000;

/**
 * 許可した文面が、送り始めから7日の窓のうちで実際に拾われる最後の実行の時刻（無ければ null）。
 * 運用通知の「いつまでに all にすれば送られるか」に使う
 */
export function lastPickupRun(scheduledAt: Date, kind: MailKind): Date | null {
  const JST = 9 * 60 * 60 * 1000;
  const end = scheduledAt.getTime() + RELEASE_WINDOW_MS - PICKUP_MARGIN_MS;
  const days = oneOffRunWeekdaysJst(kind);
  let last: number | null = null;
  const startDay = jstDayStart(scheduledAt).getTime();
  for (let d = 0; d <= 7; d++) {
    const dayStart = startDay + d * DAY_MS;
    const dow = new Date(dayStart + JST).getUTCDay();
    if (!days.includes(dow)) continue;
    for (const h of ONE_OFF_RUN_HOURS_JST) {
      const t = dayStart + h * 60 * 60 * 1000;
      if (t >= scheduledAt.getTime() && t <= end && (last === null || t > last)) last = t;
    }
  }
  return last === null ? null : new Date(last);
}

function jstDateTimeLabel(at: Date): string {
  const j = new Date(at.getTime() + 9 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${j.getUTCMonth() + 1}/${j.getUTCDate()} ${pad(j.getUTCHours())}:${pad(j.getUTCMinutes())}`;
}

function releasedButHeldNote(campaign: Campaign, mode: MailMode, now: Date): string {
  const last = campaign.scheduledAt ? lastPickupRun(campaign.scheduledAt, campaign.kind) : null;
  return [
    `全員に送る許可がありますが、スイッチが ${mode} のため全員には書き出していません。`,
    last
      ? last.getTime() >= now.getTime()
        ? `この文面を拾う最後の実行は ${jstDateTimeLabel(last)}（日本時間）です。それまでに全体と種類を all にしないと送られずに終わります（遅いほど送り切れない人が出ます）。`
        : `この文面を拾う最後の実行（${jstDateTimeLabel(last)} 日本時間）はもう過ぎています。送るには許可し直してください。`
      : "",
  ].join("");
}

async function notifyReleasedButHeld(deps: MailDeps, campaign: Campaign, mode: MailMode) {
  await deps.notifyOps({
    title: `全員に送る許可がありますが、まだ書き出していません（${campaign.label}）`,
    counts: { [`released_mode_${mode}`]: 1 },
    note: releasedButHeldNote(campaign, mode, deps.now()),
  });
  logEvent("released_but_held", { campaignId: campaign.id, mode });
}

/**
 * 連絡済みの表（member_mail_manual_holds）の同期が古い（MANUAL_HOLDS_STALE_DAYS 日以上前・一度も同期していない）ときの知らせ。
 * 新しければ空文字
 */
export function manualHoldsStaleNote(syncedAt: Date | null, now: Date): string {
  if (syncedAt && now.getTime() - syncedAt.getTime() < MANUAL_HOLDS_STALE_DAYS * DAY_MS) return "";
  const last = syncedAt ? `最後の同期は ${jstDateTimeLabel(syncedAt)}（日本時間）です。` : "まだ一度も同期していません。";
  return `連絡済みの同期が古いです（${MANUAL_HOLDS_STALE_DAYS}日以上前）。${last}scripts/member-mail/sync-manual-holds.ts を実行してください。`;
}

async function blockStanding(deps: MailDeps, campaign: Campaign, reason: string): Promise<PrepareResult> {
  await deps.notifyOps({ title: `送る準備を止めました（${campaign.label}）`, counts: { [reason]: 1 } });
  logEvent("prepare_blocked", { campaignId: campaign.id, reason });
  return { outcome: "blocked", reason };
}

/** 数えるだけの日の見出し（327-J: 誰にも送っていないことを先に書く） */
export function countedTitle(label: string): string {
  return `${label} ── 今日は誰にも送っていません（数えるだけの設定）`;
}

/** カイクンの DM に出す「送る（送るとしたら）」「送らない」の名前（327-J） */
async function selectionPeople(
  deps: Pick<MailDeps, "store" | "ownerReportNames">,
  selection: { included: { userId: string }[]; excludedUsers?: { userId: string; reason: string }[] },
  includedHeading: string,
): Promise<MailOpsPeople[] | undefined> {
  if (!deps.ownerReportNames) return undefined;
  const { store } = deps;
  return [
    { heading: includedHeading, lines: await peopleLines(store, selection.included.map((c) => ({ userId: c.userId }))) },
    {
      heading: "送らない",
      lines: await peopleLines(
        store,
        (selection.excludedUsers ?? []).map((e) => ({ userId: e.userId, suffix: reasonLabel(e.reason) })),
      ),
    },
  ];
}

function prefixKeys(prefix: string, obj: Record<string, number>): Record<string, number> {
  return Object.fromEntries(Object.entries(obj).map(([k, v]) => [`${prefix}${k}`, v]));
}

// =============================================================================
// 2. 1人ずつ送る
// =============================================================================

export type DeliveryOutcome =
  | "not_claimed"
  | "lost_claim"
  | "paused"
  | "blocked"
  | "skipped"
  | "sent"
  | "throttled"
  | "failed"
  | "failed_stop"
  | "needs_review"
  | "not_configured"
  | "error";

interface Ctx {
  deps: MailDeps;
  row: DeliveryRow;
  token: string;
  status: DeliveryStatus;
  /** オーナーにだけ実物を送る口（sendOwnerPreview）から呼ばれた。オーナー確認用の行だけに効く */
  ownerPreview?: boolean;
  /** 許可が無くて止めた行を文面ごとにまとめる入れ物（runSendBatch が最後に文面ごとに1件だけ知らせる） */
  releaseHolds?: ReleaseHolds;
}

/** 文面ID → 止めた理由と行数（全員に送る許可が無くて送る直前に止めた行。#366） */
type ReleaseHolds = Map<string, { label: string; reason: string; rows: number }>;

async function finish(ctx: Ctx, patch: DeliveryPatch, outcome: DeliveryOutcome): Promise<DeliveryOutcome> {
  const ok = await ctx.deps.store.update(ctx.row.id, ctx.token, ctx.status, { ...patch, release: true });
  if (!ok) {
    logEvent("lost_claim", { deliveryId: ctx.row.id, at: patch.status });
    return "lost_claim";
  }
  logEvent(outcome, { deliveryId: ctx.row.id, reason: patch.reason ?? undefined });
  return outcome;
}

/** 送らずに待ち行列へ戻す（スイッチが止まった・承認が外れた など。あとで再開できる） */
function backToQueue(ctx: Ctx, reason: string, outcome: DeliveryOutcome, retryAt?: Date) {
  return finish(
    ctx,
    { status: "queued", reason, ...(retryAt ? { nextAttemptAt: retryAt } : {}) },
    outcome,
  );
}

/**
 * オーナーにだけ実物を送る口（#366）で使うスイッチ。全体が off（迷惑報告での自動停止を含む）なら止め、
 * それ以外は「オーナーだけ」として扱う（種類のスイッチは見ない。理由は sendOwnerPreview の説明）
 */
async function ownerPreviewMode(store: MailStore): Promise<MailMode> {
  const settings = await store.getSettings();
  return !settings || settings.mode === "off" ? "off" : "owner";
}

async function runDelivery(ctx: Ctx): Promise<DeliveryOutcome> {
  const { deps, row } = ctx;
  const { store } = deps;
  // オーナーにだけ実物を送る口の決まりは、オーナー確認用の行にだけ使う（全員分の行には効かせない）
  const preview = ctx.ownerPreview === true && row.audience === "owner";
  const modeNow = () => (preview ? ownerPreviewMode(store) : currentMode(store, row.kind));

  // スイッチ（毎回 DB を見る）
  const mode = await modeNow();
  if (mode === "off" || mode === "count") return backToQueue(ctx, `mode_${mode}`, "paused");
  if (row.audience === "all" && mode !== "all") return backToQueue(ctx, `mode_${mode}`, "paused");

  // 文面と承認（承認の印がない文面は、どのモードでも送らない）
  const campaign = await store.getCampaign(row.campaignId);
  if (!campaign) return finish(ctx, { status: "failed", reason: "campaign_missing" }, "failed");
  // 常設の文面は、文面ごとのスイッチも同じ決まりで見る
  const campaignMode = effectiveMode(mode, campaignModeOf(campaign));
  if (campaignMode === "off" || campaignMode === "count" || (row.audience === "all" && campaignMode !== "all")) {
    return holdForCampaignMode(ctx, campaign, `mode_${campaignMode}`);
  }
  const blockReason = getCampaignBlockReason(campaign);
  if (blockReason) {
    await deps.notifyOps({ title: "文面が承認されていないため送信を止めました", counts: { [blockReason]: 1 } });
    return backToQueue(ctx, blockReason, "blocked");
  }
  // 1回分の文面を全員に送るのは「全員に送る許可」が今の版にあるときだけ（#366。書き出しのあとに文面を直すと外れる）
  // 止めた行は翌日（日本時間の0時）まで待たせる（毎回の実行で拾い直して知らせ続けない）。知らせは文面ごとに1件
  if (row.audience === "all") {
    const releaseReason = getReleaseBlockReason(campaign);
    if (releaseReason) {
      if (ctx.releaseHolds) {
        const cur = ctx.releaseHolds.get(campaign.id);
        ctx.releaseHolds.set(campaign.id, { label: campaign.label, reason: releaseReason, rows: (cur?.rows ?? 0) + 1 });
      } else {
        await notifyReleaseHold(deps, campaign.label, releaseReason, 1);
      }
      return backToQueue(ctx, releaseReason, "blocked", new Date(jstDayStart(deps.now()).getTime() + DAY_MS));
    }
  }
  // オーナー確認は、その版を見るためのもの。版が変わったら送らない（新しい版で改めて書き出す）
  if (row.audience === "owner" && campaign.contentVersion !== row.contentVersion) {
    return finish(ctx, { status: "skipped", reason: "content_changed" }, "skipped");
  }

  // 送ってよい相手か（届かない・配信停止・契約・週の上限）
  if (await store.isSuppressed(row.userId)) return finish(ctx, { status: "skipped", reason: "suppressed" }, "skipped");
  if (await store.isUnsubscribed(row.userId, row.category)) {
    return finish(ctx, { status: "skipped", reason: "unsubscribed" }, "skipped");
  }
  const standing = campaign.standingKey ? campaign.standingKey : null;
  if (standing && row.audience === "all") {
    // 常設の文面: 送る日・学んだか・14日の上限・契約を、送る直前にもう一度見る
    if (!isStandingKey(standing)) return finish(ctx, { status: "failed", reason: "unsupported_kind" }, "failed");
    let lessonIndex: LessonIndex;
    try {
      lessonIndex = await deps.loadLessonIndex();
    } catch (error) {
      console.error("[member-mail] lesson index failed:", error instanceof Error ? error.message : "unknown");
      // 判定できないときは送らない。あとで送る日の範囲を過ぎれば not_due で終わる
      return backToQueue(ctx, "lesson_index_unavailable", "paused", new Date(deps.now().getTime() + THROTTLE_RETRY_MS));
    }
    let reason: string | null;
    try {
      reason = await standingIneligibleReason({
        store,
        def: STANDING_TARGETS[standing],
        campaign,
        userId: row.userId,
        lessonIndex,
        now: deps.now(),
      });
    } catch (error) {
      // 連絡済みの表が読めないときも送らない（相談の予約と同じ扱い）
      if (error instanceof ManualHoldsUnavailableError) {
        console.error("[member-mail] manual holds unavailable");
        return backToQueue(ctx, "manual_holds_unavailable", "paused", new Date(deps.now().getTime() + THROTTLE_RETRY_MS));
      }
      if (!(error instanceof ConsultBookingsUnavailableError)) throw error;
      // 相談の予約が読めないときは送らない。あとで送る日の範囲を過ぎれば not_due で終わる
      console.error("[member-mail] consult bookings unavailable");
      return backToQueue(ctx, "consult_bookings_unavailable", "paused", new Date(deps.now().getTime() + THROTTLE_RETRY_MS));
    }
    if (reason) return finish(ctx, { status: "skipped", reason }, "skipped");
  } else if (row.audience === "all") {
    const def = TARGETS[row.kind];
    if (!def) return finish(ctx, { status: "failed", reason: "unsupported_kind" }, "failed");
    if (!(await def.stillEligible(store, row.userId))) {
      return finish(ctx, { status: "skipped", reason: "not_eligible" }, "skipped");
    }
    if (
      def.countsTowardWeeklyCap &&
      (await store.hasMailedSince(row.userId, jstWeekStart(deps.now()), WEEKLY_CAP_CATEGORIES, row.campaignId))
    ) {
      return finish(ctx, { status: "skipped", reason: "weekly_cap" }, "skipped");
    }
  }

  // 1人ずつの差し込み（更新日など）。送る直前に読み直す。読めない人には送らない（空のまま送らない）
  const merge = await mergeValuesFor(deps, campaign, row);
  if (!merge.ok) return finish(ctx, { status: "skipped", reason: merge.reason }, "skipped");

  if (!deps.mail) return backToQueue(ctx, "not_configured", "not_configured");

  // アドレスは送る直前にだけ読む（記録・ログに残さない）
  const to = await store.getEmailAddress(row.userId);
  if (!to) return finish(ctx, { status: "skipped", reason: "no_email" }, "skipped");
  if (standing && row.audience === "all" && isTestAccountEmail(to, await store.getTestEmailPrefixes())) {
    return finish(ctx, { status: "skipped", reason: "test_account" }, "skipped");
  }

  // 配信停止のトークンにカテゴリを入れない（会員に見える URL に送り分けの区別を出さない）
  const tokenValue = createUnsubscribeToken(deps.unsubscribeSecret, row.userId);
  let rendered: ReturnType<typeof renderMail>;
  try {
    rendered = renderMail(campaign, {
      siteUrl: deps.siteUrl,
      unsubscribeUrl: unsubscribePageUrl(deps.siteUrl, tokenValue),
      mergeValues: merge.values,
    });
  } catch (error) {
    if (!(error instanceof MergeFieldMissingError)) throw error;
    return finish(ctx, { status: "skipped", reason: "merge_field_missing" }, "skipped");
  }

  // 送る直前にもう一度スイッチを見る（直前に止められたら送らない）
  const latest = effectiveMode(
    await modeNow(),
    campaign.standingKey ? campaignModeOf(await store.getCampaign(row.campaignId)) : "all",
  );
  if (latest === "off" || latest === "count" || (row.audience === "all" && latest !== "all")) {
    return backToQueue(ctx, "mode_changed", "paused");
  }

  // sending を永続化してから送る
  const sendingAt = deps.now();
  const toSending = await store.update(row.id, ctx.token, ctx.status, {
    status: "sending",
    attempts: row.attempts + 1,
    contentVersion: campaign.contentVersion,
    sendingAt,
    reason: null,
  });
  if (!toSending) {
    logEvent("lost_claim", { deliveryId: row.id, at: "sending" });
    return "lost_claim";
  }
  ctx.status = "sending";

  const result = await deps.mail.send({
    to,
    from: deps.from,
    replyTo: deps.replyTo,
    subject: rendered.subject,
    html: rendered.html,
    text: rendered.text,
    headers: unsubscribeHeaders(oneClickUrl(deps.siteUrl, tokenValue)),
    idempotencyKey: `member-mail/${row.id}`,
    tags: [
      { name: "kind", value: row.kind },
      { name: "audience", value: row.audience },
    ],
  });

  switch (result.kind) {
    case "ok":
      // ここで記録に失敗しても sending のまま残り、次の回で needs_review になる（送り直さない）
      return finish(ctx, { status: "sent", resendEmailId: result.id, sentAt: deps.now() }, "sent");
    case "throttled":
      // 送られていないことが確実。1日の上限を数え直せるよう sending_at を消して待ち行列へ戻す
      return finish(
        ctx,
        {
          status: "queued",
          reason: result.code,
          sendingAt: null,
          nextAttemptAt: new Date(deps.now().getTime() + THROTTLE_RETRY_MS),
        },
        "throttled",
      );
    case "rejected":
      return finish(ctx, { status: "failed", reason: result.code }, result.stopBatch ? "failed_stop" : "failed");
    case "ambiguous":
    default:
      return finish(ctx, { status: "needs_review", reason: result.code }, "needs_review");
  }
}

type MergeResult = { ok: true; values: Partial<Record<MergeField, string>> } | { ok: false; reason: string };

/**
 * 1人ずつの差し込みの値を、送る直前に読む（更新前の声かけの更新日）。
 * - 全員分の行: その人の今の契約の次の更新日（current_period_end）を読み直す。読めなければ renewal_date_unavailable で送らない
 * - オーナー確認用の行: オーナーの契約の更新日があればそれ、無ければ「今日の朝に届く人が見る日付」（今日 + 更新の何日前か）。
 *   見た目を確かめるための行で、オーナーは3ヶ月プランとは限らないため
 * - 本文が、この文面で使ってよい欄以外を使っていたら送らない（承認の検査でも止まる。念のため）
 */
async function mergeValuesFor(deps: MailDeps, campaign: Campaign, row: DeliveryRow): Promise<MergeResult> {
  const used = mergeFieldsUsedIn(campaign.body);
  if (used.length === 0) return { ok: true, values: {} };
  const allowed = new Set<string>(mergeFieldsOf(campaign));
  if (used.some((f) => !allowed.has(f))) return { ok: false, reason: "merge_field_missing" };
  const values: Partial<Record<MergeField, string>> = {};
  if (used.includes("renewal_date")) {
    const member = await deps.store.getPaidMember(row.userId);
    const end = member?.currentPeriodEnd ?? null;
    if (end instanceof Date && Number.isFinite(end.getTime())) {
      values.renewal_date = jstMonthDayWeekdayLabel(end);
    } else if (row.audience === "owner") {
      const def = isStandingKey(campaign.standingKey) ? STANDING_TARGETS[campaign.standingKey] : undefined;
      const daysBefore = def && def.anchor === "renewal" ? def.daysBeforeRenewal : 21;
      values.renewal_date = jstMonthDayWeekdayLabel(new Date(jstDayStart(deps.now()).getTime() + daysBefore * DAY_MS));
    } else {
      return { ok: false, reason: "renewal_date_unavailable" };
    }
  }
  return { ok: true, values };
}

async function notifyReleaseHold(deps: MailDeps, label: string, reason: string, rows: number) {
  await deps.notifyOps({
    title: `全員に送る許可が無いため送信を止めました（${label}）`,
    counts: { [reason]: rows },
    note: "許可し直すと、翌日（日本時間）以降の実行で送ります。",
  });
}

export async function processDelivery(
  deps: MailDeps,
  deliveryId: string,
  /** 確保できた行と結果を受け取る（327-J: 送信の結果に名前を出すため） */
  onDone?: (row: DeliveryRow, outcome: DeliveryOutcome) => void,
  options: { ownerPreview?: boolean; releaseHolds?: ReleaseHolds } = {},
): Promise<DeliveryOutcome> {
  const token = deps.newToken();
  const start = deps.now();
  let row: DeliveryRow | null;
  try {
    row = await deps.store.claim(deliveryId, start, new Date(start.getTime() + LEASE_MS), token);
  } catch (error) {
    console.error("[member-mail] claim failed:", error instanceof Error ? error.message : "unknown");
    return "error";
  }
  if (!row) return "not_claimed";
  const ctx: Ctx = {
    deps,
    row,
    token,
    status: "processing",
    ownerPreview: options.ownerPreview,
    releaseHolds: options.releaseHolds,
  };
  let outcome: DeliveryOutcome;
  try {
    outcome = await runDelivery(ctx);
  } catch (error) {
    onDone?.(row, "error");
    // processing のままなら確保の期限切れ後に拾い直す。sending なら次の回で needs_review にする
    console.error(
      `[member-mail] process error (status=${ctx.status}):`,
      error instanceof Error ? error.message : "unknown",
    );
    return "error";
  }
  // try の外で知らせる（受け取り側が投げても、送れた結果を「エラー」に変えない）
  onDone?.(row, outcome);
  return outcome;
}

export interface BatchResult {
  skippedReason?: "off" | "outside_window" | "daily_limit" | "locked";
  staleSending: number;
  processed: number;
  outcomes: Partial<Record<DeliveryOutcome, number>>;
}

/** 送信の記録から1回分（数十人まで）送る。cron と手動の両方から呼ぶ */
export async function runSendBatch(
  deps: MailDeps,
  options: { limit?: number; timeBudgetMs?: number; campaignIds?: readonly string[]; kinds?: readonly MailKind[] } = {},
): Promise<BatchResult> {
  const { store } = deps;
  // 1回の上限は1日の上限（既定80）まで。実際に止めるのは時間の予算（関数の実行時間上限 60秒に収める）
  const limit = options.limit ?? 100;
  const timeBudgetMs = Math.max(0, options.timeBudgetMs ?? 40_000);
  const startedAt = deps.now();
  const outcomes: Partial<Record<DeliveryOutcome, number>> = {};
  const done: { row: DeliveryRow; outcome: DeliveryOutcome }[] = [];
  const releaseHolds: ReleaseHolds = new Map();
  let processed = 0;

  const staleSending = await store.markStaleSending(new Date(startedAt.getTime() - STALE_SENDING_MS));
  if (staleSending > 0) {
    await deps.notifyOps({
      title: "送信中のまま止まっていた行があります",
      counts: { needs_review: staleSending },
      note: "送れたか分からないため、自動では送り直しません。member_mail_deliveries を確認してください。",
    });
  }

  const settings = await store.getSettings();
  if (!settings || settings.mode === "off") return { skippedReason: "off", staleSending, processed, outcomes };
  if (!isWithinSendWindow(startedAt, settings.sendHourStart, settings.sendHourEnd)) {
    return { skippedReason: "outside_window", staleSending, processed, outcomes };
  }

  const locked = await store.acquireRunLock(startedAt, new Date(startedAt.getTime() + timeBudgetMs + LEASE_MS));
  if (!locked) return { skippedReason: "locked", staleSending, processed, outcomes };

  try {
    let remaining = settings.dailyLimit - (await store.countSentSince(jstDayStart(startedAt)));
    if (remaining <= 0) return { skippedReason: "daily_limit", staleSending, processed, outcomes };

    const ids = await store.listDueDeliveryIds(startedAt, Math.min(limit, remaining), options.campaignIds, options.kinds);
    for (const id of ids) {
      if (remaining <= 0) break;
      if (deps.now().getTime() - startedAt.getTime() > timeBudgetMs) break;
      const outcome = await processDelivery(deps, id, (row, o) => done.push({ row, outcome: o }), { releaseHolds });
      outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
      processed += 1;
      if (outcome === "sent" || outcome === "needs_review") remaining -= 1;
      // 鍵・送信元の設定ミスや上限は、続けても同じなので止める
      if (outcome === "failed_stop" || outcome === "throttled" || outcome === "not_configured") break;
    }
  } finally {
    await store.releaseRunLock();
  }
  for (const hold of releaseHolds.values()) await notifyReleaseHold(deps, hold.label, hold.reason, hold.rows);

  const counts = outcomes as Record<string, number>;
  if (processed > 0) {
    const problems = ["needs_review", "failed", "failed_stop", "throttled", "blocked", "error"].some(
      (k) => (counts[k] ?? 0) > 0,
    );
    await deps.notifyOps({
      title: problems ? "送信の結果（確認が必要なものがあります）" : "送信の結果",
      routine: !problems,
      counts,
      people: await sendResultPeople(deps, done),
    });
  }
  return { staleSending, processed, outcomes };
}

const RESULT_GROUPS: { heading: string; outcomes: readonly DeliveryOutcome[] }[] = [
  { heading: "送った", outcomes: ["sent"] },
  { heading: "確認が必要", outcomes: ["needs_review", "failed", "failed_stop", "error"] },
];

/** 送信の結果に出す名前（327-J）。「送った」「確認が必要」だけ（待ち・見直しで外れた人は件数だけ） */
async function sendResultPeople(
  deps: Pick<MailDeps, "store" | "ownerReportNames">,
  done: readonly { row: DeliveryRow; outcome: DeliveryOutcome }[],
): Promise<MailOpsPeople[] | undefined> {
  if (!deps.ownerReportNames) return undefined;
  const { store } = deps;
  const labels = new Map<string, string>();
  const labelOf = async (campaignId: string) => {
    if (!labels.has(campaignId)) {
      let label = "文面不明";
      try {
        label = (await store.getCampaign(campaignId))?.label ?? label;
      } catch {
        // 名前が取れなくても結果の通知は出す
      }
      labels.set(campaignId, label);
    }
    return labels.get(campaignId)!;
  };
  const groups: MailOpsPeople[] = [];
  for (const g of RESULT_GROUPS) {
    const rows = done.filter((d) => g.outcomes.includes(d.outcome));
    const people = [];
    for (const d of rows) {
      const owner = d.row.audience === "owner" ? "・オーナー確認用" : "";
      people.push({ userId: d.row.userId, suffix: `${await labelOf(d.row.campaignId)}${owner}` });
    }
    groups.push({ heading: g.heading, lines: await peopleLines(store, people) });
  }
  return groups;
}

// =============================================================================
// 3. オーナーにだけ、その文面の実物をすぐ送る（#366）
// =============================================================================

export type OwnerPreviewResult =
  | { outcome: "off" }
  | { outcome: "not_configured" }
  | { outcome: "campaign_missing" }
  | { outcome: "standing_campaign" }
  | { outcome: "closed" }
  | { outcome: "blocked"; reason: string }
  | { outcome: "no_owner" }
  | { outcome: "daily_limit" }
  | { outcome: "done"; counts: Record<string, number>; wouldSendToAll: WouldSendToAll | null };

/**
 * 全員に送るとしたら何人か（許可の前に人数を見るため。#366）。人数と除外理由ごとの人数だけで、名前・アドレス・user_id は入れない。
 * 「今週もう送った」は今の時点の数え方（実際に送る週が違えば変わる）
 */
export interface WouldSendToAll {
  candidates: number;
  willSend: number;
  excluded: Record<string, number>;
}

/**
 * 1回分の文面1つを、オーナー（member_mail_settings.owner_user_ids）にだけ、すぐ送る（手動の実行だけ。cron には入れない）。
 * 「見るための承認」をした版の実物を、月・火の実行を待たずに確かめるための口。
 *
 * - その文面の、今の版の、オーナー確認用の行（audience=owner）だけを書き出して送る。
 *   全員分の行・ほかの文面の待ち行列には触れない（同じ文面の全員分の行が待っていても送らない）
 * - 承認（approved_version = content_version）は要る。全員に送る許可（release_version）は要らない
 * - スイッチの扱い（判断）:
 *     全体（member_mail_settings.mode）が off のときは送らない。off は迷惑報告での自動停止にも使う「全部止める」なので、
 *     オーナー宛ての1通でも越えない。count（人数だけ）のときは送る（全体を count にしたまま文面を確かめるのが普通の使い方で、
 *     送るのはオーナーだけなので会員には何も届かない）。
 *     種類ごとのスイッチ（news など）は見ない（許可の前は off のままにしておき、オーナーの確認だけを通すため）
 * - 送ってよい時間帯は見ない（オーナーが手で叩いたときにすぐ見るため）。1日の上限は守る（Resend の無料枠を課金のメールと分け合うため）
 * - 同じ版・同じ人には1回だけ（一意制約）。もう送った行はもう一度送らない（already_sent で数える）
 * - 送れなかった行（速さの上限など）は待ち行列に残り、次にこの口を叩いたときか、
 *   全体・種類がオーナー以上のときの定期の実行で送られる（それ以外の定期の実行では paused のまま）
 * - あわせて「全員に送るとしたら何人か」（wouldSendToAll）を返す。人数だけ出す（count）と同じ選び方で、書き出しはしない。
 *   送り始めの週で数える（その週にもう送った人は、送り始めの前なので0人。配信停止・届かない・契約は今の状態）
 *   種類に対象の決まり（TARGETS）が無い・読めないときは null
 * 返すのは件数だけ（個人情報なし）。
 */
export async function sendOwnerPreview(deps: MailDeps, campaignId: string): Promise<OwnerPreviewResult> {
  const { store } = deps;
  const settings = await store.getSettings();
  if (!settings || settings.mode === "off") return { outcome: "off" };
  if (!deps.mail) return { outcome: "not_configured" };
  const campaign = await store.getCampaign(campaignId);
  if (!campaign) return { outcome: "campaign_missing" };
  // 常設の文面は文面ごとのスイッチ（standing_mode を owner）でオーナー確認をする（今の決まりのまま）
  if (campaign.standingKey) return { outcome: "standing_campaign" };
  if (campaign.closedAt) return { outcome: "closed" };
  const blockReason = getCampaignBlockReason(campaign);
  if (blockReason) return { outcome: "blocked", reason: blockReason };
  const owners = settings.ownerUserIds;
  if (owners.length === 0) return { outcome: "no_owner" };
  const now = deps.now();
  if (settings.dailyLimit - (await store.countSentSince(jstDayStart(now))) < owners.length) {
    return { outcome: "daily_limit" };
  }

  // 人数は送り始めの週で数える（許可済みならその時刻、まだなら次の送る枠＝次の月曜 8:00。週1通までの数え方が週で変わるため）
  const sendStart =
    campaign.scheduledAt && campaign.scheduledAt.getTime() > now.getTime() ? campaign.scheduledAt : nextMondayEightJst(now);
  const wouldSendToAll = await countWouldSendToAll(deps, campaign, sendStart);

  const category = CATEGORY_OF_KIND[campaign.kind];
  await store.insertDeliveries(
    owners.map((userId) => ({
      campaignId: campaign.id,
      userId,
      kind: campaign.kind,
      category,
      audience: "owner" as const,
      contentVersion: campaign.contentVersion,
    })),
  );
  const rows = await store.listOwnerDeliveries(campaign.id, campaign.contentVersion, owners);
  const counts: Record<string, number> = {};
  const tally = (key: string) => {
    counts[key] = (counts[key] ?? 0) + 1;
  };
  for (const row of rows) {
    if (row.status !== "queued" && row.status !== "processing") {
      tally(row.status === "sent" ? "already_sent" : `already_${row.status}`);
      continue;
    }
    const outcome = await processDelivery(deps, row.id, undefined, { ownerPreview: true });
    tally(outcome);
    if (outcome === "failed_stop" || outcome === "throttled" || outcome === "not_configured") break;
  }
  logEvent("owner_preview", { campaignId: campaign.id, counts });
  return { outcome: "done", counts, wouldSendToAll };
}

async function countWouldSendToAll(deps: MailDeps, campaign: Campaign, now: Date): Promise<WouldSendToAll | null> {
  const def = TARGETS[campaign.kind];
  if (!def) return null;
  try {
    const selection = await selectTargets(deps.store, def, campaign.id, now);
    const count = summarize(campaign.kind, "all", true, selection, now);
    return { candidates: count.candidates, willSend: count.willSend, excluded: count.excluded };
  } catch (error) {
    // 人数が読めなくても、オーナーへの実物は送る
    console.error("[member-mail] owner preview count failed:", error instanceof Error ? error.message : "unknown");
    return null;
  }
}
