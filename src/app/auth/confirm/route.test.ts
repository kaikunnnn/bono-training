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
vi.mock("@/lib/link-stripe-subscription", () => ({
  linkExistingStripeSubscriptionBestEffort: vi.fn(),
}));
vi.mock("@/lib/auth-confirm-password", () => ({
  settlePasswordAfterConfirm: vi.fn(async () => "ok"),
}));
vi.mock("@/lib/monitoring", () => ({
  reportAuthError: (...a: unknown[]) => reportAuthError(...a),
}));

import { NextRequest } from "next/server";
import { GET, POST } from "./route";

const ORIGIN = "https://www.bo-no.design";

function get(query: string) {
  return GET(new Request(`${ORIGIN}/auth/confirm?${query}`));
}

/** 確認ページのボタン（POST）。確認用の値は GET で入れた cookie で届く */
function post(tokenHash: string | null) {
  const headers: Record<string, string> = { "Content-Type": "application/x-www-form-urlencoded" };
  if (tokenHash !== null) headers.cookie = `bono_email_change_token=${tokenHash}`;
  return POST(new NextRequest(`${ORIGIN}/auth/confirm`, { method: "POST", headers, body: "" }));
}

function cookieCleared(res: Response) {
  const sc = res.headers.get("set-cookie") ?? "";
  return sc.includes("bono_email_change_token=;") && /Max-Age=0/i.test(sc);
}

describe("/auth/confirm メールアドレス変更（#388）", () => {
  beforeEach(() => {
    verifyOtp.mockReset();
    syncStripeCustomerEmail.mockReset();
    reportAuthError.mockReset();
  });

  it("GET（メールのリンクを開いた）だけでは確定せず、確認ページへ送る。確認用の値は URL から外して httpOnly cookie に移す", async () => {
    const res = await get("token_hash=pkce_abc&type=email_change");
    expect(res.status).toBe(307);
    // URL に値を残さない（GA・履歴に送られないように）
    expect(res.headers.get("location")).toBe(`${ORIGIN}/auth/email-change`);
    const sc = res.headers.get("set-cookie") ?? "";
    expect(sc).toContain("bono_email_change_token=pkce_abc");
    expect(sc).toMatch(/HttpOnly/i);
    expect(sc).toMatch(/Secure/i);
    expect(sc).toMatch(/SameSite=lax/i);
    expect(sc).toMatch(/Path=\/auth/);
    expect(sc).toMatch(/Max-Age=1800/);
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
    // 使った値は消す
    expect(cookieCleared(res)).toBe(true);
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
    expect(cookieCleared(res)).toBe(true);
  });

  it("確認用の cookie が無い POST（期限切れ・別のブラウザ）→ error（検証しない）", async () => {
    const res = await post(null);
    expect(res.headers.get("location")).toBe(`${ORIGIN}/account?email_change=error`);
    expect(verifyOtp).not.toHaveBeenCalled();
  });

  it("ほかの type（recovery）も GET では検証せず、確認ボタンの画面へ送る（#385）", async () => {
    const res = await get("token_hash=h&type=recovery");
    const loc = new URL(res.headers.get("location")!);
    expect(loc.pathname).toBe("/auth/verify-email");
    expect(loc.searchParams.get("token_hash")).toBe("h");
    expect(loc.searchParams.get("type")).toBe("recovery");
    expect(verifyOtp).not.toHaveBeenCalled();
  });

  it("確認ボタン（フォームに token_hash あり）の POST で recovery を検証 → 303 で /auth/update-password", async () => {
    verifyOtp.mockResolvedValue({ data: { session: { access_token: "t" }, user: null }, error: null });
    const body = new URLSearchParams({ token_hash: "h", type: "recovery", next: "/" }).toString();
    const res = await POST(
      new NextRequest(`${ORIGIN}/auth/confirm`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body,
      })
    );
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(`${ORIGIN}/auth/update-password`);
    expect(verifyOtp).toHaveBeenCalledWith({ token_hash: "h", type: "recovery" });
    expect(syncStripeCustomerEmail).not.toHaveBeenCalled();
  });

  it("フォームで email_change を送っても、cookie の流れ以外では確定しない", async () => {
    const body = new URLSearchParams({ token_hash: "h", type: "email_change", next: "/" }).toString();
    const res = await POST(
      new NextRequest(`${ORIGIN}/auth/confirm`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body,
      })
    );
    expect(res.headers.get("location")).toBe(`${ORIGIN}/login?error=invalid_token`);
    expect(verifyOtp).not.toHaveBeenCalled();
  });
});
