import { describe, it, expect, vi } from "vitest";
import {
  runAccountDeletion,
  type RunAccountDeletionDeps,
  type StripeCloseResult,
} from "@/lib/account-deletion/run";
import type { AccountDeletionEligibility } from "@/lib/account-deletion/eligibility";

const PREPARED = { prepared: true };

function deps(over: Partial<RunAccountDeletionDeps> & { eligibility?: AccountDeletionEligibility } = {}) {
  const d = {
    getVerifiedUserId: vi.fn(async () => "user-me"),
    checkEligibility: vi.fn(async () => over.eligibility ?? ({ status: "deletable" } as const)),
    prepareData: vi.fn(async (): Promise<unknown> => PREPARED),
    closeStripe: vi.fn(
      async (): Promise<StripeCloseResult> => ({ status: "ok", canceledSubscriptionIds: [] }),
    ),
    deleteData: vi.fn(async () => undefined),
    signOut: vi.fn(async () => undefined),
    recordOutcome: vi.fn(async () => undefined),
    notifyFailure: vi.fn(async () => undefined),
    log: vi.fn(),
    ...over,
  };
  return d;
}

const scheduled = { status: "cancel_required", endsAt: "2027-01-01T00:00:00Z" } as const;

describe("runAccountDeletion", () => {
  it("ログインしていない（本人を確認できない）→ 何も消さない", async () => {
    const d = deps({ getVerifiedUserId: vi.fn(async () => null) });
    const r = await runAccountDeletion({ confirmText: "削除" }, d);
    expect(r).toMatchObject({ ok: false, error: "unauthenticated" });
    expect(d.checkEligibility).not.toHaveBeenCalled();
    expect(d.deleteData).not.toHaveBeenCalled();
  });

  it("消す相手は常にサーバーで確認した本人（入力に他人のIDを混ぜても無視される）", async () => {
    const d = deps();
    const input = { confirmText: "削除", userId: "someone-else" } as { confirmText: string };
    const r = await runAccountDeletion(input, d);
    expect(r).toEqual({ ok: true });
    expect(d.checkEligibility).toHaveBeenCalledWith("user-me");
    expect(d.prepareData).toHaveBeenCalledWith("user-me");
    expect(d.deleteData).toHaveBeenCalledTimes(1);
    expect(d.deleteData).toHaveBeenCalledWith("user-me", PREPARED);
    expect(d.signOut).toHaveBeenCalledTimes(1);
  });

  it("確認の文字が違う → 消さない", async () => {
    const d = deps();
    const r = await runAccountDeletion({ confirmText: "さくじょ" }, d);
    expect(r).toMatchObject({ ok: false, error: "confirm_mismatch" });
    expect(d.deleteData).not.toHaveBeenCalled();
  });

  it.each([
    ["active", null],
    ["cancel_scheduled", "2027-01-01T00:00:00Z"],
    ["trialing", null],
    ["unpaid", null],
    ["paused", null],
  ] as const)("有料が続いている（%s）→ サーバー側で止める", async (reason, endsAt) => {
    const d = deps({ eligibility: { status: "blocked", reason, endsAt } });
    const r = await runAccountDeletion({ confirmText: "削除" }, d);
    expect(r).toMatchObject({ ok: false, error: "not_eligible" });
    expect(d.prepareData).not.toHaveBeenCalled();
    expect(d.closeStripe).not.toHaveBeenCalled();
    expect(d.deleteData).not.toHaveBeenCalled();
    expect(d.signOut).not.toHaveBeenCalled();
  });

  it("課金状態を確認できない → 止める（推測で通さない）", async () => {
    const d = deps({ eligibility: { status: "unknown" } });
    const r = await runAccountDeletion({ confirmText: "削除" }, d);
    expect(r).toMatchObject({ ok: false, error: "check_unavailable" });
    expect(d.closeStripe).not.toHaveBeenCalled();
    expect(d.deleteData).not.toHaveBeenCalled();
  });

  it("削除の途中で失敗 → failed を返し、サインアウトしない", async () => {
    const d = deps({ deleteData: vi.fn(async () => { throw new Error("boom"); }) });
    const r = await runAccountDeletion({ confirmText: "削除" }, d);
    expect(r).toMatchObject({ ok: false, error: "failed" });
    expect(d.signOut).not.toHaveBeenCalled();
  });

  it("サインアウトに失敗しても成功扱い（認証ユーザーは消えている）", async () => {
    const d = deps({ signOut: vi.fn(async () => { throw new Error("x"); }) });
    expect(await runAccountDeletion({ confirmText: "削除" }, d)).toEqual({ ok: true });
  });

  it("完了したら記録する（失敗の知らせは出さない）", async () => {
    const d = deps();
    await runAccountDeletion({ confirmText: "削除" }, d);
    expect(d.recordOutcome).toHaveBeenCalledWith("user-me", "completed", null, undefined);
    expect(d.notifyFailure).not.toHaveBeenCalled();
  });

  it("失敗したら、失敗した手順つきで記録し、運営に知らせる", async () => {
    const err = Object.assign(new Error("x"), { step: "sanity" });
    const d = deps({ deleteData: vi.fn(async () => { throw err; }) });
    await runAccountDeletion({ confirmText: "削除" }, d);
    expect(d.recordOutcome).toHaveBeenCalledWith("user-me", "failed", "sanity", undefined);
    expect(d.notifyFailure).toHaveBeenCalledWith("user-me", "sanity", undefined);
  });

  it("記録・知らせが失敗しても、削除の結果は変わらない", async () => {
    const d = deps({
      recordOutcome: vi.fn(async () => { throw new Error("db down"); }),
      notifyFailure: vi.fn(async () => { throw new Error("slack down"); }),
    });
    expect(await runAccountDeletion({ confirmText: "削除" }, d)).toEqual({ ok: true });
    const d2 = deps({
      deleteData: vi.fn(async () => { throw new Error("boom"); }),
      recordOutcome: vi.fn(async () => { throw new Error("db down"); }),
      notifyFailure: vi.fn(async () => { throw new Error("slack down"); }),
    });
    expect(await runAccountDeletion({ confirmText: "削除" }, d2)).toMatchObject({ ok: false, error: "failed" });
    expect(d2.notifyFailure).toHaveBeenCalledWith("user-me", "unknown", undefined);
  });

  describe("事前確認（取り消せない即時解約より前）", () => {
    it("事前確認が失敗したら Stripe の後始末は呼ばれず、何も消さない（記録・知らせは出す）", async () => {
      const err = Object.assign(new Error("no token"), { step: "sanity_prepare" });
      for (const eligibility of [scheduled, { status: "deletable" } as const]) {
        const d = deps({ eligibility, prepareData: vi.fn(async () => { throw err; }) });
        const r = await runAccountDeletion({ confirmText: "削除", acceptForfeit: true }, d);
        expect(r).toMatchObject({ ok: false, error: "prepare_failed" });
        expect(r.ok === false && r.message).toContain("ご契約もそのまま");
        expect(d.closeStripe).not.toHaveBeenCalled();
        expect(d.deleteData).not.toHaveBeenCalled();
        expect(d.recordOutcome).toHaveBeenCalledWith("user-me", "failed", "prepare:sanity_prepare", undefined);
        expect(d.notifyFailure).toHaveBeenCalledWith("user-me", "prepare:sanity_prepare", undefined);
      }
    });

    it("順番は 事前確認 → Stripe の後始末 → 削除", async () => {
      const order: string[] = [];
      const d = deps({
        eligibility: scheduled,
        prepareData: vi.fn(async () => { order.push("prepare"); return PREPARED; }),
        closeStripe: vi.fn(async () => {
          order.push("closeStripe");
          return { status: "ok", canceledSubscriptionIds: ["sub_1"] } as const;
        }),
        deleteData: vi.fn(async () => { order.push("deleteData"); }),
      });
      expect(await runAccountDeletion({ confirmText: "削除", acceptForfeit: true }, d)).toEqual({ ok: true });
      expect(order).toEqual(["prepare", "closeStripe", "deleteData"]);
    });
  });

  describe("解約予約済み（cancel_required）", () => {
    it("同意が無い → 事前確認も Stripe にも触らず、何も消さない", async () => {
      for (const acceptForfeit of [undefined, false]) {
        const d = deps({ eligibility: scheduled });
        const r = await runAccountDeletion({ confirmText: "削除", acceptForfeit }, d);
        expect(r).toMatchObject({ ok: false, error: "consent_required" });
        expect(d.prepareData).not.toHaveBeenCalled();
        expect(d.closeStripe).not.toHaveBeenCalled();
        expect(d.deleteData).not.toHaveBeenCalled();
      }
    });

    it("同意は Stripe の後始末にも渡す（関数の側でも確かめる）", async () => {
      const d = deps({ eligibility: scheduled });
      await runAccountDeletion({ confirmText: "削除", acceptForfeit: true }, d);
      expect(d.closeStripe).toHaveBeenCalledWith("user-me", { acceptForfeit: true });
      const d2 = deps();
      await runAccountDeletion({ confirmText: "削除" }, d2);
      expect(d2.closeStripe).toHaveBeenCalledWith("user-me", { acceptForfeit: false });
    });

    it("即時解約に失敗・例外 → 何も消さず、記録して運営に知らせる", async () => {
      for (const closeStripe of [
        vi.fn(async () => ({ status: "failed" }) as const),
        vi.fn(async () => { throw new Error("x"); }),
      ]) {
        const d = deps({ eligibility: scheduled, closeStripe });
        const r = await runAccountDeletion({ confirmText: "削除", acceptForfeit: true }, d);
        expect(r).toMatchObject({ ok: false, error: "stripe_failed" });
        expect(d.deleteData).not.toHaveBeenCalled();
        expect(d.signOut).not.toHaveBeenCalled();
        expect(d.recordOutcome).toHaveBeenCalledWith("user-me", "failed", "stripe_close", undefined);
        expect(d.notifyFailure).toHaveBeenCalledWith("user-me", "stripe_close", undefined);
      }
    });

    it("同じメールの顧客が別の会員に紐づく（conflict）→ 何も消さず、運営に知らせる", async () => {
      const d = deps({ eligibility: scheduled, closeStripe: vi.fn(async () => ({ status: "conflict" }) as const) });
      const r = await runAccountDeletion({ confirmText: "削除", acceptForfeit: true }, d);
      expect(r).toMatchObject({ ok: false, error: "stripe_failed" });
      expect(d.deleteData).not.toHaveBeenCalled();
      expect(d.notifyFailure).toHaveBeenCalledWith("user-me", "stripe_customer_conflict", undefined);
    });

    it("メールだけで見つかった顧客の解約予約（needs_support）→ 解約も削除もせず、お問い合わせに案内し運営に知らせる", async () => {
      const d = deps({ eligibility: scheduled, closeStripe: vi.fn(async () => ({ status: "needs_support" }) as const) });
      const r = await runAccountDeletion({ confirmText: "削除", acceptForfeit: true }, d);
      expect(r).toMatchObject({ ok: false, error: "needs_support" });
      expect(r.ok === false && r.message).toContain("お問い合わせください");
      expect(d.deleteData).not.toHaveBeenCalled();
      expect(d.signOut).not.toHaveBeenCalled();
      expect(d.recordOutcome).toHaveBeenCalledWith("user-me", "failed", "stripe_needs_support", undefined);
      expect(d.notifyFailure).toHaveBeenCalledWith("user-me", "stripe_needs_support", undefined);
    });

    it("画面の確認で needsContact（お問い合わせが必要）→ Stripe に触らず止め、運営に知らせる", async () => {
      const d = deps({
        eligibility: { status: "blocked", reason: "cancel_scheduled", endsAt: null, needsContact: true },
      });
      const r = await runAccountDeletion({ confirmText: "削除", acceptForfeit: true }, d);
      expect(r).toMatchObject({ ok: false, error: "needs_support" });
      expect(d.prepareData).not.toHaveBeenCalled();
      expect(d.closeStripe).not.toHaveBeenCalled();
      expect(d.deleteData).not.toHaveBeenCalled();
      expect(d.notifyFailure).toHaveBeenCalledWith("user-me", "stripe_needs_support", undefined);
    });

    it("直前に予約なしの有料に戻っていた（not_allowed）・同意が届かない → 何も消さない", async () => {
      const d = deps({ eligibility: scheduled, closeStripe: vi.fn(async () => ({ status: "not_allowed" }) as const) });
      expect(await runAccountDeletion({ confirmText: "削除", acceptForfeit: true }, d)).toMatchObject({
        ok: false,
        error: "not_eligible",
      });
      expect(d.deleteData).not.toHaveBeenCalled();
      const d2 = deps({ closeStripe: vi.fn(async () => ({ status: "consent_required" }) as const) });
      expect(await runAccountDeletion({ confirmText: "削除" }, d2)).toMatchObject({ ok: false, error: "consent_required" });
      expect(d2.deleteData).not.toHaveBeenCalled();
    });

    it("解約の後に削除が失敗 → 解約した契約を記録・知らせに入れ、会員にも解約済みと伝える", async () => {
      const err = Object.assign(new Error("x"), { step: "auth_user" });
      const d = deps({
        eligibility: scheduled,
        closeStripe: vi.fn(async () => ({ status: "ok", canceledSubscriptionIds: ["sub_1"] }) as const),
        deleteData: vi.fn(async () => { throw err; }),
      });
      const r = await runAccountDeletion({ confirmText: "削除", acceptForfeit: true }, d);
      expect(r).toMatchObject({ ok: false, error: "failed" });
      expect(r.ok === false && r.message).toContain("ご契約の解約は完了しました");
      expect(d.recordOutcome).toHaveBeenCalledWith("user-me", "failed", "auth_user", { canceledSubscriptionIds: ["sub_1"] });
      expect(d.notifyFailure).toHaveBeenCalledWith("user-me", "auth_user", { canceledSubscriptionIds: ["sub_1"] });
    });

    it("完了の記録にも解約した契約を残す", async () => {
      const d = deps({
        eligibility: scheduled,
        closeStripe: vi.fn(async () => ({ status: "ok", canceledSubscriptionIds: ["sub_1"] }) as const),
      });
      await runAccountDeletion({ confirmText: "削除", acceptForfeit: true }, d);
      expect(d.recordOutcome).toHaveBeenCalledWith("user-me", "completed", null, { canceledSubscriptionIds: ["sub_1"] });
    });
  });

  it("契約の無い人も、消す前に Stripe の後始末（開いている Checkout の失効）を通す", async () => {
    const d = deps();
    await runAccountDeletion({ confirmText: "削除" }, d);
    expect(d.closeStripe).toHaveBeenCalledTimes(1);
    const d2 = deps({ closeStripe: vi.fn(async () => ({ status: "failed" }) as const) });
    expect(await runAccountDeletion({ confirmText: "削除" }, d2)).toMatchObject({ ok: false, error: "stripe_failed" });
    expect(d2.deleteData).not.toHaveBeenCalled();
  });
});
