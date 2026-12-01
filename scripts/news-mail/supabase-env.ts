/**
 * scripts/news-mail の Supabase クライアント（service_role）。#366 スライス2。
 *
 * 安全のため、ローカル（127.0.0.1 / localhost）以外に向けるときは --production を付けたときだけ動く。
 * 本番への書き込み（register-draft / decide）は、オーナーが `!` で実行する決まり（AI は本番に向けて実行しない）。
 * 鍵: SUPABASE_URL（無ければ NEXT_PUBLIC_SUPABASE_URL）と SUPABASE_SERVICE_ROLE_KEY。値は表示しない。
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export function isLocalUrl(url: string): boolean {
  return /^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url);
}

export function supabaseFromEnv(argv: readonly string[], opts: { required: boolean; readOnly?: boolean }): {
  client: SupabaseClient | null;
  target: "local" | "production" | "none";
} {
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "";
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
  if (!url || !key) {
    if (opts.required) throw new Error("SUPABASE_URL と SUPABASE_SERVICE_ROLE_KEY が要ります");
    return { client: null, target: "none" };
  }
  const local = isLocalUrl(url);
  // 読むだけ（collect）は本番でもよい。書き込むスクリプトは --production が要る
  if (!local && !opts.readOnly && !argv.includes("--production")) {
    throw new Error("ローカル以外の Supabase に向いています。本番で実行するときだけ --production を付けてください");
  }
  const client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  return { client, target: local ? "local" : "production" };
}

export function argValue(argv: readonly string[], name: string): string | null {
  const i = argv.indexOf(name);
  if (i === -1) return null;
  const v = argv[i + 1];
  return v && !v.startsWith("--") ? v : null;
}
