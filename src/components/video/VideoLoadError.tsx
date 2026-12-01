import { ExternalLink } from "lucide-react";

interface VideoLoadErrorProps {
  /** 元の動画を開くURL（無ければボタンを出さない） */
  pageUrl?: string | null;
  /** ボタンの文言に使う動画サイト名 */
  platformLabel?: string;
  className?: string;
}

/**
 * 動画が読み込めなかったときの表示。
 * くるくるのまま止めず、会員が次にできること（再読み込み・元の動画を開く）を出す。
 * 16:9 の枠の中に重ねて使う（親は relative）。
 */
export function VideoLoadError({
  pageUrl,
  platformLabel = "動画サイト",
  className = "",
}: VideoLoadErrorProps) {
  return (
    <div
      role="alert"
      className={`absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 bg-black px-6 text-center text-white ${className}`}
    >
      <p className="text-base font-bold">動画を読み込めませんでした</p>
      <p className="max-w-md text-sm leading-relaxed text-white/80">
        ページを再読み込みしても見られない場合は、下のボタンから動画を直接開いてください。
      </p>
      {pageUrl && (
        <a
          href={pageUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="mt-1 inline-flex items-center gap-1.5 rounded-full bg-white px-4 py-2 text-sm font-bold text-black transition-opacity hover:opacity-80"
        >
          {platformLabel}で開く
          <ExternalLink className="h-4 w-4" aria-hidden />
        </a>
      )}
    </div>
  );
}
