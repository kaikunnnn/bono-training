"use client";

import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SignupPlanSummary } from "@/components/auth/SignupPlanSummary";
import type { SignupPlanIntent } from "@/lib/pricing/intent";

export type CheckoutRedirectStatus = "redirecting" | "error" | "restored";

interface Props {
  intent: SignupPlanIntent;
  status: CheckoutRedirectStatus;
  /** error / restored のときの文言 */
  message?: string | null;
  onRetry: () => void;
  onBack: () => void;
}

/**
 * 登録直後、料金ページに戻ってから Stripe の決済画面を開くまでの間に、料金ページの代わりに出す画面。
 * 以前は1〜2秒料金ページがそのまま見え、「あれ？」となっていた（オーナー実機テスト 2026-12-02）。
 * 決済画面を開けなかったときは、何も出ずに止まっていた（268-C Q2）ので、理由ともう一度のボタンを出す。
 */
export function CheckoutRedirectScreen({ intent, status, message, onRetry, onBack }: Props) {
  return (
    <div className="container max-w-md mx-auto py-10 font-noto-sans-jp" aria-live="polite">
      <h1 className="text-2xl font-bold mb-6 text-text-primary">BONOをはじめよう</h1>
      <SignupPlanSummary intent={intent} currentStep={1} />

      <div className="mt-8 rounded-3xl border bg-card px-6 py-10 text-center">
        {status === "redirecting" && (
          <>
            <Loader2 className="mx-auto h-6 w-6 animate-spin text-muted-foreground" aria-hidden="true" />
            <p className="mt-4 text-base font-bold text-text-primary">お支払い画面に移動しています…</p>
            <p className="mt-2 text-xs text-muted-foreground">
              {/* 折り返すときは文の切れ目で */}
              <span className="inline-block">アカウントの作成は完了しました。</span>
              <span className="inline-block">このままお待ちください</span>
            </p>
          </>
        )}
        {status === "error" && (
          <>
            <p className="text-base font-bold text-text-primary">お支払い画面を開けませんでした</p>
            <p className="mt-2 text-xs text-muted-foreground">
              <span className="inline-block">アカウントは作成済みです。</span>
              <span className="inline-block">もう一度お試しください</span>
            </p>
            {message && <p className="mt-2 text-xs text-destructive">{message}</p>}
            <Button type="button" size="large" className="mt-6 w-full" onClick={onRetry}>
              もう一度お支払い画面を開く
            </Button>
            <button
              type="button"
              onClick={onBack}
              className="mt-4 text-xs text-muted-foreground underline underline-offset-4"
            >
              料金プランに戻る
            </button>
          </>
        )}
        {status === "restored" && (
          <>
            <p className="text-sm text-text-primary">{message}</p>
            <Button type="button" size="large" className="mt-6 w-full" onClick={onBack}>
              料金プランに戻る
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
