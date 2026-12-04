import { describe, it, expect, vi } from "vitest";
import { runAccountDeletion, type RunAccountDeletionDeps } from "@/lib/account-deletion/run";
import type { AccountDeletionEligibility } from "@/lib/account-deletion/eligibility";

function deps(over: Partial<RunAccountDeletionDeps> & { eligibility?: AccountDeletionEligibility } = {}) {
  const d = {
    getVerifiedUserId: vi.fn(async () => "user-me"),
    checkEligibility: vi.fn(async () => over.eligibility ?? ({ status: "deletable" } as const)),
    closeStripe: vi.fn(async (): Promise<"ok" | "not_allowed" | "failed"> => "ok"),
    deleteData: vi.fn(async () => undefined),
    signOut: vi.fn(async () => undefined),
    recordOutcome: vi.fn(async () => undefined),
    notifyFailure: vi.fn(async () => undefined),
    log: vi.fn(),
    ...over,
  };
  return d;
}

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
    expect(d.deleteData).toHaveBeenCalledTimes(1);
    expect(d.deleteData).toHaveBeenCalledWith("user-me");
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
    expect(d.closeStripe).not.toHaveBeenCalled();
    expect(d.deleteData).not.toHaveBeenCalled();
    expect(d.signOut).not.toHaveBeenCalled();
  });

  it("課金状態を確認できない → 止める（推測で通さない）", async () => {
    const d = deps({ eligibility: { status: "unknown" } });
    const r = await runAccountDeletion({ confirmText: "削除" }, d);
    expect(r).toMatchObject({ ok: false, error: "check_unavailable" });
    expect(d.deleteData).not.toHaveBeenCalled();
  });

  it("削除の途中で失敗 → 失敗を返し、サインアウトしない（やり直せる）", async () => {
    const d = deps({ deleteData: vi.fn(async () => { throw new Error("boom"); }) });
    const r = await runAccountDeletion({ confirmText: "削除" }, d);
    expect(r).toMatchObject({ ok: false, error: "failed" });
    expect(d.signOut).not.toHaveBeenCalled();
  });

  it("サインアウトが失敗しても、削除は成功として返す", async () => {
    const d = deps({ signOut: vi.fn(async () => { throw new Error("session missing"); }) });
    expect(await runAccountDeletion({ confirmText: " 削除 " }, d)).toEqual({ ok: true });
  });

  it("ログにメールアドレスを出さない", async () => {
    const d = deps();
    await runAccountDeletion({ confirmText: "削除" }, d);
    for (const [msg] of d.log.mock.calls) expect(String(msg)).not.toMatch(/@/);
  });

  it("完了したら記録する（失敗の知らせは出さない）", async () => {
    const d = deps();
    await runAccountDeletion({ confirmText: "削除" }, d);
    expect(d.recordOutcome).toHaveBeenCalledWith("user-me", "completed", null);
    expect(d.notifyFailure).not.toHaveBeenCalled();
  });

  it("失敗したら、失敗した手順つきで記録し、運営に知らせる", async () => {
    const err = Object.assign(new Error("x"), { step: "sanity" });
    const d = deps({ deleteData: vi.fn(async () => { throw err; }) });
    await runAccountDeletion({ confirmText: "削除" }, d);
    expect(d.recordOutcome).toHaveBeenCalledWith("user-me", "failed", "sanity");
    expect(d.notifyFailure).toHaveBeenCalledWith("user-me", "sanity");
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
    expect(d2.notifyFailure).toHaveBeenCalledWith("user-me", "unknown");
  });

  describe("解約予約済み（cancel_required）", () => {
    const scheduled = { status: "cancel_required", endsAt: "2027-01-01T00:00:00Z" } as const;

    it("同意が無い → Stripe にも触らず、何も消さない", async () => {
      for (const acceptForfeit of [undefined, false]) {
        const d = deps({ eligibility: scheduled });
        const r = await runAccountDeletion({ confirmText: "削除", acceptForfeit }, d);
        expect(r).toMatchObject({ ok: false, error: "consent_required" });
        expect(d.closeStripe).not.toHaveBeenCalled();
        expect(d.deleteData).not.toHaveBeenCalled();
      }
    });

    it("同意あり → 先に即時解約し、成功してから消す", async () => {
      const order: string[] = [];
      const d = deps({
        eligibility: scheduled,
        closeStripe: vi.fn(async () => { order.push("closeStripe"); return "ok" as const; }),
        deleteData: vi.fn(async () => { order.push("deleteData"); }),
      });
      expect(await runAccountDeletion({ confirmText: "削除", acceptForfeit: true }, d)).toEqual({ ok: true });
      expect(order).toEqual(["closeStripe", "deleteData"]);
      expect(d.closeStripe).toHaveBeenCalledWith("user-me");
    });

    it("即時解約に失敗・例外 → 何も消さず、記録して運営に知らせる", async () => {
      for (const closeStripe of [vi.fn(async () => "failed" as const), vi.fn(async () => { throw new Error("x"); })]) {
        const d = deps({ eligibility: scheduled, closeStripe });
        const r = await runAccountDeletion({ confirmText: "削除", acceptForfeit: true }, d);
        expect(r).toMatchObject({ ok: false, error: "stripe_failed" });
        expect(d.deleteData).not.toHaveBeenCalled();
        expect(d.signOut).not.toHaveBeenCalled();
        expect(d.recordOutcome).toHaveBeenCalledWith("user-me", "failed", "stripe_close");
        expect(d.notifyFailure).toHaveBeenCalledWith("user-me", "stripe_close");
      }
    });

    it("直前に予約なしの有料に戻っていた（not_allowed）→ 何も消さない", async () => {
      const d = deps({ eligibility: scheduled, closeStripe: vi.fn(async () => "not_allowed" as const) });
      const r = await runAccountDeletion({ confirmText: "削除", acceptForfeit: true }, d);
      expect(r).toMatchObject({ ok: false, error: "not_eligible" });
      expect(d.deleteData).not.toHaveBeenCalled();
    });
  });

  it("契約の無い人も、消す前に Stripe の後始末（開いている Checkout の失効）を通す", async () => {
    const d = deps();
    await runAccountDeletion({ confirmText: "削除" }, d);
    expect(d.closeStripe).toHaveBeenCalledTimes(1);
    const d2 = deps({ closeStripe: vi.fn(async () => "failed" as const) });
    expect(await runAccountDeletion({ confirmText: "削除" }, d2)).toMatchObject({ ok: false, error: "stripe_failed" });
    expect(d2.deleteData).not.toHaveBeenCalled();
  });
});
