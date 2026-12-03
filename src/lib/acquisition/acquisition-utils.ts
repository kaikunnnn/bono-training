/**
 * 新規課金の原因が分かる記録（rebono issue #378）の値の整形・検証（純粋関数。どこからでも import 可）。
 *
 * 2つの記録を DB（acquisition_touches / signup_failures）に残す。課金の経路（create-checkout /
 * stripe-webhook）には載せず、記録が失敗しても登録・決済は止めない。
 *
 * 個人情報は持たない:
 *   - 経路はパス・印（?yt= / utm_*）・参照元のホスト名・日時だけ（purchase-attribution.ts と同じ整形）
 *   - 端末は5種類の粗い区分だけ（User-Agent そのものは残さない）
 *   - 登録の試行番号はブラウザで作った乱数。同じ人の失敗→成功をつなぐためだけに使う
 *   - メールアドレス・IP は受け取らない／残さない
 */
import {
  normalizeFirstTouch,
  type FirstTouch,
} from "../../../supabase/functions/_shared/purchase-attribution";

// ---------------------------------------------------------------------------
// 端末の区分
// ---------------------------------------------------------------------------

export const DEVICE_KINDS = ["in_app", "ios_safari", "android", "desktop", "other"] as const;
export type DeviceKind = (typeof DEVICE_KINDS)[number];

/** User-Agent から粗い端末の区分を決める（純粋関数）。UA 自体は残さない */
export function classifyDevice(userAgent: string | null | undefined): DeviceKind {
  const ua = userAgent ?? "";
  if (!ua) return "other";
  // アプリ内ブラウザ（YouTube・Instagram・Facebook・LINE・X・TikTok 等）。参照元が落ちやすい
  if (/YouTube|Instagram|FBAN|FBAV|FB_IAB|Line\/|Twitter|TikTok|musical_ly|BytedanceWebview|; wv\)/i.test(ua)) {
    return "in_app";
  }
  if (/iPhone|iPad|iPod/i.test(ua)) {
    // iOS の Chrome（CriOS）・Firefox（FxiOS）・Edge（EdgiOS）は Safari と分ける
    return /CriOS|FxiOS|EdgiOS/i.test(ua) ? "other" : "ios_safari";
  }
  if (/Android/i.test(ua)) return "android";
  if (/Windows NT|Macintosh|X11|CrOS/i.test(ua)) return "desktop";
  return "other";
}

export function normalizeDevice(value: unknown): DeviceKind | null {
  return typeof value === "string" && (DEVICE_KINDS as readonly string[]).includes(value)
    ? (value as DeviceKind)
    : null;
}

// ---------------------------------------------------------------------------
// 登録の試行番号
// ---------------------------------------------------------------------------

const ATTEMPT_ID_PATTERN = /^[A-Za-z0-9-]{8,64}$/;

export function normalizeAttemptId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const v = value.trim();
  return ATTEMPT_ID_PATTERN.test(v) ? v : null;
}

// ---------------------------------------------------------------------------
// 登録の失敗の理由
// ---------------------------------------------------------------------------

export const SIGNUP_FAILURE_REASONS = [
  "password_too_short",
  "invalid_email",
  "invalid_password",
  "already_registered",
  "rate_limited",
  "connection",
  "server_other",
] as const;
export type SignupFailureReason = (typeof SIGNUP_FAILURE_REASONS)[number];

export const SIGNUP_FAILURE_STAGES = ["browser", "server"] as const;
export type SignupFailureStage = (typeof SIGNUP_FAILURE_STAGES)[number];

export function normalizeSignupFailureReason(value: unknown): SignupFailureReason | null {
  return typeof value === "string" &&
    (SIGNUP_FAILURE_REASONS as readonly string[]).includes(value)
    ? (value as SignupFailureReason)
    : null;
}

/**
 * Supabase Auth の signUp エラーを理由に分ける（純粋関数）。
 * code（supabase-js の AuthError.code）を優先し、無ければ英語のメッセージで判断する。
 */
