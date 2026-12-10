// src/components/account/EmailChangeForm.tsx
// メールアドレスの表示と変更（アカウント設定ページ用 — PasswordChangeForm と同じ Dialog 版）（#388）
"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Check, Mail } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { SettingsCard, SettingsField } from "@/components/common/SettingsPageLayout";
import { createClient } from "@/lib/supabase/client";
import {
  type EmailChangeStatus,
  emailChangeErrorMessage,
  normalizeEmail,
  validateNewEmail,
} from "@/lib/email-change";

interface EmailChangeFormProps {
  currentEmail: string;
  /** 確認待ちの新しいアドレス（Supabase の user.new_email） */
  pendingEmail: string | null;
  /** 確認リンクから戻ってきたときの状態（/account?email_change=…） */
  status: EmailChangeStatus | null;
}

const STATUS_MESSAGE: Record<EmailChangeStatus, { tone: "success" | "info" | "error"; text: string }> = {
  done: {
    tone: "success",
    text: "メールアドレスを変更しました。ログイン・お知らせ・お支払いの領収書は、新しいアドレスで届きます。",
  },
  pending_other: {
    tone: "info",
    text: "確認を受け付けました。もう一方のアドレスに届いたメールにもボタンがあれば、それも押すと変更が完了します。",
  },
  error: {
    tone: "error",
    text: "確認のリンクが無効か、有効期限が切れています。お手数ですが、もう一度メールアドレスの変更をやり直してください。",
  },
};

const TONE_CLASS = {
  success: "text-green-600 bg-green-50",
  info: "text-gray-700 bg-gray-50",
  error: "text-red-600 bg-red-50",
} as const;

export function EmailChangeForm({ currentEmail, pendingEmail, status }: EmailChangeFormProps) {
  const router = useRouter();
  const [isOpen, setIsOpen] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 今送った新しいアドレス（送った直後の案内に使う）
  const [sentTo, setSentTo] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (isSubmitting) return;
    setError(null);

    const input = String(new FormData(e.currentTarget).get("newEmail") ?? "");
    const invalid = validateNewEmail(currentEmail, input);
    if (invalid) {
      setError(invalid);
      return;
    }

    setIsSubmitting(true);
    try {
      const supabase = createClient();
      const newEmail = normalizeEmail(input);
      const { error: updateError } = await supabase.auth.updateUser({ email: newEmail });
      if (updateError) {
        setError(emailChangeErrorMessage(updateError));
        return;
      }
      setSentTo(newEmail);
      setIsOpen(false);
      formRef.current?.reset();
      // 確認待ちのアドレスを画面に出すため、サーバー側の表示を取り直す
      router.refresh();
    } catch {
      setError("メールアドレスの変更を受け付けられませんでした。しばらく経ってからもう一度お試しください");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleOpenChange = (open: boolean) => {
    setIsOpen(open);
    if (!open) {
      setError(null);
      formRef.current?.reset();
    }
  };

  const waitingFor = sentTo ?? pendingEmail;
  const statusMessage = status && !sentTo ? STATUS_MESSAGE[status] : null;

  return (
    <>
      <SettingsCard title="基本情報">
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-3">
            <SettingsField label="メールアドレス:">
              <span className="break-all">{currentEmail}</span>
            </SettingsField>
            <Button variant="ghost" size="sm" onClick={() => setIsOpen(true)}>
              変更
            </Button>
          </div>

          {/* 確認リンクから戻ってきたときの案内 */}
          {statusMessage && (
            <div
              role="status"
              className={`p-3 text-sm rounded-md flex items-start gap-2 ${TONE_CLASS[statusMessage.tone]}`}
            >
              {statusMessage.tone === "success" && <Check className="w-4 h-4 mt-0.5 shrink-0" />}
              <span>{statusMessage.text}</span>
            </div>
          )}

          {/* 確認待ち（送った直後・確認の途中） */}
          {waitingFor && status !== "done" && (
            <div role="status" className="p-3 text-sm text-gray-700 bg-gray-50 rounded-md space-y-1">
              <p className="flex items-start gap-2 font-medium">
                <Mail className="w-4 h-4 mt-0.5 shrink-0" />
                <span className="break-all">{waitingFor} への変更を確認待ちです</span>
              </p>
              <p>
                新しいアドレスに確認メールを送りました。そのメールの「メールアドレスの変更を確認する」ボタンを押すと、変更が完了します。
                今のアドレス（<span className="break-all">{currentEmail}</span>）にも、手続きのお知らせが届きます。
              </p>
              <p className="text-xs text-muted-foreground">
                届かないときは、迷惑メールフォルダもご確認ください。それでも届かないときは、もう一度「変更」から送り直せます。
              </p>
            </div>
          )}
        </div>
      </SettingsCard>

      <Dialog open={isOpen} onOpenChange={handleOpenChange}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="font-noto-sans-jp">メールアドレスの変更</DialogTitle>
            <DialogDescription className="font-noto-sans-jp">
              新しいメールアドレスを入力してください。新しいアドレスに届く確認メールのボタンを押すと、変更が完了します。今のアドレスにも、手続きのお知らせが届きます。
            </DialogDescription>
          </DialogHeader>

          <form ref={formRef} onSubmit={handleSubmit} noValidate>
            <div className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="newEmail">新しいメールアドレス</Label>
                <Input
                  id="newEmail"
                  name="newEmail"
                  type="email"
                  autoComplete="email"
                  inputMode="email"
                  placeholder="new@example.com"
                  aria-invalid={error ? true : undefined}
                />
                <p className="text-xs text-muted-foreground">
                  確認が終わるまでは、今のメールアドレスでログインできます。
                </p>
              </div>

              {error && (
                <div role="alert" className="p-3 text-sm text-red-600 bg-red-50 rounded-md">
                  {error}
                </div>
              )}
            </div>

            <div className="mt-6 flex gap-3 justify-end">
              <Button
                type="button"
                variant="ghost"
                onClick={() => handleOpenChange(false)}
                disabled={isSubmitting}
              >
                キャンセル
              </Button>
              <Button type="submit" disabled={isSubmitting}>
                {isSubmitting ? (
                  <>
                    <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                    送信中...
                  </>
                ) : (
                  "確認メールを送る"
                )}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
