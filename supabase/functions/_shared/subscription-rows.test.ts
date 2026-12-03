import { assertEquals } from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  ensureSubscriptionRow,
  invoicePaidActivationPatch,
  SubscriptionRowsDb,
  withCanceledAtCleared,
} from "./subscription-rows.ts";

// stripe-webhook/index.ts の resolveIsActivePatch（Stripe から状態を取り直す async 関数）が
// 状態ごとに返す値と同じもの。index.ts は serve() を持つので import せず、返り値だけ写す。
function resolveIsActivePatch(status: string): { is_active?: boolean } {
  if (["active", "trialing"].includes(status)) return { is_active: true };
  if (["incomplete", "incomplete_expired"].includes(status)) return {};
  return { is_active: false };
}

// ---------------------------------------------------------------------------
// 解約日時（canceled_at）を消す条件
// ---------------------------------------------------------------------------

Deno.test("withCanceledAtCleared: 有効にする時だけ canceled_at を消す", () => {
  assertEquals(withCanceledAtCleared({ is_active: true }), { is_active: true, canceled_at: null });
  assertEquals(withCanceledAtCleared({ is_active: false }), { is_active: false });
  assertEquals(withCanceledAtCleared({}), {});
});

Deno.test("課金完了: 契約は active でも未払いなら canceled_at を消さない（checkout と同じ順番）", () => {
  // stripe-webhook の課金完了と同じ手順: 状態から patch を作る → 未払いなら is_active を外す → 消すか決める
  const isActivePatch: { is_active?: boolean } = resolveIsActivePatch("active");
  const paymentStatus: string = "unpaid";
  if (paymentStatus !== "paid") delete isActivePatch.is_active;
  assertEquals(withCanceledAtCleared(isActivePatch), {});
});

Deno.test("課金完了: active で支払い済みなら canceled_at を消す", () => {
  const isActivePatch: { is_active?: boolean } = resolveIsActivePatch("active");
  assertEquals(withCanceledAtCleared(isActivePatch), { is_active: true, canceled_at: null });
});

Deno.test("契約の作成・更新: incomplete / canceled では canceled_at を消さない", () => {
  assertEquals(withCanceledAtCleared(resolveIsActivePatch("incomplete")), {});
  assertEquals(withCanceledAtCleared(resolveIsActivePatch("canceled")), { is_active: false });
  assertEquals(withCanceledAtCleared(resolveIsActivePatch("trialing")), { is_active: true, canceled_at: null });
});

// ---------------------------------------------------------------------------
// 支払い完了（invoice.paid）で有効に戻す条件
// ---------------------------------------------------------------------------

Deno.test("invoice.paid: 解約済みの契約では会員を有効に戻さない", () => {
  for (const status of ["canceled", "incomplete_expired", "unpaid", "past_due", "incomplete", "paused", undefined, null]) {
    assertEquals(invoicePaidActivationPatch(status), {}, `status=${status}`);
  }
});

Deno.test("invoice.paid: active / trialing なら有効にして canceled_at を消す", () => {
  assertEquals(invoicePaidActivationPatch("active"), { is_active: true, canceled_at: null });
  assertEquals(invoicePaidActivationPatch("trialing"), { is_active: true, canceled_at: null });
});

// ---------------------------------------------------------------------------
// subscriptions 表に同じ契約の行を足さない
// ---------------------------------------------------------------------------

function fakeDb(opts: { existing: number; selectError?: unknown; selectThrows?: boolean; insertError?: unknown }) {
  const calls = { select: 0, insert: [] as Record<string, unknown>[], eq: [] as [string, unknown][], limit: [] as number[] };
  const db: SubscriptionRowsDb = {
    from(_table: string) {
      return {
        select(_columns: string) {
          calls.select++;
          return {
            eq(c1: string, v1: unknown) {
              calls.eq.push([c1, v1]);
              return {
                eq(c2: string, v2: unknown) {
                  calls.eq.push([c2, v2]);
                  return {
                    limit(n: number) {
                      calls.limit.push(n);
                      if (opts.selectThrows) return Promise.reject(new Error("network"));
                      if (opts.selectError) return Promise.resolve({ data: null, error: opts.selectError });
                      // limit(1) なので、何行あっても最大1件しか返らない（.single() と違ってエラーにならない）
                      const rows = Array.from({ length: Math.min(opts.existing, n) }, (_, i) => ({ id: i }));
                      return Promise.resolve({ data: rows, error: null });
                    },
                  };
                },
              };
            },
          };
        },
        insert(row: Record<string, unknown>) {
          calls.insert.push(row);
          return Promise.resolve({ error: opts.insertError ?? null });
        },
      };
    },
  };
  return { db, calls };
}

const ROW = {
  user_id: "user-1",
  stripe_subscription_id: "sub_test_1",
  start_timestamp: "2026-12-01T00:00:00.000Z",
  end_timestamp: "2027-01-01T00:00:00.000Z",
  plan_members: true,
  environment: "test",
};

Deno.test("ensureSubscriptionRow: 行が無ければ足す", async () => {
  const { db, calls } = fakeDb({ existing: 0 });
  assertEquals(await ensureSubscriptionRow(db, ROW), { status: "inserted" });
  assertEquals(calls.insert, [ROW]);
  assertEquals(calls.eq, [["stripe_subscription_id", "sub_test_1"], ["environment", "test"]]);
  assertEquals(calls.limit, [1]);
});

Deno.test("ensureSubscriptionRow: 1行あれば足さない", async () => {
  const { db, calls } = fakeDb({ existing: 1 });
  assertEquals(await ensureSubscriptionRow(db, ROW), { status: "exists" });
  assertEquals(calls.insert.length, 0);
});

Deno.test("ensureSubscriptionRow: すでに2行あってもエラーにならず、足さない", async () => {
  const { db, calls } = fakeDb({ existing: 2 });
  assertEquals(await ensureSubscriptionRow(db, ROW), { status: "exists" });
  assertEquals(calls.insert.length, 0);
});

Deno.test("ensureSubscriptionRow: 確認に失敗しても以前どおり足しに行く", async () => {
  const err = { message: "timeout" };
  const { db, calls } = fakeDb({ existing: 0, selectError: err });
  assertEquals(await ensureSubscriptionRow(db, ROW), { status: "inserted", checkError: err });
  assertEquals(calls.insert.length, 1);

  const thrown = fakeDb({ existing: 0, selectThrows: true });
  const r = await ensureSubscriptionRow(thrown.db, ROW);
  assertEquals(r.status, "inserted");
  assertEquals(thrown.calls.insert.length, 1);
});

Deno.test("ensureSubscriptionRow: 追加に失敗したら insert_failed を返す（例外にしない）", async () => {
  const err = { code: "23505" };
  const { db } = fakeDb({ existing: 0, insertError: err });
  assertEquals(await ensureSubscriptionRow(db, ROW), { status: "insert_failed", error: err, checkError: undefined });
});
