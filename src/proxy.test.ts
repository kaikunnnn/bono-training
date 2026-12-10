// @vitest-environment node
import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { proxy } from "./proxy";

const AUTH_COOKIE = "sb-fryogvfhymnpiqwssmuu-auth-token=dummy";

function request(path: string, cookie?: string) {
  return new NextRequest(`https://www.bo-no.design${path}`, {
    headers: cookie ? { cookie } : {},
  });
}

describe("proxy: top page for signed-in members (#257 S2)", () => {
  it("redirects / to /mypage with a real 307 when the auth cookie exists", () => {
    const res = proxy(request("/", AUTH_COOKIE));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe("https://www.bo-no.design/mypage");
  });

  it("carries only the welcome flag and the email mark over to /mypage", () => {
    const res = proxy(request("/?welcome=1&utm_source=x", AUTH_COOKIE));
    expect(res.headers.get("location")).toBe(
      "https://www.bo-no.design/mypage?welcome=1"
    );
  });

  it("keeps the email mark (?from=email_xxx) so email_click can be recorded (#327-B)", () => {
    const res = proxy(request("/?from=email_weekly", AUTH_COOKIE));
    expect(res.headers.get("location")).toBe(
      "https://www.bo-no.design/mypage?from=email_weekly"
    );
    const both = proxy(
      request("/?welcome=1&from=email_signup&utm_source=x", AUTH_COOKIE)
    );
    expect(both.headers.get("location")).toBe(
      "https://www.bo-no.design/mypage?welcome=1&from=email_signup"
    );
  });

  it("drops a from that is not an email mark", () => {
    const res = proxy(request("/?from=twitter", AUTH_COOKIE));
    expect(res.headers.get("location")).toBe("https://www.bo-no.design/mypage");
  });

  it("lets anonymous visitors see the top page", () => {
    const res = proxy(request("/"));
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.get("x-middleware-next")).toBe("1");
  });
});

describe("proxy: signed-in visitors on /signup and /login go back to redirectTo (#268-C)", () => {
  it("keeps the ? of redirectTo instead of escaping it to %3F (the 404 bug)", () => {
    const res = proxy(
      request(
        "/signup?redirectTo=%2Fsubscription%3Fintent_plan%3Dstandard%26intent_duration%3D1",
        AUTH_COOKIE
      )
    );
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(
      "https://www.bo-no.design/subscription?intent_plan=standard&intent_duration=1"
    );
  });

  it("also works on /login and for other ? destinations like /slack/link?t=", () => {
    const res = proxy(
      request("/login?redirectTo=%2Fslack%2Flink%3Ft%3Dabc123", AUTH_COOKIE)
    );
    expect(res.headers.get("location")).toBe(
      "https://www.bo-no.design/slack/link?t=abc123"
    );
  });

  it("drops the auth page's own query and only uses redirectTo", () => {
    const res = proxy(
      request("/signup?utm_source=x&redirectTo=%2Faccount", AUTH_COOKIE)
    );
    expect(res.headers.get("location")).toBe("https://www.bo-no.design/account");
  });

  it("falls back to /mypage when redirectTo is missing", () => {
    const res = proxy(request("/login", AUTH_COOKIE));
    expect(res.headers.get("location")).toBe("https://www.bo-no.design/mypage");
  });

  it.each([
    "https://evil.com",
    "https://evil.com/subscription?intent_plan=standard",
    "//evil.com",
    "//evil.com/subscription",
    "/\\evil.com",
    "/\\/evil.com",
    "/\t/evil.com",
    "javascript:alert(1)",
    "evil.com",
    "",
  ])("never sends signed-in visitors off-site (redirectTo=%j)", (redirectTo) => {
    const res = proxy(
      request(`/signup?redirectTo=${encodeURIComponent(redirectTo)}`, AUTH_COOKIE)
    );
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe("https://www.bo-no.design/mypage");
  });

  it("does not redirect when reauth=1 (stale-cookie loop guard)", () => {
    const res = proxy(
      request(
        "/login?reauth=1&redirectTo=%2Fsubscription%3Fintent_plan%3Dstandard",
        AUTH_COOKIE
      )
    );
    expect(res.headers.get("location")).toBeNull();
  });

  it("lets anonymous visitors see /signup", () => {
    const res = proxy(
      request("/signup?redirectTo=%2Fsubscription%3Fintent_plan%3Dstandard")
    );
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.get("x-middleware-next")).toBe("1");
  });
});

