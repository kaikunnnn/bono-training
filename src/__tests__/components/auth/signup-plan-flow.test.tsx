import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";

const trackEvent = vi.fn();
vi.mock("@/lib/analytics", () => ({ trackEvent: (...a: unknown[]) => trackEvent(...a) }));

const signUp = vi.fn();
const verifySignupCode = vi.fn();
const resendSignupConfirmation = vi.fn();
vi.mock("@/app/(auth)/actions", () => ({
  signUp: (...a: unknown[]) => signUp(...a),
  verifySignupCode: (...a: unknown[]) => verifySignupCode(...a),
  resendSignupConfirmation: (...a: unknown[]) => resendSignupConfirmation(...a),
}));

let search = "";
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(search),
}));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));
vi.mock("@/components/common/IntentPrefetchLink", () => ({
  IntentPrefetchLink: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a>,
}));
vi.mock("@/components/auth/RegistrationFlowGuide", () => ({ RegistrationFlowGuide: () => null }));

import SignupPage from "@/app/(auth)/signup/page";

const WITH_PLAN_REDIRECT = "/subscription?intent_plan=standard&intent_duration=3";
const WITH_PLAN = `redirectTo=${encodeURIComponent(WITH_PLAN_REDIRECT)}`;

function fill(email: string, pw: string) {
  fireEvent.change(screen.getByLabelText("メールアドレス"), { target: { value: email } });
  fireEvent.change(screen.getByLabelText("パスワード"), { target: { value: pw } });
}

describe("プランを選んで来た人の登録画面", () => {
  beforeEach(() => {
    trackEvent.mockClear();
    signUp.mockReset();
    search = WITH_PLAN;
  });

  it("見出し・ステップ・プラン名を出し、金額とタブは出さない", () => {
    const { container } = render(<SignupPage />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("BONOをはじめよう");

    const steps = container.querySelector("ol");
    expect(steps).not.toBeNull();
    const items = within(steps!).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent("アカウント作成");
    expect(items[0]).toHaveAttribute("aria-current", "step");
    expect(items[1]).toHaveTextContent("お支払い");
    expect(items[1]).not.toHaveAttribute("aria-current");

    expect(screen.getByText("選んだプラン")).toBeInTheDocument();
    expect(screen.getByText("スタンダード・3ヶ月")).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/円|¥|￥|\d,\d{3}/);

    expect(screen.queryByText("BONO会員の方")).toBeNull();
    expect(screen.queryByText("変更")).toBeNull();
    expect(screen.getByRole("button", { name: /支払いへ進む/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /アカウントを作成/ })).toBeNull();
    expect(
      screen.getByText((_, el) => el?.tagName === "P" && el.textContent === "お支払いは次の画面です。この画面では請求されません"),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("パスワード（確認）")).toBeNull();
  });

  it("ログインリンクに redirectTo が残る", () => {
    render(<SignupPage />);
    const link = screen.getByRole("link", { name: "ログイン" });
    expect(link).toHaveAttribute("href", `/login?redirectTo=${encodeURIComponent(WITH_PLAN_REDIRECT)}`);
    expect(link.closest("p")).toHaveTextContent("すでにアカウントをお持ちの方（以前からのBONO会員も）は ログイン");
  });

  it("送信すると signUp に元の redirectTo がそのまま渡る", async () => {
    signUp.mockResolvedValue(undefined);
    render(<SignupPage />);
    fill("a@example.com", "abcdefghijkl1");
    // jsdom では送信ボタンのクリックでフォームも送信される（signup_click → submit）
    fireEvent.click(screen.getByRole("button", { name: /支払いへ進む/ }));
    await waitFor(() => expect(signUp).toHaveBeenCalledTimes(1));
    const fd = signUp.mock.calls[0][0] as FormData;
    expect(fd.get("redirectTo")).toBe(WITH_PLAN_REDIRECT);
    expect(trackEvent).toHaveBeenCalledWith("signup_click", { has_plan: true });
  });
});

