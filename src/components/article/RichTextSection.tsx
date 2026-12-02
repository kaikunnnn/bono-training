// Server Component。PortableText の描画はサーバー側で行い @portabletext/react を
// クライアントバンドルから外す。唯一のインタラクティブ要素 ContentPreviewOverlay は
// それ自身が "use client" の子コンポーネントなので Server から描画してOK。
import { PortableText, PortableTextComponents } from "@portabletext/react";
import { PortableTextBlock } from "@portabletext/types";
import Link from "next/link";
import Image from "next/image";
import React from "react";
import ContentPreviewOverlay from "@/components/premium/ContentPreviewOverlay";
import { CommunityJoinLink } from "@/components/analytics/CommunityJoinLink";
// meta description（会員限定記事）と同じ「非会員に見える先頭ブロック数」を共有する
import { PREMIUM_PREVIEW_BLOCK_COUNT } from "@/lib/seo/articleDescription";
import { PAYWALLED_CONTENT_CLASS } from "@/lib/seo/indexablePremium";
import { ArticleReadTracker } from "@/components/article/ArticleReadTracker";
import type { ArticleReadTracking } from "@/lib/activity-client";
// 質問ページと同じ「文字の中の http/https URL を見つける」純粋関数（#376）
import { linkifyText } from "@/lib/questions/linkify";

/** Slack ワークスペースへの招待リンク（join.slack.com）か */
function isSlackInviteUrl(href: string): boolean {
  return href.startsWith("https://join.slack.com/");
}

const LINK_CLASS =
  "text-text-link underline hover:text-text-link-hover transition-colors [overflow-wrap:anywhere]";

/**
 * 本文の段落・引用・箇条書きで、リンクの印（link マーク）なしに文字で書かれた URL を
 * 表示のときにリンクにする（#376。Sanity の記事を1本ずつ書き換えずに済ませるため）。
 * 太字やリンクの印が付いた所は React 要素として渡ってくるので触らない（文字の所だけ変換）。
 */
function linkifyChildren(children: React.ReactNode): React.ReactNode {
  if (typeof children === "string") return linkifyString(children);
  if (Array.isArray(children)) {
    return children.map((child, i) =>
      typeof child === "string" ? <React.Fragment key={`lk-${i}`}>{linkifyString(child)}</React.Fragment> : child
    );
  }
  return children;
}

function linkifyString(text: string): React.ReactNode {
  const segments = linkifyText(text);
  if (segments.length === 1 && segments[0].type === "text") return segments[0].value;
  return segments.map((seg, i) =>
    seg.type === "link" ? (
      <a key={i} href={seg.href} target="_blank" rel="noopener noreferrer" className={LINK_CLASS}>
        {seg.label}
      </a>
    ) : (
      <React.Fragment key={i}>{seg.value}</React.Fragment>
    )
  );
}

interface RichTextSectionProps {
  content: PortableTextBlock[];
  isPremium?: boolean;
  hasAccess?: boolean;
  isLoggedIn?: boolean;
  /** ログイン後のリダイレクト先（ゲートUI用） */
  redirectTo?: string;
  previewBlockCount?: number; // プレビューで表示するブロック数（デフォルト: 3）
  afterContent?: React.ReactNode;
  /**
   * 検索に戻す会員限定記事を確認済み Googlebot へ全文で返すとき（#236）:
   * 先頭この数のブロックを無料部分、残りを有料部分として `.paywalled-content` で囲む。
   * JSON-LD の hasPart.cssSelector と対応する。会員・通常の表示では渡さない
   */
  paywalledFrom?: number;
  /** 外側の白カード（bg-white / rounded / shadow / padding）を外す。デフォルト false */
  bare?: boolean;
  /**
   * #262「記事を読んだ」の計測。渡したときだけ本文を ArticleReadTracker（同じ div）で包む。
   * 本文を全部見られる人（/contents/[slug] の hasAccess）だけに渡す
   */
  readTracking?: ArticleReadTracking;
}

/**
 * 見出しテキストからIDを生成するヘルパー関数
 */
const generateHeadingId = (
  children: React.ReactNode,
  key: string
): string => {
  const text =
    typeof children === "string"
      ? children
      : Array.isArray(children)
      ? children
          .map((child) =>
            typeof child === "string"
              ? child
              : (child as { props?: { text?: string } })?.props?.text || ""
          )
          .join("")
      : "";

  return `heading-${key}-${text
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^\w\u3040-\u309f\u30a0-\u30ff\u4e00-\u9faf-]/g, "")}`;
};

