// src/app/goodbye/page.tsx — アカウント削除の完了（rebono #219）
// /account 配下はログイン必須（proxy）なので、ログアウト後に見せるこのページは外に置く
import { Metadata } from "next";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { SettingsPageLayout, SettingsPageTitle, SettingsCard } from "@/components/common/SettingsPageLayout";

export const metadata: Metadata = {
  title: "アカウントを削除しました",
  robots: { index: false, follow: false },
};

export default function GoodbyePage() {
  return (
    <SettingsPageLayout>
      <SettingsPageTitle>アカウントを削除しました</SettingsPageTitle>
      <SettingsCard>
        <p className="font-noto-sans-jp text-sm text-text-secondary mb-4">
          これまでBONOをご利用いただき、ありがとうございました。アカウントと登録情報を削除し、ログアウトしました。
        </p>
        <Button asChild variant="outline">
          <Link href="/">トップへ戻る</Link>
        </Button>
      </SettingsCard>
    </SettingsPageLayout>
  );
}
