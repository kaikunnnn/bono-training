"use client";

import { useEffect, useRef, useState } from "react";
import { IntentPrefetchLink } from "@/components/common/IntentPrefetchLink";
import { useRouter, useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardFooter } from "@/components/ui/card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { TabGroup } from "@/components/ui/tab-group";
import { Mail, Lock, UserPlus, AlertCircle } from "lucide-react";
import { RegistrationFlowGuide } from "@/components/auth/RegistrationFlowGuide";
import { PasswordRequirements } from "@/components/auth/PasswordRequirements";
import { SignupPlanSummary } from "@/components/auth/SignupPlanSummary";
import { EmailConfirmPending } from "@/components/auth/EmailConfirmPending";
import {
  PASSWORD_MIN_LENGTH,
  PASSWORD_MIN_LENGTH_LABEL,
  PASSWORD_TOO_SHORT_MESSAGE,
  isPasswordLongEnough,
} from "@/lib/auth-password";
import {
  SIGNUP_REQUEST_FAILED_MESSAGE,
  invalidFieldReason,
  isNextInternalError,
  reportSignupRequestFailed,
  trackSignupError,
  trackSignupStep,
} from "@/lib/auth-client-error";
import { signUp } from "../actions";
import { createClient } from "@/lib/supabase/client";
import { sanitizeRedirect } from "@/lib/safe-redirect";
import { parseSignupPlanIntent } from "@/lib/pricing/intent";
import {
  buildTouchPayload,
  recordSignupFailure,
  startSignupAttempt,
} from "@/lib/acquisition/touch-client";

type TabId = "new" | "bono-member";

