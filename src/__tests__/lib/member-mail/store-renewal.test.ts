// @vitest-environment node
// store.ts の更新前の声かけ（renewal_first_3m）まわりの読み出しが、どの条件で問い合わせるか（偽の Supabase クライアント）。
// 実テーブルでの確認は store.localdb.test.ts（ローカル DB があるときだけ動く）。
import { describe, it, expect, vi } from "vitest";
vi.mock("server-only", () => ({}));
import type { SupabaseClient } from "@supabase/supabase-js";
import { createSupabaseMailStore } from "@/lib/member-mail/store";
import { uid } from "./helpers";
import { jstMonthDayWeekdayLabel } from "@/lib/member-mail/dates";

type Call = { table: string; calls: [string, unknown[]][] };

/** from(table) ごとに呼ばれたメソッドと引数を記録し、決まった結果を返す */
function recordingClient(result: { data: unknown; error: unknown }, auth?: unknown) {
  const log: Call[] = [];
  const client = {
    from(table: string) {
      const entry: Call = { table, calls: [] };
      log.push(entry);
      const builder: Record<string, unknown> = {};
      for (const m of ["select", "eq", "neq", "in", "not", "is", "gte", "lte", "lt", "order", "range", "limit", "maybeSingle"]) {
        builder[m] = (...args: unknown[]) => {
          entry.calls.push([m, args]);
          return builder;
        };
      }
      builder.then = (resolve: (v: unknown) => unknown) => resolve(result);
      return builder;
    },
    auth,
  } as unknown as SupabaseClient;
  return { client, log };
}

const has = (call: Call, name: string, ...args: unknown[]) =>
  call.calls.some(([m, a]) => m === name && JSON.stringify(a) === JSON.stringify(args));

describe("週1通の上限: 種類 renewal の行を数えない", () => {
  it("listUsersMailedSince・hasMailedSince の両方で kind が renewal の行を外す（カテゴリの絞り込みはそのまま）", async () => {
    const { client, log } = recordingClient({ data: [], error: null });
    const store = createSupabaseMailStore(client);
    await store.listUsersMailedSince(new Date("2026-12-14T00:00:00Z"), ["notice", "comeback"], "c-1");
    await store.hasMailedSince(uid(1), new Date("2026-12-14T00:00:00Z"), ["notice", "comeback"], "c-1");
    expect(log).toHaveLength(2);
    for (const call of log) {
      expect(call.table).toBe("member_mail_deliveries");
      expect(has(call, "not", "kind", "in", "(renewal)")).toBe(true);
      expect(has(call, "in", "category", ["notice", "comeback"])).toBe(true);
    }
  });

  it("1日の通数（countSentSince）・常設の14日3通（countStandingMailsSince）は renewal も数える（変えない）", async () => {
    const { client, log } = recordingClient({ data: [], error: null, count: 0 } as never);
    const store = createSupabaseMailStore(client);
    await store.countSentSince(new Date());
    await store.countStandingMailsSince(new Date(), [uid(1)]);
    for (const call of log) expect(call.calls.some(([m, a]) => m === "not" && a[0] === "kind")).toBe(false);
  });
});

describe("課金中の会員の読み出し", () => {
  it("更新日（current_period_end）と解約の予定日（cancel_at）も読んで渡す", async () => {
    const { client, log } = recordingClient({
      data: [
        {
          user_id: uid(1),
          plan_type: "standard",
          duration: 3,
          cancel_at_period_end: false,
          cancel_at: "2027-01-05T01:00:00Z",
          current_period_end: "2027-01-05T01:00:00Z",
          created_at: "2026-10-01T00:00:00Z",
          stripe_subscription_id: "sub_test_1",
        },
      ],
      error: null,
    });
    const store = createSupabaseMailStore(client);
    const m = await store.getPaidMember(uid(1));
    expect(m).toMatchObject({ duration: 3, currentPeriodEnd: new Date("2027-01-05T01:00:00Z"), cancelAt: new Date("2027-01-05T01:00:00Z") });
    const select = log[0].calls.find(([n]) => n === "select")![1][0] as string;
    expect(select).toContain("current_period_end");
    expect(select).toContain("cancel_at,");
  });

  it("更新前の声かけの候補: 課金中・3ヶ月プラン・更新日が [from, to) の人だけを問い合わせる", async () => {
    const { client, log } = recordingClient({ data: [], error: null });
    const store = createSupabaseMailStore(client);
    const from = new Date("2027-01-02T15:00:00Z");
    const to = new Date("2027-01-05T15:00:00Z");
    await store.listRenewalCandidates(from, to);
    const call = log[0];
    expect(call.table).toBe("user_subscriptions");
    expect(has(call, "eq", "environment", "live")).toBe(true);
    expect(has(call, "eq", "is_active", true)).toBe(true);
    expect(has(call, "eq", "duration", 3)).toBe(true);
    expect(has(call, "gte", "current_period_end", from.toISOString())).toBe(true);
    expect(has(call, "lt", "current_period_end", to.toISOString())).toBe(true);
  });
});

describe("初回の判定の材料（subscriptions）", () => {
  it("live の行を user_id で読み、契約ID・始まり・終わりを返す（始まりが読めない行は捨てる）", async () => {
    const { client, log } = recordingClient({
      data: [
        { id: "1", user_id: uid(1), stripe_subscription_id: "sub_a", start_timestamp: "2026-10-05T01:00:00Z", end_timestamp: "2027-01-05T01:00:00Z" },
        { id: "2", user_id: uid(1), stripe_subscription_id: "sub_b", start_timestamp: null, end_timestamp: null },
      ],
      error: null,
    });
    const store = createSupabaseMailStore(client);
    expect(await store.listUserContracts([uid(1)])).toEqual([
      { userId: uid(1), stripeSubscriptionId: "sub_a", start: new Date("2026-10-05T01:00:00Z"), end: new Date("2027-01-05T01:00:00Z") },
    ]);
    expect(log[0].table).toBe("subscriptions");
    expect(has(log[0], "eq", "environment", "live")).toBe(true);
    expect(has(log[0], "in", "user_id", [uid(1)])).toBe(true);
  });
});

