"use client";

import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Loader2, Check, Lock, AlertCircle } from "lucide-react";
import { createBrowserClient } from "@supabase/ssr";
import { translateAuthError } from "@/lib/auth-error-messages";
import { sanitizeRedirect } from "@/lib/safe-redirect";
import {
  PASSWORD_MIN_LENGTH,
  PASSWORD_MIN_LENGTH_LABEL,
  PASSWORD_TOO_SHORT_MESSAGE,
  isPasswordLongEnough,
} from "@/lib/auth-password";

interface UpdatePasswordFormProps {
  /** confirm: メールの確認のあと、安全のためにパスワードを設定し直してもらう時（#385） */
  reason?: "confirm" | null;
  /** 設定が済んだあとの行き先（内部パスだけ。既定はマイページ） */
  next?: string | null;
}

export function UpdatePasswordForm({ reason = null, next = null }: UpdatePasswordFormProps) {
  const destination = next ? sanitizeRedirect(next) : "/mypage";
  const router = useRouter();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const [sessionMissing, setSessionMissing] = useState(false);

  useEffect(() => {
    const supabase = createBrowserClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
    );
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (!session) {
        setSessionMissing(true);
      }
    });
  }, []);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setIsSubmitting(true);
    setError(null);

    const formData = new FormData(e.currentTarget);
    const password = formData.get("password") as string;
    const confirmPassword = formData.get("confirmPassword") as string;

    if (password !== confirmPassword) {
      setError("パスワードが一致しません");
      setIsSubmitting(false);
      return;
    }

    if (!isPasswordLongEnough(password)) {
      setError(PASSWORD_TOO_SHORT_MESSAGE);
      setIsSubmitting(false);
      return;
    }

    const supabase = createBrowserClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
    );

    const { error: updateError } = await supabase.auth.updateUser({
      password,
    });

    if (updateError) {
      setError(translateAuthError(updateError.message));
      setIsSubmitting(false);
      return;
    }

    // パスワード更新成功後、移行ユーザーフラグを削除
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (session?.access_token) {
        await fetch(
          `${process.env.NEXT_PUBLIC_SUPABASE_URL}/functions/v1/clear-migrated-flag`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${session.access_token}`,
            },
          }
        );
      }
    } catch (e) {
      // フラグ削除失敗はパスワード更新自体に影響しないので無視
      console.warn("Failed to clear migrated flag:", e);
    }

    setSuccess(true);
    setTimeout(() => {
      router.push(destination);
    }, 2000);
  };

  if (sessionMissing) {
    return (
      <div className="min-h-[70vh] flex items-center justify-center px-4">
        <Card className="w-full max-w-md">
          <CardHeader className="text-center">
            <div className="w-16 h-16 bg-orange-100 rounded-full flex items-center justify-center mx-auto mb-4">
              <AlertCircle className="w-8 h-8 text-orange-600" />
            </div>
            <CardTitle>セッションが見つかりません</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4 text-center">
            <p className="text-sm text-muted-foreground">
              パスワード設定を行うには、再度確認コードを取得してください。
            </p>
            <Button asChild className="w-full">
              <Link href="/forgot-password">確認コードを取得する</Link>
            </Button>
            <Link
              href="/login"
              className="text-sm text-muted-foreground hover:underline block"
            >
              ログインページに戻る
            </Link>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (success) {
    return (
      <div className="min-h-[70vh] flex items-center justify-center px-4">
        <Card className="w-full max-w-md">
          <CardHeader className="text-center">
            <div className="w-16 h-16 bg-green-100 rounded-full flex items-center justify-center mx-auto mb-4">
              <Check className="w-8 h-8 text-green-600" />
            </div>
            <CardTitle>パスワードを更新しました</CardTitle>
          </CardHeader>
          <CardContent className="text-center">
            <p className="text-muted-foreground">
              {destination === "/mypage" ? "マイページにリダイレクトします..." : "元の画面に戻ります..."}
            </p>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="min-h-[70vh] flex items-center justify-center px-4">
      <Card className="w-full max-w-md">
        <CardHeader>
          <div className="w-12 h-12 bg-primary/10 rounded-lg flex items-center justify-center mb-4">
            <Lock className="w-6 h-6 text-primary" />
          </div>
          <CardTitle>新しいパスワードを設定</CardTitle>
          <p className="text-sm text-muted-foreground">
            {reason === "confirm"
              ? "メールアドレスの確認ができました。安全のため、このアカウントで使う新しいパスワードを設定してください。"
              : "新しいパスワードを入力してください"}
          </p>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="password">新しいパスワード</Label>
              <Input
                id="password"
                name="password"
                type="password"
                placeholder={PASSWORD_MIN_LENGTH_LABEL}
                required
                minLength={PASSWORD_MIN_LENGTH}
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="confirmPassword">パスワード（確認）</Label>
              <Input
                id="confirmPassword"
                name="confirmPassword"
                type="password"
                placeholder="パスワードを再入力"
                required
                minLength={PASSWORD_MIN_LENGTH}
              />
            </div>

            {error && (
              <div className="p-3 text-sm text-red-600 bg-red-50 rounded-md">
                {error}
              </div>
            )}

            <Button type="submit" className="w-full" disabled={isSubmitting}>
              {isSubmitting ? (
                <>
                  <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                  更新中...
                </>
              ) : (
                "パスワードを更新"
              )}
            </Button>
          </form>

          <div className="mt-4 text-center">
            <Link
              href="/login"
              className="text-sm text-muted-foreground hover:underline"
            >
              ログインページに戻る
            </Link>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
