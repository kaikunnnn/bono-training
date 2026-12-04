// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
vi.mock("server-only", () => ({}));
import { fetchStripeCheck, checkDeletionEligibility } from "@/lib/account-deletion/check";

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
    expect(await fetchStripeCheck("token-abc")).toEqual({ deletable: true, reason: "none", endsAt: null });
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
