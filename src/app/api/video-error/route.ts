import { NextRequest, NextResponse } from "next/server";

/**
 * ブラウザで動画が読み込めなかったことを Vercel のログに残す。
 * 例: Vimeo が限定公開の鍵違いで断った・Sanity の URL を動画として読めなかった。
 *
 * ログに書くだけで、DB や外部サービスには何もしない。
 * 受け付ける値は固定・形を確かめ、文字数も切り詰める（ログを荒らされないように）。
 * 会員の情報・限定公開の鍵は受け取らない。
 */
const ALLOWED_REASONS = new Set([
  "unparseable_url",
  "privacy",
  "not_found",
  "password",
  "load_failed",
]);
const ALLOWED_PLATFORMS = new Set(["vimeo", "youtube", "unknown"]);

export async function POST(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return new NextResponse(null, { status: 400 });
  }

  const reason = typeof body.reason === "string" ? body.reason : "";
  const platform = typeof body.platform === "string" ? body.platform : "";
  if (!ALLOWED_REASONS.has(reason) || !ALLOWED_PLATFORMS.has(platform)) {
    return new NextResponse(null, { status: 400 });
  }

  const videoId =
    typeof body.videoId === "string" && /^[\w-]{1,20}$/.test(body.videoId)
      ? body.videoId
      : null;
  const errorName =
    typeof body.errorName === "string" && /^[\w]{1,40}$/.test(body.errorName)
      ? body.errorName
      : null;
  const path =
    typeof body.path === "string" && body.path.startsWith("/")
      ? body.path.split("?")[0].slice(0, 200)
      : null;

  console.error(
    JSON.stringify({
      level: "error",
      category: "video",
      type: "video_load_failed",
      reason,
      platform,
      videoId,
      errorName,
      path,
      timestamp: new Date().toISOString(),
    }),
  );

  return new NextResponse(null, { status: 204 });
}
