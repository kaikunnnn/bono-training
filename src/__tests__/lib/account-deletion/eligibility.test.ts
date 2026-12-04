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
      cancelable: false,
      needsSupport: false,
    });
    expect(
      parseStripeCheckResult({ deletable: false, reason: "cancel_scheduled", endsAt: "2027-01-01T00:00:00Z", cancelable: true }),
    ).toEqual({
      deletable: false,
      reason: "cancel_scheduled",
      endsAt: "2027-01-01T00:00:00Z",
      cancelable: true,
      needsSupport: false,
    });
  });

  it("needsSupport は解約予約のときだけ true になりうる。両方 true なら即時解約させない", () => {
    expect(
      parseStripeCheckResult({ deletable: false, reason: "cancel_scheduled", endsAt: null, needsSupport: true }),
    ).toMatchObject({ cancelable: false, needsSupport: true });
    expect(
      parseStripeCheckResult({ deletable: false, reason: "active", endsAt: null, needsSupport: true })?.needsSupport,
    ).toBe(false);
    expect(
      parseStripeCheckResult({
        deletable: false,
        reason: "cancel_scheduled",
        endsAt: null,
        cancelable: true,
        needsSupport: true,
      }),
    ).toMatchObject({ cancelable: false, needsSupport: true });
  });

  it("cancelable は解約予約のときだけ true になりうる。項目が無ければ false", () => {
    expect(parseStripeCheckResult({ deletable: false, reason: "cancel_scheduled", endsAt: null })?.cancelable).toBe(false);
    expect(parseStripeCheckResult({ deletable: false, reason: "active", endsAt: null, cancelable: true })?.cancelable).toBe(false);
    expect(parseStripeCheckResult({ deletable: false, reason: "cancel_scheduled", endsAt: null, cancelable: "yes" })?.cancelable).toBe(false);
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
  const ok = { deletable: true, reason: "none" as const, endsAt: null, cancelable: false, needsSupport: false };
  const scheduled = (cancelable: boolean, needsSupport = false) => ({
    deletable: false,
    reason: "cancel_scheduled" as const,
    endsAt: "2027-01-01T00:00:00Z",
    cancelable,
    needsSupport,
  });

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
      combineEligibility({ deletable: false, reason: "active", endsAt: null, cancelable: false, needsSupport: false }, [row({ is_active: false })]),
    ).toEqual({ status: "blocked", reason: "active", endsAt: null });
  });

  it("Stripe では終わっていても DB が予約なしの有料のまま → 止める", () => {
    expect(combineEligibility(ok, [row({ is_active: true })])).toEqual({
      status: "blocked",
      reason: "active",
      endsAt: null,
    });
  });

  it("Stripe では終わっていて DB が解約予約のまま（即時解約の反映待ち）→ 削除できる", () => {
    expect(
      combineEligibility(ok, [
        row({ is_active: true, cancel_at_period_end: true, current_period_end: "2027-01-01T00:00:00Z" }),
      ]),
    ).toEqual({ status: "deletable" });
  });

  it("解約予約済みの契約だけ（cancelable）→ 同意のうえ即時解約して削除（cancel_required）", () => {
    expect(
      combineEligibility(scheduled(true), [row({ is_active: true, cancel_at_period_end: true })]),
    ).toEqual({ status: "cancel_required", endsAt: "2027-01-01T00:00:00Z" });
    // DB に解約予約の反映が遅れていても、Stripe を正とする
    expect(combineEligibility(scheduled(true), [row({ is_active: true })])).toEqual({
      status: "cancel_required",
      endsAt: "2027-01-01T00:00:00Z",
    });
  });

  it("解約予約でも cancelable でない（指定日での解約など）→ 今まで通り期間末まで止める", () => {
    expect(combineEligibility(scheduled(false), noRows)).toEqual({
      status: "blocked",
      reason: "cancel_scheduled",
      endsAt: "2027-01-01T00:00:00Z",
    });
  });

  it("メールだけで見つかった顧客の解約予約（needsSupport）→ 即時解約させず、お問い合わせに案内する", () => {
    expect(combineEligibility(scheduled(false, true), noRows)).toEqual({
      status: "blocked",
      reason: "cancel_scheduled",
      endsAt: "2027-01-01T00:00:00Z",
      needsContact: true,
    });
  });
});
