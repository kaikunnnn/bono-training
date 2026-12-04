/**
 * カリキュラム - レッスンコンテンツアイテム
 *
 * Figma: PRD🏠_Roadmap_2026 node-id 1-8447
 */

import { IntentPrefetchLink } from "@/components/common/IntentPrefetchLink";
import Image from "next/image";
import { ChevronRight, BookOpen } from "lucide-react";
import type { SanityReferenceContent } from "@/types/sanity-roadmap";

interface LessonContentItemProps {
  /** タイトルの見出しレベル（#236: セクション見出し h4 の有無で h5 / h4 を切り替える） */
  headingLevel?: "h4" | "h5";
  /** コンテンツデータ */
  content: SanityReferenceContent;
}

export default function LessonContentItem({
  content,
  headingLevel = "h5",
}: LessonContentItemProps) {
  const TitleTag = headingLevel;
  // slugが存在しない場合はフォールバック
  const slugValue = content.slug?.current || content._id || "";
  const lessonUrl = `/lessons/${slugValue}`;
  // レッスンはiconImageUrlを優先的に使用
  const imageUrl = content.iconImageUrl || content.thumbnailUrl;

  return (
    <IntentPrefetchLink
      href={lessonUrl}
      className="group flex items-center gap-4 p-4 sm:gap-6 sm:p-6 bg-white rounded-2xl border-2 border-gray-200 hover:border-gray-400 shadow-[0_1px_24px_rgba(0,0,0,0.08)] hover:shadow-[0_4px_32px_rgba(0,0,0,0.12)] will-change-transform"
      style={{ transition: 'transform 0.2s ease, box-shadow 0.2s ease, border-color 0.2s ease' }}
    >
      {/* アイコン画像 - 右側のみ角丸（スマホ幅では小さくして文字の幅を確保する） */}
      <div className="relative flex-shrink-0 w-[72px] h-[108px] sm:w-[106px] sm:h-[160px] overflow-hidden rounded-r-lg shadow-[0_1px_24px_rgba(0,0,0,0.16)]">
        {imageUrl ? (
          <Image
            src={imageUrl}
            alt={content.title}
            fill
            sizes="106px"
            className="object-cover"
            unoptimized
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center bg-gradient-to-br from-gray-100 to-gray-200">
            <BookOpen className="w-10 h-10 text-gray-400" />
          </div>
        )}
      </div>

      {/* コンテンツ情報 */}
      <div className="flex-1 min-w-0 space-y-3 sm:space-y-5">
        {/* ラベル + タイトル */}
        <div className="space-y-1">
          <p className="text-[10px] font-bold text-text-muted">レッスン</p>
          <TitleTag className="[word-break:auto-phrase] text-base font-bold text-text-primary leading-[1.4] group-hover:text-primary transition-colors">
            {content.title}
          </TitleTag>
        </div>

        {/* 区切り線 */}
        <div className="border-t border-gray-200" />

        {/* 説明 */}
        {content.description && (
          <p className="text-sm sm:text-base text-text-muted leading-[1.5] sm:leading-[1.4] line-clamp-3 sm:line-clamp-2">
            {content.description}
          </p>
        )}
      </div>

      {/* 矢印アイコン（スマホ幅では本文の幅を確保するため非表示。カード全体がリンクなので押せる範囲は変わらない） */}
      <div className="hidden sm:block flex-shrink-0">
        <div className="w-8 h-8 flex items-center justify-center rounded-full border border-gray-200 group-hover:border-gray-300 group-hover:bg-gray-50 transition-colors">
          <ChevronRight className="w-4 h-4 text-gray-400 group-hover:text-gray-600 transition-[transform,color] duration-200 group-hover:translate-x-0.5" />
        </div>
      </div>
    </IntentPrefetchLink>
  );
}
