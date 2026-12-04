/**
 * account-deletion-check の中身のテスト（rebono #219）
 *   - オフライン・外部import無し（Stripe は偽物）
 *
 * 実行: deno test supabase/functions/_shared/account-deletion-check-core.test.ts
 */

import { assertEquals, assertRejects } from "https://deno.land/std@0.190.0/testing/asserts.ts";
import {
  ACCOUNT_DELETION_CANCEL_COMMENT,
  checkStripeEligibility,
  closeStripeForDeletion,
  escapeSearchValue,
  parseStripeMode,
  type StripeCloseLike,
} from "./account-deletion-check-core.ts";
import type { SubscriptionLike } from "./account-deletion-eligibility.ts";

type FakeSub = SubscriptionLike & { id?: string };

interface FakeCustomer {
  id: string;
  email: string;
  subs: FakeSub[];
  /** 開いている Checkout セッションの ID */
  openCheckouts?: string[];
}

interface FakeOpts {
  listHasMore?: boolean;
  searchHasMore?: boolean;
  subsHasMore?: boolean;
  /** 指定した ID の即時解約を失敗させる */
  failCancel?: Set<string>;
  /** 即時解約は失敗を返すが、実際には解約済みになっている（同時に別の処理で解約された等） */
  cancelErrorButCanceled?: Set<string>;
}

/** 本物の Stripe と同じく: list は完全一致（大文字小文字を区別）、search は区別しない */
function fakeStripe(customers: FakeCustomer[], opts: FakeOpts = {}) {
  const calls: string[] = [];
  customers.forEach((c) => c.subs.forEach((s, i) => { s.id ??= `sub_${c.id}_${i}`; }));
  const findSub = (id: string) => customers.flatMap((c) => c.subs).find((s) => s.id === id);
  const stripe: StripeCloseLike = {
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
        data: (customers.find((c) => c.id === customer)?.subs ?? []).map((s) => ({ ...s, id: s.id! })),
        has_more: !!opts.subsHasMore,
      }),
      cancel: async (id, params) => {
        calls.push(`cancel:${id}:${params.prorate}:${params.invoice_now}:${params.cancellation_details.comment}`);
        const sub = findSub(id);
        if (!sub || sub.status === "canceled") throw new Error("resource_missing");
        if (opts.failCancel?.has(id)) throw new Error("api_error");
        sub.status = "canceled";
        if (opts.cancelErrorButCanceled?.has(id)) throw new Error("api_error");
        return { status: "canceled" };
      },
      retrieve: async (id) => {
        const sub = findSub(id);
        if (!sub) throw new Error("resource_missing");
        return { status: sub.status };
      },
    },
    checkout: {
      sessions: {
        list: async ({ customer }) => ({
          data: (customers.find((c) => c.id === customer)?.openCheckouts ?? []).map((id) => ({ id })),
          has_more: false,
        }),
        expire: async (id) => {
          calls.push(`expire:${id}`);
          for (const c of customers) c.openCheckouts = (c.openCheckouts ?? []).filter((x) => x !== id);
          return { status: "expired" };
        },
      },
    },
  };
  return { stripe, calls };
}

const writes = (calls: string[]) => calls.filter((c) => c.startsWith("cancel:") || c.startsWith("expire:"));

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

// ---- 確認の応答の cancelable ----

Deno.test("解約予約済み（cancel_at_period_end）だけが残る → cancelable", async () => {
  const { stripe } = fakeStripe([
    { id: "cus_1", email: "me@example.com", subs: [{ status: "active", cancel_at_period_end: true, current_period_end: 1_800_000_000 }, { status: "canceled" }] },
  ]);
  const r = await checkStripeEligibility(stripe, "me@example.com", []);
  assertEquals(r.result.reason, "cancel_scheduled");
  assertEquals(r.result.cancelable, true);
});

Deno.test("指定日での解約（cancel_at だけ）や、予約なしの契約が混ざる → cancelable でない", async () => {
  const { stripe } = fakeStripe([{ id: "cus_1", email: "me@example.com", subs: [{ status: "active", cancel_at: 1_800_000_000 }] }]);
  assertEquals((await checkStripeEligibility(stripe, "me@example.com", [])).result.cancelable, false);
  const { stripe: s2 } = fakeStripe([
    { id: "cus_1", email: "me@example.com", subs: [{ status: "active", cancel_at_period_end: true }, { status: "active" }] },
  ]);
  const r2 = await checkStripeEligibility(s2, "me@example.com", []);
  assertEquals([r2.result.reason, r2.result.cancelable], ["active", false]);
});

// ---- 削除の前の後始末（closeStripeForDeletion） ----

Deno.test("解約予約済み → 日割りなし・請求書なし・印つきで即時解約し、開いている Checkout も失効させる", async () => {
  const customers: FakeCustomer[] = [
    { id: "cus_me", email: "me@example.com", subs: [{ id: "sub_me", status: "active", cancel_at_period_end: true }], openCheckouts: ["cs_me"] },
  ];
  const { stripe, calls } = fakeStripe(customers);
  const r = await closeStripeForDeletion(stripe, "me@example.com", ["cus_me"]);
  assertEquals(r, { outcome: "done", canceled: 1, expiredCheckouts: 1, customers: 1 });
  assertEquals(writes(calls), ["expire:cs_me", `cancel:sub_me:false:false:${ACCOUNT_DELETION_CANCEL_COMMENT}`]);
  assertEquals(customers[0].subs[0].status, "canceled");
});

