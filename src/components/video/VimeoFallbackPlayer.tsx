/**
 * VimeoFallbackPlayer
 *
 * Vimeo動画の埋め込みプレイヤー。
 * 標準のiframe埋め込みを使用し、アドブロッカー環境でも再生可能。
 */

import { buildVimeoEmbedUrl, parsePlayableVideo } from "@/lib/video/parse-video-url";

interface VimeoFallbackPlayerProps {
  vimeoId: string;
  className?: string;
}

export function VimeoFallbackPlayer({
  vimeoId,
  className = "",
}: VimeoFallbackPlayerProps) {
  const parsed = parsePlayableVideo(vimeoId);
  const video =
    parsed && parsed.platform === "vimeo"
      ? parsed
      : { id: vimeoId, hash: null };

  return (
    <div
      className={`relative bg-black rounded-lg overflow-hidden ${className}`}
    >
      <div className="w-full aspect-video">
        <iframe
          src={buildVimeoEmbedUrl(video, "title=0&byline=0&portrait=0")}
          className="w-full h-full"
          frameBorder="0"
          allow="autoplay; fullscreen; picture-in-picture"
          allowFullScreen
          title="Vimeo video player"
        />
      </div>
    </div>
  );
}
