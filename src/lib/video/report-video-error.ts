import { trackEvent } from "@/lib/analytics";

/**
 * 動画が読み込めなかったことを運用側に残す。
 * - Vercel のログ（/api/video-error が console.error で1行書く）
 * - GA4 の video_error イベント（どれくらい起きているか数える）
 *
 * 送るのは「理由・動画サイト・数字の動画ID・ページのパス」だけ。
 * 会員の情報や、限定公開の鍵（hash）は送らない。
 */
export type VideoErrorReason =
  /** URL を動画として読めなかった（データ側の直しが必要） */
  | "unparseable_url"
  /** Vimeo が再生を断った（限定公開の鍵違い・非公開など） */
  | "privacy"
  /** 動画が見つからない（削除など） */
  | "not_found"
  /** パスワード付きの動画 */
  | "password"
  /** その他の読み込み失敗 */
  | "load_failed";

export interface VideoErrorReport {
  reason: VideoErrorReason;
  platform: "vimeo" | "youtube" | "unknown";
  videoId?: string | null;
  /** Vimeo のエラー名（PrivacyError など） */
  errorName?: string | null;
}

const reported = new Set<string>();

export function reportVideoError(report: VideoErrorReport): void {
  if (typeof window === "undefined") return;
  const path = window.location.pathname;
  // 同じページ・同じ動画・同じ理由は1回だけ
  const key = `${path}|${report.platform}|${report.videoId ?? ""}|${report.reason}`;
  if (reported.has(key)) return;
  reported.add(key);

  const payload = {
    reason: report.reason,
    platform: report.platform,
    videoId: report.videoId ?? null,
    errorName: report.errorName ?? null,
    path,
  };

  try {
    trackEvent("video_error", {
      reason: payload.reason,
      platform: payload.platform,
      video_id: payload.videoId ?? "",
    });
  } catch {
    // 計測の失敗は無視
  }

  try {
    void fetch("/api/video-error", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      keepalive: true,
    }).catch(() => {});
  } catch {
    // 記録の失敗は無視（表示には影響させない）
  }
}

/** Vimeo プレーヤーのエラー（name）を理由に分ける */
export function vimeoErrorReason(error: unknown): {
  reason: VideoErrorReason;
  errorName: string | null;
} {
  const name =
    error && typeof error === "object" && "name" in error
      ? String((error as { name?: unknown }).name ?? "")
      : "";
  const message =
    error && typeof error === "object" && "message" in error
      ? String((error as { message?: unknown }).message ?? "")
      : typeof error === "string"
        ? error
        : "";
  const errorName = name || null;
  if (name === "PrivacyError" || /not embeddable/i.test(message)) {
    return { reason: "privacy", errorName: errorName ?? "NotEmbeddable" };
  }
  if (name === "PasswordError") return { reason: "password", errorName };
  if (name === "NotFoundError" || /not\s*found/i.test(message)) {
    return { reason: "not_found", errorName: errorName ?? "NotFound" };
  }
  return { reason: "load_failed", errorName };
}
