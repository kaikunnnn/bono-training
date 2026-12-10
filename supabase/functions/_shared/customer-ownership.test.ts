/**
 * isCustomerHeldByAnotherUser（#388）のユニットテスト
 * 実行: deno test supabase/functions/_shared/customer-ownership.test.ts
 */
import { assertEquals, assertRejects } from "https://deno.land/std@0.190.0/testing/asserts.ts";
import {
  checkCustomerHeldByAnotherUser,
  CustomerOwnershipReadError,
  isCustomerHeldByAnotherUser,
  type OwnershipClientLike,
} from "./customer-ownership.ts";

type Rows = Record<string, Array<{ user_id: string | null; stripe_customer_id: string; environment: string }>>;

function makeClient(rows: Rows, errorTables: string[] = []): OwnershipClientLike {
  return {
    from(table: string) {
      return {
        select() {
          const filters: Array<[string, unknown]> = [];
          const chain = {
            eq(column: string, value: unknown) {
              filters.push([column, value]);
              return chain;
            },
            then(resolve: (r: unknown) => unknown) {
              if (errorTables.includes(table)) return Promise.resolve({ data: null, error: { message: "x" } }).then(resolve);
              const data = (rows[table] ?? []).filter((r) =>
                filters.every(([c, v]) => (r as Record<string, unknown>)[c] === v)
              );
              return Promise.resolve({ data, error: null }).then(resolve);
            },
          };
          return chain as never;
        },
      };
    },
  };
}

const P = { customerId: "cus_M", environment: "live", userId: "attacker" };

Deno.test("ほかの会員が stripe_customers で持っている → true", async () => {
  const c = makeClient({ stripe_customers: [{ user_id: "member", stripe_customer_id: "cus_M", environment: "live" }] });
  assertEquals(await isCustomerHeldByAnotherUser(c, P), true);
});

Deno.test("ほかの会員が user_subscriptions で持っている → true", async () => {
  const c = makeClient({ user_subscriptions: [{ user_id: "member", stripe_customer_id: "cus_M", environment: "live" }] });
  assertEquals(await isCustomerHeldByAnotherUser(c, P), true);
});

Deno.test("本人だけが持っている・誰も持っていない → false", async () => {
  const c = makeClient({ stripe_customers: [{ user_id: "attacker", stripe_customer_id: "cus_M", environment: "live" }] });
  assertEquals(await isCustomerHeldByAnotherUser(c, P), false);
  assertEquals(await isCustomerHeldByAnotherUser(makeClient({}), P), false);
});

Deno.test("別の環境の行は数えない", async () => {
  const c = makeClient({ stripe_customers: [{ user_id: "member", stripe_customer_id: "cus_M", environment: "test" }] });
  assertEquals(await isCustomerHeldByAnotherUser(c, P), false);
});

Deno.test("読み取りに失敗 → true（結びつけない側）", async () => {
  assertEquals(await isCustomerHeldByAnotherUser(makeClient({}, ["user_subscriptions"]), P), true);
});

Deno.test("check: 読み取りに失敗 → 例外（二重課金の確認を止めるため）", async () => {
  const c = makeClient({}, ["user_subscriptions"]);
  await assertRejects(() => checkCustomerHeldByAnotherUser(c, P), CustomerOwnershipReadError);
});

Deno.test("check: 読み取りできれば isCustomerHeldByAnotherUser と同じ答え", async () => {
  const c = makeClient({ stripe_customers: [{ user_id: "member", stripe_customer_id: "cus_M", environment: "live" }] });
  assertEquals(await checkCustomerHeldByAnotherUser(c, P), true);
  assertEquals(await checkCustomerHeldByAnotherUser(makeClient({}), P), false);
});
