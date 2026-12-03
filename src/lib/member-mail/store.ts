import "server-only";

/**
 * 会員メール（#264）の永続化（Supabase / service_role）。
 * テーブル: supabase/migrations/20261123000000_create_member_mail.sql
 *
 * 原子性: claim / update は PostgREST の条件付き UPDATE ... RETURNING 1文で行う。
 * ★PATCH では or() を使わない（PostgREST は or() を更新後の行にも再適用し、確保できたのに空配列が返る。#238 で再現）。
 * メールアドレスは getEmailAddress で送る直前にだけ読み、どこにも書かない。
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { PROGRESS_KINDS } from "./learned";
import {
  isStandingKey,
  MAIL_CATEGORIES,
  MAIL_KINDS,
  MAIL_MODES,
  WEEKLY_CAP_EXEMPT_KINDS,
  type Campaign,
  type ContractRow,
  type ConsultBookingStatus,
  type ConsultBookingStore,
  type CountSummary,
  type DeliveryPatch,
  type DeliveryRow,
  type DeliveryStatus,
  type MailCategory,
  type MailKind,
  type MailMode,
  type MailSettings,
  type MailStore,
  type MemberCandidate,
  type NewDelivery,
  type ProgressEvent,
  type UnsubscribeMethod,
  type UnsubscribeStore,
  type WebhookApplyResult,
  type WebhookStore,
} from "./types";

const SETTINGS = "member_mail_settings";
const KIND_SETTINGS = "member_mail_kind_settings";
const CAMPAIGNS = "member_mail_campaigns";
const DELIVERIES = "member_mail_deliveries";
const UNSUBSCRIBES = "member_mail_unsubscribes";
const SUPPRESSIONS = "member_mail_suppressions";
const ACTIVITY = "member_activity_events";
const SUBSCRIPTIONS = "subscriptions";
const MANUAL_HOLDS = "member_mail_manual_holds";
const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;
/** 送った（送信中・要確認を含む）とみなす状態 */
const MAILED_STATUSES = ["sending", "sent", "needs_review"];
/** in() に渡す user_id の数（URL の長さを抑える） */
const ID_CHUNK = 100;
const UNIQUE_VIOLATION = "23505";
const PAGE = 1000;
/** 送り始めの時刻からこの期間だけ、対象の書き出しを試みる */
const DUE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

