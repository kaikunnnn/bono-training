/**
 * ログに出す個人情報を伏せる（rebono issue #381）。
 *
 * - メールアドレスは先頭1文字だけ残す: `abcdef@gmail.com` → `a***@gmail.com`
 * - よくあるドメイン（gmail.com など）はそのまま残す。それ以外（会社・学校などの独自ドメイン）は
 *   ドメインも伏せ、末尾（`.co.jp` / `.com` など）だけ残す: `taro@example.co.jp` → `t***@***.co.jp`
 * - 何が来ても例外を出さない（ログのせいで処理を止めない）
 *
 * Edge Function 側の `supabase/functions/_shared/log-redact.ts` と同じ動き（Next.js 用の写し）。
 * 片方を直したらもう片方も合わせる。サーバー・ブラウザのどちらからでも使える純粋モジュール。
 */

/** そのまま残してよい、よくあるメールのドメイン（これだけでは本人に辿りつかないもの） */
const COMMON_EMAIL_DOMAINS = new Set([
  "gmail.com",
  "googlemail.com",
  "yahoo.co.jp",
  "yahoo.com",
  "ymail.com",
  "icloud.com",
  "me.com",
  "mac.com",
  "outlook.com",
  "outlook.jp",
  "hotmail.com",
  "hotmail.co.jp",
  "live.com",
  "live.jp",
  "msn.com",
  "aol.com",
  "docomo.ne.jp",
  "ezweb.ne.jp",
  "au.com",
  "softbank.ne.jp",
  "i.softbank.jp",
  "nifty.com",
  "proton.me",
  "protonmail.com",
]);

/** `.co.jp` のように2段で1つの末尾になる、2段目のラベル */
const SECOND_LEVEL_LABELS = new Set(["co", "ne", "or", "ac", "go", "ed", "lg", "gr", "com", "net", "org", "edu", "gov"]);

function maskDomain(domain: string): string {
  if (COMMON_EMAIL_DOMAINS.has(domain)) return domain;
  const labels = domain.split(".").filter((l) => l.length > 0);
  if (labels.length < 2) return "***";
  const tld = labels[labels.length - 1];
  const second = labels[labels.length - 2];
  if (labels.length >= 3 && tld.length === 2 && SECOND_LEVEL_LABELS.has(second)) {
    return `***.${second}.${tld}`;
  }
  return `***.${tld}`;
}

/**
 * メールアドレスを伏せ字にする。
 * - null / undefined / 空 → `(なし)`
 * - `@` が無い・形が変 → `***`
 */
export function maskEmail(value: unknown): string {
  if (value === null || value === undefined) return "(なし)";
  if (typeof value !== "string") return "***";
  const email = value.trim();
  if (email.length === 0) return "(なし)";
  const at = email.lastIndexOf("@");
  if (at <= 0 || at === email.length - 1) return "***";
  const local = email.slice(0, at);
  const domain = email.slice(at + 1).toLowerCase();
  return `${local[0]}***@${maskDomain(domain)}`;
}

const EMAIL_IN_TEXT = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

/** 文章の中に混ざったメールアドレスをすべて伏せ字にする（外部 API のエラー文など） */
export function maskEmailsInText(value: unknown): string {
  if (value === null || value === undefined) return "";
  try {
    const text = typeof value === "string" ? value : String(value);
    return text.replace(EMAIL_IN_TEXT, (m) => maskEmail(m));
  } catch {
    return "***";
  }
}
