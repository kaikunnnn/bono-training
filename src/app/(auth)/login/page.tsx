"use client";

import { Suspense, useState, useEffect } from "react";
import { IntentPrefetchLink } from "@/components/common/IntentPrefetchLink";
import { useSearchParams, useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardFooter } from "@/components/ui/card";
import { TabGroup } from "@/components/ui/tab-group";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Mail, Lock, LogIn, AlertCircle, AlertTriangle, Send, KeyRound } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { createClient } from "@/lib/supabase/client";
import { signIn, resetPassword, verifyEmailOtp, checkMigratedUser } from "../actions";
import { EmailConfirmPending } from "@/components/auth/EmailConfirmPending";

type TabId = "login" | "first-time";

function LoginForm() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const { toast } = useToast();
  const redirectTo = searchParams.get("redirectTo") || "/mypage";
  // 保護ページで認証に失敗して差し戻された（=セッション切れ / 無効cookie）
  const isReauth = searchParams.get("reauth") === "1";

  const urlError = searchParams.get("error");

  const [activeTab, setActiveTab] = useState<TabId>(() => {
    const tab = searchParams.get("tab");
    return tab === "first-time" ? "first-time" : "login";
  });
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [firstTimeEmail, setFirstTimeEmail] = useState("");
  const [firstTimeCode, setFirstTimeCode] = useState("");
  const [firstTimeStep, setFirstTimeStep] = useState<"email" | "code">("email");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [firstTimeError, setFirstTimeError] = useState<string | null>(null);
  const [isMigratedUser, setIsMigratedUser] = useState(false);
  // メールアドレスの確認がまだのままログインしようとした時のアドレス（確認メールの案内に切り替える）
  const [unconfirmedEmail, setUnconfirmedEmail] = useState<string | null>(null);

  // URLクエリで「はじめての方」タブを指定できるようにする
  useEffect(() => {
    const tab = searchParams.get("tab");
    if (tab === "first-time") {
      setActiveTab("first-time");
    }
  }, [searchParams]);

  // reauth=1 で来た場合、ブラウザに残った無効な auth cookie を掃除する。
  // これを消さないと middleware が cookie の存在だけで「ログイン済み」と誤判定し、
  // /login → /mypage → /login の無限リダイレクトループが再発する
  //
  // scope: "local" で、この端末の cookie だけを消す（既定の "global" はサーバー側で
  // 全端末のセッションを失効させる）。reauth=1 は Supabase の一時障害でも付くため、
  // global だと「障害中にトップを開いただけで全端末ログアウト」になりうる（#258 レビュー）
  useEffect(() => {
    if (!isReauth) return;
    createClient()
      .auth.signOut({ scope: "local" })
      .catch(() => {
        // 掃除に失敗しても reauth フラグでループ自体は防がれているので握りつぶす
      });
  }, [isReauth]);

  // はじめての方向け: パスワード設定メール送信
  const handleFirstTimeSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    setFirstTimeError(null);

    if (!firstTimeEmail) {
      setFirstTimeError("メールアドレスを入力してください");
      return;
    }

    setIsSubmitting(true);
    try {
      // まずユーザーが存在するかチェック
      const { exists } = await checkMigratedUser(firstTimeEmail);

      if (!exists) {
        setFirstTimeError("このメールアドレスは登録されていません。BONO本サイトでメンバーシップ登録を行ってください。");
        setIsSubmitting(false);
        return;
      }

      const result = await resetPassword(firstTimeEmail);
      if (result.error) {
        setFirstTimeError("コードの送信に失敗しました。メールアドレスを確認してください。");
      } else {
        setFirstTimeStep("code");
        toast({
          title: "コードを送信しました",
          description: "メールに届いた6桁のコードを入力してください。",
        });
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleFirstTimeCodeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firstTimeCode) return;
    setFirstTimeError(null);
    setIsSubmitting(true);
    try {
      const result = await verifyEmailOtp(firstTimeEmail, firstTimeCode);
      if (result?.error) {
        setFirstTimeError(result.error);
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError(null);
    setIsMigratedUser(false);

    if (!email || !password) {
      setLoginError("メールアドレスとパスワードを入力してください");
      return;
    }

    setIsSubmitting(true);
    try {
      const formData = new FormData();
      formData.append("email", email);
      formData.append("password", password);
      formData.append("redirectTo", redirectTo);

      const result = await signIn(formData);

      if (result?.emailNotConfirmed) {
        setUnconfirmedEmail(email);
      } else if (result?.error) {
        if (result.error.includes("メールアドレスまたはパスワードが正しくありません")) {
          // ログイン失敗時、移行ユーザーかどうかをチェック
          const { exists, isMigrated } = await checkMigratedUser(email);

          if (exists && isMigrated) {
            // 移行ユーザーの場合は専用メッセージを表示
            setIsMigratedUser(true);
            setLoginError(null);
          } else {
            // 通常のエラーメッセージ（Server Actionで翻訳済み）
            setLoginError(result.error);
          }
        } else {
          // Server Actionで翻訳済みのメッセージをそのまま表示
          setLoginError(result.error);
        }
      }
      // Success: signIn will redirect
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="container max-w-md mx-auto py-10">
      {/* ページタイトル */}
      <h1 className="text-2xl font-bold mb-6 font-noto-sans-jp text-text-primary">
        ログイン
      </h1>

      {urlError === "link_expired" && (
        <Alert className="mb-4 border-orange-500 bg-orange-50">
          <AlertCircle className="h-4 w-4 text-orange-600" />
          <AlertTitle className="text-orange-800">リンクの有効期限が切れています</AlertTitle>
          <AlertDescription className="text-orange-700">
            メールのリンクは1度しか使用できません。新規登録の確認メールだった方は、登録したメールアドレスとパスワードでログインしてください。以前からのBONO会員の方は「はじめての方」タブからメールアドレスを入力して、新しいコードを送信してください。
          </AlertDescription>
        </Alert>
      )}

      {urlError === "password_reset_needed" && (
        <Alert className="mb-4">
          <AlertCircle className="h-4 w-4" />
          <AlertTitle>パスワードの設定が必要です</AlertTitle>
          <AlertDescription>
            メールアドレスの確認はできました。安全のため、「パスワードを忘れた方」から新しいパスワードを設定してください。
          </AlertDescription>
        </Alert>
      )}

      {(urlError === "verification_failed" || urlError === "invalid_token") && (
        <Alert className="mb-4">
          <AlertCircle className="h-4 w-4" />
          <AlertTitle>メールのリンクを確かめられませんでした</AlertTitle>
          <AlertDescription>
            リンクの有効期限が切れたか、すでに使われています。確認が済んでいる場合は、そのままログインしてください。確認がまだの場合は、ログインすると確認メールを送り直せます。
          </AlertDescription>
        </Alert>
      )}

      <TabGroup
        tabs={[
          { id: "login", label: "設定済み" },
          { id: "first-time", label: "はじめての方" },
        ]}
        activeTabId={activeTab}
        onTabChange={(id) => setActiveTab(id as TabId)}
      />

      {/* 設定済みタブ: メールアドレスの確認がまだの人には、確認メールの案内を出す */}
      {activeTab === "login" && unconfirmedEmail && (
        <EmailConfirmPending
          email={unconfirmedEmail}
          redirectTo={redirectTo}
          password={password}
          initialState="unsent"
          onChangeEmail={() => {
            setUnconfirmedEmail(null);
            setPassword("");
          }}
        />
      )}

      {/* 設定済みタブ */}
      {activeTab === "login" && !unconfirmedEmail && (
        <Card className="mt-4 rounded-3xl">
          <form onSubmit={handleSignIn}>
            <CardContent className="pt-6 space-y-4">
              {/* 移行ユーザー向け専用メッセージ */}
              {isMigratedUser && (
                <Alert className="border-amber-500 bg-amber-50">
                  <AlertTriangle className="h-4 w-4 text-amber-600" />
                  <AlertTitle className="text-amber-800">パスワードの再設定が必要です</AlertTitle>
                  <AlertDescription className="text-amber-700">
                    <p className="mb-3">
                      システムの移行により、新しいパスワードを設定していただく必要があります。
                    </p>
                    <p className="mb-3 text-sm">
                      ご利用中のサブスクリプション情報はそのまま引き継がれますのでご安心ください。
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      className="w-full border-amber-500 text-amber-700 hover:bg-amber-100"
                      onClick={() => router.push("/forgot-password")}
                    >
                      パスワードを再設定する
                    </Button>
                  </AlertDescription>
                </Alert>
              )}

              {/* セッション切れで差し戻された場合の案内 */}
              {isReauth && !loginError && !isMigratedUser && (
                <Alert>
                  <AlertCircle className="h-4 w-4" />
                  <AlertDescription>
                    セッションの有効期限が切れました。再度ログインしてください。
                  </AlertDescription>
                </Alert>
              )}

              {/* 通常のエラーメッセージ */}
              {loginError && !isMigratedUser && (
                <Alert variant="destructive">
                  <AlertCircle className="h-4 w-4" />
                  <AlertDescription>{loginError}</AlertDescription>
                </Alert>
              )}
              <div className="space-y-2">
                <Label htmlFor="login-email">メールアドレス</Label>
                <div className="relative">
                  <Mail className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                  <Input
                    id="login-email"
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
                <div className="flex items-center justify-between">
                  <Label htmlFor="login-password">パスワード</Label>
                  <Button
                    variant="link"
                    className="px-0 text-xs"
                    type="button"
                    onClick={() => router.push("/forgot-password")}
                  >
                    パスワードを忘れた方
                  </Button>
                </div>
                <div className="relative">
                  <Lock className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                  <Input
                    id="login-password"
                    type="password"
                    placeholder="••••••••"
                    className="pl-10"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                  />
                </div>
              </div>
            </CardContent>
            <CardFooter>
              <Button type="submit" size="large" className="w-full" disabled={isSubmitting}>
                <LogIn className="mr-2 h-4 w-4" />
                {isSubmitting ? "ログイン中..." : "ログイン"}
              </Button>
            </CardFooter>
          </form>
        </Card>
      )}

      {/* はじめての方タブ: BONO本サイトでメンバーシップ登録済みの方 */}
      {activeTab === "first-time" && (
        <Card className="mt-4 rounded-3xl">
          {firstTimeStep === "email" ? (
            <form onSubmit={handleFirstTimeSetup}>
              <CardContent className="pt-6 space-y-4">
                <p className="text-sm text-muted-foreground font-noto-sans-jp">
                  BONO本サイトでメンバーシップ登録済みの方は、パスワードを設定してログインしましょう
                </p>
                {firstTimeError && (
                  <Alert variant="destructive">
                    <AlertCircle className="h-4 w-4" />
                    <AlertDescription className="font-noto-sans-jp">{firstTimeError}</AlertDescription>
                  </Alert>
                )}
                <div className="space-y-2">
                  <Label htmlFor="first-time-email" className="font-noto-sans-jp">メールアドレス</Label>
                  <div className="relative">
                    <Mail className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                    <Input
                      id="first-time-email"
                      type="email"
                      placeholder="BONO本サイトで登録したメールアドレス"
                      className="pl-10"
                      value={firstTimeEmail}
                      onChange={(e) => setFirstTimeEmail(e.target.value)}
                      required
                    />
                  </div>
                </div>
              </CardContent>
              <CardFooter>
                <Button type="submit" size="large" className="w-full font-noto-sans-jp" disabled={isSubmitting}>
                  <Send className="mr-2 h-4 w-4" />
                  {isSubmitting ? "送信中..." : "確認コードを送信"}
                </Button>
              </CardFooter>
            </form>
          ) : (
            <form onSubmit={handleFirstTimeCodeSubmit}>
              <CardContent className="pt-6 space-y-4">
                <p className="text-sm text-muted-foreground font-noto-sans-jp">
                  {firstTimeEmail} に6桁のコードを送信しました。メールに記載のコードを入力してください。
                </p>
                {firstTimeError && (
                  <Alert variant="destructive">
                    <AlertCircle className="h-4 w-4" />
                    <AlertDescription className="font-noto-sans-jp">{firstTimeError}</AlertDescription>
                  </Alert>
                )}
                <div className="space-y-2">
                  <Label htmlFor="first-time-code" className="font-noto-sans-jp">確認コード（6桁）</Label>
                  <div className="relative">
                    <KeyRound className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                    <Input
                      id="first-time-code"
                      type="text"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      maxLength={6}
                      placeholder="123456"
                      className="pl-10 text-center text-2xl tracking-widest"
                      value={firstTimeCode}
                      onChange={(e) => setFirstTimeCode(e.target.value.replace(/\D/g, ""))}
                      required
                      autoFocus
                    />
                  </div>
                </div>
                <p className="text-xs text-muted-foreground font-noto-sans-jp">
                  コードが届かない場合は迷惑メールフォルダをご確認ください。
                </p>
              </CardContent>
              <CardFooter className="flex gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="large"
                  className="font-noto-sans-jp"
                  onClick={() => { setFirstTimeStep("email"); setFirstTimeCode(""); setFirstTimeError(null); }}
                >
                  戻る
                </Button>
                <Button
                  type="submit"
                  size="large"
                  className="flex-1 font-noto-sans-jp"
                  disabled={isSubmitting || firstTimeCode.length !== 6}
                >
                  {isSubmitting ? "確認中..." : "コードを確認"}
                </Button>
              </CardFooter>
            </form>
          )}
        </Card>
      )}

      {/* 新規登録への導線 */}
      <p className="text-center mt-6 text-sm text-muted-foreground font-noto-sans-jp">
        アカウントをお持ちでない方は{" "}
        <IntentPrefetchLink href={redirectTo !== "/mypage" ? `/signup?redirectTo=${encodeURIComponent(redirectTo)}` : "/signup"} className="text-primary hover:underline">
          新規登録
        </IntentPrefetchLink>
      </p>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center">
          <p className="text-gray-500">読み込み中...</p>
        </div>
      }
    >
      <LoginForm />
    </Suspense>
  );
}
