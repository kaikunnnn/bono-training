/**
 * 動画URLの読み取り（Vimeo / YouTube）を1か所にまとめたもの。
 *
 * Sanity の動画URL欄には、共有ボタンからコピーした形・埋め込み用の形・
 * iframe の埋め込みコードまるごと など、いろいろな形が入る。
 * ここでは「どの動画か（ID）」「限定公開の鍵（hash）」「開始秒数」を取り出す。
 *
 * - サーバー・ブラウザの両方から使える（外部通信はしない）
 * - 数字のIDを持たない Vimeo の「名前つきURL」（vimeo.com/{user}/{slug}）は
 *   ここでは決められないので `{ platform: "vimeo", needsLookup: true }` を返す。
 *   → サーバー側の resolveVideoUrl（resolve-video-url.ts）が oEmbed で引く。
 */

export type ParsedVimeoVideo = {
  platform: "vimeo";
  needsLookup?: false;
  /** 数字の動画ID */
  id: string;
  /** 限定公開の鍵。一般公開の動画は null */
  hash: string | null;
  startSeconds: number | null;
};

export type ParsedYouTubeVideo = {
  platform: "youtube";
  needsLookup?: false;
  id: string;
  startSeconds: number | null;
};

/** Vimeo の動画ページだが、URLから数字のIDが決まらない（名前つきURLなど） */
export type UnresolvedVimeoVideo = {
  platform: "vimeo";
  needsLookup: true;
  /** oEmbed に渡す、整えたURL */
  url: string;
};

export type ParsedVideo = ParsedVimeoVideo | ParsedYouTubeVideo;
export type ParsedVideoResult = ParsedVideo | UnresolvedVimeoVideo;

export type VideoUrlInput =
  | string
  | null
  | undefined
  | { url?: unknown; [key: string]: unknown };

const VIMEO_ID = /^\d{1,12}$/;
// Vimeo の限定公開の鍵は 10 桁前後の英数字（実データはすべて 16 進 10 桁）
const VIMEO_HASH = /^[0-9a-zA-Z]{6,32}$/;
const YOUTUBE_ID = /^[\w-]{11}$/;

const VIMEO_RESERVED_SEGMENTS = new Set([
  "channels",
  "groups",
  "showcase",
  "album",
  "ondemand",
  "event",
  "review",
  "manage",
  "user",
  "categories",
  "search",
  "watch",
  "upload",
  "settings",
  "help",
  "about",
  "features",
  "blog",
  "log_in",
  "join",
]);

/** Sanity の値（文字列 or { url }）から文字列を取り出す */
export function videoUrlToString(input: VideoUrlInput): string | null {
  if (!input) return null;
  const raw = typeof input === "string" ? input : input.url;
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** iframe の埋め込みコードが貼られた場合は src="…" を取り出す。HTML の &amp; も戻す */
function unwrapEmbedCode(text: string): string {
  const src = text.match(/<iframe[^>]*\ssrc\s*=\s*["']([^"']+)["']/i);
  const value = src ? src[1] : text;
  return value.replace(/&amp;/gi, "&").trim();
}

function toUrl(text: string): URL | null {
  let candidate = text.replace(/\s+/g, "");
  if (candidate.startsWith("//")) candidate = `https:${candidate}`;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(candidate)) candidate = `https://${candidate}`;
  try {
    const url = new URL(candidate);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url;
  } catch {
    return null;
  }
}

/**
 * 開始位置の表記を秒に直す。
 * 例: "90" / "90s" / "1m30s" / "1h2m3s" / "01:30"
 */
export function parseStartSeconds(value: string | null | undefined): number | null {
  if (!value) return null;
  const text = value.trim().toLowerCase();
  if (/^\d+(\.\d+)?$/.test(text)) {
    const seconds = Math.floor(Number(text));
    return seconds > 0 ? seconds : null;
  }
  const hms = text.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/);
  if (hms && (hms[1] || hms[2] || hms[3])) {
    const seconds =
      Number(hms[1] ?? 0) * 3600 + Number(hms[2] ?? 0) * 60 + Number(hms[3] ?? 0);
    return seconds > 0 ? seconds : null;
  }
  const clock = text.match(/^(?:(\d+):)?(\d{1,2}):(\d{2})$/);
  if (clock) {
    const seconds =
      Number(clock[1] ?? 0) * 3600 + Number(clock[2]) * 60 + Number(clock[3]);
    return seconds > 0 ? seconds : null;
  }
  return null;
}

function hostOf(url: URL): string {
  return url.hostname.toLowerCase().replace(/^(www\.|m\.|music\.)/, "");
}

