import type { Metadata } from "next";
import Link from "next/link";
import { MailCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter } from "@/components/ui/card";
import { sanitizeRedirect } from "@/lib/safe-redirect";

export const metadata: Metadata = {
  title: "メールアドレスの確認",
  robots: { index: false, follow: false },
};

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

function first(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

/**
 * メールのリンクを開いた人に「確認する」ボタンだけを出す画面（rebono #385）。
 * リンクを開いただけ（GET）では確認しない。メールの自動チェックが先にリンクを開いても、
 * 本人がボタンを押す（POST /auth/confirm）まで確認は済まない。
 */
export default async function VerifyEmailPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const tokenHash = first(params.token_hash);
  const type = first(params.type);
  const next = sanitizeRedirect(first(params.next) || null);
  const isRecovery = type === "recovery";

  if (!tokenHash || !type) {
    return (
      <div className="container max-w-md mx-auto py-10">
        <h1 className="text-2xl font-bold mb-6 font-noto-sans-jp text-text-primary">
          メールのリンクを確かめられませんでした
        </h1>
        <p className="text-sm text-muted-foreground font-noto-sans-jp mb-6">
          リンクが途中で切れている可能性があります。メールのボタンからもう一度開くか、ログインしてください。
        </p>
        <Button asChild size="large" className="w-full font-noto-sans-jp">
          <Link href="/login">ログインへ</Link>
        </Button>
      </div>
    );
  }

  return (
    <div className="container max-w-md mx-auto py-10">
      <h1 className="text-2xl font-bold mb-6 font-noto-sans-jp text-text-primary">
        {isRecovery ? "パスワードの再設定" : "メールアドレスの確認"}
      </h1>
      <Card className="rounded-3xl">
        <form method="post" action="/auth/confirm">
          <input type="hidden" name="token_hash" value={tokenHash} />
          <input type="hidden" name="type" value={type} />
          <input type="hidden" name="next" value={next} />
          <CardContent className="pt-6">
            <div className="flex items-start gap-3">
              <MailCheck className="h-5 w-5 mt-0.5 shrink-0 text-muted-foreground" aria-hidden />
              <p className="text-sm text-muted-foreground font-noto-sans-jp">
                {isRecovery
                  ? "下のボタンを押すと、新しいパスワードを設定する画面に進みます。"
                  : "下のボタンを押すと、メールアドレスの確認が済んで登録が完了します。"}
              </p>
            </div>
          </CardContent>
          <CardFooter>
            <Button type="submit" size="large" className="w-full font-noto-sans-jp">
              {isRecovery ? "パスワードの再設定へ進む" : "メールアドレスを確認する"}
            </Button>
          </CardFooter>
        </form>
      </Card>
      <p className="text-center mt-6 text-xs text-muted-foreground font-noto-sans-jp">
        このメールに心当たりがない場合は、ボタンを押さずにこの画面を閉じてください。
      </p>
    </div>
  );
}
