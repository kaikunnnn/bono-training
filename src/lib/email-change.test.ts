import { describe, it, expect } from "vitest";
import {
  visiblePendingEmail,
  emailChangeErrorMessage,
  emailChangeVerifyOutcome,
  parseEmailChangeStatus,
  validateNewEmail,
} from "./email-change";

describe("validateNewEmail", () => {
  it("空・形式違いを止める", () => {
    expect(validateNewEmail("a@example.com", "  ")).toContain("入力してください");
    expect(validateNewEmail("a@example.com", "abc")).toContain("形式");
    expect(validateNewEmail("a@example.com", "a@b")).toContain("形式");
  });
  it("今と同じアドレス（大文字・空白違い含む）を止める", () => {
    expect(validateNewEmail("a@example.com", " A@Example.com ")).toContain("同じ");
  });
  it("確認の入力が一致しなければ止める", () => {
    expect(validateNewEmail("a@example.com", "b@example.com", "b@exampel.com")).toContain("一致しません");
    expect(validateNewEmail("a@example.com", "b@example.com", " B@Example.com ")).toBeNull();
  });
  it("別の正しいアドレスは通す", () => {
    expect(validateNewEmail("a@example.com", "b@example.com")).toBeNull();
    expect(validateNewEmail(null, "b@example.com")).toBeNull();
  });
});

describe("emailChangeErrorMessage", () => {
  it("登録済みのアドレス", () => {
    expect(emailChangeErrorMessage({ code: "email_exists", message: "x" })).toContain("別のアカウント");
    expect(
      emailChangeErrorMessage({ message: "A user with this email address has already been registered" })
    ).toContain("別のアカウント");
  });
  it("送りすぎ（レート制限）", () => {
    expect(emailChangeErrorMessage({ code: "over_email_send_rate_limit" })).toContain("しばらく");
    expect(emailChangeErrorMessage({ status: 429, message: "" })).toContain("しばらく");
    expect(
      emailChangeErrorMessage({ message: "For security purposes, you can only request this after 52 seconds." })
    ).toContain("しばらく");
  });
  it("ログイン切れ", () => {
    expect(emailChangeErrorMessage({ message: "Auth session missing!" })).toContain("ログイン");
  });
  it("知らないエラーは英語を出さずに汎用の文言", () => {
    const m = emailChangeErrorMessage({ message: "Something odd" });
    expect(m).not.toContain("Something");
    expect(m).toContain("もう一度");
  });
});

describe("emailChangeVerifyOutcome", () => {
  it("セッションが返れば完了", () => {
    expect(emailChangeVerifyOutcome({ error: null, session: { access_token: "t" } })).toBe("done");
  });
  it("エラーなし・セッションなしは片方だけ確認済み", () => {
    expect(emailChangeVerifyOutcome({ error: null, session: null })).toBe("pending_other");
  });
  it("エラーは error", () => {
    expect(emailChangeVerifyOutcome({ error: new Error("x"), session: null })).toBe("error");
  });
});

describe("parseEmailChangeStatus", () => {
  it("決まった値だけ通す", () => {
    expect(parseEmailChangeStatus("done")).toBe("done");
    expect(parseEmailChangeStatus(["pending_other"])).toBe("pending_other");
    expect(parseEmailChangeStatus("error")).toBe("error");
    expect(parseEmailChangeStatus("<script>")).toBeNull();
    expect(parseEmailChangeStatus(undefined)).toBeNull();
  });
});

describe("visiblePendingEmail", () => {
  const now = new Date("2026-12-10T12:00:00Z");
  it("送ってから24時間以内なら出す", () => {
    expect(visiblePendingEmail({ new_email: "n@example.com", email_change_sent_at: "2026-12-10T00:00:00Z" }, now)).toBe(
      "n@example.com"
    );
  });
  it("24時間を過ぎたら出さない（期限切れ）", () => {
    expect(visiblePendingEmail({ new_email: "n@example.com", email_change_sent_at: "2026-12-09T11:00:00Z" }, now)).toBeNull();
  });
  it("確認待ちが無ければ null", () => {
    expect(visiblePendingEmail({ new_email: null }, now)).toBeNull();
  });
});
