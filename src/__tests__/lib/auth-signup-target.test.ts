import { describe, it, expect } from "vitest";
import { buildPostSignupTarget, resolveConfirmNext } from "@/lib/auth-signup-target";

const SITE = "https://www.bo-no.design";

describe("buildPostSignupTarget", () => {
  it("ふつうの登録は signup=1 と welcome=1 を付ける", () => {
    expect(buildPostSignupTarget(null)).toBe("/?signup=1&welcome=1");
    expect(buildPostSignupTarget("/lessons")).toBe("/lessons?signup=1&welcome=1");
  });

  it("プランを選んで来た人は welcome=1 を付けない", () => {
    expect(buildPostSignupTarget("/subscription?intent_plan=standard&intent_duration=3")).toBe(
      "/subscription?intent_plan=standard&intent_duration=3&signup=1"
    );
  });

  it("外のサイトは / に落とす", () => {
    expect(buildPostSignupTarget("https://evil.example")).toBe("/?signup=1&welcome=1");
  });
});

describe("resolveConfirmNext", () => {
  const next = "/subscription?intent_plan=standard&intent_duration=3&signup=1";
  const redirectTo = `${SITE}/auth/callback?next=${encodeURIComponent(next)}`;

  it("redirect_to の /auth/callback に入っている next を取り出す（& を含んでも切れない）", () => {
    const url = `${SITE}/auth/confirm?token_hash=abc&type=email&redirect_to=${redirectTo}`;
    expect(resolveConfirmNext(url)).toBe(next);
  });

  it("redirect_to がまるごとエンコードされていても読める", () => {
    const url = `${SITE}/auth/confirm?token_hash=abc&type=email&redirect_to=${encodeURIComponent(redirectTo)}`;
    expect(resolveConfirmNext(url)).toBe(next);
  });

  it("redirect_to が SiteURL だけ（戻り先なし）なら /", () => {
    expect(resolveConfirmNext(`${SITE}/auth/confirm?token_hash=abc&type=email&redirect_to=${SITE}`)).toBe("/");
  });

  it("別のサイトの redirect_to は使わない", () => {
    const url = `${SITE}/auth/confirm?token_hash=abc&type=email&redirect_to=https://evil.example/auth/callback?next=%2Fmypage`;
    expect(resolveConfirmNext(url)).toBe("/");
  });

  it("next の中身が外のサイトなら / に落とす", () => {
    const url = `${SITE}/auth/confirm?token_hash=abc&type=email&redirect_to=${SITE}/auth/callback?next=${encodeURIComponent("//evil.example")}`;
    expect(resolveConfirmNext(url)).toBe("/");
  });

  it("next が直接付いていればそれを使う（パスワード再設定などの既存の形）", () => {
    expect(resolveConfirmNext(`${SITE}/auth/confirm?token_hash=abc&type=email&next=%2Fmypage`)).toBe("/mypage");
  });

  it("何も無ければ /", () => {
    expect(resolveConfirmNext(`${SITE}/auth/confirm?token_hash=abc&type=recovery`)).toBe("/");
  });
});
