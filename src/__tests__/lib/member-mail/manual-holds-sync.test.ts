// @vitest-environment node
// 連絡済みの一覧 → member_mail_manual_holds の同期の計算（scripts/member-mail/sync-manual-holds.ts が使う純粋関数）。
// アドレスは example.invalid、顧客ID・user_id は架空の値だけを使う。
import { describe, it, expect } from "vitest";
import {
  applyBlockReason,
  classifyStripeCustomer,
  emailKey,
  isMassDelete,
  isValidContactDay,
  parseContacted,
  planManualHoldsSync,
  skippedCount,
  type SyncCounts,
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
    }, TODAY);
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
    expect(() => parseContacted({ contacted: "oops" }, TODAY)).toThrow("contacted_file_shape");
    expect(() => parseContacted(null, TODAY)).toThrow("contacted_file_shape");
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
    }, TODAY);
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
    const contacted = parseContacted({ contacted: [{ email: "unknown@example.invalid", date: "2026-11-20" }] }, TODAY);
    const plan = planManualHoldsSync({ contacted, customerEmails, customerUsers, existing: new Map(), today: TODAY });
    expect(plan.counts).toMatchObject({ matched: 0, unmatched: 1 });
    expect(applyBlockReason(plan.counts, 0)).toContain("一致しなかった人が 1 件");
    expect(JSON.stringify(plan.counts)).not.toMatch(/example\.invalid|00000000-/);
  });

  it("読めない日付・メール、読めなかった Stripe 顧客があっても書き込まない", () => {
    const base = { existing: 0, listed: 1, matched: 1, unmatched: 0, blankDates: 0, invalidDates: 0, invalidEmails: 0, toInsert: 1, toUpdate: 0, toDelete: 0, unchanged: 0 };
    expect(applyBlockReason({ ...base, invalidDates: 1 }, 0)).not.toBeNull();
    expect(applyBlockReason({ ...base, invalidEmails: 1 }, 0)).not.toBeNull();
    expect(applyBlockReason(base, 1)).not.toBeNull();
    expect(applyBlockReason(base, 0)).toBeNull();
  });

  it("1人に顧客が2つ（同じメール）なら、どちらの user_id にも入れる。日付は新しいほう", () => {
    const contacted = parseContacted({ contacted: [{ email: "hanako.test@example.invalid", date: "2026-11-20" }] }, TODAY);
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

describe("日付の確かめ（実在する日・今日（日本時間）以前だけ）", () => {
  it("実在しない日・今日より後・形が違う日はおかしい日付に数える。今日と過去は受け付ける", () => {
    expect(isValidContactDay(TODAY, TODAY)).toBe(true);
    expect(isValidContactDay("2024-02-29", TODAY)).toBe(true); // うるう年
    expect(isValidContactDay("2026-12-08", TODAY)).toBe(false); // 明日
    expect(isValidContactDay("2027-01-01", TODAY)).toBe(false);
    expect(isValidContactDay("2026-02-30", TODAY)).toBe(false);
    expect(isValidContactDay("2025-02-29", TODAY)).toBe(false); // うるう年でない
    expect(isValidContactDay("2026-13-01", TODAY)).toBe(false);
    expect(isValidContactDay("2026-00-10", TODAY)).toBe(false);
    expect(isValidContactDay("2026-11-31", TODAY)).toBe(false);
    expect(isValidContactDay("2026-1-5", TODAY)).toBe(false);
  });

  it("おかしい日付が1件でもあれば、ほかの行が正しくても、どのフラグを付けても書かない（件数だけ出す）", () => {
    const contacted = parseContacted({
      contacted: [
        { email: "hanako.test@example.invalid", date: "2026-11-20" },
        { email: "jiro@example.invalid", date: "2026-02-30" },
        { email: "shiro@example.invalid", date: "2026-12-25" },
      ],
    }, TODAY);
    expect(contacted.invalidDates).toBe(2);
    const plan = planManualHoldsSync({
      contacted,
      customerEmails: new Map([
        ["cus_a", "hanako.test@example.invalid"],
        ["cus_b", "jiro@example.invalid"],
        ["cus_c", "shiro@example.invalid"],
      ]),
      customerUsers: [
        { customerId: "cus_a", userId: uid(1) },
        { customerId: "cus_b", userId: uid(2) },
        { customerId: "cus_c", userId: uid(4) },
      ],
      existing: new Map(),
      today: TODAY,
    });
    const reason = applyBlockReason(plan.counts, 0, { skipUnmatched: true, allowMassDelete: true });
    expect(reason).toContain("日付がおかしい行");
    expect(reason).toContain("2 件");
    expect(reason).not.toMatch(/example\.invalid|2026-02-30|2026-12-25/);
  });

  it("今日の判定に使う日付が形どおりでなければ例外", () => {
    expect(() => parseContacted({ contacted: [] }, "2026/12/07")).toThrow("invalid_today");
  });
});

describe("消しすぎの安全装置（--allow-mass-delete）", () => {
  const counts = (over: Partial<SyncCounts>): SyncCounts => ({
    existing: 0, listed: 0, matched: 0, unmatched: 0, blankDates: 0, invalidDates: 0, invalidEmails: 0,
    toInsert: 0, toUpdate: 0, toDelete: 0, unchanged: 0, ...over,
  });

  it("一覧が空で表に行があれば止める。フラグがあれば書く", () => {
    const contacted = parseContacted({ contacted: [] }, TODAY);
    const plan = planManualHoldsSync({
      contacted,
      customerEmails: new Map(),
      customerUsers: [],
      existing: new Map([[uid(1), "2026-11-01"]]),
      today: TODAY,
    });
    expect(plan.counts).toMatchObject({ existing: 1, listed: 0, toDelete: 1 });
    expect(isMassDelete(plan.counts)).toBe(true);
    expect(applyBlockReason(plan.counts, 0)).toContain("--allow-mass-delete");
    expect(applyBlockReason(plan.counts, 0, { allowMassDelete: true })).toBeNull();
  });

  it("消す行が今の行の半分を超えたら止める。ちょうど半分なら止めない", () => {
    expect(applyBlockReason(counts({ existing: 4, listed: 2, matched: 2, toDelete: 3, unchanged: 1 }), 0)).toContain("今の 4 行のうち 3 行");
    expect(applyBlockReason(counts({ existing: 4, listed: 2, matched: 2, toDelete: 2, unchanged: 2 }), 0)).toBeNull();
    expect(applyBlockReason(counts({ existing: 4, listed: 2, matched: 2, toDelete: 3, unchanged: 1 }), 0, { allowMassDelete: true })).toBeNull();
  });

  it("表が空なら（初回の同期）一覧が空でも止めない", () => {
    expect(isMassDelete(counts({ existing: 0, listed: 0 }))).toBe(false);
    expect(applyBlockReason(counts({ existing: 0, listed: 0 }), 0)).toBeNull();
  });
});

describe("結びつかない行を飛ばす（--skip-unmatched）", () => {
  const customerEmails = new Map([["cus_a", "hanako.test@example.invalid"]]);
  const customerUsers = [{ customerId: "cus_a", userId: uid(1) }];

  it("付けなければ止める。付ければ一致した行だけ書き、飛ばした件数（一致しない＋メールが読めない）を返す", () => {
    const contacted = parseContacted({
      contacted: [
        { email: "hanako.test@example.invalid", date: "2026-11-20" },
        { email: "unknown@example.invalid", date: "2026-11-21" },
        { email: "no-at-mark", date: "2026-11-22" },
      ],
    }, TODAY);
    const plan = planManualHoldsSync({ contacted, customerEmails, customerUsers, existing: new Map(), today: TODAY });
    expect(applyBlockReason(plan.counts, 0)).toContain("一致しなかった人が 1 件");
    expect(applyBlockReason(plan.counts, 0, { skipUnmatched: true })).toBeNull();
    expect([...plan.upserts]).toEqual([[uid(1), "2026-11-20"]]);
    expect(skippedCount(plan.counts)).toBe(2);
  });

  it("メールが読めない行だけでも、付けなければ止める", () => {
    const contacted = parseContacted({
      contacted: [
        { email: "hanako.test@example.invalid", date: "2026-11-20" },
        { email: "", date: "2026-11-22" },
      ],
    }, TODAY);
    const plan = planManualHoldsSync({ contacted, customerEmails, customerUsers, existing: new Map(), today: TODAY });
    expect(applyBlockReason(plan.counts, 0)).toContain("メールが読めない行が 1 件");
    expect(applyBlockReason(plan.counts, 0, { skipUnmatched: true })).toBeNull();
  });

  it("飛ばしても、読めなかった Stripe 顧客があれば止める。消しすぎの判定も別に効く", () => {
    const contacted = parseContacted({ contacted: [{ email: "unknown@example.invalid", date: "2026-11-21" }] }, TODAY);
    const plan = planManualHoldsSync({
      contacted,
      customerEmails,
      customerUsers,
      existing: new Map([[uid(1), "2026-11-01"]]),
      today: TODAY,
    });
    expect(applyBlockReason(plan.counts, 1, { skipUnmatched: true })).toContain("Stripe");
    // 一致しない1行を飛ばすと、今の1行が消える → 消しすぎで止まる
    expect(applyBlockReason(plan.counts, 0, { skipUnmatched: true })).toContain("--allow-mass-delete");
    expect(applyBlockReason(plan.counts, 0, { skipUnmatched: true, allowMassDelete: true })).toBeNull();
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
