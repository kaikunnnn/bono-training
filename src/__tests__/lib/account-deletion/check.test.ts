// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
vi.mock("server-only", () => ({}));
import { fetchStripeCheck, checkDeletionEligibility, requestStripeClose } from "@/lib/account-deletion/check";

describe("fetchStripeCheck（Edge Function の呼び出し）", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("成功の応答を本人のトークン付きで受け取る", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ deletable: true, reason: "none", endsAt: null })));
    vi.stubGlobal("fetch", fetchMock);
    expect(await fetchStripeCheck("token-abc")).toEqual({ deletable: true, reason: "none", endsAt: null, cancelable: false, needsSupport: false });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://127.0.0.1:54321/functions/v1/account-deletion-check");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer token-abc");
  });

  it("500・通信エラー・未デプロイ（404）は null（＝削除しない）", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 500 })));
    expect(await fetchStripeCheck("t")).toBeNull();
    vi.stubGlobal("fetch", vi.fn(async () => new Response("not found", { status: 404 })));
    expect(await fetchStripeCheck("t")).toBeNull();
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("network"); }));
    expect(await fetchStripeCheck("t")).toBeNull();
  });

  it("管理者クライアントやトークンが無いときは unknown", async () => {
    expect(await checkDeletionEligibility({ admin: null, userId: "u", accessToken: "t" })).toEqual({ status: "unknown" });
  });
});

describe("requestStripeClose（削除の直前の Stripe の後始末）", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("200 {ok:true} だけを ok とし、本人のトークンと同意を account-deletion-cancel に送る", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ ok: true, canceledSubscriptionIds: ["sub_1"], expiredCheckouts: 0 })),
    );
    vi.stubGlobal("fetch", fetchMock);
    expect(await requestStripeClose("token-abc", true)).toEqual({ status: "ok", canceledSubscriptionIds: ["sub_1"] });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://127.0.0.1:54321/functions/v1/account-deletion-cancel");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer token-abc");
    expect(JSON.parse(init.body as string)).toEqual({ acceptForfeit: true });
  });

  it("409 の種類を見分ける", async () => {
    for (const [error, status] of [
      ["not_allowed", "not_allowed"],
      ["consent_required", "consent_required"],
      ["customer_conflict", "conflict"],
      ["needs_support", "needs_support"],
      ["whatever", "failed"],
    ] as const) {
      vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ok: false, error }), { status: 409 })));
      expect(await requestStripeClose("t", false)).toEqual({ status });
    }
  });

  it("500・403・404・通信エラー・形の違う 200・トークン無しは failed（＝何も消さない）", async () => {
    for (const res of [
      new Response("{}", { status: 500 }),
      new Response(JSON.stringify({ error: "email_unconfirmed" }), { status: 403 }),
      new Response("not found", { status: 404 }),
      new Response(JSON.stringify({ ok: "yes" })),
    ]) {
      vi.stubGlobal("fetch", vi.fn(async () => res));
      expect(await requestStripeClose("t", true)).toEqual({ status: "failed" });
    }
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("network"); }));
    expect(await requestStripeClose("t", true)).toEqual({ status: "failed" });
    expect(await requestStripeClose(null, true)).toEqual({ status: "failed" });
  });
});
