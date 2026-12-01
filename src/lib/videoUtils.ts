/**
 * 動画URLのユーティリティ（ガイド・フィードバック一覧などのカード／埋め込み用）
 * URL の読み取り自体は src/lib/video/parse-video-url.ts に1本化している。
 */
import {
  buildVimeoEmbedUrl,
  buildYouTubeEmbedUrl,
  parsePlayableVideo,
} from "@/lib/video/parse-video-url";

export type VideoInfo = {
  platform: "youtube" | "vimeo";
  id: string;
  /** 限定公開 Vimeo の鍵（無ければ null） */
  hash: string | null;
  embedUrl: string;
  thumbnailUrl: string;
};

/**
 * YouTube/VimeoのURLからプラットフォーム・ID・埋め込みURL・サムネイルURLを抽出
 */
export function getVideoInfo(url: string | null | undefined): VideoInfo | null {
  const video = parsePlayableVideo(url);
  if (!video) return null;

  if (video.platform === "youtube") {
    return {
      platform: "youtube",
      id: video.id,
      hash: null,
      embedUrl: buildYouTubeEmbedUrl(video),
      thumbnailUrl: `https://img.youtube.com/vi/${video.id}/maxresdefault.jpg`,
    };
  }

  return {
    platform: "vimeo",
    id: video.id,
    hash: video.hash,
    embedUrl: buildVimeoEmbedUrl(video, "autoplay=0&muted=0"),
    thumbnailUrl: `https://vumbnail.com/${video.id}.jpg`,
  };
}
