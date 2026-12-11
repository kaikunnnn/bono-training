import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { reportAuthError } from "./monitoring";

describe("reportAuthError（rebono #381: ログ・Slack にメールアドレスを出さない）", () => {
  const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  const fetchMock = vi.fn().mockResolvedValue(new Response("ok"));

  beforeEach(() => {
    errorSpy.mockClear();
    fetchMock.mockClear();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("SLACK_OPS_WEBHOOK_URL", "https://hooks.example.invalid/ops");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("JSON ログのメールアドレスと、エラー文に混ざったアドレスを伏せる", async () => {
    await reportAuthError({
      type: "login_failed",
      email: "taro.yamada@example-corp.co.jp",
      message: "Invalid login for hanako@gmail.com",
      path: "/login",
    });

    expect(errorSpy).toHaveBeenCalledTimes(1);
    const line = String(errorSpy.mock.calls[0][0]);
    const parsed = JSON.parse(line);
    expect(parsed.email).toBe("t***@***.co.jp");
    expect(parsed.message).toBe("Invalid login for h***@gmail.com");
    expect(line).not.toContain("taro.yamada@");
    expect(line).not.toContain("hanako@");
    // login_failed は Slack に送らない
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("メールが無ければ unknown のまま", async () => {
    await reportAuthError({ type: "login_failed", message: "x", path: "/login" });
    expect(JSON.parse(String(errorSpy.mock.calls[0][0])).email).toBe("unknown");
  });

  it("Slack 本文も伏せ字にする", async () => {
    await reportAuthError({
      type: "callback_failed",
      email: "taro@gmail.com",
      message: "Code exchange failed for jiro@example.com",
      path: "/auth/callback",
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = String((fetchMock.mock.calls[0][1] as RequestInit).body);
    expect(body).toContain("t***@gmail.com");
    expect(body).toContain("j***@***.com");
    expect(body).not.toContain("taro@");
    expect(body).not.toContain("jiro@");
  });
});
