import "server-only";

import {
  parseVideoUrl,
  vimeoPlayerSource,
  type VideoUrlInput,
} from "./parse-video-url";

/** oEmbed の結果は1日キャッシュする（名前つきURLの動画IDはまず変わらない） */
const OEMBED_REVALIDATE_SECONDS = 60 * 60 * 24;
const OEMBED_TIMEOUT_MS = 3000;

/**
 * Vimeo の名前つきURL（vimeo.com/{user}/{slug} など数字のIDが無い形）を
 * Vimeo の oEmbed で引いて、再生できる形（数字ID・鍵）に直す。
 *
 * - サーバー側でだけ呼ぶ。結果は Next.js のデータキャッシュに載るので、毎回 Vimeo へは行かない
 * - 数字のIDがすでに読める URL（ほぼ全部）は外へ問い合わせず、そのまま返す
 * - 引けなかったときは元の値をそのまま返す（表示側で「読み込めませんでした」になる）
 */
export async function resolveVideoUrl<T extends VideoUrlInput>(
  input: T,
  context: { slug?: string } = {},
): Promise<T | string> {
  const parsed = parseVideoUrl(input);
  if (!parsed || !parsed.needsLookup) return input;

  try {
    const endpoint = `https://vimeo.com/api/oembed.json?url=${encodeURIComponent(parsed.url)}`;
    const response = await fetch(endpoint, {
      next: { revalidate: OEMBED_REVALIDATE_SECONDS },
      signal: AbortSignal.timeout(OEMBED_TIMEOUT_MS),
    });
    if (!response.ok) {
      logResolveFailure(`oembed_http_${response.status}`, context.slug);
      return input;
    }
    const data = (await response.json()) as { video_id?: unknown; html?: unknown };

    // html の iframe src には限定公開の鍵（h=）が入ることがあるので、まずそちらを読む
    if (typeof data.html === "string") {
      const fromHtml = parseVideoUrl(data.html);
      if (fromHtml && !fromHtml.needsLookup && fromHtml.platform === "vimeo") {
        return vimeoPlayerSource(fromHtml);
      }
    }
    const videoId =
      typeof data.video_id === "number" || typeof data.video_id === "string"
        ? String(data.video_id)
        : "";
    if (/^\d+$/.test(videoId)) return videoId;

    logResolveFailure("oembed_no_video_id", context.slug);
    return input;
  } catch (error) {
    logResolveFailure(error instanceof Error ? error.name : "oembed_failed", context.slug);
    return input;
  }
}

function logResolveFailure(reason: string, slug?: string) {
  // 名前つきURLそのもの（動画のページ名）は残さない。理由だけ
  console.error(
    JSON.stringify({
      level: "error",
      category: "video",
      type: "vimeo_oembed_failed",
      reason,
      slug: slug ?? null,
      timestamp: new Date().toISOString(),
    }),
  );
}
