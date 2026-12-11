/**
 * syncCustomerEmail（#388）のユニットテスト。オフライン・外部 import はアサートのみ
 *
 * 実行: deno test supabase/functions/_shared/customer-email-sync.test.ts
 */
import { assertEquals, assertRejects } from "https://deno.land/std@0.190.0/testing/asserts.ts";
import { syncCustomerEmail, uniqueCustomerIds } from "./customer-email-sync.ts";

function fakeStripe(emails: Record<string, string | null | "deleted" | "error">) {
  const updates: Array<[string, string]> = [];
  return {
    updates,
    getCustomer: async (id: string) => {
      const v = emails[id];
      if (v === "error") throw new Error("stripe_down");
      if (v === "deleted") return { email: null, deleted: true };
      return { email: v ?? null };
    },
    updateCustomerEmail: async (id: string, email: string) => {
      updates.push([id, email]);
    },
  };
}

Deno.test("uniqueCustomerIds: 重複・空・cus_ 以外を除く", () => {
  assertEquals(uniqueCustomerIds(["cus_a", null, "", " cus_a ", "cus_b", undefined, "sub_x"]), ["cus_a", "cus_b"]);
});

Deno.test("古いメールの顧客だけ書き換え、同じメールの顧客はそのまま", async () => {
  const s = fakeStripe({ cus_a: "old@example.com", cus_b: "NEW@example.com" });
  const r = await syncCustomerEmail("new@example.com", {
    listCustomerIds: async () => ["cus_a", "cus_b", "cus_a"],
    ...s,
  });
  assertEquals(r.updated, ["cus_a"]);
  assertEquals(r.unchanged, ["cus_b"]);
  assertEquals(s.updates, [["cus_a", "new@example.com"]]);
});

Deno.test("削除済みの顧客は飛ばし、失敗した顧客は failed に入れて残りは続ける", async () => {
  const s = fakeStripe({ cus_a: "deleted", cus_b: "error", cus_c: null });
  const r = await syncCustomerEmail("new@example.com", {
    listCustomerIds: async () => ["cus_a", "cus_b", "cus_c"],
    ...s,
  });
  assertEquals(r.skipped, ["cus_a"]);
  assertEquals(r.failed, [{ customerId: "cus_b", reason: "stripe_down" }]);
  assertEquals(r.updated, ["cus_c"]);
});

Deno.test("顧客がいない会員は何もしない", async () => {
  const s = fakeStripe({});
  const r = await syncCustomerEmail("new@example.com", { listCustomerIds: async () => [], ...s });
  assertEquals(r, { updated: [], unchanged: [], skipped: [], failed: [] });
});

Deno.test("メールでない値は書かない", async () => {
  const s = fakeStripe({ cus_a: "old@example.com" });
  await assertRejects(() => syncCustomerEmail("", { listCustomerIds: async () => ["cus_a"], ...s }));
  assertEquals(s.updates, []);
});