function fragmentParam(url: URL, name: string): string | null {
  const hash = url.hash.replace(/^#/, "");
  if (!hash) return null;
  return new URLSearchParams(hash).get(name);
}

function validHash(value: string | null | undefined): string | null {
  return value && VIMEO_HASH.test(value) ? value : null;
}

function parseVimeo(url: URL): ParsedVimeoVideo | UnresolvedVimeoVideo | null {
  const host = hostOf(url);
  const segments = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  const queryHash = validHash(url.searchParams.get("h"));
  const startSeconds = parseStartSeconds(
    fragmentParam(url, "t") ?? url.searchParams.get("t"),
  );

  const found = (id: string, hash: string | null): ParsedVimeoVideo => ({
    platform: "vimeo",
    id,
    hash: hash ?? queryHash,
    startSeconds,
  });

  if (host === "player.vimeo.com") {
    // player.vimeo.com/video/{id}(?h=…)
    if (segments[0] === "video" && segments[1] && VIMEO_ID.test(segments[1])) {
      return found(segments[1], validHash(segments[2]));
    }
    return null;
  }

  if (host !== "vimeo.com") return null;
  if (segments.length === 0) return null;

  // vimeo.com/{id}(/{hash})
  if (VIMEO_ID.test(segments[0])) {
    return found(segments[0], validHash(segments[1]));
  }

  // vimeo.com/channels/{x}/{id} ・ vimeo.com/groups/{x}/videos/{id}
  // vimeo.com/showcase/{x}/video/{id} ・ vimeo.com/album/{x}/video/{id} など
  // → 動画IDは「最後に出てくる数字だけの区切り」。直後に鍵が続くこともある
  const first = segments[0].toLowerCase();
  if (VIMEO_RESERVED_SEGMENTS.has(first)) {
    const markerIndex = segments.findIndex(
      (segment, index) => index > 0 && (segment === "video" || segment === "videos"),
    );
    if (markerIndex !== -1 && segments[markerIndex + 1] && VIMEO_ID.test(segments[markerIndex + 1])) {
      return found(segments[markerIndex + 1], validHash(segments[markerIndex + 2]));
    }
    if (first === "channels" && segments[2] && VIMEO_ID.test(segments[2])) {
      return found(segments[2], validHash(segments[3]));
    }
    if (first === "event") return null;
    // showcase/album の一覧ページ自体（動画が決まらない）は oEmbed に任せる
    return { platform: "vimeo", needsLookup: true, url: `https://vimeo.com/${segments.join("/")}` };
  }

  // vimeo.com/{user}/{slug} … 名前つきURL。数字が無いので oEmbed で引く
  // （user20428762 の数字を動画IDと取り違えないこと）
  return {
    platform: "vimeo",
    needsLookup: true,
    url: `https://vimeo.com/${segments.join("/")}`,
  };
}

function parseYouTube(url: URL): ParsedYouTubeVideo | null {
  const host = hostOf(url);
  const segments = url.pathname.split("/").filter(Boolean);
  const startSeconds = parseStartSeconds(
    url.searchParams.get("t") ??
      url.searchParams.get("start") ??
      fragmentParam(url, "t"),
  );

  let id: string | null = null;
  if (host === "youtu.be") {
    id = segments[0] ?? null;
  } else if (
    host === "youtube.com" ||
    host === "youtube-nocookie.com"
  ) {
    if (segments[0] === "watch" || segments.length === 0) {
      id = url.searchParams.get("v");
    } else if (["embed", "shorts", "live", "v", "e"].includes(segments[0])) {
      id = segments[1] ?? null;
    }
  } else {
    return null;
  }

  if (!id || !YOUTUBE_ID.test(id)) return null;
  return { platform: "youtube", id, startSeconds };
}

/**
 * 動画URLを読み取る。読めなければ null。
 * 数字だけ（"872416462"）は Vimeo の動画IDとして扱う（従来のプレーヤーの受け付け方を維持）。
 */
export function parseVideoUrl(input: VideoUrlInput): ParsedVideoResult | null {
  const text = videoUrlToString(input);
  if (!text) return null;

  const unwrapped = unwrapEmbedCode(text);
  if (VIMEO_ID.test(unwrapped)) {
    return { platform: "vimeo", id: unwrapped, hash: null, startSeconds: null };
  }

  const url = toUrl(unwrapped);
  if (!url) return null;
  const host = hostOf(url);

  if (host === "vimeo.com" || host === "player.vimeo.com") {
    return parseVimeo(url);
  }
  if (host === "youtu.be" || host === "youtube.com" || host === "youtube-nocookie.com") {
    return parseYouTube(url);
  }
  return null;
}

/** 再生できる形に読めたときだけ返す（名前つきURLで未解決のものは null） */
export function parsePlayableVideo(input: VideoUrlInput): ParsedVideo | null {
  const parsed = parseVideoUrl(input);
  return parsed && !parsed.needsLookup ? parsed : null;
}

/**
 * Vimeo のカスタムプレーヤーに渡す文字列。
 * 一般公開の動画は従来どおり数字のIDだけ、限定公開は ID と鍵が入った URL。
 */
export function vimeoPlayerSource(video: Pick<ParsedVimeoVideo, "id" | "hash">): string {
  return video.hash ? `https://vimeo.com/${video.id}/${video.hash}` : video.id;
}

/** player.vimeo.com の埋め込みURL。extraQuery は "title=0&byline=0" のような追加指定 */
export function buildVimeoEmbedUrl(
  video: Pick<ParsedVimeoVideo, "id" | "hash">,
  extraQuery = "",
): string {
  const params = [extraQuery, video.hash ? `h=${video.hash}` : ""].filter(Boolean).join("&");
  return `https://player.vimeo.com/video/${video.id}${params ? `?${params}` : ""}`;
}

/** YouTube の埋め込みURL。開始秒数があれば start= を付ける */
export function buildYouTubeEmbedUrl(
  video: Pick<ParsedYouTubeVideo, "id" | "startSeconds">,
  extraQuery = "",
): string {
  const params = [extraQuery, video.startSeconds ? `start=${video.startSeconds}` : ""]
    .filter(Boolean)
    .join("&");
  return `https://www.youtube.com/embed/${video.id}${params ? `?${params}` : ""}`;
}

/** 会員が「元の動画を開く」ためのURL（動画サイトのページ） */
export function buildVideoPageUrl(video: ParsedVideo): string {
  if (video.platform === "youtube") {
    return `https://www.youtube.com/watch?v=${video.id}${video.startSeconds ? `&t=${video.startSeconds}s` : ""}`;
  }
  return `https://vimeo.com/${video.id}${video.hash ? `/${video.hash}` : ""}`;
}