/**
 * RichTextSection コンポーネント
 * Sanity Portable Text を HTML にレンダリング
 *
 * 対応書式（VitePress準拠 + note.comレスポンシブ）:
 * - H2: 24px(desktop) / 22px(mobile), SemiBold, lh:32px, #101828, font:M PLUS Rounded 1c
 * - H3: 20px(desktop) / 18px(mobile), SemiBold, lh:28px, #101828, font:M PLUS Rounded 1c
 * - H4: 18px(desktop) / 16px(mobile), SemiBold, lh:24px, #101828, font:M PLUS Rounded 1c
 * - 段落 (Paragraph): 18px(desktop) / 16px(mobile), lh:200%, letter-spacing:3%, #364153, font:Noto Sans JP
 * - Blockquote (引用): 18px(desktop) / 16px(mobile), lh:200%, 左ボーダー、薄いグレー背景, font:Noto Sans JP
 * - リストアイテム: 18px(desktop) / 16px(mobile), lh:200%, letter-spacing:3%, font:Noto Sans JP
 * - 箇条書きリスト (Bullet List): ● マーカー、21.5px インデント
 * - 番号付きリスト (Numbered List): 1. マーカー、21.5px インデント
 * - 太字 (Strong)、斜体 (Em)、コード (Code)
 * - リンク (Link): 青色、アンダーライン、新規タブで開く
 * - 画像 (Image): レスポンシブ、キャプション対応
 */
