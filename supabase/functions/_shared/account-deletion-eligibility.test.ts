/**
 * classifyStripeSubscriptions のユニットテスト（rebono #219）
 *   - オフライン・外部import無し
 *
 * 実行: deno test supabase/functions/_shared/account-deletion-eligibility.test.ts
 */

import { assertEquals } from "https://deno.land/std@0.190.0/testing/asserts.ts";
import { classifyStripeSubscriptions } from "./account-deletion-eligibility.ts";

const END = 1_800_000_000;

Deno.test("契約なし → 削除できる", () => {
  assertEquals(classifyStripeSubscriptions([]), { deletable: true, reason: "none", endsAt: null });
});

Deno.test("全部 canceled / incomplete_expired → 削除できる", () => {
  const r = classifyStripeSubscriptions([{ status: "canceled" }, { status: "incomplete_expired" }]);
  assertEquals(r.deletable, true);
});

Deno.test("active（解約予約なし）→ 削除できない", () => {
  assertEquals(classifyStripeSubscriptions([{ status: "active" }]), {
    deletable: false,
    reason: "active",
    endsAt: null,
  });
});

Deno.test("解約予約済み → 期間末まで削除できない。終了日を返す", () => {
  assertEquals(
    classifyStripeSubscriptions([{ status: "active", cancel_at_period_end: true, current_period_end: END }]),
    { deletable: false, reason: "cancel_scheduled", endsAt: new Date(END * 1000).toISOString() },
  );
});

Deno.test("cancel_at 指定の解約予約も解約予約として扱う", () => {
  const r = classifyStripeSubscriptions([{ status: "active", cancel_at: END, current_period_end: END + 100 }]);
  assertEquals(r.reason, "cancel_scheduled");
  assertEquals(r.endsAt, new Date(END * 1000).toISOString());
});

Deno.test("trialing / paused / past_due / unpaid / incomplete / 知らない状態 → 削除できない", () => {
  assertEquals(classifyStripeSubscriptions([{ status: "trialing" }]).reason, "trialing");
  assertEquals(classifyStripeSubscriptions([{ status: "paused" }]).reason, "paused");
  for (const status of ["past_due", "unpaid", "incomplete", "something_new"]) {
    const r = classifyStripeSubscriptions([{ status }]);
    assertEquals(r.deletable, false);
    assertEquals(r.reason, "unpaid");
  }
});

Deno.test("終わった契約と解約予約が混在 → 解約予約（終わっていない方）で止める", () => {
  const r = classifyStripeSubscriptions([
    { status: "canceled" },
    { status: "active", cancel_at_period_end: true, current_period_end: END },
  ]);
  assertEquals(r.reason, "cancel_scheduled");
});

Deno.test("解約予約と契約中が混在 → 契約中を理由にする", () => {
  const r = classifyStripeSubscriptions([
    { status: "active", cancel_at_period_end: true, current_period_end: END },
    { status: "active" },
  ]);
  assertEquals(r.reason, "active");
  assertEquals(r.endsAt, null);
});