Deno.test("予約なしの active・past_due・unpaid・trialing・paused は何もせず not_allowed（Checkout にも触らない）", async () => {
  const cases: Array<[FakeSub, string]> = [
    [{ status: "active" }, "active"],
    [{ status: "past_due" }, "unpaid"],
    [{ status: "unpaid" }, "unpaid"],
    [{ status: "trialing", cancel_at_period_end: true }, "trialing"],
    [{ status: "paused" }, "paused"],
    [{ status: "active", cancel_at: 1_800_000_000 }, "cancel_scheduled"],
  ];
  for (const [sub, reason] of cases) {
    const { stripe, calls } = fakeStripe([{ id: "cus_me", email: "me@example.com", subs: [sub], openCheckouts: ["cs_me"] }]);
    const r = await closeStripeForDeletion(stripe, "me@example.com", ["cus_me"]);
    assertEquals(r, { outcome: "not_allowed", reason } as unknown);
    assertEquals(writes(calls), [], `${sub.status} で書き込みがあった`);
  }
});

Deno.test("予約済みと予約なしが混ざる → 予約済みの方も解約しない", async () => {
  const { stripe, calls } = fakeStripe([
    { id: "cus_me", email: "me@example.com", subs: [{ status: "active", cancel_at_period_end: true }, { status: "active" }] },
  ]);
  const r = await closeStripeForDeletion(stripe, "me@example.com", []);
  assertEquals(r.outcome, "not_allowed");
  assertEquals(writes(calls), []);
});

Deno.test("他人の顧客のサブスク・Checkout には触れない", async () => {
  const customers: FakeCustomer[] = [
    { id: "cus_me", email: "me@example.com", subs: [{ id: "sub_me", status: "active", cancel_at_period_end: true }] },
    { id: "cus_other", email: "other@example.com", subs: [{ id: "sub_other", status: "active", cancel_at_period_end: true }], openCheckouts: ["cs_other"] },
  ];
  const { stripe, calls } = fakeStripe(customers);
  await closeStripeForDeletion(stripe, "me@example.com", ["cus_me"]);
  assertEquals(writes(calls), [`cancel:sub_me:false:false:${ACCOUNT_DELETION_CANCEL_COMMENT}`]);
  assertEquals(customers[1].subs[0].status, "active");
  assertEquals(customers[1].openCheckouts, ["cs_other"]);
});

Deno.test("何度実行しても同じ: 2回目は解約済みなので何もせず成功", async () => {
  const customers: FakeCustomer[] = [
    { id: "cus_me", email: "me@example.com", subs: [{ id: "sub_me", status: "active", cancel_at_period_end: true }] },
  ];
  const { stripe } = fakeStripe(customers);
  assertEquals((await closeStripeForDeletion(stripe, "me@example.com", [])).outcome, "done");
  const again = await closeStripeForDeletion(stripe, "me@example.com", []);
  assertEquals(again, { outcome: "done", canceled: 0, expiredCheckouts: 0, customers: 1 });
});

Deno.test("契約も Checkout も無い人 → 何もせず成功", async () => {
  const { stripe, calls } = fakeStripe([]);
  assertEquals(await closeStripeForDeletion(stripe, "me@example.com", []), {
    outcome: "done",
    canceled: 0,
    expiredCheckouts: 0,
    customers: 0,
  });
  assertEquals(writes(calls), []);
});

Deno.test("即時解約に失敗 → 例外（サイト側は何も消さない）", async () => {
  const { stripe } = fakeStripe(
    [{ id: "cus_me", email: "me@example.com", subs: [{ id: "sub_me", status: "active", cancel_at_period_end: true }] }],
    { failCancel: new Set(["sub_me"]) },
  );
  await assertRejects(() => closeStripeForDeletion(stripe, "me@example.com", []));
});

Deno.test("解約の応答がエラーでも、読み直して解約済みなら成功", async () => {
  const { stripe } = fakeStripe(
    [{ id: "cus_me", email: "me@example.com", subs: [{ id: "sub_me", status: "active", cancel_at_period_end: true }] }],
    { cancelErrorButCanceled: new Set(["sub_me"]) },
  );
  assertEquals((await closeStripeForDeletion(stripe, "me@example.com", [])).outcome, "done");
});

Deno.test("取り切れない（has_more）ときは何もせず例外", async () => {
  const { stripe, calls } = fakeStripe(
    [{ id: "cus_me", email: "me@example.com", subs: [{ status: "active", cancel_at_period_end: true }] }],
    { subsHasMore: true },
  );
  await assertRejects(() => closeStripeForDeletion(stripe, "me@example.com", []));
  assertEquals(writes(calls), []);
});
