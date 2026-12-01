"use client";

import { useEffect, useMemo } from "react";
import Image from "next/image";
import { urlFor } from "@/lib/sanity";
import PremiumVideoLock from "@/components/premium/PremiumVideoLock";
import { CustomVimeoPlayer, VideoLoadError } from "@/components/video";
import {
  buildYouTubeEmbedUrl,
  parsePlayableVideo,
  videoUrlToString,
  vimeoPlayerSource,
} from "@/lib/video/parse-video-url";
import { reportVideoError } from "@/lib/video/report-video-error";
import {
  trackArticleVideoComplete,
  trackArticleVideoPlay,
  trackArticleVideoProgress,
  type ArticleVideoTracking,
} from "@/lib/activity-client";

interface VideoSectionProps {
  videoUrl?: string | null | { url?: string; metadata?: unknown };
  thumbnail?: { asset?: { _ref?: string } };
  thumbnailUrl?: string;
  isPremium?: boolean;
  hasAccess?: boolean;
  isLoggedIn?: boolean;
  /** ログイン後のリダイレクト先（ゲートUI用） */
  redirectTo?: string;
  /**
   * 自動再生（ブラウザ制約によりミュートでの再生を前提とする）
   * 既定は false
   */
  autoPlay?: boolean;
  /**
   * 記事の動画として GA4・活動ログに再生/進捗/完了を送る（#262）。
   * Vimeo のカスタムプレーヤーのみ対応（YouTube の iframe は対象外）
   */
  tracking?: ArticleVideoTracking;
}

/**
 * VideoSection コンポーネント
 * YouTube/Vimeo動画を16:9のレスポンシブで表示
 * 動画がない場合はサムネイル画像を表示
 *
 * 仕様:
 * - YouTubeとVimeoの両方に対応
 * - Vimeoはカスタムプレーヤー（CustomVimeoPlayer）を使用
 * - width に従って縦も16:9に従って伸びる
 * - URLから自動判定して適切な埋め込みを表示
 * - 動画がない場合、サムネイル画像があれば表示
 * - プレミアムコンテンツのアクセス制御
 */
const VideoSection = ({
  videoUrl,
  thumbnail,
  thumbnailUrl,
  isPremium = false,
  hasAccess = true,
  isLoggedIn = false,
  redirectTo,
  autoPlay = false,
  tracking,
}: VideoSectionProps) => {
  const articleId = tracking?.articleId;
  const lessonId = tracking?.lessonId;
  const title = tracking?.title;
  const videoCallbacks = useMemo(() => {
    if (!articleId) return {};
    const target: ArticleVideoTracking = { articleId, lessonId, title: title ?? "" };
    return {
      onPlay: () => trackArticleVideoPlay(target),
      onProgress: (percent: number) => trackArticleVideoProgress(target, percent),
      onComplete: () => trackArticleVideoComplete(target),
    };
  }, [articleId, lessonId, title]);

  // videoUrl からプラットフォーム・ID・限定公開の鍵を読む（読み取りは src/lib/video に1本化）
  const rawVideoUrl = videoUrlToString(videoUrl);
  const videoInfo = useMemo(() => parsePlayableVideo(rawVideoUrl), [rawVideoUrl]);
  // URL は入っているのに動画として読めない（データ側で直すべき）
  const isUnreadableVideo = Boolean(rawVideoUrl) && !videoInfo;
  const blocked = isPremium && !hasAccess;

  useEffect(() => {
    if (isUnreadableVideo && !blocked) {
      reportVideoError({ reason: "unparseable_url", platform: "unknown" });
    }
  }, [isUnreadableVideo, blocked]);

  // プレミアムコンテンツで未契約の場合、ロック表示
  if (blocked) {
    return <PremiumVideoLock isLoggedIn={isLoggedIn} redirectTo={redirectTo} />;
  }

  if (isUnreadableVideo) {
    const fallbackUrl = rawVideoUrl && /^https?:\/\//i.test(rawVideoUrl) ? rawVideoUrl : null;
    return (
      <div className="w-full">
        <div className="w-full bg-black rounded-2xl shadow-[0px_1px_24px_0px_rgba(0,0,0,0.17)] overflow-hidden">
          <div className="relative w-full" style={{ paddingBottom: "56.25%" }}>
            <VideoLoadError pageUrl={fallbackUrl} platformLabel="動画サイト" />
          </div>
        </div>
      </div>
    );
  }

  // サムネイル画像のURLを取得（URL優先、なければSanity画像オブジェクト）
  const getThumbnailUrl = () => {
    if (thumbnailUrl) {
      return thumbnailUrl;
    }
    if (thumbnail?.asset?._ref) {
      // 16:9の表示枠に合わせて大きめに取得（CDNで最適化）
      return urlFor(thumbnail).width(1320).height(743).url();
    }
    return null;
  };

  const thumbnailSrc = getThumbnailUrl();

  // 動画がない場合、サムネイルがあれば表示
  if (!videoInfo) {
    if (thumbnailSrc) {
      return (
        <div className="w-full">
          <div className="w-full bg-black rounded-2xl shadow-[0px_1px_24px_0px_rgba(0,0,0,0.17)] overflow-hidden">
            <div className="relative w-full" style={{ paddingBottom: "56.25%" }}>
              <Image
                src={thumbnailSrc}
                alt="記事サムネイル"
                fill
                priority
                sizes="(min-width: 1024px) 800px, 100vw"
                className="object-cover"
                unoptimized
              />
            </div>
          </div>
        </div>
      );
    }
    // 動画もサムネイルもない場合は非表示
    return null;
  }

  // Vimeoの場合はカスタムプレーヤーを使用
  if (videoInfo.platform === "vimeo") {
    return (
      <div className="w-full">
        <div className="w-full bg-black rounded-2xl shadow-[0px_1px_24px_0px_rgba(0,0,0,0.17)] overflow-hidden">
          <CustomVimeoPlayer
            // 一般公開は従来どおり数字のIDだけ、限定公開は鍵つきURLを渡す
            vimeoId={vimeoPlayerSource(videoInfo)}
            autoPlay={autoPlay}
            muted={false}
            onPlay={videoCallbacks.onPlay}
            onProgress={videoCallbacks.onProgress}
            onComplete={videoCallbacks.onComplete}
          />
        </div>
      </div>
    );
  }

  // YouTubeの場合は従来のiframe埋め込み
  const youtubeSrc = buildYouTubeEmbedUrl(
    videoInfo,
    autoPlay ? "autoplay=1&playsinline=1" : "",
  );
  return (
    <div className="w-full">
      <div className="w-full bg-black rounded-2xl shadow-[0px_1px_24px_0px_rgba(0,0,0,0.17)] overflow-hidden">
        {/* 16:9 レスポンシブコンテナ */}
        <div className="relative w-full" style={{ paddingBottom: "56.25%" }}>
          {/* 56.25% = 9/16 * 100 (16:9のアスペクト比) */}
          <iframe
            src={youtubeSrc}
            className="absolute top-0 left-0 w-full h-full"
            frameBorder="0"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
            allowFullScreen
            title="YouTube video player"
          />
        </div>
      </div>
    </div>
  );
};

export default VideoSection;
