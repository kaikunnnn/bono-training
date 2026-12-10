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

import { GET, POST } from "./route";

const ORIGIN = "https://www.bo-no.design";

function get(query: string) {
  return GET(new Request(`${ORIGIN}/auth/confirm?${query}`));
}

function post(tokenHash: string | null) {
  const body = new URLSearchParams();
  if (tokenHash !== null) body.set("token_hash", tokenHash);
  return POST(
    new Request(`${ORIGIN}/auth/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    })
  );
}

describe("/auth/confirm メールアドレス変更（#388）", () => {
  beforeEach(() => {
    verifyOtp.mockReset();
    syncStripeCustomerEmail.mockReset();
    reportAuthError.mockReset();
  });

  it("GET（メールのリンクを開いた）だけでは確定せず、確認ページへ送る", async () => {
    const res = await get("token_hash=pkce_abc&type=email_change");
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(`${ORIGIN}/auth/email-change?token_hash=pkce_abc`);
    expect(verifyOtp).not.toHaveBeenCalled();
  });

  it("POST（ボタン）で確定 → Stripe を合わせて 303 で /account?email_change=done", async () => {
    verifyOtp.mockResolvedValue({
      data: { session: { access_token: "tok", user: { id: "u1" } }, user: { id: "u1" } },
      error: null,
    });
    syncStripeCustomerEmail.mockResolvedValue({ ok: true });
    const res = await post("pkce_abc");
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(`${ORIGIN}/account?email_change=done`);
    expect(verifyOtp).toHaveBeenCalledWith({ token_hash: "pkce_abc", type: "email_change" });
    expect(syncStripeCustomerEmail).toHaveBeenCalledWith("tok");
    expect(reportAuthError).not.toHaveBeenCalled();
  });

  it("両方で確認する設定の1通目（セッションなし）→ Stripe は触らず pending_other", async () => {
    verifyOtp.mockResolvedValue({ data: { session: null, user: null }, error: null });
    const res = await post("h");
    expect(res.headers.get("location")).toBe(`${ORIGIN}/account?email_change=pending_other`);
    expect(syncStripeCustomerEmail).not.toHaveBeenCalled();
  });

  it("Stripe の同期に失敗しても完了へ進み、運用に通知する", async () => {
    verifyOtp.mockResolvedValue({
      data: { session: { access_token: "tok", user: { id: "u1" } } },
      error: null,
    });
    syncStripeCustomerEmail.mockResolvedValue({ ok: false, message: "sync-customer-email 502" });
    const res = await post("h");
    expect(res.headers.get("location")).toBe(`${ORIGIN}/account?email_change=done`);
    expect(reportAuthError).toHaveBeenCalledWith(
      expect.objectContaining({ type: "stripe_email_sync_failed", message: expect.stringContaining("u1") })
    );
  });

  it("使用済み・期限切れ → error（Slack に送らない種類で記録）", async () => {
    verifyOtp.mockResolvedValue({ data: { session: null, user: null }, error: { message: "expired" } });
    const res = await post("h");
    expect(res.headers.get("location")).toBe(`${ORIGIN}/account?email_change=error`);
    expect(syncStripeCustomerEmail).not.toHaveBeenCalled();
    expect(reportAuthError).toHaveBeenCalledWith(
      expect.objectContaining({ type: "email_change_verification_failed" })
    );
  });

  it("token_hash が無い POST → error（検証しない）", async () => {
    const res = await post(null);
    expect(res.headers.get("location")).toBe(`${ORIGIN}/account?email_change=error`);
    expect(verifyOtp).not.toHaveBeenCalled();
  });

  it("ほかの type は今まで通り GET で検証（recovery）", async () => {
    verifyOtp.mockResolvedValue({ data: { session: { access_token: "t" } }, error: null });
    const res = await get("token_hash=h&type=recovery");
    expect(res.headers.get("location")).toBe(`${ORIGIN}/auth/update-password`);
    expect(syncStripeCustomerEmail).not.toHaveBeenCalled();
  });
});
