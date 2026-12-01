/**
 * Edge Functions で使う Supabase の鍵を1か所で取得する。
 *
 * 新しい鍵（publishable / secret）があればそれを使い、無ければ legacy 鍵
 * （anon / service_role）へ戻る。新しい鍵は Supabase が環境変数へ JSON で自動的に入れる:
 *   SUPABASE_SECRET_KEYS      = {"default":"sb_secret_..."}
 *   SUPABASE_PUBLISHABLE_KEYS = {"default":"sb_publishable_..."}
 * 出典: https://supabase.com/docs/guides/functions/secrets
 *
 * 【重要】
 * - 外部 import を持たない（deno test をオフラインで回せるようにする）。
 * - 鍵の値は一切ログに出さない（先頭の一部も出さない）。どちらの鍵を使ったか（new / legacy）だけを
 *   起動ごとに1回ログに出す。
 * - どちらの鍵も無いときは "" を返す。呼び出し側の createClient が今と同じくエラーにする。
 */

const NEW_KEY_NAME = "default";

type EnvGetter = (name: string) => string | undefined;

function readDefaultKey(json: string | undefined): string | undefined {
  if (!json) return undefined;
  try {
    const key = JSON.parse(json)?.[NEW_KEY_NAME];
    return typeof key === "string" && key.length > 0 ? key : undefined;
  } catch {
    return undefined;
  }
}

export type KeySource = "new" | "legacy" | "none";
type KeyKind = "secret" | "publishable";
type Logger = (message: string) => void;

// 1回の起動（isolate）で種類ごとに1回だけログを出すための印。
const loggedKinds = new Set<KeyKind>();

/** テスト用: ログ済みの印を消す */
export function resetKeySourceLogForTest(): void {
  loggedKinds.clear();
}

/**
 * どちらの鍵を使ったかを「種類だけ」ログに出す（値・先頭文字は出さない）。
 * 例: [supabase-keys] secret=new
 * legacy 無効化の前に、全関数のログで new になっていることを確かめるために使う。
 */
function logKeySource(kind: KeyKind, source: KeySource, log: Logger): void {
  if (loggedKinds.has(kind)) return;
  loggedKinds.add(kind);
  log(`[supabase-keys] ${kind}=${source}`);
}

function pickKey(
  kind: KeyKind,
  newVar: string,
  legacyVar: string,
  getEnv: EnvGetter,
  log: Logger,
): string {
  const newKey = readDefaultKey(getEnv(newVar));
  if (newKey) {
    logKeySource(kind, "new", log);
    return newKey;
  }
  const legacyKey = getEnv(legacyVar);
  if (legacyKey) {
    logKeySource(kind, "legacy", log);
    return legacyKey;
  }
  logKeySource(kind, "none", log);
  return "";
}

const defaultEnv: EnvGetter = (name) => Deno.env.get(name);
const defaultLog: Logger = (message) => console.log(message);

/** 管理者用の鍵（RLS を通らない）。サーバー側でのみ使う。 */
export function getSupabaseSecretKey(
  getEnv: EnvGetter = defaultEnv,
  log: Logger = defaultLog,
): string {
  return pickKey(
    "secret",
    "SUPABASE_SECRET_KEYS",
    "SUPABASE_SERVICE_ROLE_KEY",
    getEnv,
    log,
  );
}

/** 公開用の鍵（RLS の対象）。 */
export function getSupabasePublishableKey(
  getEnv: EnvGetter = defaultEnv,
  log: Logger = defaultLog,
): string {
  return pickKey(
    "publishable",
    "SUPABASE_PUBLISHABLE_KEYS",
    "SUPABASE_ANON_KEY",
    getEnv,
    log,
  );
}