export default function SignupPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const redirectTo = searchParams.get("redirectTo");
  // プランを選んでから来た人か（GA4 で分けて見る。#320）
  const hasPlan = !!redirectTo?.includes("intent_plan");
  // 表示の出し分け用: 料金ページで正しい形のプランを選んで来た人だけ「BONOをはじめよう」の流れにする。
  // 計測（hasPlan）とは別に、形まで確かめる（形が違えば今の登録画面のまま）
  const planIntent = parseSignupPlanIntent(redirectTo);

  const [activeTab, setActiveTab] = useState<TabId>("new");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // メール確認が要る設定で登録できた時、確認を待っているアドレス（確認メールを送りました画面を出す）
  const [pendingEmail, setPendingEmail] = useState<string | null>(null);
  // 登録の試行番号（#378）: 失敗と成功をつなぐための乱数。開くたびに作り直す
  const attemptIdRef = useRef<string | null>(null);
  useEffect(() => {
    attemptIdRef.current = startSignupAttempt();
  }, []);

  // 既にログインしている場合はリダイレクト
  useEffect(() => {
    const checkUser = async () => {
      const supabase = createClient();
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (user) {
        // redirectTo は URL から誰でも入れられる。外のサイトへ飛ばされないよう内部パスだけ通す
        // （proxy は reauth=1 付きだとここまで素通しするため、ページ側でも確かめる）
        router.replace(sanitizeRedirect(redirectTo));
      }
    };
    checkUser();
  }, [router, redirectTo]);

  const handleSignUp = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    trackSignupStep("signup_submit", hasPlan);

    // Supabase に送る前に文字数を確かめる（#321）
    if (!isPasswordLongEnough(password)) {
      setError(PASSWORD_TOO_SHORT_MESSAGE);
      trackSignupError("password_too_short", hasPlan);
      recordSignupFailure("password_too_short", attemptIdRef.current, hasPlan);
      return;
    }

    setIsSubmitting(true);

    try {
      const formData = new FormData();
      formData.append("email", email);
      formData.append("password", password);
      // 確認欄は廃止（オーナー決定 2026-12-02: 間違えてもパスワード再設定で戻せる）。
      // サーバー側（actions.ts）の一致チェックには触らないため、同じ値を送る。
      formData.append("confirmPassword", password);
      if (redirectTo) {
        formData.append("redirectTo", redirectTo);
      }
      // 入口の記録（#378）。経路・端末・試行番号だけ（個人情報なし）
      try {
        formData.append("touch", JSON.stringify(buildTouchPayload(hasPlan, attemptIdRef.current)));
      } catch {
        // 記録できなくても登録は進める
      }

      const result = await signUp(formData);

      if (result?.error) {
        setError(result.error);
        trackSignupError("server", hasPlan);
      } else if (result?.needsEmailConfirmation) {
        // 確認メールを送った。確認が済むまではログインしていない
        setPendingEmail(email);
      }
      // その場でログインできた時は signUp 内で redirect される
    } catch (err) {
      // redirect 等の Next.js 内部の制御はそのまま流す
      if (isNextInternalError(err)) throw err;
      // サーバーとの通信そのものが失敗した（通信切れ・デプロイ直後の食い違い等）。
      // 以前はボタンが戻るだけで何も表示されず、記録も残らなかった（#321 S5）
      setError(SIGNUP_REQUEST_FAILED_MESSAGE);
      reportSignupRequestFailed(err, email, hasPlan);
      recordSignupFailure("connection", attemptIdRef.current, hasPlan);
    } finally {
      setIsSubmitting(false);
    }
  };

  const loginHref = redirectTo
    ? `/login?redirectTo=${encodeURIComponent(redirectTo)}`
    : "/login";

  return (
    <div className="container max-w-md mx-auto py-10">
      <h1 className="text-2xl font-bold mb-6 font-noto-sans-jp text-text-primary">
        {planIntent ? "BONOをはじめよう" : "新規登録"}
      </h1>

      {planIntent ? (
        <SignupPlanSummary intent={planIntent} />
      ) : (
        <TabGroup
          tabs={[
            { id: "new", label: "新規登録" },
            { id: "bono-member", label: "BONO会員の方" },
          ]}
          activeTabId={activeTab}
          onTabChange={(id) => setActiveTab(id as TabId)}
        />
      )}

      {/* 確認メールを送ったあと: メールのボタン or 確認コードで確認を済ませる */}
      {activeTab === "new" && pendingEmail && (
        <EmailConfirmPending
          email={pendingEmail}
          redirectTo={redirectTo}
          password={password}
          initialState="sent"
          showExistingMemberHint
          onChangeEmail={() => {
            setPendingEmail(null);
            setPassword("");
            attemptIdRef.current = startSignupAttempt();
          }}
        />
      )}

      {/* 新規登録タブ: メール/パスワードで直接登録 */}
      {activeTab === "new" && !pendingEmail && (
        <Card className="mt-4 rounded-3xl">
          <form
            onSubmit={handleSignUp}
            // ブラウザの入力チェック（メール形式・必須・最低文字数）で止まった欄を数える。
            // ここで止まると onSubmit は呼ばれず、これまで記録が残らなかった（#320）
            onInvalidCapture={(e) => {
              const reason = invalidFieldReason((e.target as HTMLElement).id);
              if (reason) trackSignupError(reason, hasPlan);
              if (reason === "invalid_email" || reason === "invalid_password") {
                recordSignupFailure(reason, attemptIdRef.current, hasPlan);
              }
            }}
          >
            <CardContent className="pt-6 space-y-4">
              {error && (
                <Alert variant="destructive">
                  <AlertCircle className="h-4 w-4" />
                  <AlertDescription>{error}</AlertDescription>
                </Alert>
              )}
              <div className="space-y-2">
                <Label htmlFor="signup-email">メールアドレス</Label>
                <div className="relative">
                  <Mail className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                  <Input
                    id="signup-email"
                    type="email"
                    placeholder="your@email.com"
                    className="pl-10"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    required
                  />
                </div>
              </div>
              <div className="space-y-2">
                <Label htmlFor="signup-password">パスワード</Label>
                <div className="relative">
                  <Lock className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                  <Input
                    id="signup-password"
                    type="password"
                    placeholder={PASSWORD_MIN_LENGTH_LABEL}
                    className="pl-10"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                    minLength={PASSWORD_MIN_LENGTH}
                    autoComplete="new-password"
                    aria-describedby="signup-password-requirements"
                  />
                </div>
                <div id="signup-password-requirements">
                  <PasswordRequirements password={password} />
                </div>
              </div>
            </CardContent>
            <CardFooter className={planIntent ? "flex-col gap-3" : undefined}>
              <Button
                type="submit"
                size="large"
                className="w-full font-noto-sans-jp"
                disabled={isSubmitting}
                onClick={() => trackSignupStep("signup_click", hasPlan)}
              >
                {/* プランを選んで来た人の「支払いへ進む」はアイコンなし（デザイン確定 2026-12-02） */}
                {!planIntent && <UserPlus className="mr-2 h-4 w-4" />}
                {isSubmitting ? "登録中..." : planIntent ? "支払いへ進む" : "アカウントを作成"}
              </Button>
              {planIntent && (
                <p className="text-center text-xs text-muted-foreground font-noto-sans-jp">
                  {/* 折り返すときは文の切れ目で */}
                  <span className="inline-block">お支払いは次の画面です。</span>
                  <span className="inline-block">この画面では請求されません</span>
                </p>
              )}
            </CardFooter>
          </form>
        </Card>
      )}

      {/* BONO会員タブ: 既存の外部登録ガイド */}
      {activeTab === "bono-member" && (
        <div className="mt-4">
          <RegistrationFlowGuide variant="page" />
        </div>
      )}

      {/* ログインへの導線 */}
      <p className="text-center mt-6 text-sm text-muted-foreground font-noto-sans-jp">
        {planIntent ? (
          // 折り返すときは「（以前からの…）は ログイン」をまとめて次の行へ送る
          <>
            すでにアカウントをお持ちの方
            <span className="inline-block">
              （以前からのBONO会員も）は{" "}
              <IntentPrefetchLink href={loginHref} className="text-primary hover:underline">
                ログイン
              </IntentPrefetchLink>
            </span>
          </>
        ) : (
          <>
            すでにアカウントをお持ちの方は{" "}
            <IntentPrefetchLink href={loginHref} className="text-primary hover:underline">
              ログイン
            </IntentPrefetchLink>
          </>
        )}
      </p>
    </div>
  );
}
