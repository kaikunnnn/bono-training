import { describe, expect, it } from "vitest";
import { maskEmail, maskEmailsInText } from "./log-redact";

describe("maskEmail", () => {
  it("よくあるドメインは残し、名前は先頭1文字だけ", () => {
    expect(maskEmail("taro.yamada@gmail.com")).toBe("t***@gmail.com");
    expect(maskEmail("Hanako@Yahoo.co.jp")).toBe("H***@yahoo.co.jp");
  });

  it("名前が1文字のアドレスでも伏せる", () => {
    expect(maskEmail("a@gmail.com")).toBe("a***@gmail.com");
  });

  it("独自ドメインはドメインも伏せ、末尾だけ残す", () => {
    expect(maskEmail("taro@example-corp.co.jp")).toBe("t***@***.co.jp");
    expect(maskEmail("taro@mail.example.com")).toBe("t***@***.com");
    expect(maskEmail("taro@example.io")).toBe("t***@***.io");
  });

  it("空・変な値でも例外を出さない", () => {
    expect(maskEmail(null)).toBe("(なし)");
    expect(maskEmail(undefined)).toBe("(なし)");
    expect(maskEmail("")).toBe("(なし)");
    expect(maskEmail("  ")).toBe("(なし)");
    expect(maskEmail("no-at-mark")).toBe("***");
    expect(maskEmail("@gmail.com")).toBe("***");
    expect(maskEmail("taro@")).toBe("***");
    expect(maskEmail(123)).toBe("***");
    expect(maskEmail({})).toBe("***");
    expect(maskEmail("taro@localhost")).toBe("t***@***");
  });
});

describe("maskEmailsInText", () => {
  it("文章の中のアドレスを全部伏せる", () => {
    const out = maskEmailsInText("Invalid `to` field: taro@example.co.jp, hanako@gmail.com");
    expect(out).toBe("Invalid `to` field: t***@***.co.jp, h***@gmail.com");
    expect(out).not.toContain("taro@");
  });

  it("空・アドレス無し・変な値でも例外を出さない", () => {
    expect(maskEmailsInText(undefined)).toBe("");
    expect(maskEmailsInText(null)).toBe("");
    expect(maskEmailsInText("no email here")).toBe("no email here");
    const broken = { toString: () => { throw new Error("boom"); } };
    expect(maskEmailsInText(broken)).toBe("***");
  });
});
