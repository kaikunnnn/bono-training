import { Check } from "lucide-react";
import { cn } from "@/lib/utils";
import { getSignupPlanLabel, type SignupPlanIntent } from "@/lib/pricing/intent";

const STEPS = ["アカウント作成", "お支払い"] as const;

/**
 * 料金ページでプランを選んで来た人にだけ、登録画面の見出しの下に出す。
 * 登録後に決済画面へ移る間の画面（CheckoutRedirectScreen）でも currentStep=1 で使う。
 * - ステップ表示（① アカウント作成 → ② お支払い）
 * - 選んだプランの帯（金額・変更リンクは置かない）
 */
export function SignupPlanSummary({
  intent,
  currentStep = 0,
}: {
  intent: SignupPlanIntent;
  /** 今の段（0=アカウント作成＝登録画面、1=お支払い＝決済画面へ移動中） */
  currentStep?: 0 | 1;
}) {
  return (
    <div className="space-y-4 font-noto-sans-jp">
      <ol className="flex items-center gap-2 text-sm whitespace-nowrap">
        {STEPS.map((label, i) => {
          const isCurrent = i === currentStep;
          const isDone = i < currentStep;
          return (
            <li
              key={label}
              aria-current={isCurrent ? "step" : undefined}
              className="flex items-center gap-2"
            >
              {i > 0 && (
                <span aria-hidden="true" className="font-bold text-muted-foreground">
                  →
                </span>
              )}
              <span
                aria-hidden="true"
                className={cn(
                  "flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold",
                  isCurrent
                    ? "bg-cta-primary-bg text-primary-foreground"
                    : isDone
                      ? "bg-muted text-text-primary"
                      : "border border-border text-muted-foreground",
                )}
              >
                {isDone ? <Check className="h-3.5 w-3.5" strokeWidth={3} /> : i + 1}
              </span>
              <span
                className={cn(
                  isCurrent ? "font-bold text-text-primary" : "text-muted-foreground",
                )}
              >
                {label}
              </span>
            </li>
          );
        })}
      </ol>

      <div className="flex items-center gap-3 rounded-2xl border bg-card px-4 py-3 whitespace-nowrap">
        <span className="text-xs text-muted-foreground">選んだプラン</span>
        <span className="text-sm font-bold text-text-primary">
          {getSignupPlanLabel(intent)}
        </span>
      </div>
    </div>
  );
}
