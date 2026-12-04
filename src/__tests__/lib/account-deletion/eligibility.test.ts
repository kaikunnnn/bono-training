import { describe, it, expect } from "vitest";
import {
  combineEligibility,
  parseStripeCheckResult,
  type SubscriptionRow,
} from "@/lib/account-deletion/eligibility";

const noRows: SubscriptionRow[] = [];
const row = (r: Partial<SubscriptionRow>): SubscriptionRow => ({
  is_active: false,
  cancel_at_period_end: false,
  cancel_at: null,
  current_period_end: null,
  ...r,
});

describe("parseStripeCheckResult", () => {
  it("正しい形だけ受け付ける", () => {
    expect(parseStripeCheckResult({ deletable: true, reason: "none", endsAt: null })).toEqual({
      deletable: true,
      reason: "none",
      endsAt: null,
    });
    expect(
      parseStripeCheckResult({ deletable: false, reason: "cancel_scheduled", endsAt: "2027-01-01T00:00:00Z" }),
    ).toEqual({ deletable: false, reason: "cancel_scheduled", endsAt: "2027-01-01T00:00:00Z" });
  });

  it("形が違う・矛盾する応答は確認できない扱い（null）", () => {
    expect(parseStripeCheckResult(null)).toBeNull();
    expect(parseStripeCheckResult({ error: "check_failed" })).toBeNull();
    expect(parseStripeCheckResult({ deletable: "yes" })).toBeNull();
    expect(parseStripeCheckResult({ deletable: true, reason: "active" })).toBeNull();
    expect(parseStripeCheckResult({ deletable: false, reason: "whatever" })).toBeNull();
  });
});

describe("combineEligibility", () => {
  const ok = { deletable: true, reason: "none" as const, endsAt: null };

  it("Stripe も DB も問題なし → 削除できる", () => {
    expect(combineEligibility(ok, noRows)).toEqual({ status: "deletable" });
    expect(combineEligibility(ok, [row({ is_active: false })])).toEqual({ status: "deletable" });
  });

  it("どちらかが確認できない → unknown（削除しない）", () => {
    expect(combineEligibility(null, noRows)).toEqual({ status: "unknown" });
    expect(combineEligibility(ok, null)).toEqual({ status: "unknown" });
  });

  it("Stripe に契約が残る → Stripe の理由で止める（DB が無料扱いでも）", () => {
    expect(
      combineEligibility({ deletable: false, reason: "active", endsAt: null }, [row({ is_active: false })]),
    ).toEqual({ status: "blocked", reason: "active", endsAt: null });
  });

  it("Stripe では終わっていても DB が有料のまま → 止める", () => {
    expect(combineEligibility(ok, [row({ is_active: true })])).toEqual({
      status: "blocked",
      reason: "active",
      endsAt: null,
    });
    expect(
      combineEligibility(ok, [
        row({ is_active: true, cancel_at_period_end: true, current_period_end: "2027-01-01T00:00:00Z" }),
      ]),
    ).toEqual({ status: "blocked", reason: "cancel_scheduled", endsAt: "2027-01-01T00:00:00Z" });
  });
});
