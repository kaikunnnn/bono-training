/**
 * 新規登録のあとに着地させる場所（Server / Client 共用の純粋関数）。
 *
 * 登録の Server Action（その場でログインできた時）と、メール確認のあと
 * （確認コード入力・確認メールのリンク）の両方から同じ着地先を作るためにまとめる。
 */
import { withSignUpMarker } from "@/lib/auth-markers";
import { sanitizeRedirect } from "@/lib/safe-redirect";

/**
 * 登録直後の着地先。
 * - redirectTo は内部パスだけ通す（オープンリダイレクト対策 F-5）
 * - GA4 sign_up 用に `signup=1` を付ける（#213 A1）
 * - プランを選んで来た人（intent_plan）は着地後すぐ Stripe へ進むので歓迎トーストの `welcome=1` は付けない
 */
export function buildPostSignupTarget(redirectTo: string | null): string {
  const target = withSignUpMarker(sanitizeRedirect(redirectTo));
  if (target.includes("intent_plan")) return target;
  const hashIndex = target.indexOf("#");
  const hash = hashIndex >= 0 ? target.slice(hashIndex) : "";
  const base = hashIndex >= 0 ? target.slice(0, hashIndex) : target;
  const separator = base.includes("?") ? "&" : "?";
  return `${base}${separator}welcome=1${hash}`;
}

/**
 * 確認メールのリンク（/auth/confirm）から、確認後の行き先を取り出す。
 *
 * 確認メールのテンプレートは
 *   {{ .SiteURL }}/auth/confirm?token_hash=...&type=email&redirect_to={{ .RedirectTo }}
 * の形にする（redirect_to は必ず最後）。{{ .RedirectTo }} には登録時の emailRedirectTo
 * （= `${SITE_URL}/auth/callback?next=<encodeURIComponent した着地先>`）がそのまま入る。
 * 中の next は `&` を含みうるので、URLSearchParams で読むと `&` で切れてしまう。
 * そのため生のURLから `redirect_to=` より後ろを丸ごと取り出して読む。
 *
 * - `next` パラメータが直接ある時はそれを使う
 * - redirect_to が別のオリジンなら使わない（"/" に落とす）
 * - redirect_to が /auth/callback なら、その中の next を使う
 * - どれも無ければ "/"
 */
export function resolveConfirmNext(requestUrl: string): string {
  let url: URL;
  try {
    url = new URL(requestUrl);
  } catch {
    return "/";
  }

  const directNext = url.searchParams.get("next");
  if (directNext) return sanitizeRedirect(directNext);

  const marker = "redirect_to=";
  const index = url.search.indexOf(marker);
  if (index < 0) return "/";
  let raw = url.search.slice(index + marker.length);
  // テンプレート側で URL エンコードされて入ってきた場合（https%3A%2F%2F...）は一度だけ戻す
  if (!raw.includes("://")) {
    try {
      raw = decodeURIComponent(raw);
    } catch {
      return "/";
    }
  }
  // HTML のメール本文で & が &amp; のまま残った場合に備える
  raw = raw.replace(/&amp;/g, "&");

  let target: URL;
  try {
    target = new URL(raw);
  } catch {
    return "/";
  }
  if (target.origin !== url.origin) return "/";
  if (target.pathname === "/auth/callback") {
    return sanitizeRedirect(target.searchParams.get("next"));
  }
  return sanitizeRedirect(`${target.pathname}${target.search}`);
}
