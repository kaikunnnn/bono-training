"use client";

import React, { useEffect, useRef } from "react";
import { cn } from "@/lib/utils";
import { Sparkles } from "lucide-react";
import { MenuIcons } from "@/components/layout/Sidebar/icons";

/** タブの種類 — 記事はガイドに統合済 */
export type SearchTab = "ai" | "all" | "lesson" | "guide";

interface SearchTabsProps {
  tab: SearchTab;
  onTabChange: (tab: SearchTab) => void;
  className?: string;
}

const SearchTabs: React.FC<SearchTabsProps> = ({
  tab,
  onTabChange,
  className,
}) => {
  const tabs: { id: SearchTab; label: string; icon?: React.ReactNode }[] = [
    {
      id: "ai",
      label: "AIに聞く",
      icon: <Sparkles className="w-3.5 h-3.5 shrink-0" />,
    },
    { id: "all", label: "すべて" },
    {
      id: "lesson",
      label: "レッスン",
      icon: <MenuIcons.lesson size={14} color="currentColor" variant="Outline" className="shrink-0" />,
    },
    {
      id: "guide",
      label: "コンテンツ",
      icon: <MenuIcons.guide size={14} color="currentColor" variant="Outline" className="shrink-0" />,
    },
  ];

  const listRef = useRef<HTMLDivElement>(null);

  // 選択中のタブが横スクロールの外に隠れていたら、見える位置まで横にだけ動かす
  // （scrollIntoView はページ全体も縦に動かすので使わない）
  useEffect(() => {
    const list = listRef.current;
    const active = list?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!list || !active) return;
    const left = active.offsetLeft;
    const right = left + active.offsetWidth;
    if (left < list.scrollLeft) list.scrollLeft = left;
    else if (right > list.scrollLeft + list.clientWidth)
      list.scrollLeft = right - list.clientWidth;
  }, [tab]);

  // スマホ幅では 4 タブが横に収まらないため、折り返さずに横スクロールさせる。
  // スクロール領域では下にはみ出す線が切れるので、下線は border ではなく内側の影で描き、
  // 選択中の線はボタンの内側（bottom-0）に重ねる。
  return (
    <div
      ref={listRef}
      role="tablist"
      className={cn(
        "relative flex items-center gap-0 sm:gap-1 overflow-x-auto shadow-[inset_0_-1px_0_var(--color-gray-200)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
        className
      )}
    >
      {tabs.map((t) => {
        const isActive = tab === t.id;
        return (
          <button
            key={t.id}
            role="tab"
            aria-selected={isActive}
            onClick={() => onTabChange(t.id)}
            className={cn(
              "relative inline-flex shrink-0 items-center gap-1 sm:gap-1.5 whitespace-nowrap px-2 sm:px-4 pt-2 pb-[10px] text-sm font-medium tracking-tight transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              isActive
                ? "text-black"
                : "text-gray-500 hover:text-gray-900"
            )}
          >
            {t.icon}
            {t.label}
            {isActive && (
              <span className="absolute left-0 right-0 bottom-0 h-px bg-black" />
            )}
          </button>
        );
      })}
    </div>
  );
};

export default SearchTabs;
