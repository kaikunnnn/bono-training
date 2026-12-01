/**
 * scripts/news-mail の Supabase クライアント（service_role）。#366 スライス2。
 *
 * 安全のため、ローカル（127.0.0.1 / localhost）以外に向けるときは --production を付けたときだけ動く。
 * 本番への書き込み（register-draft / decide）は、オーナーが `!` で実行する決まり（AI は本番に向けて実行しない）。
 * 鍵: SUPABASE_URL（無ければ NEXT_PUBLIC_SUPABASE_URL）と SUPABASE_SERVICE_ROLE_KEY。値は表示しない。
 *
 * 本番の鍵の置き場所（2026-12-01 決定）: リポジトリの .env.local には頼らず、--keys-file のファイル
 *   （既定 ~/Library/Application Support/BONOAnalytics/news-mail.env。雛形は scripts/news-mail/news-mail.env.example）から読む。
 *   --production のときは最初に「URL が本番のプロジェクト（fryogvfhymnpiqwssmuu）であること」と「CRON_SECRET があること」を確かめ、
 *   どちらかが欠けていれば何もせずに止める。
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export const DEFAULT_ENV_FILE = join(homedir(), "Library/Application Support/BONOAnalytics/news-mail.env");
export const PRODUCTION_PROJECT_REF = "fryogvfhymnpiqwssmuu";
const ENV_KEYS = ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "CRON_SECRET", "NEWS_MAIL_SITE_ORIGIN"] as const;

/** KEY=VALUE の行を読む（# のコメント・空行・前後の引用符を無視）。知っている鍵だけを返す */
export function parseEnvFile(source: string): Partial<Record<(typeof ENV_KEYS)[number], string>> {
  const out: Partial<Record<(typeof ENV_KEYS)[number], string>> = {};
  for (const raw of source.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^(?:export\s+)?([A-Z_]+)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1] as (typeof ENV_KEYS)[number];
    if (!(ENV_KEYS as readonly string[]).includes(key)) continue;
    const value = m[2].replace(/^(['"])(.*)\1$/, "$2");
    if (value) out[key] = value;
  }
  return out;
}

/**
 * 鍵のファイルを読み込む（process.env に入れる）。
 * - explicitOnly: --keys-file を付けたときだけ読む（collect。エージェントが既定のファイルの鍵を黙って使わないように）
 * - --production のときは、本番の URL と CRON_SECRET がそろっていなければ止める（例外）
 * 返すのは読んだファイルのパス（読まなければ null）。値は表示しない
 */
export function loadNewsMailEnv(argv: readonly string[], opts: { explicitOnly?: boolean } = {}): string | null {
  // ★node の --env-file と名前が重なると tsx が node に渡してしまうので --keys-file にした（環境変数 NEWS_MAIL_KEYS_FILE でもよい）
  const given = argValue(argv, "--keys-file") ?? process.env.NEWS_MAIL_KEYS_FILE ?? null;
  const path = given ?? (opts.explicitOnly ? null : DEFAULT_ENV_FILE);
  let loaded: string | null = null;
  if (path) {
    if (!existsSync(path)) {
      if (given || argv.includes("--production")) throw new Error(`鍵のファイルがありません: ${path}`);
    } else {
      const vars = parseEnvFile(readFileSync(path, "utf8"));
      for (const [k, v] of Object.entries(vars)) process.env[k] = v;
      loaded = path;
    }
  }
  if (argv.includes("--production")) {
    const url = process.env.SUPABASE_URL || "";
    if (!url.includes(PRODUCTION_PROJECT_REF)) throw new Error("SUPABASE_URL が本番のプロジェクトではありません。何もせずに止めます");
    if (!process.env.SUPABASE_SERVICE_ROLE_KEY) throw new Error("SUPABASE_SERVICE_ROLE_KEY がありません。何もせずに止めます");
    if (!process.env.CRON_SECRET) throw new Error("CRON_SECRET がありません。何もせずに止めます");
  }
  return loaded;
}

export function isLocalUrl(url: string): boolean {
  return /^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url);
}

export function supabaseFromEnv(argv: readonly string[], opts: { required: boolean; readOnly?: boolean }): {
  client: SupabaseClient | null;
  target: "local" | "production" | "none";
} {
  // --production のときは鍵のファイルの SUPABASE_URL だけを使う（NEXT_PUBLIC_* に落ちない）
  const url = argv.includes("--production")
    ? process.env.SUPABASE_URL || ""
    : process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "";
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
