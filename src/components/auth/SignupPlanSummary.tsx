import { cn } from "@/lib/utils";
import { getSignupPlanLabel, type SignupPlanIntent } from "@/lib/pricing/intent";

const STEPS = ["アカウント作成", "お支払い"] as const;
/** 登録画面は1段目（アカウント作成） */
const CURRENT_STEP = 0;

/**
 * 料金ページでプランを選んで来た人にだけ、登録画面の見出しの下に出す。
 * - ステップ表示（① アカウント作成 → ② お支払い）
 * - 選んだプランの帯（金額・変更リンクは置かない）
 */
export function SignupPlanSummary({ intent }: { intent: SignupPlanIntent }) {
  return (
    <div className="space-y-4 font-noto-sans-jp">
      <ol className="flex items-center gap-2 text-sm whitespace-nowrap">
        {STEPS.map((label, i) => {
          const isCurrent = i === CURRENT_STEP;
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
                    : "border border-border text-muted-foreground",
                )}
              >
                {i + 1}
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