type DbRow = Record<string, unknown>;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function toDate(value: unknown): Date | null {
  if (typeof value !== "string" || value.length === 0) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function fail(what: string, error: { code?: string | null } | null): never {
  throw new Error(`${what} failed: ${error?.code ?? "unknown"}`);
}

function toMode(value: unknown): MailMode {
  return MAIL_MODES.includes(value as MailMode) ? (value as MailMode) : "off";
}

function mapCampaign(row: DbRow): Campaign {
  return {
    id: row.id as string,
    kind: row.kind as MailKind,
    label: (row.label as string) ?? "",
    subject: (row.subject as string) ?? "",
    preheader: (row.preheader as string) ?? "",
    body: (row.body as string) ?? "",
    contentVersion: Number(row.content_version),
    approvedVersion: row.approved_version === null || row.approved_version === undefined ? null : Number(row.approved_version),
    // 列が無い（マイグレーション前）なら null＝全員には送らない（#366）
    releaseVersion: row.release_version === null || row.release_version === undefined ? null : Number(row.release_version),
    closedAt: toDate(row.closed_at),
    scheduledAt: toDate(row.scheduled_at),
    enqueuedAt: toDate(row.enqueued_at),
    // 列が無い（マイグレーション前）・値が知らないものなら1回分の文面として扱う
    standingKey: isStandingKey(row.standing_key) ? row.standing_key : null,
    lastCountedAt: toDate(row.last_counted_at),
    standingMode: mapStandingMode(row.standing_mode),
  };
}

/**
 * 常設の文面ごとのスイッチ（standing_mode）。
 * 列が無い（マイグレーション前）・NULL なら count（人数だけ。全員には送らない＝列の既定と同じ）。知らない値なら off に倒す
 */
export function mapStandingMode(value: unknown): MailMode {
  if (value === undefined || value === null) return "count";
  return toMode(value);
}

function chunks<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function mapMember(r: DbRow): MemberCandidate {
  return {
    userId: r.user_id as string,
    planType: (r.plan_type as string | null) ?? null,
    duration: r.duration === null || r.duration === undefined ? null : Number(r.duration),
    cancelAtPeriodEnd: Boolean(r.cancel_at_period_end),
    createdAt: toDate(r.created_at),
    stripeSubscriptionId: typeof r.stripe_subscription_id === "string" ? r.stripe_subscription_id : null,
    currentPeriodEnd: toDate(r.current_period_end),
    cancelAt: toDate(r.cancel_at),
  };
}

/** 週1通までに数えない種類（renewal）を外す PostgREST の値（例: (renewal)） */
const WEEKLY_CAP_EXEMPT_LIST = `(${WEEKLY_CAP_EXEMPT_KINDS.join(",")})`;

function mapDelivery(row: DbRow): DeliveryRow {
  return {
    id: row.id as string,
    campaignId: row.campaign_id as string,
    userId: row.user_id as string,
    kind: row.kind as MailKind,
    category: row.category as MailCategory,
    audience: row.audience as "owner" | "all",
    contentVersion: Number(row.content_version),
    status: row.status as DeliveryStatus,
    attempts: Number(row.attempts ?? 0),
  };
}

function patchToDb(patch: DeliveryPatch): DbRow {
  const db: DbRow = {};
  if (patch.status !== undefined) db.status = patch.status;
  if (patch.reason !== undefined) db.reason = patch.reason;
  if (patch.attempts !== undefined) db.attempts = patch.attempts;
  if (patch.nextAttemptAt !== undefined) db.next_attempt_at = patch.nextAttemptAt.toISOString();
  if (patch.resendEmailId !== undefined) db.resend_email_id = patch.resendEmailId;
  if (patch.contentVersion !== undefined) db.content_version = patch.contentVersion;
  if (patch.sendingAt !== undefined) db.sending_at = patch.sendingAt ? patch.sendingAt.toISOString() : null;
  if (patch.sentAt !== undefined) db.sent_at = patch.sentAt ? patch.sentAt.toISOString() : null;
  if (patch.release) {
    db.claim_token = null;
    db.locked_until = null;
  }
  return db;
}

export type SupabaseMailStore = MailStore & UnsubscribeStore & WebhookStore & ConsultBookingStore;

export function createSupabaseMailStore(client: SupabaseClient): SupabaseMailStore {
  function paidMemberQuery(userId?: string) {
    let q = client
      .from("user_subscriptions")
      .select(
        "user_id, plan_type, duration, cancel_at_period_end, cancel_at, current_period_end, created_at, stripe_subscription_id",
      )
      .eq("environment", "live")
      .eq("is_active", true)
      .not("stripe_subscription_id", "is", null)
      .neq("stripe_subscription_id", "");
    if (userId) q = q.eq("user_id", userId);
    return q;
  }

  return {
    // ----- スイッチ -----
    async getSettings() {
      const { data, error } = await client
        .from(SETTINGS)
        .select("mode, owner_user_ids, daily_limit, send_hour_start, send_hour_end")
        .eq("id", 1)
        .maybeSingle();
      if (error) fail("settings read", error);
      if (!data) return null;
      const settings: MailSettings = {
        mode: toMode(data.mode),
        ownerUserIds: Array.isArray(data.owner_user_ids)
          ? (data.owner_user_ids as unknown[]).filter((v): v is string => typeof v === "string")
          : [],
        dailyLimit: Number(data.daily_limit ?? 0),
        sendHourStart: Number(data.send_hour_start ?? 8),
        sendHourEnd: Number(data.send_hour_end ?? 21),
      };
      return settings;
    },

    async getKindMode(kind) {
      if (!MAIL_KINDS.includes(kind)) return "off";
      const { data, error } = await client.from(KIND_SETTINGS).select("mode").eq("kind", kind).maybeSingle();
      if (error) fail("kind settings read", error);
      return toMode(data?.mode);
    },

    async autoStop(reason, at) {
      const { error } = await client
        .from(SETTINGS)
        .update({ mode: "off", auto_stopped_reason: reason, auto_stopped_at: at.toISOString() })
        .eq("id", 1);
      if (error) fail("auto stop", error);
    },

    async acquireRunLock(now, until) {
      const patch = { run_locked_until: until.toISOString() };
      const free = await client.from(SETTINGS).update(patch).eq("id", 1).is("run_locked_until", null).select("id");
      if (free.error) fail("run lock", free.error);
      if (free.data && free.data.length > 0) return true;
      const expired = await client
        .from(SETTINGS)
        .update(patch)
        .eq("id", 1)
        .lt("run_locked_until", now.toISOString())
        .select("id");
      if (expired.error) fail("run lock", expired.error);
      return Boolean(expired.data && expired.data.length > 0);
    },

    async releaseRunLock() {
      const { error } = await client.from(SETTINGS).update({ run_locked_until: null }).eq("id", 1);
      if (error) fail("run unlock", error);
    },

    // ----- 文面 -----
    async getCampaign(id) {
      const { data, error } = await client.from(CAMPAIGNS).select("*").eq("id", id).maybeSingle();
      if (error) fail("campaign read", error);
      return data ? mapCampaign(data as DbRow) : null;
    },

    async listDueCampaigns(now) {
      // 送り始めの時刻から7日以内で、まだ全員分を書き出していないものだけ（古い号を毎回拾い直さない）
      const { data, error } = await client
        .from(CAMPAIGNS)
        .select("*")
        .lte("scheduled_at", now.toISOString())
        .gte("scheduled_at", new Date(now.getTime() - DUE_WINDOW_MS).toISOString())
        .is("enqueued_at", null)
        .order("scheduled_at", { ascending: true })
        .limit(20);
      if (error) fail("campaign list", error);
      // 読んだあとに2つを外す（列名で絞ると、列が無いときに読み出し自体が失敗して cron 全体が 500 になるため）:
      // - 常設の文面（standing_key あり）は listStandingCampaigns で別に扱う
      // - 全員に送る許可（release_version）が無い文面（#366。許可のときに scheduled_at を入れる決まり）
      // ★release_version の列が無い（20261201000000 のマイグレーション前）と、どの行も releaseVersion が null になり、
      //   1回分の文面はすべて拾われない（weekly も含めて送らない側に倒れる）。マイグレーションを先に当てること
      return (data ?? [])
        .map((r) => mapCampaign(r as DbRow))
        .filter((c) => !c.standingKey && (c.releaseVersion ?? null) !== null && !c.closedAt);
    },

    async listStandingCampaigns(now) {
      const { data, error } = await client
        .from(CAMPAIGNS)
        .select("*")
        .not("standing_key", "is", null)
        .lte("scheduled_at", now.toISOString())
        .order("scheduled_at", { ascending: true })
        .limit(20);
      if (error) fail("standing campaign list", error);
      return (data ?? []).map((r) => mapCampaign(r as DbRow)).filter((c) => c.standingKey);
    },

    async markEnqueued(campaignId, at) {
      const { error } = await client.from(CAMPAIGNS).update({ enqueued_at: at.toISOString() }).eq("id", campaignId);
      if (error) fail("campaign enqueued", error);
    },

    async saveCount(campaignId, count: CountSummary, at) {
      const { error } = await client
        .from(CAMPAIGNS)
        .update({ last_count: count, last_counted_at: at.toISOString() })
        .eq("id", campaignId);
      if (error) fail("campaign count", error);
    },

    // ----- 対象 -----
    async listPaidMembers() {
      const out: MemberCandidate[] = [];
      for (let from = 0; ; from += PAGE) {
        const { data, error } = await paidMemberQuery()
          .order("user_id", { ascending: true })
          .range(from, from + PAGE - 1);
        if (error) fail("paid members", error);
        for (const r of data ?? []) out.push(mapMember(r as DbRow));
        if (!data || data.length < PAGE) break;
      }
      return out;
    },

    async isPaidMember(userId) {
      const { data, error } = await paidMemberQuery(userId).limit(1);
      if (error) fail("paid member check", error);
      return Boolean(data && data.length > 0);
    },

    async getPaidMember(userId) {
      const { data, error } = await paidMemberQuery(userId).limit(1);
      if (error) fail("paid member read", error);
      return data && data.length > 0 ? mapMember(data[0] as DbRow) : null;
    },

    async listContractStartsSince(since) {
      // 1. since 以降に始まった行がある契約を拾う
      const recent = new Set<string>();
      for (let from = 0; ; from += PAGE) {
        const { data, error } = await client
          .from(SUBSCRIPTIONS)
          .select("stripe_subscription_id")
          .eq("environment", "live")
          .gte("start_timestamp", since.toISOString())
          .order("id")
          .range(from, from + PAGE - 1);
        if (error) fail("contract starts", error);
        for (const r of data ?? []) if (typeof r.stripe_subscription_id === "string") recent.add(r.stripe_subscription_id);
        if (!data || data.length < PAGE) break;
      }
      // 2. その契約の最初の課金日（since より前の行があればそちら）
      const out = new Map<string, Date>();
      for (const ids of chunks([...recent], ID_CHUNK)) {
        const { data, error } = await client
          .from(SUBSCRIPTIONS)
          .select("stripe_subscription_id, start_timestamp")
          .eq("environment", "live")
          .in("stripe_subscription_id", ids);
        if (error) fail("contract starts", error);
        for (const r of data ?? []) {
          const id = r.stripe_subscription_id as string;
          const at = toDate(r.start_timestamp);
          if (!at) continue;
          const cur = out.get(id);
          if (!cur || at < cur) out.set(id, at);
        }
      }
      for (const [id, at] of out) if (at < since) out.delete(id);
      return out;
    },

    async getContractStart(stripeSubscriptionId) {
      const { data, error } = await client
        .from(SUBSCRIPTIONS)
        .select("start_timestamp")
        .eq("environment", "live")
        .eq("stripe_subscription_id", stripeSubscriptionId)
        .order("start_timestamp", { ascending: true })
        .limit(1);
      if (error) fail("contract start", error);
      return data && data.length > 0 ? toDate(data[0].start_timestamp) : null;
    },

    async listRenewalCandidates(from, to) {
      const out: MemberCandidate[] = [];
      for (let page = 0; ; page += PAGE) {
        const { data, error } = await paidMemberQuery()
          .eq("duration", 3)
          .gte("current_period_end", from.toISOString())
          .lt("current_period_end", to.toISOString())
          .order("user_id", { ascending: true })
          .range(page, page + PAGE - 1);
        if (error) fail("renewal candidates", error);
        for (const r of data ?? []) out.push(mapMember(r as DbRow));
        if (!data || data.length < PAGE) break;
      }
      return out;
    },

    async listUserContracts(userIds) {
      const out: ContractRow[] = [];
      for (const ids of chunks(userIds, ID_CHUNK)) {
        for (let page = 0; ; page += PAGE) {
          const { data, error } = await client
            .from(SUBSCRIPTIONS)
            .select("id, user_id, stripe_subscription_id, start_timestamp, end_timestamp")
            .eq("environment", "live")
            .in("user_id", ids)
            .order("id")
            .range(page, page + PAGE - 1);
          if (error) fail("user contracts", error);
          for (const r of data ?? []) {
            const start = toDate(r.start_timestamp);
            if (!start || typeof r.stripe_subscription_id !== "string") continue;
            out.push({
              userId: r.user_id as string,
              stripeSubscriptionId: r.stripe_subscription_id,
              start,
              end: toDate(r.end_timestamp),
            });
          }
          if (!data || data.length < PAGE) break;
        }
      }
      return out;
    },

    async hasSignedIn(userId) {
      const { data, error } = await client.auth.admin.getUserById(userId);
      if (error) {
        if (error.status === 404) return false;
        fail("user lookup", { code: String(error.status ?? "unknown") });
      }
      return toDate(data?.user?.last_sign_in_at) !== null;
    },

    async listManualHoldUserIds(userIds, sinceDay) {
      // テーブル: supabase/migrations/20261203100000_member_mail_manual_holds.sql。contacted_on は日本時間の日付
      if (!YMD_RE.test(sinceDay)) fail("manual holds read", { code: "invalid_day" });
      const ids = new Set<string>();
      for (const part of chunks(userIds, ID_CHUNK)) {
        const { data, error } = await client
          .from(MANUAL_HOLDS)
          .select("user_id")
          .in("user_id", part as string[])
          .gte("contacted_on", sinceDay);
        if (error) fail("manual holds read", error);
        for (const r of data ?? []) ids.add(r.user_id as string);
      }
      return ids;
    },

    async getManualHoldsSyncedAt() {
      // getSettings と分けて読む（列が無い＝マイグレーション前でも weekly などの処理を止めないため）
      const { data, error } = await client.from(SETTINGS).select("manual_holds_synced_at").eq("id", 1).maybeSingle();
      if (error) fail("manual holds sync read", error);
      return toDate((data as DbRow | null)?.manual_holds_synced_at);
    },

    async countStandingMailsSince(since, userIds) {
      // 常設の文面（standing_key あり）の本番の送信だけを数える。文面の表を内部結合して standing_key で絞る
      const counts = new Map<string, number>();
      for (const ids of chunks(userIds, ID_CHUNK)) {
        for (let from = 0; ; from += PAGE) {
          const { data, error } = await client
            .from(DELIVERIES)
            .select("user_id, member_mail_campaigns!inner(standing_key)")
            .in("user_id", ids)
            .eq("audience", "all")
            .in("status", MAILED_STATUSES)
            .gte("sending_at", since.toISOString())
            .not("member_mail_campaigns.standing_key", "is", null)
            .order("id")
            .range(from, from + PAGE - 1);
          if (error) fail("standing cap count", error);
          for (const r of data ?? []) {
            const id = r.user_id as string;
            counts.set(id, (counts.get(id) ?? 0) + 1);
          }
          if (!data || data.length < PAGE) break;
        }
      }
      return counts;
    },

    async listProgressEvents(userIds, since) {
      const out: ProgressEvent[] = [];
      for (const ids of chunks(userIds, ID_CHUNK)) {
        for (let from = 0; ; from += PAGE) {
          const { data, error } = await client
            .from(ACTIVITY)
            .select("id, user_id, event_type, article_id, lesson_id, occurred_at, percent:meta->>percent")
            .in("user_id", ids)
            .in("event_type", PROGRESS_KINDS as unknown as string[])
            .not("article_id", "is", null)
            .gte("occurred_at", since.toISOString())
            .order("id")
            .range(from, from + PAGE - 1);
          if (error) fail("progress events", error);
          for (const r of data ?? []) {
            const occurredAt = toDate(r.occurred_at);
            if (!occurredAt) continue;
            out.push({
              userId: r.user_id as string,
              eventType: r.event_type as string,
              articleId: (r.article_id as string | null) ?? null,
              lessonId: (r.lesson_id as string | null) ?? null,
              occurredAt,
              percent: r.percent === null || r.percent === undefined ? null : String(r.percent),
            });
          }
          if (!data || data.length < PAGE) break;
        }
      }
      return out;
    },

    async getTestEmailPrefixes() {
      // getSettings と分けて読む（列が無い＝マイグレーション前でも weekly の処理を止めないため）
      const { data, error } = await client.from(SETTINGS).select("test_email_prefixes").eq("id", 1).maybeSingle();
      if (error) fail("test prefixes read", error);
      const raw = (data as DbRow | null)?.test_email_prefixes;
      return Array.isArray(raw)
        ? raw.filter((v): v is string => typeof v === "string" && v.trim().length > 0)
        : [];
    },

    async listConsultBookedUserIds(userIds) {
      // 突き合わせ（user_id かアカウントのアドレス）は DB 関数の中で行う。アプリには user_id だけが返る
      // テーブル: supabase/migrations/20261127084404_member_mail_consult_bookings.sql
      const ids = new Set<string>();
      for (const part of chunks(userIds, ID_CHUNK)) {
        const { data, error } = await client.rpc("member_mail_consult_booked_user_ids", { p_user_ids: part });
        if (error) fail("consult bookings read", error);
        // PostgREST は RETURNS SETOF uuid を uuid の文字列の配列で返す（ローカル DB で確認）。
        // 形が違えば黙って「予約なし」にせず失敗させる（呼ぶ側が送らない側に倒す）
        if (!Array.isArray(data)) fail("consult bookings read", { code: "unexpected_shape" });
        for (const r of data as unknown[]) {
          if (typeof r !== "string" || !UUID_RE.test(r)) fail("consult bookings read", { code: "unexpected_row" });
          ids.add(r);
        }
      }
      return ids;
    },

    async listUnsubscribedUserIds(category) {
      const ids = new Set<string>();
      for (let from = 0; ; from += PAGE) {
        const { data, error } = await client
          .from(UNSUBSCRIBES)
          .select("user_id")
          .eq("category", category)
          .is("resubscribed_at", null)
          .order("user_id")
          .range(from, from + PAGE - 1);
        if (error) fail("unsubscribe list", error);
        for (const r of data ?? []) ids.add(r.user_id as string);
        if (!data || data.length < PAGE) break;
      }
      return ids;
    },

    async isUnsubscribed(userId, category) {
      const { data, error } = await client
        .from(UNSUBSCRIBES)
        .select("user_id")
        .eq("user_id", userId)
        .eq("category", category)
        .is("resubscribed_at", null)
        .limit(1);
      if (error) fail("unsubscribe check", error);
      return Boolean(data && data.length > 0);
    },

    async listSuppressedUserIds() {
      const ids = new Set<string>();
      for (let from = 0; ; from += PAGE) {
        const { data, error } = await client
          .from(SUPPRESSIONS)
          .select("user_id")
          .order("user_id")
          .range(from, from + PAGE - 1);
        if (error) fail("suppression list", error);
        for (const r of data ?? []) ids.add(r.user_id as string);
        if (!data || data.length < PAGE) break;
      }
      return ids;
    },

    async isSuppressed(userId) {
      const { data, error } = await client.from(SUPPRESSIONS).select("user_id").eq("user_id", userId).limit(1);
      if (error) fail("suppression check", error);
      return Boolean(data && data.length > 0);
    },

    async listUsersMailedSince(since, categories, excludeCampaignId) {
      const ids = new Set<string>();
      for (let from = 0; ; from += PAGE) {
        const { data, error } = await client
          .from(DELIVERIES)
          .select("user_id")
          .eq("audience", "all")
          .in("category", categories as string[])
          // renewal（更新前の声かけ）は週1通までに数えない（WEEKLY_CAP_EXEMPT_KINDS）
          .not("kind", "in", WEEKLY_CAP_EXEMPT_LIST)
          .in("status", ["sending", "sent", "needs_review"])
          .neq("campaign_id", excludeCampaignId)
          .gte("sending_at", since.toISOString())
          .order("id")
          .range(from, from + PAGE - 1);
        if (error) fail("weekly cap list", error);
        for (const r of data ?? []) ids.add(r.user_id as string);
        if (!data || data.length < PAGE) break;
      }
      return ids;
    },

    async hasMailedSince(userId, since, categories, excludeCampaignId) {
      const { data, error } = await client
        .from(DELIVERIES)
        .select("id")
        .eq("user_id", userId)
        .eq("audience", "all")
        .in("category", categories as string[])
        // renewal（更新前の声かけ）は週1通までに数えない（WEEKLY_CAP_EXEMPT_KINDS）
        .not("kind", "in", WEEKLY_CAP_EXEMPT_LIST)
        .in("status", ["sending", "sent", "needs_review"])
        .neq("campaign_id", excludeCampaignId)
        .gte("sending_at", since.toISOString())
        .limit(1);
      if (error) fail("weekly cap check", error);
      return Boolean(data && data.length > 0);
    },

    async countSentSince(since) {
      const { count, error } = await client
        .from(DELIVERIES)
        .select("id", { count: "exact", head: true })
        .in("status", ["sending", "sent", "needs_review"])
        .gte("sending_at", since.toISOString());
      if (error) fail("daily count", error);
      return count ?? 0;
    },

    // ----- 送信の記録 -----
    async insertDeliveries(rows: NewDelivery[]) {
      // 一意制約が部分インデックスなので upsert(onConflict) が使えない。1行ずつ入れ、重複は成功扱いにする
      let inserted = 0;
      for (const r of rows) {
        const { error } = await client.from(DELIVERIES).insert({
          campaign_id: r.campaignId,
          user_id: r.userId,
          kind: r.kind,
          category: r.category,
          audience: r.audience,
          content_version: r.contentVersion,
          status: "queued",
        });
        if (!error) inserted += 1;
        else if (error.code !== UNIQUE_VIOLATION) fail("delivery insert", error);
      }
      return inserted;
    },

    async listDueDeliveryIds(now, limit, campaignIds, kinds) {
      if (limit <= 0) return [];
      if (campaignIds && campaignIds.length === 0) return [];
      if (kinds && kinds.length === 0) return [];
      const nowIso = now.toISOString();
      let queuedQuery = client
        .from(DELIVERIES)
        .select("id")
        .eq("status", "queued")
        .lte("next_attempt_at", nowIso);
      if (campaignIds) queuedQuery = queuedQuery.in("campaign_id", campaignIds as string[]);
      if (kinds) queuedQuery = queuedQuery.in("kind", kinds as string[]);
      const queued = await queuedQuery.order("next_attempt_at", { ascending: true }).limit(limit);
      if (queued.error) fail("due list", queued.error);
      const ids = (queued.data ?? []).map((r) => r.id as string);
      if (ids.length >= limit) return ids;
      let expiredQuery = client
        .from(DELIVERIES)
        .select("id")
        .eq("status", "processing")
        .lt("locked_until", nowIso);
      if (campaignIds) expiredQuery = expiredQuery.in("campaign_id", campaignIds as string[]);
      if (kinds) expiredQuery = expiredQuery.in("kind", kinds as string[]);
      const expired = await expiredQuery.limit(limit - ids.length);
      if (expired.error) fail("due list", expired.error);
      return ids.concat((expired.data ?? []).map((r) => r.id as string));
    },

    async listOwnerDeliveries(campaignId, contentVersion, userIds) {
      if (userIds.length === 0) return [];
      const { data, error } = await client
        .from(DELIVERIES)
        .select("id, status")
        .eq("campaign_id", campaignId)
        .eq("audience", "owner")
        .eq("content_version", contentVersion)
        .in("user_id", userIds as string[]);
      if (error) fail("owner delivery list", error);
      return (data ?? []).map((r) => ({ id: r.id as string, status: r.status as DeliveryStatus }));
    },

    async claim(id, now, lockedUntil, token) {
      const nowIso = now.toISOString();
      const patch = { status: "processing", claim_token: token, locked_until: lockedUntil.toISOString() };
      const fresh = await client
        .from(DELIVERIES)
        .update(patch)
        .eq("id", id)
        .eq("status", "queued")
        .lte("next_attempt_at", nowIso)
        .select("*");
      if (fresh.error) fail("delivery claim", fresh.error);
      if (fresh.data && fresh.data.length > 0) return mapDelivery(fresh.data[0] as DbRow);
      // 確保の期限が切れた processing（処理中に落ちた行）を取り直す
      const expired = await client
        .from(DELIVERIES)
        .update(patch)
        .eq("id", id)
        .eq("status", "processing")
        .lt("locked_until", nowIso)
        .select("*");
      if (expired.error) fail("delivery claim", expired.error);
      if (!expired.data || expired.data.length === 0) return null;
      return mapDelivery(expired.data[0] as DbRow);
    },

    async update(id, token, expectedStatus, patch) {
      const { data, error } = await client
        .from(DELIVERIES)
        .update(patchToDb(patch))
        .eq("id", id)
        .eq("claim_token", token)
        .eq("status", expectedStatus)
        .select("id");
      if (error) fail("delivery update", error);
      return Boolean(data && data.length > 0);
    },

    async markStaleSending(olderThan) {
      const { data, error } = await client
        .from(DELIVERIES)
        .update({ status: "needs_review", reason: "stale_sending", claim_token: null, locked_until: null })
        .eq("status", "sending")
        .lt("updated_at", olderThan.toISOString())
        .select("id");
      if (error) fail("stale sending sweep", error);
      return data?.length ?? 0;
    },

    async getEmailAddress(userId) {
      const { data, error } = await client.auth.admin.getUserById(userId);
      if (error) {
        if (error.status === 404) return null;
        fail("user lookup", { code: String(error.status ?? "unknown") });
      }
      const email = data?.user?.email;
      return typeof email === "string" && email.includes("@") ? email : null;
    },

    async getMemberLabel(userId) {
      const { data, error } = await client.auth.admin.getUserById(userId);
      if (error) return null; // 名前が取れなくても止めない（呼び出し側で「名前不明」）
      const meta = (data?.user?.user_metadata ?? {}) as Record<string, unknown>;
      for (const v of [meta.display_name, meta.name, data?.user?.email]) {
        if (typeof v === "string" && v.trim()) return v.trim();
      }
      return null;
    },

    // ----- 配信停止 -----
    async unsubscribe(userId, categories, method: UnsubscribeMethod, at) {
      const stopped = new Set(await this.listStoppedCategories(userId));
      const rows = categories
        .filter((c) => !stopped.has(c))
        .map((category) => ({
          user_id: userId,
          category,
          method,
          unsubscribed_at: at.toISOString(),
          resubscribed_at: null,
        }));
      if (rows.length === 0) return;
      const { error } = await client.from(UNSUBSCRIBES).upsert(rows, { onConflict: "user_id,category" });
      if (error) fail("unsubscribe", error);
    },

    async resubscribe(userId, category, at) {
      const { error } = await client
        .from(UNSUBSCRIBES)
        .update({ resubscribed_at: at.toISOString() })
        .eq("user_id", userId)
        .eq("category", category)
        .is("resubscribed_at", null);
      if (error) fail("resubscribe", error);
    },

    async listStoppedCategories(userId) {
      const { data, error } = await client
        .from(UNSUBSCRIBES)
        .select("category")
        .eq("user_id", userId)
        .is("resubscribed_at", null);
      if (error) fail("unsubscribe read", error);
      return (data ?? [])
        .map((r) => r.category as MailCategory)
        .filter((c) => MAIL_CATEGORIES.includes(c));
    },

    // ----- 30分相談（Cal.com の webhook） -----
    async recordConsultBooking(input) {
      const { data, error } = await client.rpc("member_mail_record_consult_booking", {
        p_booking_uid: input.bookingUid,
        p_attendee_email: input.attendeeEmail.trim().toLowerCase(),
        p_status: input.status,
        p_start_time: input.startTime ? input.startTime.toISOString() : null,
      });
      if (error) fail("consult booking record", error);
      // 関数は記録後の status（text）を返す。それ以外なら記録できたか分からないので失敗にする（route が 500 を返す）
      if (data !== "booked" && data !== "cancelled") fail("consult booking record", { code: "unexpected_result" });
      return data as ConsultBookingStatus;
    },

    // ----- webhook -----
    async applyEvent(input) {
      const { data, error } = await client.rpc("member_mail_apply_event", {
        p_webhook_id: input.webhookId,
        p_event_type: input.eventType,
        p_resend_email_id: input.resendEmailId,
        p_occurred_at: input.occurredAt ? input.occurredAt.toISOString() : null,
        p_link_path: input.linkPath,
      });
      if (error) fail("webhook apply", error);
      return data as WebhookApplyResult;
    },
  };
}

/** 環境変数から service_role クライアントを作る。未設定なら null */
export function createMailStoreFromEnv(): SupabaseMailStore | null {
  const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) return null;
  const client = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return createSupabaseMailStore(client);
}
