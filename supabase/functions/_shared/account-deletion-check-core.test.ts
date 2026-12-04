/**
 * account-deletion-check の中身のテスト（rebono #219）
 *   - オフライン・外部import無し（Stripe は偽物）
 *
 * 実行: deno test supabase/functions/_shared/account-deletion-check-core.test.ts
 */

import { assertEquals, assertRejects } from "https://deno.land/std@0.190.0/testing/asserts.ts";
import {
  checkStripeEligibility,
  escapeSearchValue,
  parseStripeMode,
  type StripeLike,
} from "./account-deletion-check-core.ts";
import type { SubscriptionLike } from "./account-deletion-eligibility.ts";

interface FakeCustomer {
  id: string;
  email: string;
  subs: SubscriptionLike[];
}

/** 本物の Stripe と同じく: list は完全一致（大文字小文字を区別）、search は区別しない */
function fakeStripe(customers: FakeCustomer[], opts: { listHasMore?: boolean; searchHasMore?: boolean; subsHasMore?: boolean } = {}) {
  const calls: string[] = [];
  const stripe: StripeLike = {
    customers: {
      list: async ({ email }) => {
        calls.push(`list:${email}`);
        return { data: customers.filter((c) => c.email === email).map((c) => ({ id: c.id })), has_more: !!opts.listHasMore };
      },
      search: async ({ query }) => {
        calls.push(`search:${query}`);
        const m = /^email:'(.*)'$/.exec(query);
        const want = (m?.[1] ?? "").replace(/\\(.)/g, "$1").toLowerCase();
        return {
          data: customers.filter((c) => c.email.toLowerCase() === want).map((c) => ({ id: c.id })),
          has_more: !!opts.searchHasMore,
        };
      },
    },
    subscriptions: {
      list: async ({ customer }) => ({
        data: customers.find((c) => c.id === customer)?.subs ?? [],
        has_more: !!opts.subsHasMore,
      }),
    },
  };
  return { stripe, calls };
}

Deno.test("大文字混じりメールの旧顧客に契約がある → list では見つからなくても search で拾って止める", async () => {
  const { stripe } = fakeStripe([
    { id: "cus_legacy", email: "Taro.Yamada@Example.com", subs: [{ status: "active" }] },
  ]);
  const r = await checkStripeEligibility(stripe, "taro.yamada@example.com", []);
  assertEquals(r.result.deletable, false);
  assertEquals(r.result.reason, "active");
  assertEquals(r.customers, 1);
});

Deno.test("会員側のメールが大文字混じりでも、小文字の顧客を拾う", async () => {
  const { stripe } = fakeStripe([{ id: "cus_1", email: "foo@example.com", subs: [{ status: "trialing" }] }]);
  const r = await checkStripeEligibility(stripe, "Foo@Example.com", []);
  assertEquals(r.result.reason, "trialing");
});

Deno.test("DB の顧客IDとメールの顧客を合わせて、どれか1つでも契約が残れば止める", async () => {
  const { stripe } = fakeStripe([
    { id: "cus_db", email: "other@example.com", subs: [{ status: "canceled" }] },
    { id: "cus_mail", email: "me@example.com", subs: [{ status: "past_due" }] },
  ]);
  const r = await checkStripeEligibility(stripe, "me@example.com", ["cus_db", null, "not-a-customer"]);
  assertEquals(r.customers, 2);
  assertEquals(r.result.reason, "unpaid");
});

Deno.test("顧客も契約も無い → 削除できる", async () => {
  const { stripe } = fakeStripe([]);
  const r = await checkStripeEligibility(stripe, "me@example.com", []);
  assertEquals(r.result.deletable, true);
});

Deno.test("取り切れない（has_more）ときは例外（＝確認できない）", async () => {
  for (const opts of [{ listHasMore: true }, { searchHasMore: true }, { subsHasMore: true }]) {
    const { stripe } = fakeStripe([{ id: "cus_1", email: "me@example.com", subs: [] }], opts);
    await assertRejects(() => checkStripeEligibility(stripe, "me@example.com", []));
  }
});

Deno.test("検索クエリの ' と \\ を escape する", async () => {
  assertEquals(escapeSearchValue("o'brien\\x@example.com"), "o\\'brien\\\\x@example.com");
  const { stripe, calls } = fakeStripe([{ id: "cus_q", email: "o'brien@example.com", subs: [{ status: "active" }] }]);
  const r = await checkStripeEligibility(stripe, "O'Brien@example.com", []);
  assertEquals(r.result.reason, "active");
  assertEquals(calls.includes("search:email:'o\\'brien@example.com'"), true);
});

Deno.test("STRIPE_MODE は live / test 以外を受け付けない", () => {
  assertEquals(parseStripeMode("live"), "live");
  assertEquals(parseStripeMode("test"), "test");
  assertEquals(parseStripeMode(undefined), null);
  assertEquals(parseStripeMode(""), null);
  assertEquals(parseStripeMode("LIVE"), null);
  assertEquals(parseStripeMode("production"), null);
});
