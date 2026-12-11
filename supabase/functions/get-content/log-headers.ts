/**
 * get-content のリクエスト受信ログに出すヘッダーを決める（rebono #381）。
 *
 * 出してよいと分かっているヘッダーだけを出す（許可リスト）。
 * - そのまま出す: content-type / user-agent / origin / referer
 * - 値は出さず、付いているかどうかだけ出す: authorization（JWT にメールアドレスが入っている）/ apikey
 * - それ以外（cookie、x-forwarded-for・x-real-ip などの IP、未知のヘッダー）は出さない
 *
 * import を持たない純粋モジュール（deno test をオフラインで回せる）。
 */

const SAFE_HEADERS = ["content-type", "user-agent", "origin", "referer"] as const;
const PRESENCE_ONLY_HEADERS = ["authorization", "apikey"] as const;

export function headersForLog(headers: Headers): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (const name of SAFE_HEADERS) {
    const value = headers.get(name);
    if (value !== null) out[name] = value;
  }
  for (const name of PRESENCE_ONLY_HEADERS) {
    out[`has_${name}`] = headers.has(name);
  }
  return out;
}
