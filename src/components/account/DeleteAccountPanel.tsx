// src/components/account/DeleteAccountPanel.tsx — アカウント削除の手続き（rebono #219）
"use client";

import { useState, useTransition } from "react";
import { ExternalLink, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SettingsCard } from "@/components/common/SettingsPageLayout";
import { getCustomerPortalUrl } from "@/lib/services/stripe";
import { deleteAccount } from "@/app/account/delete/actions";
import {
  DELETE_CONFIRM_TEXT,
  type AccountDeletionEligibility,
} from "@/lib/account-deletion/eligibility";

const CONTACT_URL = "https://forms.gle/mC445GwiNUoY9LD3A";
const sectionTitle = "font-noto-sans-jp font-bold text-xl text-text-primary mb-3";
const bodyText = "font-noto-sans-jp text-sm text-text-secondary";

function formatDate(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (isNaN(d.getTime())) return null;
  return d.toLocaleDateString("ja-JP", {
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "Asia/Tokyo",
  });
}

function ContactLink({ children }: { children: React.ReactNode }) {
  return (
    <Button asChild variant="outline">
      <a href={CONTACT_URL} target="_blank" rel="noopener noreferrer">
        {children}
        <ExternalLink className="h-4 w-4" aria-hidden />
      </a>
    </Button>
  );
}

function PortalButton() {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const open = async () => {
    setLoading(true);
    setError(null);
    try {
      window.location.href = await getCustomerPortalUrl();
    } catch {
      setError("解約の画面を開けませんでした。しばらく経ってから、もう一度お試しください。");
      setLoading(false);
    }
  };

  return (
    <div className="space-y-2">
      <Button variant="outline" onClick={open} disabled={loading}>
        {loading && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
        プランを解約する
      </Button>
      {error && (
        <p role="alert" className="font-noto-sans-jp text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

export function DeleteAccountPanel({ eligibility }: { eligibility: AccountDeletionEligibility }) {
  if (eligibility.status === "unknown") {
    return (
      <SettingsCard>
        <h2 className={sectionTitle}>いまは削除できません</h2>
        <p className={`${bodyText} mb-4`}>
          ご契約の状態を確認できませんでした。時間をおいてこのページを開き直すか、お問い合わせください。
        </p>
        <ContactLink>お問い合わせ</ContactLink>
      </SettingsCard>
    );
  }

  if (eligibility.status === "blocked" && eligibility.needsContact) {
    return (
      <SettingsCard>
        <h2 className={sectionTitle}>ご契約の確認が必要です</h2>
        <p className={`${bodyText} mb-4`}>
          このアカウントのメールアドレスに、解約のお手続き済みのご契約が見つかりました。ご本人のご契約かを確認する必要があるため、このページからは削除できません。お手数ですが、お問い合わせください。
        </p>
        <ContactLink>お問い合わせ</ContactLink>
      </SettingsCard>
    );
  }

  if (eligibility.status === "blocked") {
    const endsAt = formatDate(eligibility.endsAt);
    return (
      <SettingsCard>
        <h2 className={sectionTitle}>有料プランのご契約中は削除できません</h2>
        {eligibility.reason === "cancel_scheduled" ? (
          <p className={bodyText}>
            解約のお手続きは済んでいます。
            {endsAt ? `ご利用期間が終わる${endsAt}より後に` : "ご利用期間が終わった後に"}
            、このページから削除できます。
          </p>
        ) : eligibility.reason === "unpaid" ? (
          <>
            <p className={`${bodyText} mb-4`}>
              お支払いの確認が取れていないご契約があります。お手数ですが、お問い合わせください。
            </p>
            <ContactLink>お問い合わせ</ContactLink>
          </>
        ) : (
          <>
            <p className={`${bodyText} mb-4`}>
              先にプランを解約してください。解約のお手続きが済むと、このページから削除できます（残りのご利用期間は無くなり、返金はありません）。
            </p>
            <PortalButton />
          </>
        )}
        <p className={`${bodyText} mt-6`}>
          不正利用が心配など、すぐに止めたい事情があるときはお問い合わせください。
        </p>
      </SettingsCard>
    );
  }

  if (eligibility.status === "cancel_required") {
    return <DeleteAccountForm forfeit={{ endsAt: formatDate(eligibility.endsAt) }} />;
  }

  return <DeleteAccountForm />;
}

/**
 * forfeit: 解約予約済みの人。削除するとプランをその場で解約し、残りの期間は無くなる（返金なし）。
 * 同意のチェックを入れないと削除ボタンを押せない（サーバー側でも同意を確かめる）
 */
function DeleteAccountForm({ forfeit }: { forfeit?: { endsAt: string | null } }) {
  const [confirmText, setConfirmText] = useState("");
  const [agreed, setAgreed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const matched = confirmText.trim() === DELETE_CONFIRM_TEXT;
  const canSubmit = matched && (!forfeit || agreed);

  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit || pending) return;
    setError(null);
    startTransition(async () => {
      try {
        const result = await deleteAccount(confirmText, Boolean(forfeit) && agreed);
        if (result.ok) {
          // 画面に残ったログイン中の情報（ヘッダー等）を捨てるため、router.push ではなくページごと読み直す
          // eslint-disable-next-line @next/next/no-location-assign-relative-destination
          window.location.assign("/goodbye");
          return;
        }
        setError(result.message);
      } catch {
        setError("通信に失敗しました。もう一度お試しください。");
      }
    });
  };

  return (
    <SettingsCard>
      <h2 className={sectionTitle}>アカウントを削除する</h2>
      {forfeit && (
        <div className="mb-6 rounded-lg border border-destructive/40 p-4 space-y-2">
          <p className="font-noto-sans-jp text-sm font-bold text-destructive">
            {forfeit.endsAt
              ? `ご利用期間が${forfeit.endsAt}まで残っています`
              : "ご利用期間が残っています"}
          </p>
          <p className={bodyText}>
            アカウントを削除すると、ご契約中のプランはその場で解約され、
            {forfeit.endsAt ? `${forfeit.endsAt}までの` : ""}
            残りの期間は使えなくなります。残りの期間分の返金はありません。
          </p>
        </div>
      )}
      <form onSubmit={onSubmit} className="space-y-4">
        {forfeit && (
          <div className="flex items-start gap-2">
            <Checkbox
              id="delete-forfeit"
              checked={agreed}
              onCheckedChange={(v) => setAgreed(v === true)}
              disabled={pending}
              className="mt-0.5"
            />
            <Label htmlFor="delete-forfeit" className={`${bodyText} leading-relaxed`}>
              残りのご利用期間が無くなり、返金されないことを理解しました
            </Label>
          </div>
        )}
        <div className="space-y-2">
          <Label htmlFor="delete-confirm" className={bodyText}>
            確認のため「{DELETE_CONFIRM_TEXT}」と入力してください
          </Label>
          <Input
            id="delete-confirm"
            value={confirmText}
            onChange={(e) => setConfirmText(e.target.value)}
            autoComplete="off"
            disabled={pending}
            className="max-w-xs"
          />
        </div>
        {error && (
          <p role="alert" className="font-noto-sans-jp text-sm text-destructive">
            {error}
          </p>
        )}
        <Button type="submit" variant="destructive" disabled={!canSubmit || pending}>
          {pending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
          アカウントを削除する
        </Button>
      </form>
    </SettingsCard>
  );
}
