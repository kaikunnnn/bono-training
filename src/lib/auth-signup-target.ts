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

/** 確認メールの送信が登録からこれ以上遅れていたら「同じアドレスでの再登録・再送のあと」とみなす */
// 初回登録では同じ処理の中で送るので差は1秒未満。再登録・再送は数秒後でも起きる（ローカルで17秒後の再登録を確認）
const RESIGNUP_GAP_MS = 5 * 1000;
/** この確認で確認済みになったとみなす幅（前から確認済みだった人を巻き込まない） */
const JUST_CONFIRMED_MS = 10 * 60 * 1000;

export interface SignupConfirmationUser {
  created_at?: string | null;
  confirmation_sent_at?: string | null;
  email_confirmed_at?: string | null;
}

/**
 * メールの確認が済んだ直後に、パスワードを設定し直してもらう必要があるか。
 *
 * Supabase は、未確認のアドレスにもう一度登録があってもパスワードを書き換えない。
 * そのため「最初に登録した人のパスワード」が、確認を済ませた人の知らないまま残りうる。
 * 確認メールが登録から遅れて送られている（= 再登録や再送のあと）アカウントを、
 * この確認で確認済みになった時に限って「設定し直し」の対象にする（rebono #385）。
 *
 * 確認コードの入力で、登録画面・ログイン画面で入れたパスワードを受け取れる時は、
 * それを設定し直すのでこの判定は使わない。
 */
export function needsPasswordResetAfterConfirm(
  user: SignupConfirmationUser | null | undefined,
  now: number = Date.now()
): boolean {
  if (!user?.created_at || !user.confirmation_sent_at || !user.email_confirmed_at) return false;
  const created = Date.parse(user.created_at);
  const sent = Date.parse(user.confirmation_sent_at);
  const confirmed = Date.parse(user.email_confirmed_at);
  if ([created, sent, confirmed].some(Number.isNaN)) return false;
  const justConfirmed = now - confirmed <= JUST_CONFIRMED_MS;
  return justConfirmed && sent - created > RESIGNUP_GAP_MS;
}
