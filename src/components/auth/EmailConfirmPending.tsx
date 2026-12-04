"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardFooter } from "@/components/ui/card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { AlertCircle, KeyRound, MailCheck, Send } from "lucide-react";
import { isNextInternalError } from "@/lib/auth-client-error";
import { resendSignupConfirmation, verifySignupCode } from "@/app/(auth)/actions";

/** 送り直しの間隔（Supabase は同じアドレスへの送信を60秒に1回までに制限している） */
const RESEND_COOLDOWN_SECONDS = 60;
const CODE_LENGTH = 6;

interface EmailConfirmPendingProps {
  email: string;
  /** 確認が済んだあとの戻り先（プランを選んで来た人は決済画面） */
  redirectTo: string | null;
  /**
   * 登録画面・ログイン画面でこの人が入れたパスワード。確認が済んだらこれを設定し直す
   * （同じアドレスへの再登録では Supabase がパスワードを書き換えないため。#385）
   */
  password?: string;
  /**
   * sent: 登録直後。確認メールはもう送ってある
   * unsent: ログインしようとしたら未確認だった。まだ送っていないので「確認メールを送る」から始める
   */
  initialState: "sent" | "unsent";
  /** 見出しのレベル（ページの h1 の下に置くので既定は h2） */
  headingLevel?: "h2" | "h3";
  /** 登録画面だけ true: 「登録したことがある方には届かない」案内とログインへの道を出す */
  showExistingMemberHint?: boolean;
  /** メールアドレスを打ち直したい時（登録画面・ログイン画面へ戻る） */
  onChangeEmail?: () => void;
}

/**
 * メールアドレスの確認待ちの画面（Supabase の Confirm email が有効な時に出る）。
 *
 * - 確認メールのボタンを押す（どの端末で開いても確認できる）か、
 *   メールに書いた確認コードをこの画面に入れると、確認が済んでそのまま先へ進む
 * - 届かない時のために送り直しを置く（60秒に1回）
 */
