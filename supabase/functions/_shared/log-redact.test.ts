import { assertEquals, assert } from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { maskEmail, maskEmailsInText } from "./log-redact.ts";

Deno.test("maskEmail: よくあるドメインは残し、名前は先頭1文字だけ", () => {
  assertEquals(maskEmail("taro.yamada@gmail.com"), "t***@gmail.com");
  assertEquals(maskEmail("Hanako@Yahoo.co.jp"), "H***@yahoo.co.jp");
});

Deno.test("maskEmail: 独自ドメインはドメインも伏せ、末尾だけ残す", () => {
  assertEquals(maskEmail("taro@example-corp.co.jp"), "t***@***.co.jp");
  assertEquals(maskEmail("taro@mail.example.com"), "t***@***.com");
  assertEquals(maskEmail("taro@example.io"), "t***@***.io");
});

Deno.test("maskEmail: 空・変な値でも例外を出さない", () => {
  assertEquals(maskEmail(null), "(なし)");
  assertEquals(maskEmail(undefined), "(なし)");
  assertEquals(maskEmail("  "), "(なし)");
  assertEquals(maskEmail("no-at-mark"), "***");
  assertEquals(maskEmail("@gmail.com"), "***");
  assertEquals(maskEmail("taro@"), "***");
  assertEquals(maskEmail(123), "***");
  assertEquals(maskEmail("taro@localhost"), "t***@***");
});

Deno.test("maskEmailsInText: 文章の中のアドレスを全部伏せる", () => {
  const out = maskEmailsInText("Invalid `to` field: taro@example.co.jp, hanako@gmail.com");
  assertEquals(out, "Invalid `to` field: t***@***.co.jp, h***@gmail.com");
  assert(!out.includes("taro@"));
  assertEquals(maskEmailsInText(undefined), "");
  assertEquals(maskEmailsInText("no email here"), "no email here");
});

Deno.test("maskEmailsInText: toString が例外を投げる値でも例外を出さない", () => {
  const broken = { toString: () => { throw new Error("boom"); } };
  assertEquals(maskEmailsInText(broken), "***");
});
