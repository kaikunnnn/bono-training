/**
 * 連絡済みの一覧（オーナーのローカルの contacted.json）を member_mail_manual_holds に写す（更新前の声かけ renewal_first_3m で外す人）。
 * オーナーが `!` で実行する（週1回。毎週月曜の数字チェックと同じタイミング）。
 *
 *   npx tsx scripts/member-mail/sync-manual-holds.ts            … dry-run（既定。読むだけ。件数だけ出す）
 *   npx tsx scripts/member-mail/sync-manual-holds.ts --apply    … 書き込む（止める条件に当たらないときだけ）
 *     --skip-unmatched     … Stripe・会員と結びつかない行（一致しない・メールが読めない）を飛ばして残りを書く（飛ばした件数だけ出す）
 *     --allow-mass-delete  … 消す行が今の行の半分を超える・一覧が空でも書く
 *   オプション: --keys-file <path>      （既定 ~/Library/Application Support/BONOAnalytics/news-mail.env）
 *               --contacted-file <path> （既定 ~/Library/Application Support/BONOAnalytics/contacted.json）
 *
 * - 鍵のファイルから読む鍵: SUPABASE_URL・SUPABASE_SERVICE_ROLE_KEY・STRIPE_API_KEY（Stripe の読み取り専用の鍵。分析側と同じ名前）
 * - user_id の引き方は分析側と同じ道: 一覧のメール ＝ Stripe 顧客のメール → Stripe 顧客 → stripe_customers（live）の user_id
 * - 止める条件（manual-holds-sync.ts の applyBlockReason）:
 *     日付がおかしい行（実在しない・今日（日本時間）より後）がある → どの行も書かない（飛ばせない）
 *     一時的に読めなかった Stripe 顧客がある → 書かない
 *     一致しなかった行・メールが読めない行がある → 書かない（--skip-unmatched なら飛ばして書く）
 *     消す行が今の行の半分を超える・一覧が空で表に行がある → 書かない（--allow-mass-delete なら書く）
 * - 書くとき: 一致した人を入れる／直す、一覧から消えた人を消す、最後に同期した時刻（member_mail_settings.manual_holds_synced_at）を入れる
 * - 日付が空の人は、表にもう行があればその日のまま、無ければ今日（日本時間）を連絡日にする
 * ★メール・名前・user_id・顧客ID は表示しない（件数だけ）。エラーも状態コードだけを出す（文言にメールが入りうるため）
 * ★本番の表に書くのはオーナーだけ。エージェントは実行しない
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { jstDateString } from "../../src/lib/member-mail/dates";
import {
  applyBlockReason,
  classifyStripeCustomer,
  isMassDelete,
  parseContacted,
  planManualHoldsSync,
  skippedCount,
  type ParsedContacted,
  type SyncCounts,
} from "../../src/lib/member-mail/manual-holds-sync";

const DEFAULT_KEYS_FILE = join(homedir(), "Library/Application Support/BONOAnalytics/news-mail.env");
const DEFAULT_CONTACTED_FILE = join(homedir(), "Library/Application Support/BONOAnalytics/contacted.json");
const PRODUCTION_PROJECT_REF = "fryogvfhymnpiqwssmuu";
const KEYS = ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "STRIPE_API_KEY"] as const;
type Keys = Partial<Record<(typeof KEYS)[number], string>>;
const PAGE = 1000;
const CHUNK = 100;
const STRIPE_WORKERS = 8;

const argv = process.argv.slice(2);

function argValue(name: string): string | null {
  const i = argv.indexOf(name);
  if (i === -1) return null;
  const v = argv[i + 1];
  return v && !v.startsWith("--") ? v : null;
}

function stop(message: string): never {
  console.log(message);
  process.exit(2);
}

/** KEY=VALUE の行を読む（# のコメント・空行・前後の引用符を無視）。使う鍵だけを返す。値は表示しない */
function readKeys(path: string): Keys {
  const out: Keys = {};
  for (const raw of readFileSync(path, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^(?:export\s+)?([A-Z_]+)\s*=\s*(.*)$/.exec(line);
    if (!m || !(KEYS as readonly string[]).includes(m[1])) continue;
    const value = m[2].replace(/^(['"])(.*)\1$/, "$2");
    if (value) out[m[1] as (typeof KEYS)[number]] = value;
  }
  return out;
}

function isLocalUrl(url: string): boolean {
  return /^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url);
}

/** stripe_customers（live）の 顧客ID → user_id */
async function readCustomerUsers(client: SupabaseClient): Promise<{ customerId: string; userId: string }[]> {
  const out: { customerId: string; userId: string }[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await client
      .from("stripe_customers")
      .select("id, user_id, stripe_customer_id")
      .eq("environment", "live")
      .not("user_id", "is", null)
      .order("id")
      .range(from, from + PAGE - 1);
    if (error) stop(`stripe_customers を読めませんでした（${error.code || "unknown"}）`);
    for (const r of data ?? []) {
      if (typeof r.user_id === "string" && typeof r.stripe_customer_id === "string") {
        out.push({ customerId: r.stripe_customer_id, userId: r.user_id });
      }
    }
    if (!data || data.length < PAGE) break;
  }
  return out;
}

/** 今の表の中身 user_id → contacted_on */
async function readExisting(client: SupabaseClient): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await client
      .from("member_mail_manual_holds")
      .select("user_id, contacted_on")
      .order("user_id")
      .range(from, from + PAGE - 1);
    if (error) stop(`連絡済みの表を読めませんでした（${error.code || "unknown"}）。マイグレーション 20261203100000 を当てたか確かめてください`);
    for (const r of data ?? []) out.set(r.user_id as string, String(r.contacted_on));
    if (!data || data.length < PAGE) break;
  }
  return out;
}

/** 待ってから読み直す回数（429・5xx・通信の失敗だけ。Stripe の読み取りの上限に当たったときのため） */
const STRIPE_RETRIES = 4;

/**
 * Stripe 顧客を1人読む。429（上限）・5xx・通信の失敗は、少し待って読み直す（Retry-After があればその秒数）。
 * 読み直しても失敗したら最後の応答を返す（または投げる）＝呼び出し側で「一時的に読めなかった」に数える
 */
async function fetchCustomerWithRetry(apiKey: string, id: string): Promise<Response> {
  for (let attempt = 0; ; attempt += 1) {
    let res: Response | null = null;
    try {
      res = await fetch(`https://api.stripe.com/v1/customers/${encodeURIComponent(id)}`, {
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.timeout(15_000),
      });
    } catch (error) {
      if (attempt >= STRIPE_RETRIES) throw error;
    }
    if (res && res.status !== 429 && res.status < 500) return res;
    if (res && attempt >= STRIPE_RETRIES) return res;
    const retryAfter = Number(res?.headers.get("retry-after"));
    const waitMs = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 500 * 2 ** attempt;
    await new Promise((r) => setTimeout(r, Math.min(waitMs, 10_000) + Math.floor(Math.random() * 250)));
  }
}

/**
 * Stripe 顧客のメール（照合用）を読む。権限が無ければ止める。
 * 一時的に読めなかった顧客は failures（書き込みを止める）、削除済み・見つからない顧客は gone（止めない）に数える
 */
async function readCustomerEmails(
  apiKey: string,
  customerIds: readonly string[],
): Promise<{ emails: Map<string, string>; failures: number; gone: number }> {
  const emails = new Map<string, string>();
  let failures = 0;
  let gone = 0;
  let noPermission = false;
  const queue = [...new Set(customerIds)];
  async function worker() {
    for (;;) {
      const id = queue.shift();
      if (id === undefined || noPermission) return;
      try {
        const res = await fetchCustomerWithRetry(apiKey, id);
        const body = res.ok ? await res.json() : null;
        const read = classifyStripeCustomer(res.status, body);
        if (read.kind === "no_permission") {
          noPermission = true;
          return;
        }
        if (read.kind === "failed") failures += 1;
        else if (read.kind === "gone") gone += 1;
        else if (read.email) emails.set(id, read.email);
      } catch {
        failures += 1;
      }
    }
  }
  await Promise.all(Array.from({ length: STRIPE_WORKERS }, worker));
  if (noPermission) stop("Stripe の鍵に顧客を読む権限がありません（401/403）。何もせずに止めます");
  return { emails, failures, gone };
}

function printCounts(counts: SyncCounts, stripeFailures: number, stripeGone: number) {
  console.log(
    [
      `一覧の人数: ${counts.listed}`,
      `一致した: ${counts.matched}`,
      `一致しなかった: ${counts.unmatched}`,
      `日付が空: ${counts.blankDates}`,
      `日付がおかしい（実在しない・今日より後など。あれば書き込まない）: ${counts.invalidDates}`,
      `メールが読めない行: ${counts.invalidEmails}`,
      `Stripe の顧客を読めなかった（一時的。あれば書き込まない）: ${stripeFailures}`,
      `Stripe の顧客が削除済み・見つからない（書き込みは止めない）: ${stripeGone}`,
      `表に入れる: ${counts.toInsert}`,
      `表の日付を直す: ${counts.toUpdate}`,
      `表から消す: ${counts.toDelete}（今の行: ${counts.existing}${isMassDelete(counts) ? "。半分を超える／一覧が空" : ""}）`,
      `変わらない: ${counts.unchanged}`,
    ].join("\n"),
  );
}

async function main() {
  const apply = argv.includes("--apply");
  const skipUnmatched = argv.includes("--skip-unmatched");
  const allowMassDelete = argv.includes("--allow-mass-delete");
  const keysFile = argValue("--keys-file") ?? DEFAULT_KEYS_FILE;
  const contactedFile = argValue("--contacted-file") ?? DEFAULT_CONTACTED_FILE;
  if (!existsSync(keysFile)) stop("鍵のファイルがありません");
  if (!existsSync(contactedFile)) stop("連絡済みの一覧（contacted.json）がありません");
  const keys = readKeys(keysFile);
  const url = keys.SUPABASE_URL ?? "";
  if (!url || !keys.SUPABASE_SERVICE_ROLE_KEY) stop("鍵のファイルに SUPABASE_URL と SUPABASE_SERVICE_ROLE_KEY が要ります");
  if (!keys.STRIPE_API_KEY) stop("鍵のファイルに STRIPE_API_KEY（Stripe の読み取り専用の鍵）が要ります");
  const local = isLocalUrl(url);
  if (!local && !url.includes(PRODUCTION_PROJECT_REF)) stop("SUPABASE_URL がローカルでも本番のプロジェクトでもありません。何もせずに止めます");

  const today = jstDateString(new Date());
  let contacted: ParsedContacted;
  try {
    contacted = parseContacted(JSON.parse(readFileSync(contactedFile, "utf8")), today);
  } catch {
    stop("連絡済みの一覧を読めませんでした（JSON の形を確かめてください）");
  }

  const client = createClient(url, keys.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const [customerUsers, existing] = await Promise.all([readCustomerUsers(client), readExisting(client)]);
  const { emails, failures, gone } = await readCustomerEmails(
    keys.STRIPE_API_KEY!,
    customerUsers.map((c) => c.customerId),
  );
  const plan = planManualHoldsSync({ contacted, customerEmails: emails, customerUsers, existing, today });

  console.log(`向け先: ${local ? "ローカル" : "本番"}／${apply ? "書き込む（--apply）" : "dry-run（書き込まない）"}`);
  printCounts(plan.counts, failures, gone);
  const block = applyBlockReason(plan.counts, failures, { skipUnmatched, allowMassDelete });
  if (!apply) {
    if (block) console.log(`このままだと --apply でも止まります: ${block}`);
    console.log("dry-run なので書き込んでいません。内容がよければ --apply を付けて実行してください");
    return;
  }
  if (block) stop(`${block}。書き込まずに止めます（一覧を確かめてから、もう一度 dry-run してください）`);
  if (skipUnmatched && skippedCount(plan.counts) > 0) console.log(`結びつかない行を飛ばしました: ${skippedCount(plan.counts)} 件`);

  const rows = [...plan.upserts].map(([user_id, contacted_on]) => ({ user_id, contacted_on }));
  for (let i = 0; i < rows.length; i += CHUNK) {
    const { error } = await client
      .from("member_mail_manual_holds")
      .upsert(rows.slice(i, i + CHUNK), { onConflict: "user_id" });
    if (error) stop(`表に書けませんでした（${error.code || "unknown"}）。途中まで書いた可能性があります。もう一度実行してください`);
  }
  for (let i = 0; i < plan.deletes.length; i += CHUNK) {
    const { error } = await client
      .from("member_mail_manual_holds")
      .delete()
      .in("user_id", plan.deletes.slice(i, i + CHUNK));
    if (error) stop(`表から消せませんでした（${error.code || "unknown"}）。もう一度実行してください`);
  }
  const { error: syncError } = await client
    .from("member_mail_settings")
    .update({ manual_holds_synced_at: new Date().toISOString() })
    .eq("id", 1);
  if (syncError) stop(`同期した時刻を残せませんでした（${syncError.code || "unknown"}）。もう一度実行してください`);
  console.log("書き込みました");
}

main().catch(() => {
  // 文言にメールなどが入りうるので出さない
  console.log("途中で止まりました（詳細は出していません）");
  process.exit(1);
});
