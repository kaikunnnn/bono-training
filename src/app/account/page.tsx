// src/app/account/page.tsx — mainのスタイルに準拠
import { Metadata } from "next";
import Link from "next/link";
import { withEmailFrom } from "@/lib/top-redirect";
import { redirect } from "next/navigation";
import { UserRound, Bell } from "lucide-react";
import { getCurrentUser, getSubscriptionStatus } from "@/lib/subscription";
import { Button } from "@/components/ui/button";
import SubscriptionInfo from "@/components/account/SubscriptionInfo";
import { PasswordChangeForm } from "@/components/account/PasswordChangeForm";
import { LogoutButton } from "@/components/account/LogoutButton";
import { EmailChangeForm } from "@/components/account/EmailChangeForm";
import { parseEmailChangeStatus } from "@/lib/email-change";
import { SlackLinkSettingsCard } from "@/components/account/SlackLinkSettingsCard";
import { loadSlackLinkState } from "@/lib/slack-member-sync/slack-link-state";
import {
  SettingsPageLayout,
  SettingsPageTitle,
  SettingsCard,
} from "@/components/common/SettingsPageLayout";

export const metadata: Metadata = {
  title: "アカウント情報",
  description: "アカウント情報とサブスクリプション管理",
};

export default async function AccountPage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string | string[]; email_change?: string | string[] }>;
}) {
  const [user, { from, email_change }] = await Promise.all([getCurrentUser(), searchParams]);

  if (!user) {
    // メールの印は戻り先に付けて、ログイン後に email_click を残す
    redirect(`/login?reauth=1&redirectTo=${encodeURIComponent(withEmailFrom("/account", from))}`);
  }

  // Slack の判定は off / dry_run なら設定の1回で終わる。課金状況の取得と並べて待つ
  const [subscription, slackState] = await Promise.all([
    getSubscriptionStatus(),
    loadSlackLinkState(user.id),
  ]);

  return (
    <SettingsPageLayout>
      <SettingsPageTitle>アカウント情報</SettingsPageTitle>

      {/* 基本情報（メールアドレスの表示と変更 #388） */}
      <EmailChangeForm
        currentEmail={user.email ?? ""}
        pendingEmail={user.new_email ?? null}
        status={parseEmailChangeStatus(email_change)}
      />

      {/* プロフィール編集への導線（マイページと同じ /profile へ） */}
      <SettingsCard title="プロフィール">
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">
            掲示板やコメントで表示される名前・アイコンを編集できます。
          </p>
          <Button asChild variant="outline">
            <Link href="/profile">
              <UserRound className="h-4 w-4" />
              プロフィールを編集
            </Link>
          </Button>
        </div>
      </SettingsCard>

      {/* 通知設定への導線 */}
      <SettingsCard title="通知">
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">
            コメントやリアクションの通知と、BONOからのお知らせメールを、オン/オフできます。
          </p>
          <Button asChild variant="outline">
            <Link href="/account/notifications">
              <Bell className="h-4 w-4" />
              通知設定を変更
            </Link>
          </Button>
        </div>
      </SettingsCard>

      {/* Slack とのつながり（#263）。課金中で未接続ならつなぐ導線、つながっていればその旨。ほかは出さない */}
      {(slackState === "show" || slackState === "linked") && (
        <SlackLinkSettingsCard state={slackState} />
      )}

      {/* サブスクリプション情報 */}
      <div className="mb-6">
        <SubscriptionInfo
          planType={subscription.planType}
          duration={subscription.duration}
          isSubscribed={subscription.isSubscribed}
          cancelAtPeriodEnd={subscription.cancelAtPeriodEnd}
          cancelAt={subscription.cancelAt}
          renewalDate={subscription.renewalDate}
        />
      </div>

      {/* パスワード変更 */}
      <PasswordChangeForm />

      {/* ログアウト */}
      <SettingsCard title="ログアウト">
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">
            このアカウントからログアウトします。
          </p>
          <LogoutButton />
        </div>
      </SettingsCard>
    </SettingsPageLayout>
  );
}