export function classifySupabaseSignupError(
  code: string | null | undefined,
  message: string | null | undefined
): SignupFailureReason {
  const c = (code ?? "").toLowerCase();
  const m = (message ?? "").toLowerCase();
  if (c === "weak_password" || /password should be at least|password.*characters/.test(m)) {
    return "password_too_short";
  }
  if (c === "user_already_exists" || c === "email_exists" || /already registered|already exists/.test(m)) {
    return "already_registered";
  }
  if (c.startsWith("over_") || /rate limit|too many|for security purposes/.test(m)) {
    return "rate_limited";
  }
  if (c === "email_address_invalid" || c === "validation_failed" || /invalid.*email|email.*invalid/.test(m)) {
    return "invalid_email";
  }
  return "server_other";
}

// ---------------------------------------------------------------------------
// 経路（first touch / last touch）
// ---------------------------------------------------------------------------

export interface TouchPayload {
  first: FirstTouch | null;
  last: FirstTouch | null;
  device: DeviceKind | null;
  attemptId: string | null;
  hasPlan: boolean;
}

/** クライアントから受けた値（未検証）を整形し直す。不正な部分は null */
export function normalizeTouchPayload(value: unknown, now: Date = new Date()): TouchPayload {
  const v = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  return {
    first: normalizeFirstTouch(v.first, now),
    last: normalizeFirstTouch(v.last, now),
    device: normalizeDevice(v.device),
    attemptId: normalizeAttemptId(v.attemptId),
    hasPlan: v.hasPlan === true,
  };
}

/** JSON 文字列（formData で受けたもの）から読む。壊れていれば空の payload */
export function parseTouchPayloadJson(raw: unknown, now: Date = new Date()): TouchPayload {
  if (typeof raw !== "string" || raw.length > 4000) return normalizeTouchPayload(null, now);
  try {
    return normalizeTouchPayload(JSON.parse(raw), now);
  } catch {
    return normalizeTouchPayload(null, now);
  }
}

const TOUCH_FIELDS = [
  "path",
  "yt",
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_content",
  "utm_term",
  "referrer_host",
  "at",
] as const;

export type AcquisitionEvent = "signup" | "checkout_start";

/** acquisition_touches の1行（id・created_at は DB 側） */
export type AcquisitionTouchRow = {
  user_id: string;
  event: AcquisitionEvent;
  attempt_id: string | null;
  has_plan: boolean;
  device: DeviceKind | null;
} & Record<`first_touch_${(typeof TOUCH_FIELDS)[number]}`, string | null> &
  Record<`last_touch_${(typeof TOUCH_FIELDS)[number]}`, string | null>;

function touchColumns(prefix: "first_touch_" | "last_touch_", t: FirstTouch | null) {
  const out: Record<string, string | null> = {};
  for (const f of TOUCH_FIELDS) out[`${prefix}${f}`] = t ? t[f] : null;
  return out;
}

export function buildAcquisitionTouchRow(
  userId: string,
  event: AcquisitionEvent,
  payload: TouchPayload
): AcquisitionTouchRow {
  return {
    user_id: userId,
    event,
    attempt_id: payload.attemptId,
    has_plan: payload.hasPlan,
    device: payload.device,
    ...touchColumns("first_touch_", payload.first),
    ...touchColumns("last_touch_", payload.last),
  } as AcquisitionTouchRow;
}

// ---------------------------------------------------------------------------
// 直前に来た経路（last touch）を上書きするか
// ---------------------------------------------------------------------------

/**
 * 外から来たことを示さない参照元（決済・認証の戻り）。ここから戻ってきても「直前の経路」にしない。
 * サフィックス一致（例: checkout.stripe.com）。
 */
const NON_SOURCE_REFERRER_SUFFIXES = [
  "stripe.com",
  "supabase.co",
  "accounts.google.com",
  "bo-no.design",
  "bono-training.vercel.app",
];

function isNonSourceHost(host: string): boolean {
  return NON_SOURCE_REFERRER_SUFFIXES.some((s) => host === s || host.endsWith(`.${s}`));
}

/**
 * 今回の入口を「直前に来た経路」として記録すべきか（純粋関数）。
 * 外から来た印（?yt=・utm_*・決済/認証/自サイト以外の参照元）があるときだけ true。直接の来訪では上書きしない。
 */
export function isExternalTouch(t: FirstTouch | null): boolean {
  if (!t) return false;
  if (t.yt || t.utm_source || t.utm_medium || t.utm_campaign) return true;
  return !!t.referrer_host && !isNonSourceHost(t.referrer_host);
}