describe("proxy: legacy Webflow paths with no new page return 410 (#276)", () => {
  it.each(["/content/communitykomiyunitei", "/corse/rdmhuezu3-taitoru", "/news/news-bar", "/news/news-bar/", "/designtag/document"])(
    "%s → 410",
    (path) => {
      const res = proxy(request(path));
      expect(res.status).toBe(410);
    }
  );

  it("does not touch other legacy paths", () => {
    const res = proxy(request("/news/other"));
    expect(res.status).not.toBe(410);
  });
});

describe("proxy: /dev is blocked on production hosts (#296 hanaso-compare)", () => {
  it.each([
    "/dev/hanaso-compare",
    "/dev/hanaso-compare/before.html",
    "/dev/hanaso-compare/after.html",
    "/dev/hanaso-compare/changes",
    "/dev/hanaso-compare/shots/after-01.png",
    "/dev/hanaso",
    "/dev/hanaso/before-issues",
    "/dev/hanaso/rec/before.html",
    "/dev/hanaso/slides.html",
    "/dev/hanaso/slides-v2.html",
    "/dev/hanaso/script-v2",
  ])(
    "%s on www.bo-no.design → rewrite to /404",
    (path) => {
      const res = proxy(request(path));
      expect(res.headers.get("x-middleware-rewrite")).toMatch(/\/404$/);
    }
  );

  it.each([
    "/dev/hanaso-compare/after.html",
    "/dev/hanaso-compare/changes",
    "/dev/hanaso-compare/shots/after-01.png",
    "/dev/hanaso",
    "/dev/hanaso/before-issues",
    "/dev/hanaso/rec/before.html",
    "/dev/hanaso/slides.html",
    "/dev/hanaso/slides-v2.html",
    "/dev/hanaso/script-v2",
  ])("lets localhost through: %s", (path) => {
    const res = proxy(new NextRequest(`http://localhost:3000${path}`));
    expect(res.headers.get("x-middleware-rewrite")).toBeNull();
    expect(res.headers.get("x-middleware-next")).toBe("1");
  });
});

describe("proxy: anonymous visitors from an email link keep the mark through login (#327-B)", () => {
  it("puts the email mark into redirectTo", () => {
    const res = proxy(request("/mypage?from=email_comeback"));
    const loc = new URL(res.headers.get("location")!);
    expect(loc.pathname).toBe("/login");
    expect(loc.searchParams.get("redirectTo")).toBe("/mypage?from=email_comeback");
  });

  it("keeps redirectTo as the bare path when there is no valid mark", () => {
    const res = proxy(request("/mypage?from=evil&x=1"));
    const loc = new URL(res.headers.get("location")!);
    expect(loc.searchParams.get("redirectTo")).toBe("/mypage");
  });
});

describe("proxy: メールアドレス変更の結果を、ログイン後の戻り先に残す（#388）", () => {
  it("未ログインで /account?email_change=error → redirectTo に付け直し、/login には残さない", () => {
    const res = proxy(request("/account?email_change=error"));
    const location = new URL(res.headers.get("location")!);
    expect(location.pathname).toBe("/login");
    expect(location.searchParams.get("email_change")).toBeNull();
    expect(location.searchParams.get("redirectTo")).toBe("/account?email_change=error");
  });

  it("ほかのページ・ほかの値は今まで通り", () => {
    const res = proxy(request("/account"));
    expect(new URL(res.headers.get("location")!).searchParams.get("redirectTo")).toBe("/account");
  });
});
