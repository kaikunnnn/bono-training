/**
 * 価格ブロック（/plan準拠）。プランカード内で価格表示を担う独立部品。
 * 全数値は getPlanPriceView（AVAILABLE_PLANS 由来）で算出済みの PlanPriceView を受け取る。
 * 価格リテラルはここに書かない。
 *
 * 移植元: src/app/dev/pricing/PlanCards.tsx の CardPriceBlock を独立部品化。
 */

import { formatYen, type PlanPriceView } from "@/lib/pricing/price";

interface PriceBlockProps {
  view: PlanPriceView;
}

export function PriceBlock({ view }: PriceBlockProps) {
  if (view.duration === 3) {
    return (
      <div className="space-y-1">
        <div className="flex items-baseline gap-1">
          <span className="text-3xl font-bold text-foreground">
            {formatYen(view.monthly3m)}
          </span>
          <span className="text-sm text-muted-foreground">
            /月(3ヶ月継続)
          </span>
          <span className="ml-1 text-xs text-muted-foreground">税込</span>
        </div>
        {/* お得額は「月あたり(1ヶ月−3ヶ月)」の1つだけ出す（大きい数字と単位をそろえる）。
            /plan の「¥1,199」は旧価格の名残で価格差(¥2,000)と不一致だったため、定数算出値を正とする。 */}
        <p className="text-sm text-muted-foreground">
          <span className="line-through">{formatYen(view.monthly1m)}</span>{" "}
          <span className="font-bold text-text-success">
            約{formatYen(view.savingsPerMonth)}/月 お得
          </span>
        </p>
        {/* 3ヶ月の合計（実際に払う額）。決済画面で初めて合計を見てやめる人が多かったため、
            料金ページで先に見せる（12月タスク3-2・オーナー決定 2026-12-02 案A-1）。
            旧「（3ヶ月で¥3,000）」は節約額で、お得表示が2つになり分かりにくかったため置き換え。 */}
        <p className="text-sm text-foreground">
          3ヶ月分{" "}
          <span className="font-bold">{formatYen(view.total3m)}</span>{" "}
          をまとめてお支払い
        </p>
      </div>
    );
  }

  // 毎月払い（1ヶ月）
  return (
    <div className="flex items-baseline gap-1">
      <span className="text-3xl font-bold text-foreground">
        {formatYen(view.monthly1m)}
      </span>
      <span className="text-sm text-muted-foreground">/月</span>
      <span className="ml-1 text-xs text-muted-foreground">税込</span>
    </div>
  );
}