export function EmailConfirmPending({
  email,
  redirectTo,
  password,
  initialState,
  headingLevel = "h2",
  showExistingMemberHint = false,
  onChangeEmail,
}: EmailConfirmPendingProps) {
  const [sent, setSent] = useState(initialState === "sent");
  const [code, setCode] = useState("");
  const [isVerifying, setIsVerifying] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(initialState === "sent" ? RESEND_COOLDOWN_SECONDS : 0);

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => clearTimeout(timer);
  }, [cooldown]);

  const Heading = headingLevel;
  const loginHref = redirectTo ? `/login?redirectTo=${encodeURIComponent(redirectTo)}` : "/login";

  const handleSend = async () => {
    setError(null);
    setNotice(null);
    setIsSending(true);
    try {
      const result = await resendSignupConfirmation(email, redirectTo);
      if (result.error) {
        setError(result.error);
        return;
      }
      setNotice(sent ? "確認メールを送り直しました。" : null);
      setSent(true);
      setCooldown(RESEND_COOLDOWN_SECONDS);
    } catch (err) {
      if (isNextInternalError(err)) throw err;
      setError("通信がうまくいきませんでした。時間をおいて、もう一度お試しください。");
    } finally {
      setIsSending(false);
    }
  };

  const handleVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (code.length !== CODE_LENGTH) return;
    setError(null);
    setNotice(null);
    setIsVerifying(true);
    try {
      const result = await verifySignupCode(email, code, redirectTo, password);
      // 成功時は verifySignupCode の中で移動する
      if (result?.error) setError(result.error);
    } catch (err) {
      if (isNextInternalError(err)) throw err;
      setError("通信がうまくいきませんでした。時間をおいて、もう一度お試しください。");
    } finally {
      setIsVerifying(false);
    }
  };

  if (!sent) {
    return (
      <Card className="mt-4 rounded-3xl">
        <CardContent className="pt-6 space-y-4">
          <div className="flex items-start gap-3">
            <MailCheck className="h-5 w-5 mt-0.5 shrink-0 text-muted-foreground" aria-hidden />
            <div className="space-y-1">
              <Heading className="text-base font-bold font-noto-sans-jp text-text-primary">
                メールアドレスの確認が済んでいません
              </Heading>
              <p className="text-sm text-muted-foreground font-noto-sans-jp break-all">
                {email} に確認メールを送ります。メールのボタンを押すか、メールに書かれたコードを入力すると、ログインできるようになります。
              </p>
            </div>
          </div>
          {error && (
            <Alert variant="destructive">
              <AlertCircle className="h-4 w-4" />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
        </CardContent>
        <CardFooter className="flex-col gap-3">
          <Button
            type="button"
            size="large"
            className="w-full font-noto-sans-jp"
            onClick={handleSend}
            disabled={isSending}
          >
            <Send className="mr-2 h-4 w-4" />
            {isSending ? "送信中..." : "確認メールを送る"}
          </Button>
          {onChangeEmail && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="font-noto-sans-jp"
              onClick={onChangeEmail}
            >
              ログイン画面に戻る
            </Button>
          )}
        </CardFooter>
      </Card>
    );
  }

  return (
    <Card className="mt-4 rounded-3xl">
      <form onSubmit={handleVerify}>
        <CardContent className="pt-6 space-y-4">
          <div className="flex items-start gap-3">
            <MailCheck className="h-5 w-5 mt-0.5 shrink-0 text-muted-foreground" aria-hidden />
            <div className="space-y-1">
              <Heading className="text-base font-bold font-noto-sans-jp text-text-primary">
                確認メールを送りました
              </Heading>
              <p className="text-sm text-muted-foreground font-noto-sans-jp break-all">
                {email} に届いたメールのボタンを押すか、メールに書かれた{CODE_LENGTH}桁のコードをここに入力してください。
              </p>
            </div>
          </div>

          {error && (
            <Alert variant="destructive">
              <AlertCircle className="h-4 w-4" />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          {notice && (
            <p className="text-sm text-text-primary font-noto-sans-jp" role="status">
              {notice}
            </p>
          )}

          <div className="space-y-2">
            <Label htmlFor="signup-confirm-code">確認コード（{CODE_LENGTH}桁）</Label>
            <div className="relative">
              <KeyRound className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
              <Input
                id="signup-confirm-code"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]*"
                maxLength={CODE_LENGTH}
                placeholder="123456"
                className="pl-10 text-center text-2xl tracking-widest"
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
              />
            </div>
          </div>

          <p className="text-xs text-muted-foreground font-noto-sans-jp">
            届かない時は、迷惑メールのフォルダも確かめてください。
          </p>

          {/* 既に登録済みのアドレスには確認メールは届かない（登録の有無は画面に出さない決まりのため、
              誰にでも同じ案内を出す）。以前からの会員が待ち続けないよう、ログインへの道をはっきり置く */}
          {showExistingMemberHint && (
            <div className="rounded-2xl bg-muted/50 p-4 space-y-3">
              <p className="text-sm text-text-primary font-noto-sans-jp">
                このメールアドレスで登録したことがある方には、確認メールは届きません。ログインしてください。
              </p>
              <div className="flex flex-wrap gap-2">
                <Button asChild variant="outline" size="sm" className="font-noto-sans-jp">
                  <Link href={loginHref}>ログインする</Link>
                </Button>
                <Button asChild variant="ghost" size="sm" className="font-noto-sans-jp">
                  <Link href="/forgot-password">パスワードを忘れた方</Link>
                </Button>
              </div>
            </div>
          )}
        </CardContent>
        <CardFooter className="flex-col gap-3">
          <Button
            type="submit"
            size="large"
            className="w-full font-noto-sans-jp"
            disabled={isVerifying || code.length !== CODE_LENGTH}
          >
            {isVerifying ? "確認中..." : "確認する"}
          </Button>
          <div className="flex w-full flex-wrap items-center justify-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="font-noto-sans-jp"
              onClick={handleSend}
              disabled={isSending || cooldown > 0}
            >
              <Send className="mr-1 h-4 w-4" />
              {isSending
                ? "送信中..."
                : cooldown > 0
                  ? `確認メールを送り直す（${cooldown}秒後）`
                  : "確認メールを送り直す"}
            </Button>
            {onChangeEmail && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="font-noto-sans-jp"
                onClick={onChangeEmail}
              >
                メールアドレスを変える
              </Button>
            )}
          </div>
        </CardFooter>
      </form>
    </Card>
  );
}
