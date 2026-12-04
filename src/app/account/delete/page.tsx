// src/app/account/delete/page.tsx — アカウント削除（rebono #219）
import { Metadata } from "next";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { checkDeletionEligibility } from "@/lib/account-deletion/check";
import { notifyNeedsSupportOnce } from "@/lib/account-deletion/ops";
import {
  SettingsBackLink,
  SettingsCard,
  SettingsPageLayout,
  SettingsPageTitle,
} from "@/components/common/SettingsPageLayout";
import { DeleteAccountPanel } from "@/components/account/DeleteAccountPanel";

export const metadata: Metadata = {
  title: "アカウントの削除",
  description: "BONOのアカウントと登録情報を削除します",
  robots: { index: false, follow: false },
};

// 課金状態はアクセスのたびに Stripe を読み直す
export const dynamic = "force-dynamic";

// 削除の server action もこのページの関数で動く。確認（Stripe・上限10秒）＋事前確認（Sanity の dryRun 等）＋
// Stripe の後始末（上限30秒）＋削除（DB・Sanity・Storage・auth）の合計に余裕を持たせる。
// 途中で打ち切られると、即時解約だけ済んで削除が終わらないことがある（もう一度押せば続きから消える）
export const maxDuration = 120;

const sectionTitle = "font-noto-sans-jp font-bold text-xl text-text-primary mb-3";

export default async function DeleteAccountPage() {
  const supabase = await createClient();
  const { data: userData } = await supabase.auth.getUser();
  const user = userData.user;
  if (!user) {
    redirect(`/login?reauth=1&redirectTo=${encodeURIComponent("/account/delete")}`);
  }

  const { data: sessionData } = await supabase.auth.getSession();
  const admin = createAdminClient();
  const eligibility = await checkDeletionEligibility({
    admin,
    userId: user.id,
    accessToken: sessionData.session?.access_token ?? null,
  });

  // メールアドレスだけで見つかった Stripe 顧客に解約予約済みの契約がある（本人のものと確かめられない）。
  // 会員にはお問い合わせを案内し、運営にも知らせる（同じ会員は24時間に1回まで）
  if (eligibility.status === "blocked" && eligibility.needsContact) {
    const userId = user.id;
    after(() => notifyNeedsSupportOnce(admin, userId));
  }

  return (
    <SettingsPageLayout>
      <SettingsBackLink href="/account">設定に戻る</SettingsBackLink>
      <SettingsPageTitle>アカウントの削除</SettingsPageTitle>

      <SettingsCard>
        <h2 className={sectionTitle}>削除すると消えるもの</h2>
        <ul className="list-disc pl-5 space-y-1 font-noto-sans-jp text-sm text-text-secondary">
          <li>ログインに使うメールアドレスとパスワード</li>
          <li>プロフィール（名前・アイコン・自己紹介）</li>
          <li>学習の記録、ブックマーク、閲覧履歴</li>
          <li>掲示板のリアクション、通知、通知の設定</li>
          <li>イベントの参加申込</li>
        </ul>

        <h2 className={`${sectionTitle} mt-6`}>削除しても残るもの</h2>
        <ul className="list-disc pl-5 space-y-1 font-noto-sans-jp text-sm text-text-secondary">
          <li>
            掲示板に投稿した質問とコメント。投稿者は「退会したユーザー」と表示され、名前とアイコンは消えます
          </li>
          <li>アウトプットとして提出した内容（メールアドレスとSlack名は消えます）</li>
          <li>過去のお支払いの記録（決済会社Stripeで法令にもとづき保管されます）</li>
        </ul>

        <p className="mt-6 font-noto-sans-jp text-sm text-text-secondary">
          削除は取り消せません。同じメールアドレスで登録し直すと、何も入っていない新しいアカウントになります。
        </p>
      </SettingsCard>

      <DeleteAccountPanel eligibility={eligibility} />
    </SettingsPageLayout>
  );
}
