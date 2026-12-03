// @vitest-environment node
// 連絡済みの一覧 → member_mail_manual_holds の同期の計算（scripts/member-mail/sync-manual-holds.ts が使う純粋関数）。
// アドレスは example.invalid、顧客ID・user_id は架空の値だけを使う。
import { describe, it, expect } from "vitest";
import {
  applyBlockReason,
  classifyStripeCustomer,
  emailKey,
  parseContacted,
  planManualHoldsSync,
} from "@/lib/member-mail/manual-holds-sync";
import { uid } from "./helpers";

const TODAY = "2026-12-07";

describe("contacted.json の読み方（分析側の load_contacted と同じ）", () => {
  it("メールは前後の空白を除いて小文字で照合する。同じメールが2回あれば新しい日", () => {
    const parsed = parseContacted({
      note: "x",
      contacted: [
        { email: "  Hanako.Test@Example.INVALID ", date: "2026-11-10" },
        { email: "hanako.test@example.invalid", date: "2026-11-20" },
        { email: "jiro@example.invalid", date: "" },
        { email: "no-at-mark", date: "2026-11-01" },
        { email: "saburo@example.invalid", date: "11/3" },
      ],
    });
    expect([...parsed.entries]).toEqual([
      ["hanako.test@example.invalid", "2026-11-20"],
      ["jiro@example.invalid", ""],
      ["saburo@example.invalid", ""],
    ]);
    expect(parsed.invalidEmails).toBe(1);
    expect(parsed.invalidDates).toBe(1);
    expect(emailKey(" A@B.invalid ")).toBe("a@b.invalid");
    expect(emailKey(3)).toBeNull();
  });

  it("形が違えば例外（文言に中身を入れない）", () => {
    expect(() => parseContacted({ contacted: "oops" })).toThrow("contacted_file_shape");
    expect(() => parseContacted(null)).toThrow("contacted_file_shape");
  });
});

describe("同期の計画", () => {
  const customerEmails = new Map([
    ["cus_a", "hanako.test@example.invalid"],
    ["cus_b", "jiro@example.invalid"],
    ["cus_c", "shiro@example.invalid"],
  ]);
  const customerUsers = [
    { customerId: "cus_a", userId: uid(1) },
    { customerId: "cus_b", userId: uid(2) },
    { customerId: "cus_c", userId: uid(4) },
  ];

  it("一致した人を入れ、一覧から消えた人を消す。日付が空なら今の行の日、無ければ今日", () => {
    const contacted = parseContacted({
      contacted: [
        { email: "hanako.test@example.invalid", date: "2026-11-20" },
        { email: "jiro@example.invalid", date: "" },
        { email: "shiro@example.invalid", date: "" },
      ],
    });
    const existing = new Map([
      [uid(2), "2026-11-01"], // 日付が空 → 前の日のまま（毎回「今日」にしない）
      [uid(3), "2026-10-01"], // 一覧から消えた → 消す
    ]);
    const plan = planManualHoldsSync({ contacted, customerEmails, customerUsers, existing, today: TODAY });
    expect([...plan.upserts].sort()).toEqual([
      [uid(1), "2026-11-20"],
      [uid(2), "2026-11-01"],
      [uid(4), TODAY],
    ]);
    expect(plan.deletes).toEqual([uid(3)]);
    expect(plan.counts).toMatchObject({ listed: 3, matched: 3, unmatched: 0, blankDates: 2, toInsert: 2, toUpdate: 0, unchanged: 1, toDelete: 1 });
    expect(applyBlockReason(plan.counts, 0)).toBeNull();
  });

  it("一致しなかった人が1人でもいれば書き込まない。件数にアドレス・user_id を入れない", () => {
    const contacted = parseContacted({ contacted: [{ email: "unknown@example.invalid", date: "2026-11-20" }] });
    const plan = planManualHoldsSync({ contacted, customerEmails, customerUsers, existing: new Map(), today: TODAY });
    expect(plan.counts).toMatchObject({ matched: 0, unmatched: 1 });
    expect(applyBlockReason(plan.counts, 0)).toContain("一致しなかった人が 1 件");
    expect(JSON.stringify(plan.counts)).not.toMatch(/example\.invalid|00000000-/);
  });

  it("読めない日付・メール、読めなかった Stripe 顧客があっても書き込まない", () => {
    const base = { listed: 1, matched: 1, unmatched: 0, blankDates: 0, invalidDates: 0, invalidEmails: 0, toInsert: 1, toUpdate: 0, toDelete: 0, unchanged: 0 };
    expect(applyBlockReason({ ...base, invalidDates: 1 }, 0)).not.toBeNull();
    expect(applyBlockReason({ ...base, invalidEmails: 1 }, 0)).not.toBeNull();
    expect(applyBlockReason(base, 1)).not.toBeNull();
    expect(applyBlockReason(base, 0)).toBeNull();
  });

  it("1人に顧客が2つ（同じメール）なら、どちらの user_id にも入れる。日付は新しいほう", () => {
    const contacted = parseContacted({ contacted: [{ email: "hanako.test@example.invalid", date: "2026-11-20" }] });
    const plan = planManualHoldsSync({
      contacted,
      customerEmails: new Map([...customerEmails, ["cus_a2", "hanako.test@example.invalid"]]),
      customerUsers: [...customerUsers, { customerId: "cus_a2", userId: uid(5) }],
      existing: new Map([[uid(1), "2026-11-25"]]),
      today: TODAY,
    });
    expect([...plan.upserts].sort()).toEqual([
      [uid(1), "2026-11-20"],
      [uid(5), "2026-11-20"],
    ]);
    expect(plan.counts).toMatchObject({ toUpdate: 1, toInsert: 1 });
  });
});

describe("Stripe の顧客の読み取り結果の分け方", () => {
  it("削除済み・見つからない顧客は gone（書き込みを止めない）、一時的な失敗は failed（止める）、権限なしは止める", () => {
    expect(classifyStripeCustomer(200, { id: "cus_x", email: " A@Example.invalid " })).toEqual({ kind: "ok", email: "a@example.invalid" });
    expect(classifyStripeCustomer(200, { id: "cus_x", email: null })).toEqual({ kind: "ok", email: null });
    expect(classifyStripeCustomer(200, { id: "cus_x", deleted: true })).toEqual({ kind: "gone" });
    expect(classifyStripeCustomer(404, null)).toEqual({ kind: "gone" });
    expect(classifyStripeCustomer(429, null)).toEqual({ kind: "failed" });
    expect(classifyStripeCustomer(500, null)).toEqual({ kind: "failed" });
    expect(classifyStripeCustomer(200, null)).toEqual({ kind: "failed" });
    expect(classifyStripeCustomer(401, null)).toEqual({ kind: "no_permission" });
    expect(classifyStripeCustomer(403, null)).toEqual({ kind: "no_permission" });
  });
});