describe("メール確認が要る設定で登録したとき（Confirm email 有効）", () => {
  beforeEach(() => {
    trackEvent.mockClear();
    signUp.mockReset();
    verifySignupCode.mockReset();
    resendSignupConfirmation.mockReset();
    search = WITH_PLAN;
  });

  it("確認メールを送りました画面に切り替わり、コードと redirectTo で確認する", async () => {
    signUp.mockResolvedValue({ needsEmailConfirmation: true });
    verifySignupCode.mockResolvedValue({ error: "確認コードが正しくないか、有効期限が切れています。" });
    render(<SignupPage />);
    fill("a@example.com", "abcdefghijkl1");
    fireEvent.click(screen.getByRole("button", { name: /支払いへ進む/ }));

    await screen.findByRole("heading", { level: 2, name: "確認メールを送りました" });
    expect(screen.getByText(/a@example\.com に届いたメール/)).toBeInTheDocument();
    expect(screen.queryByLabelText("パスワード")).toBeNull();
    // 登録済みのアドレスには届かないので、誰にでもログインへの道を出す（登録の有無は出さない）
    expect(screen.getByRole("link", { name: "ログインする" })).toHaveAttribute(
      "href",
      `/login?redirectTo=${encodeURIComponent(WITH_PLAN_REDIRECT)}`,
    );
    // 送り直しは60秒たつまで押せない
    expect(screen.getByRole("button", { name: /確認メールを送り直す（\d+秒後）/ })).toBeDisabled();

    const submit = screen.getByRole("button", { name: "確認する" });
    expect(submit).toBeDisabled();
    fireEvent.change(screen.getByLabelText("確認コード（6桁）"), { target: { value: "12a3456" } });
    expect(submit).not.toBeDisabled();
    fireEvent.click(submit);
    await waitFor(() => expect(verifySignupCode).toHaveBeenCalledWith("a@example.com", "123456", WITH_PLAN_REDIRECT, "abcdefghijkl1"));
    expect(await screen.findByText(/確認コードが正しくないか/)).toBeInTheDocument();
  });

  it("メールアドレスを変えると登録フォームに戻る", async () => {
    signUp.mockResolvedValue({ needsEmailConfirmation: true });
    render(<SignupPage />);
    fill("a@example.com", "abcdefghijkl1");
    fireEvent.click(screen.getByRole("button", { name: /支払いへ進む/ }));
    fireEvent.click(await screen.findByRole("button", { name: "メールアドレスを変える" }));
    expect(screen.getByLabelText("メールアドレス")).toHaveValue("a@example.com");
    expect(screen.getByLabelText("パスワード")).toHaveValue("");
  });
});

describe("プランなしで来た人の登録画面（今のまま）", () => {
  beforeEach(() => {
    trackEvent.mockClear();
    search = "";
  });

  it("見出し「新規登録」・タブあり・ボタン「アカウントを作成」・ステップなし", () => {
    const { container } = render(<SignupPage />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("新規登録");
    expect(screen.getByText("BONO会員の方")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /アカウントを作成/ })).toBeInTheDocument();
    expect(container.querySelector("ol")).toBeNull();
    expect(screen.queryByText("選んだプラン")).toBeNull();
    expect(screen.queryByText(/この画面では請求されません/)).toBeNull();
    expect(screen.getByRole("link", { name: "ログイン" }).closest("p")).toHaveTextContent(
      "すでにアカウントをお持ちの方は ログイン",
    );
  });
});

describe("intent の形が違う人（intent_plan=foo）", () => {
  beforeEach(() => {
    trackEvent.mockClear();
    search = `redirectTo=${encodeURIComponent("/subscription?intent_plan=foo&intent_duration=3")}`;
  });

  it("表示は今のまま、signup_click は has_plan:true のまま", () => {
    const { container } = render(<SignupPage />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("新規登録");
    expect(screen.getByText("BONO会員の方")).toBeInTheDocument();
    expect(container.querySelector("ol")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /アカウントを作成/ }));
    expect(trackEvent).toHaveBeenCalledWith("signup_click", { has_plan: true });
  });
});