describe("連絡済みの表", () => {
  it("contacted_on が sinceDay 以降の行だけを、渡した人の中から読む", async () => {
    const { client, log } = recordingClient({ data: [{ user_id: uid(1) }], error: null });
    const store = createSupabaseMailStore(client);
    expect(await store.listManualHoldUserIds([uid(1), uid(2)], "2026-11-15")).toEqual(new Set([uid(1)]));
    expect(log[0].table).toBe("member_mail_manual_holds");
    expect(has(log[0], "gte", "contacted_on", "2026-11-15")).toBe(true);
    expect(has(log[0], "in", "user_id", [uid(1), uid(2)])).toBe(true);
  });

  it("表が無い（マイグレーション前）・日付の形が違うときは例外（呼ぶ側が送らない側に倒す）", async () => {
    const broken = createSupabaseMailStore(recordingClient({ data: null, error: { code: "42P01" } }).client);
    await expect(broken.listManualHoldUserIds([uid(1)], "2026-11-15")).rejects.toThrow("manual holds read failed: 42P01");
    await expect(broken.getManualHoldsSyncedAt()).rejects.toThrow("manual holds sync read failed: 42P01");
    const ok = createSupabaseMailStore(recordingClient({ data: [], error: null }).client);
    await expect(ok.listManualHoldUserIds([uid(1)], "11/15")).rejects.toThrow("invalid_day");
  });

  it("最後に同期した時刻を settings の別の列から読む（getSettings の読み出しには足さない）", async () => {
    const { client, log } = recordingClient({ data: { manual_holds_synced_at: "2026-12-14T00:00:00Z" }, error: null });
    const store = createSupabaseMailStore(client);
    expect(await store.getManualHoldsSyncedAt()).toEqual(new Date("2026-12-14T00:00:00Z"));
    expect(log[0].calls[0]).toEqual(["select", ["manual_holds_synced_at"]]);
    const settings = recordingClient({ data: { mode: "all", owner_user_ids: [] }, error: null });
    await createSupabaseMailStore(settings.client).getSettings();
    expect(settings.log[0].calls[0][1][0]).not.toContain("manual_holds");
  });
});

describe("新サイトにログインしたか（auth の last_sign_in_at）", () => {
  function authWith(result: { data: unknown; error: unknown }) {
    return { admin: { getUserById: async () => result } };
  }
  it("last_sign_in_at があれば true、無ければ false、アカウントが無ければ false", async () => {
    const signed = createSupabaseMailStore(
      recordingClient({ data: [], error: null }, authWith({ data: { user: { last_sign_in_at: "2026-11-01T00:00:00Z" } }, error: null })).client,
    );
    expect(await signed.hasSignedIn(uid(1))).toBe(true);
    const never = createSupabaseMailStore(
      recordingClient({ data: [], error: null }, authWith({ data: { user: { last_sign_in_at: null } }, error: null })).client,
    );
    expect(await never.hasSignedIn(uid(1))).toBe(false);
    const missing = createSupabaseMailStore(
      recordingClient({ data: [], error: null }, authWith({ data: { user: null }, error: { status: 404 } })).client,
    );
    expect(await missing.hasSignedIn(uid(1))).toBe(false);
    const failing = createSupabaseMailStore(
      recordingClient({ data: [], error: null }, authWith({ data: null, error: { status: 500 } })).client,
    );
    await expect(failing.hasSignedIn(uid(1))).rejects.toThrow("user lookup failed: 500");
  });
});

describe("更新日が DB から文字で届く（timestamptz）→ メールに入る日本時間の日付", () => {
  const row = (currentPeriodEnd: unknown) => ({
    user_id: uid(1),
    plan_type: "standard",
    duration: 3,
    cancel_at_period_end: false,
    cancel_at: null,
    current_period_end: currentPeriodEnd,
    created_at: "2026-09-11T00:00:00+00:00",
    stripe_subscription_id: "sub_test_1",
  });

  it.each([
    ["2026-12-10T20:36:00+00:00", "12月11日（金）"], // PostgREST の形（UTC では前の日）
    ["2026-12-10 20:36:00+00", "12月11日（金）"], // psql の形
    ["2026-12-10T20:36:00.123456+00:00", "12月11日（金）"], // マイクロ秒つき
    ["2026-12-23T15:57:00+00:00", "12月24日（木）"], // 日本時間 0:57
  ])("%s → %s", async (value, label) => {
    const { client } = recordingClient({ data: [row(value)], error: null });
    const member = await createSupabaseMailStore(client).getPaidMember(uid(1));
    expect(member?.currentPeriodEnd).toBeInstanceOf(Date);
    expect(jstMonthDayWeekdayLabel(member!.currentPeriodEnd!)).toBe(label);
  });

  it.each([[null], [""], ["not-a-date"], [12345]])("読めない値（%s）は null（＝送る処理で送らない）", async (value) => {
    const { client } = recordingClient({ data: [row(value)], error: null });
    const member = await createSupabaseMailStore(client).getPaidMember(uid(1));
    expect(member?.currentPeriodEnd).toBeNull();
  });
});
