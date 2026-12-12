/**
 * 入会直後の画面に1問だけ出す「BONOを最初に知ったのはどこですか？」（rebono issue #389 / 項目59）
 *
 * - 選ぶだけ。必須にしない（選ばずに主CTAで先へ進める）
 * - 選んだ瞬間に保存する（主CTAの画面遷移で送信が切れないよう keepalive）。選び直しは上書き
 * - 出すかどうか・並び順は親（/subscription/success）が API で決めて渡す
 */

"use client";

import React, { useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  firstHeardLabel,
  type FirstHeardAnswer,
} from "@/lib/acquisition/first-heard-utils";

export function FirstHeardQuestion({ order }: { order: FirstHeardAnswer[] }) {
  const [selected, setSelected] = useState<FirstHeardAnswer | null>(null);

  const choose = (answer: FirstHeardAnswer) => {
    if (answer === selected) return;
    setSelected(answer);
    fetch("/api/acquisition/first-heard", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "answer", answer }),
      keepalive: true,
    }).catch(() => {
      // 保存の失敗は画面に出さない（任意の質問のため）
    });
  };

  return (
    <section
      aria-labelledby="first-heard-question"
      className="rounded-[20px] border border-gray-200/60 bg-white/60 px-5 py-4"
    >
      <p className="text-xs text-text-primary/60 font-noto-sans-jp">
        よければ1つだけ教えてください
      </p>
      <h2
        id="first-heard-question"
        className="pt-1 text-sm font-bold text-text-primary font-noto-sans-jp leading-relaxed"
      >
        BONOを最初に知ったのはどこですか？
      </h2>
      <div
        role="radiogroup"
        aria-labelledby="first-heard-question"
        className="flex flex-wrap gap-2 pt-3"
      >
        {order.map((key) => {
          const active = selected === key;
          return (
            <Button
              key={key}
              type="button"
              role="radio"
              aria-checked={active}
              variant={active ? "default" : "outline"}
              size="sm"
              onClick={() => choose(key)}
              className={cn("h-8 rounded-full px-3.5 text-[13px]", !active && "font-medium")}
            >
              {firstHeardLabel(key)}
            </Button>
          );
        })}
      </div>
      <p
        className="pt-3 text-xs text-text-primary/60 font-noto-sans-jp"
        aria-live="polite"
      >
        {selected ? "ありがとうございます！" : "答えずに進んでも大丈夫です"}
      </p>
    </section>
  );
}
