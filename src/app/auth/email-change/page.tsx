// メールアドレス変更の確認ページ（#388）
// 確認メールのリンク（/auth/confirm?type=email_change）はここに来るだけで、まだ確定しない。
// ボタンを押すと /auth/confirm に POST し、そこで確定する
// （メールのリンクを自動で開く仕組みや、打ち間違いで届いた他人が開いただけで変わらないように）。
import type { Metadata } from "next";
import { Mail } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";

export const metadata: Metadata = {
  title: "メールアドレスの変更の確定",
  robots: { index: false, follow: false },
  // URL に確認用の値が入っているので、外のサイトへ送らない
  referrer: "no-referrer",
};

export default async function EmailChangeConfirmPage({
  searchParams,
}: {
  searchParams: Promise<{ token_hash?: string | string[] }>;
}) {
  const { token_hash } = await searchParams;
  const tokenHash = Array.isArray(token_hash) ? token_hash[0] : token_hash;
  const valid = typeof tokenHash === "string" && tokenHash.length > 0 && tokenHash.length <= 200;

  return (
    <div className="min-h-[70vh] flex items-center justify-center px-4">
      <Card className="w-full max-w-md">
        <CardHeader className="text-center">
          <div className="w-16 h-16 bg-muted rounded-full flex items-center justify-center mx-auto mb-4">
            <Mail className="w-8 h-8 text-foreground" />
          </div>
          {/* ページの主見出しなので h1（CardTitle は h3 のため、同じ見た目で h1 を使う） */}
          <h1 className="text-2xl font-semibold leading-none tracking-tight">
            メールアドレスの変更を確定します
          </h1>
        </CardHeader>
        <CardContent className="space-y-4">
          {valid ? (
            <>
              <p className="text-sm text-muted-foreground">
                下のボタンを押すと、BONOのアカウントのメールアドレスが、この確認メールを受け取ったアドレスに変わります。
              </p>
              <form method="post" action="/auth/confirm">
                <input type="hidden" name="token_hash" value={tokenHash} />
                <Button type="submit" className="w-full">
                  メールアドレスの変更を確定する
                </Button>
              </form>
              <p className="text-xs text-muted-foreground">
                この手続きに心当たりがない場合は、ボタンを押さずにこのページを閉じてください。押さなければ、メールアドレスは変わりません。
              </p>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">
              このリンクは使えません。お手数ですが、アカウント情報の「変更」からもう一度やり直してください。
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
