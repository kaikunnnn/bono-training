/**
 * 登録ページ（/signup）の redirectTo から「料金ページで選んだプラン」を読む。
 *
 * redirectTo の形は PlanCtaButton が作る
 *   `${pathname}?intent_plan=${planType}&intent_duration=${duration}`
 * を encodeURIComponent したもの（useSearchParams で読むとデコード済みで届く）。
 *
 * 表示の出し分け専用。形が少しでも違えば null を返し、今の登録画面のまま見せる。
 * 計測用の hasPlan（signup/page.tsx）とは別物で、そちらの判定は変えない。
 *
 * NOTE: クライアントコンポーネントから import するため `server-only` は付けない（純関数のみ）。
 */
import { sanitizeRedirect } from "@/lib/safe-redirect";
import { getPlanDisplayName } from "@/lib/subscription-utils";
import type { PlanType, PlanDuration } from "@/types/subscription";

export interface SignupPlanIntent {
  plan: PlanType;
  duration: PlanDuration;
}

/** 料金ページがホストされているパス（PlanCtaButton の戻り先） */
const PRICING_PATHS = ["/subscription", "/dev/pricing-final", "/dev/pricing-consult"];

const PLAN_VALUES: Record<string, PlanType> = {
  standard: "standard",
  feedback: "feedback",
};

const DURATION_VALUES: Record<string, PlanDuration> = {
  "1": 1,
  "3": 3,
};

/** 登録画面の「選んだプラン」に出す期間の呼び方 */
const DURATION_LABELS: Record<PlanDuration, string> = {
  1: "毎月払い",
  3: "3ヶ月",
};

/** 同じ名前がちょうど1つだけあるときに値を返す（欠け・重複は null） */
function single(params: URLSearchParams, key: string): string | null {
  const values = params.getAll(key);
  return values.length === 1 ? values[0] : null;
}

export function parseSignupPlanIntent(redirectTo: string | null): SignupPlanIntent | null {
  if (!redirectTo) return null;

  // 外部URL・"//evil" などは "/" に落ちるので、下のパス確認で null になる
  const safe = sanitizeRedirect(redirectTo);
  let url: URL;
  try {
    url = new URL(safe, "http://internal.invalid");
  } catch {
    return null;
  }
  if (!PRICING_PATHS.includes(url.pathname)) return null;

  const planValue = single(url.searchParams, "intent_plan");
  const durationValue = single(url.searchParams, "intent_duration");
  if (planValue === null || durationValue === null) return null;

  // hasOwn で確かめる（"toString" などの組み込み名を通さない）
  if (!Object.hasOwn(PLAN_VALUES, planValue)) return null;
  if (!Object.hasOwn(DURATION_VALUES, durationValue)) return null;

  return { plan: PLAN_VALUES[planValue], duration: DURATION_VALUES[durationValue] };
}

/** 「スタンダード・3ヶ月」のような表示名。プラン名は getPlanDisplayName 由来 */
export function getSignupPlanLabel(intent: SignupPlanIntent): string {
  return `${getPlanDisplayName(intent.plan)}・${DURATION_LABELS[intent.duration]}`;
}
