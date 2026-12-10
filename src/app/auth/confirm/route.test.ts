import { describe, it, expect, vi, beforeEach } from "vitest";

const verifyOtp = vi.fn();
const syncStripeCustomerEmail = vi.fn();
const reportAuthError = vi.fn();

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { verifyOtp } }),
}));
vi.mock("@/lib/services/stripe-email-sync", () => ({
  syncStripeCustomerEmail: (...a: unknown[]) => syncStripeCustomerEmail(...a),
}));
vi.mock("@/lib/monitoring", () => ({
  reportAuthError: (...a: unknown[]) => reportAuthError(...a),
}));

import { GET } from "./route";

function call(type: string) {
  return GET(new Request(`https://www.bo-no.design/auth/confirm?token_hash=h&type=${type}`));
}

describe("/auth/confirm type=email_change（#388）", () => {
  beforeEach(() => {
    verifyOtp.mockReset();
    syncStripeCustomerEmail.mockReset();
    reportAuthError.mockReset();
  });

  it("2通目（セッションが返る）→ Stripe を合わせて /account?email_change=done", async () => {
    verifyOtp.mockResolvedValue({
      data: { session: { access_token: "tok", user: { id: "u1" } }, user: { id: "u1" } },
      error: null,
    });
    syncStripeCustomerEmail.mockResolvedValue({ ok: true });
    const res = await call("email_change");
    expect(res.headers.get("location")).toBe("https://www.bo-no.design/account?email_change=done");
    expect(syncStripeCustomerEmail).toHaveBeenCalledWith("tok");
    expect(reportAuthError).not.toHaveBeenCalled();
  });

  it("1通目（セッションなし）→ Stripe は触らず pending_other", async () => {
    verifyOtp.mockResolvedValue({ data: { session: null, user: null }, error: null });
    const res = await call("email_change");
    expect(res.headers.get("location")).toBe("https://www.bo-no.design/account?email_change=pending_other");
    expect(syncStripeCustomerEmail).not.toHaveBeenCalled();
  });

  it("Stripe の同期に失敗しても画面は完了へ進み、運用に通知する", async () => {
    verifyOtp.mockResolvedValue({
      data: { session: { access_token: "tok", user: { id: "u1" } } },
      error: null,
    });
    syncStripeCustomerEmail.mockResolvedValue({ ok: false, message: "sync-customer-email 502" });
    const res = await call("email_change");
    expect(res.headers.get("location")).toBe("https://www.bo-no.design/account?email_change=done");
    expect(reportAuthError).toHaveBeenCalledWith(
      expect.objectContaining({ type: "stripe_email_sync_failed", message: expect.stringContaining("u1") })
    );
  });

  it("リンク切れ → /account?email_change=error", async () => {
    verifyOtp.mockResolvedValue({ data: { session: null, user: null }, error: { message: "expired" } });
    const res = await call("email_change");
    expect(res.headers.get("location")).toBe("https://www.bo-no.design/account?email_change=error");
    expect(syncStripeCustomerEmail).not.toHaveBeenCalled();
    expect(reportAuthError).toHaveBeenCalledWith(
      expect.objectContaining({ type: "email_change_verification_failed" })
    );
  });

  it("ほかの type は今まで通り（recovery）", async () => {
    verifyOtp.mockResolvedValue({ data: { session: { access_token: "t" } }, error: null });
    const res = await call("recovery");
    expect(res.headers.get("location")).toBe("https://www.bo-no.design/auth/update-password");
    expect(syncStripeCustomerEmail).not.toHaveBeenCalled();
  });
});
