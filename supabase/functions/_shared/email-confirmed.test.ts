/**
 * 実行: deno test supabase/functions/_shared/email-confirmed.test.ts
 */
import { assertEquals } from "https://deno.land/std@0.190.0/testing/asserts.ts";
import { isEmailConfirmed } from "./email-confirmed.ts";

Deno.test("確認日時があれば確認済み", () => {
  assertEquals(isEmailConfirmed({ email_confirmed_at: "2026-12-04T00:00:00Z" }), true);
});

Deno.test("確認日時が無い・空・ユーザーが無いなら未確認", () => {
  assertEquals(isEmailConfirmed({ email_confirmed_at: null }), false);
  assertEquals(isEmailConfirmed({ email_confirmed_at: "" }), false);
  assertEquals(isEmailConfirmed({}), false);
  assertEquals(isEmailConfirmed(null), false);
  assertEquals(isEmailConfirmed(undefined), false);
});