const RichTextSection = ({
  content,
  isPremium = false,
  hasAccess = true,
  isLoggedIn = false,
  redirectTo,
  previewBlockCount = PREMIUM_PREVIEW_BLOCK_COUNT,
  afterContent,
  paywalledFrom,
  bare = false,
  readTracking,
}: RichTextSectionProps) => {
  const textContainerClassName = "w-full max-w-[60ch] md:max-w-[66ch]";

  // プレミアムコンテンツで未契約の場合、最初のブロックのみ表示
  const displayContent =
    isPremium && !hasAccess ? content.slice(0, previewBlockCount) : content;

  // #236 見出し階層: ページの h1 は記事タイトル1つだけにする。
  // 1. 本文に h1 ブロックがある記事は本文の見出しを全部1段下げる（h1→h2 … h4→h5）
  // 2. さらに、直前の見出しより2段以上深くならないよう詰める（h2 の次の h4 → h3 など。
  //    最初の見出しは h2 から）。Sanity 上で段を飛ばして書かれた記事への対策
  // 見た目は元のスタイル（h1/h2/h3/h4）のクラスをそのまま使い、タグだけ変える。
  // 段の飛ばしが無く h1 も無い記事は従来どおり（変化なし）。
  const headingOffset = content.some(
    (block) => (block as { style?: string } | null)?.style === "h1"
  )
    ? 1
    : 0;
  const headingLevelByKey = new Map<string, number>();
  {
    let previousLevel = 1; // ページの h1（記事タイトル）
    for (const block of displayContent) {
      const { _key, style } = (block ?? {}) as { _key?: string; style?: string };
      const match = /^h([1-6])$/.exec(style ?? "");
      if (!match || !_key) continue;
      const level = Math.min(Number(match[1]) + headingOffset, previousLevel + 1, 6);
      headingLevelByKey.set(_key, level);
      previousLevel = level;
    }
  }
  const headingTag = (style: number, key?: string) =>
    `h${(key && headingLevelByKey.get(key)) || Math.min(style + headingOffset, 6)}` as React.ElementType;

  const components: PortableTextComponents = {
    block: {
      // Heading 1: 従来は PortableText 既定の素の <h1>（クラスなし）。見た目はそのままでタグだけ下げる
      h1: ({ children, value }) => {
        const H1Tag = headingTag(1, value._key);
        return <H1Tag>{children}</H1Tag>;
      },
      // Heading 2: 24px(desktop) / 20px(mobile), semibold, lh:32px
      h2: ({ children, value }) => {
        const id = generateHeadingId(children, value._key || "");
        const H2Tag = headingTag(2, value._key);
        return (
          <H2Tag
            id={id}
            className={`!text-[20px] md:!text-[24px] !font-semibold !leading-[32px] !text-text-primary !mt-[96px] !mb-[48px] first:!mt-0 !font-rounded-mplus scroll-mt-20 ${textContainerClassName}`}
            style={{ letterSpacing: "-0.02em" }}
          >
            {children}
          </H2Tag>
        );
      },
      // Heading 3: 20px(desktop) / 18px(mobile), semibold, lh:28px
      h3: ({ children, value }) => {
        const id = generateHeadingId(children, value._key || "");
        const H3Tag = headingTag(3, value._key);
        return (
          <H3Tag
            id={id}
            className={`!text-[18px] md:!text-[20px] !font-semibold !leading-[28px] !text-text-primary !mt-[64px] !mb-[32px] !font-rounded-mplus scroll-mt-20 ${textContainerClassName}`}
            style={{ letterSpacing: "-0.02em" }}
          >
            {children}
          </H3Tag>
        );
      },
      // Heading 4: 18px(desktop) / 16px(mobile), semibold, lh:24px
      h4: ({ children, value }) => {
        const id = generateHeadingId(children, value._key || "");
        const H4Tag = headingTag(4, value._key);
        return (
          <H4Tag
            id={id}
            className={`!text-[16px] md:!text-[18px] !font-semibold !leading-[24px] !text-text-primary !mt-6 !mb-3 !font-rounded-mplus scroll-mt-20 ${textContainerClassName}`}
            style={{ letterSpacing: "-0.02em" }}
          >
            {children}
          </H4Tag>
        );
      },
      // Blockquote (引用): 18px(desktop) / 16px(mobile), lh:200%, letter-spacing:3%
      blockquote: ({ children }) => (
        <blockquote
          className={`!border-l-4 !border-border-default !bg-muted-custom !py-4 !px-6 !my-6 !text-[16px] md:!text-[18px] !leading-[200%] !text-text-primary !font-noto-sans-jp [overflow-wrap:anywhere] ${textContainerClassName}`}
          style={{ letterSpacing: "0.03em" }}
        >
          {linkifyChildren(children)}
        </blockquote>
      ),
      // 通常の段落: 18px(desktop) / 16px(mobile), lh:200%, letter-spacing:3%
      normal: ({ children }) => (
        <p
          className={`!text-[16px] md:!text-[18px] !leading-[200%] !text-text-primary !mb-6 !font-noto-sans-jp [overflow-wrap:anywhere] ${textContainerClassName}`}
          style={{ letterSpacing: "0.03em" }}
        >
          {linkifyChildren(children)}
        </p>
      ),
    },
    list: {
      // 箇条書きリスト: margin 24px 0 (VitePress + 読みやすさ調整)
      bullet: ({ children }) => (
        <ul
          className={`!list-disc !mb-6 !space-y-2 ${textContainerClassName}`}
          style={{ paddingLeft: "21.5px" }}
        >
          {children}
        </ul>
      ),
      // 番号付きリスト: margin 24px 0 (VitePress + 読みやすさ調整)
      number: ({ children }) => (
        <ol
          className={`!list-decimal !mb-6 !space-y-2 ${textContainerClassName}`}
          style={{ paddingLeft: "21.5px" }}
        >
          {children}
        </ol>
      ),
    },
    listItem: {
      // リストアイテム: 18px(desktop) / 16px(mobile), lh:200%, letter-spacing:3%
      bullet: ({ children }) => (
        <li
          className="!text-[16px] md:!text-[18px] !leading-[200%] !text-text-primary !font-noto-sans-jp [overflow-wrap:anywhere]"
          style={{ letterSpacing: "0.03em" }}
        >
          {linkifyChildren(children)}
        </li>
      ),
      number: ({ children }) => (
        <li
          className="!text-[16px] md:!text-[18px] !leading-[200%] !text-text-primary !font-noto-sans-jp [overflow-wrap:anywhere]"
          style={{ letterSpacing: "0.03em" }}
        >
          {linkifyChildren(children)}
        </li>
      ),
    },
    marks: {
      // 太字 + オレンジ寄りの黄色マーカー下線
      strong: ({ children }) => (
        <strong
          className="font-bold"
          style={{
            background: "linear-gradient(transparent 60%, #FED7AA 60%)",
          }}
        >
          {children}
        </strong>
      ),
      // 斜体
      em: ({ children }) => <em className="italic">{children}</em>,
      // コード
      code: ({ children }) => (
        <code className="bg-gray-100 px-1.5 py-0.5 rounded text-sm font-mono">
          {children}
        </code>
      ),
      // リンク
      link: ({ children, value }) => {
        const href = value?.href || "#";
        // Slack コミュニティの招待リンク（オンボーディング記事等）はクリックを
        // 活動ログ community_join_click に記録する（#213 A1）。見た目は同じ。
        if (isSlackInviteUrl(href)) {
          return (
            <CommunityJoinLink
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              placement="article_rich_text"
              className="text-text-link underline hover:text-text-link-hover transition-colors [overflow-wrap:anywhere]"
            >
              {children}
            </CommunityJoinLink>
          );
        }
        return (
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className={LINK_CLASS}
          >
            {children}
          </a>
        );
      },
    },
    types: {
      // 画像
      image: ({ value }) => {
        if (!value?.asset) return null;

        // Sanity CDNのURL末尾（-WxH.ext）から実寸を取り、本来の縦横比で表示する
        const dims = value.asset.url?.match(/-(\d+)x(\d+)\.(?:png|jpe?g|webp|gif)/);
        const width = dims ? Number(dims[1]) : 1600;
        const height = dims ? Number(dims[2]) : 900;

        return (
          <figure className="my-8 w-full">
            <Image
              src={value.asset.url}
              alt={value.alt || ""}
              width={width}
              height={height}
              className="w-full h-auto rounded-lg"
              unoptimized
            />
            {value.caption && (
              <figcaption className="mt-2 text-sm text-text-muted text-center italic">
                {value.caption}
              </figcaption>
            )}
          </figure>
        );
      },
      // テーブル（VitePress風）
      tableBlock: ({ value }) => {
        if (!value?.rows || value.rows.length === 0) return null;

        return (
          <div className={`my-6 overflow-x-auto ${textContainerClassName}`}>
            <table className="w-full border-collapse text-[14px]">
              {value.caption && (
                <caption className="text-left text-[14px] text-text-muted mb-2 italic">
                  {value.caption}
                </caption>
              )}
              <tbody>
                {value.rows.map(
                  (
                    row: { isHeader?: boolean; cells?: string[] },
                    rowIndex: number
                  ) => {
                    const isHeader = row.isHeader;
                    const isEvenRow = !isHeader && rowIndex % 2 === 0;

                    return (
                      <tr
                        key={rowIndex}
                        className={`
                        border-t border-border-light
                        ${isHeader ? "bg-muted-custom" : ""}
                        ${isEvenRow && !isHeader ? "bg-muted-custom" : "bg-white"}
                        transition-colors duration-200
                      `}
                      >
                        {row.cells?.map((cell: string, cellIndex: number) => {
                          if (isHeader) {
                            return (
                              <th
                                key={cellIndex}
                                className="border border-border-light px-4 py-2 text-left font-semibold text-text-muted bg-muted-custom"
                              >
                                {cell}
                              </th>
                            );
                          }
                          return (
                            <td
                              key={cellIndex}
                              className="border border-border-light px-4 py-2 text-text-primary"
                            >
                              {cell}
                            </td>
                          );
                        })}
                      </tr>
                    );
                  }
                )}
              </tbody>
            </table>
          </div>
        );
      },
      // カスタムコンテナ（Notion風コールアウト）
      customContainer: ({ value }) => {
        if (!value?.content) return null;

        const containerType = value.containerType || "info";
        const title = value.title;

        // コンテナタイプ別のスタイル設定
        const containerStyles: Record<
          string,
          {
            bg: string;
            border: string;
            icon: string;
            iconBg: string;
            defaultTitle: string;
          }
        > = {
          tip: {
            bg: "bg-success-feedback",
            border: "border-text-success",
            icon: "💡",
            iconBg: "bg-success-feedback",
            defaultTitle: "ヒント",
          },
          info: {
            bg: "bg-info-feedback",
            border: "border-text-info",
            icon: "ℹ️",
            iconBg: "bg-info-feedback",
            defaultTitle: "情報",
          },
          warning: {
            bg: "bg-warning-feedback",
            border: "border-text-warning",
            icon: "⚠️",
            iconBg: "bg-warning-feedback",
            defaultTitle: "注意",
          },
          danger: {
            bg: "bg-error-feedback",
            border: "border-text-error",
            icon: "🚨",
            iconBg: "bg-error-feedback",
            defaultTitle: "危険",
          },
          note: {
            bg: "bg-muted-custom",
            border: "border-text-muted",
            icon: "📝",
            iconBg: "bg-muted-custom",
            defaultTitle: "ノート",
          },
        };

        const style = containerStyles[containerType] || containerStyles.info;
        const displayTitle = title || style.defaultTitle;

        return (
          <div
            className={`my-6 rounded-lg border-l-4 ${style.border} ${style.bg} p-4 ${textContainerClassName}`}
          >
            <div className="flex items-start gap-3">
              <span
                className={`flex-shrink-0 w-8 h-8 rounded-full ${style.iconBg} flex items-center justify-center text-base`}
              >
                {style.icon}
              </span>
              <div className="flex-1 min-w-0">
                <p className="font-semibold text-text-primary mb-2 text-[16px] md:text-[18px] font-noto-sans-jp">
                  {displayTitle}
                </p>
                <div className="text-[14px] md:text-[16px] leading-[180%] text-text-primary font-noto-sans-jp [&>p]:mb-2 [&>p:last-child]:mb-0">
                  <PortableText value={value.content} components={components} />
                </div>
              </div>
            </div>
          </div>
        );
      },
      // リンクカード（OGPプレビュー風）
      linkCard: ({ value }) => {
        if (!value?.url || !value?.title) return null;

        // 画像URLを決定（Sanity画像 > 外部URL > なし）
        const imageUrl = value.image?.asset?.url || value.imageUrl;

        // ドメイン名を抽出
        let domain = "";
        try {
          domain = new URL(value.url).hostname.replace("www.", "");
        } catch {
          domain = value.url;
        }

        return (
          <a
            href={value.url}
            target="_blank"
            rel="noopener noreferrer"
            className={`my-6 block rounded-lg border border-border-light overflow-hidden hover:border-text-link hover:shadow-md transition-all duration-200 no-underline ${textContainerClassName}`}
          >
            <div className="flex flex-col md:flex-row">
              {/* テキスト部分 */}
              <div className="flex-1 p-4 min-w-0">
                <h3 className="text-[16px] md:text-[18px] font-semibold text-text-primary mb-2 line-clamp-2 font-noto-sans-jp">
                  {value.title}
                </h3>
                {value.description && (
                  <p className="text-[14px] text-text-muted line-clamp-2 mb-3 font-noto-sans-jp">
                    {value.description}
                  </p>
                )}
                <div className="flex items-center gap-2 text-[12px] text-text-disabled">
                  <svg
                    className="w-4 h-4"
                    fill="none"
                    stroke="currentColor"
                    viewBox="0 0 24 24"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={2}
                      d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1"
                    />
                  </svg>
                  <span>{domain}</span>
                </div>
              </div>
              {/* 画像部分（あれば表示） */}
              {imageUrl && (
                <div className="relative w-full md:w-48 h-32 md:h-auto flex-shrink-0">
                  <Image
                    src={imageUrl}
                    alt={value.title}
                    fill
                    className="object-cover"
                    unoptimized
                  />
                </div>
              )}
            </div>
          </a>
        );
      },
    },
  };

  const wrapperClass = bare
    ? "w-full text-text-primary flex flex-col justify-start items-start gap-1 relative"
    : "w-full px-6 py-6 bg-white text-text-primary rounded-[20px] shadow-xs flex flex-col justify-start items-start gap-1";

  // 本文。#262 の計測をするときだけ、同じ class の Client Component（ArticleReadTracker）で包む（見た目は同じ）
  const body =
    typeof paywalledFrom === "number" &&
    paywalledFrom < displayContent.length ? (
      <>
        <PortableText
          value={displayContent.slice(0, paywalledFrom)}
          components={components}
        />
        <div className={PAYWALLED_CONTENT_CLASS}>
          <PortableText
            value={displayContent.slice(paywalledFrom)}
            components={components}
          />
        </div>
      </>
    ) : (
      <PortableText value={displayContent} components={components} />
    );

  return (
    <div className={wrapperClass}>
      {readTracking ? (
        <ArticleReadTracker tracking={readTracking} className="w-full">
          {body}
        </ArticleReadTracker>
      ) : (
        <div className="w-full">{body}</div>
      )}

      {afterContent}

      {/* プレミアムコンテンツで未契約の場合、オーバーレイを表示 */}
      {isPremium && !hasAccess && <ContentPreviewOverlay isLoggedIn={isLoggedIn} redirectTo={redirectTo} />}
    </div>
  );
};

export default RichTextSection;
