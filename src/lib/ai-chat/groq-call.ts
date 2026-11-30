/**
 * AIチャットの Groq 呼び出し（止まりにくくするための「待って1回再送」「予備モデル」）。
 *
 * - 対象はストリームが始まる前の失敗だけ（HTTP の返事が失敗だったとき）。
 *   始まった後の途中切れは route 側で「途中で止まりました」として扱う。
 * - Groq SDK の自動リトライは使わない（maxRetries: 0 で作る）。SDK に任せると
 *   retry-after が長くてもそのまま待ってしまい、会員を何十秒も待たせるため。
 * - client / sleep は差し替えられるようにして、テストでは作り物を使う。
 */

/** Groq に送る1回分の中身（model は呼び出しごとに差し替える） */
export interface CompletionRequest {
  messages: { role: "system" | "user" | "assistant"; content: string }[];
}

/** ストリームの1かけら（使うところだけ） */
export interface CompletionChunk {
  choices: { delta?: { content?: string | null } }[];
}

/** groq.chat.completions.create の、ここで使う形だけ */
export type CreateCompletion = (
  params: Record<string, unknown>
) => Promise<AsyncIterable<CompletionChunk>>;

/** 失敗の種類 */
export type FailureType =
  | "rate_limited" // 429: 1分あたりの上限に当たった（混雑）
  | "model_gone" // 404 model_not_found など: モデルが提供終了・名前違い
  | "auth" // 401: キーが無効
  | "server" // 5xx: Groq 側の不調
  | "network" // 通信エラー・タイムアウト
  | "too_large" // 413: 1回に送る量がモデルの1分あたり上限そのものを超えた（待っても予備でも通らない）
  | "bad_request"; // 400 など: 送った中身が受け付けられない（設定・コードの問題）

export interface ClassifiedFailure {
  type: FailureType;
  status?: number;
  code?: string;
  /** 429 のときに Groq が示した待ち時間（ミリ秒）。わからなければ undefined */
  retryAfterMs?: number;
}

export interface AttemptLog {
  model: string;
  failure: ClassifiedFailure;
}

/** 運用に知らせる理由（Slack 通知の種類） */
export type AlertReason = "model_gone" | "auth" | "all_failed" | "bad_request" | "too_large";

/** 会員に出す文の種類 */
export type MemberFacingKind = "busy" | "unavailable";

export class AiChatUnavailableError extends Error {
  readonly kind: MemberFacingKind;
  readonly attempts: AttemptLog[];
  readonly alerts: AlertReason[];
  constructor(kind: MemberFacingKind, attempts: AttemptLog[], alerts: AlertReason[]) {
    super(
      `AI chat unavailable (${kind}): ` +
        attempts.map((a) => `${a.model}=${a.failure.type}${a.failure.status ? `/${a.failure.status}` : ""}`).join(", ")
    );
    this.name = "AiChatUnavailableError";
    this.kind = kind;
    this.attempts = attempts;
    this.alerts = alerts;
  }
}

export interface StartResult {
  stream: AsyncIterable<CompletionChunk>;
  model: string;
  usedFallback: boolean;
  /** 成功したが運用に知らせたいこと（例: 1つ目のモデルが提供終了していた） */
  alerts: AlertReason[];
  attempts: AttemptLog[];
}

export interface StartOptions {
  create: CreateCompletion;
  request: CompletionRequest;
  primaryModel: string;
  /** 空・同じモデルなら予備は使わない */
  fallbackModel?: string;
  maxTokens: number;
  /** 429 のとき、この時間以内の待ちならサーバー側で待って1回だけ再送する */
  maxRetryWaitMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

/** 待ってから再送する上限（これより長い待ちは、会員を待たせずに予備モデルへ） */
export const DEFAULT_MAX_RETRY_WAIT_MS = 5_000;

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** gpt-oss（考えるモデル）だけが reasoning_effort を受け付ける。他に送ると 400 になる */
export const isReasoningModel = (model: string): boolean => model.startsWith("openai/gpt-oss");

export function buildParams(model: string, request: CompletionRequest, maxTokens: number) {
  return {
    model,
    messages: request.messages,
    stream: true,
    // gpt-oss は答える前に「考える」文を出し、その分も max_tokens に含まれる。
    // low にして考える量を抑え、答えの本文が途中で切れないよう上限に余裕を持たせる。
    ...(isReasoningModel(model) ? { reasoning_effort: "low" } : {}),
    max_tokens: maxTokens,
  };
}

/** "7.66s" / "1m2.5s" / "120ms" のような Groq の時間表記をミリ秒に */
export function parseGroqDuration(value: string | null | undefined): number | undefined {
  if (!value) return undefined;
  const re = /(\d+(?:\.\d+)?)(ms|h|m|s)/g;
  let total = 0;
  let matched = false;
  let m: RegExpExecArray | null;
  while ((m = re.exec(value))) {
    matched = true;
    const n = parseFloat(m[1]);
    total += m[2] === "ms" ? n : m[2] === "s" ? n * 1000 : m[2] === "m" ? n * 60_000 : n * 3_600_000;
  }
  return matched ? total : undefined;
}

interface HeaderLike {
  get(name: string): string | null;
}

/** 429 の返事から「何ミリ秒待てばよいか」を読む */
export function readRetryAfterMs(headers: HeaderLike | undefined): number | undefined {
  if (!headers) return undefined;
  const ms = headers.get("retry-after-ms");
  if (ms && !Number.isNaN(parseFloat(ms))) return parseFloat(ms);
  const ra = headers.get("retry-after");
  if (ra) {
    const sec = parseFloat(ra);
    if (!Number.isNaN(sec)) return sec * 1000;
    const date = Date.parse(ra);
    if (!Number.isNaN(date)) return Math.max(0, date - Date.now());
  }
  // retry-after が無いときは、1分あたりトークン枠の回復までの時間を使う
  return parseGroqDuration(headers.get("x-ratelimit-reset-tokens"));
}

/** Groq SDK のエラー（APIError / APIConnectionError）を種類に分ける */
export function classifyError(err: unknown): ClassifiedFailure {
  const e = err as {
    status?: unknown;
    headers?: HeaderLike;
    error?: { error?: { code?: string }; code?: string };
    code?: string;
  } | null;
  const status = typeof e?.status === "number" ? e.status : undefined;
  const code = e?.error?.error?.code ?? e?.error?.code ?? (typeof e?.code === "string" ? e.code : undefined);

  if (status === undefined) return { type: "network", code };
  if (status === 429) return { type: "rate_limited", status, code, retryAfterMs: readRetryAfterMs(e?.headers) };
  if (status === 401) return { type: "auth", status, code };
  if (status === 413) return { type: "too_large", status, code };
  if (status === 404 || code === "model_not_found" || code === "model_decommissioned") {
    return { type: "model_gone", status, code };
  }
  if (status >= 500 || status === 408) return { type: "server", status, code };
  return { type: "bad_request", status, code };
}

/** 予備モデルに切り替える意味がある失敗か（401 はキーの問題なので予備でも同じく失敗する） */
const shouldFallback = (f: ClassifiedFailure) =>
  f.type === "rate_limited" || f.type === "model_gone" || f.type === "server" || f.type === "network";

/**
 * 1つ目のモデルで送り、だめなら（短い待ちの 429 は1回だけ再送）予備モデルで1回だけ送る。
 * どれも始められなければ AiChatUnavailableError を投げる。
 */
export async function startCompletion(opts: StartOptions): Promise<StartResult> {
  const sleep = opts.sleep ?? defaultSleep;
  const maxWait = opts.maxRetryWaitMs ?? DEFAULT_MAX_RETRY_WAIT_MS;
  const attempts: AttemptLog[] = [];

  type Outcome =
    | { ok: true; stream: AsyncIterable<CompletionChunk> }
    | { ok: false; failure: ClassifiedFailure };
  const tryModel = async (model: string): Promise<Outcome> => {
    try {
      return { ok: true, stream: await opts.create(buildParams(model, opts.request, opts.maxTokens)) };
    } catch (err) {
      const failure = classifyError(err);
      attempts.push({ model, failure });
      return { ok: false, failure };
    }
  };

  const alertsFrom = (): AlertReason[] => {
    const set = new Set<AlertReason>();
    for (const a of attempts) {
      if (a.failure.type === "model_gone") set.add("model_gone");
      if (a.failure.type === "auth") set.add("auth");
      if (a.failure.type === "bad_request") set.add("bad_request");
      if (a.failure.type === "too_large") set.add("too_large");
    }
    return [...set];
  };

  // 1つ目のモデル
  let outcome = await tryModel(opts.primaryModel);
  if (outcome.ok) {
    return { stream: outcome.stream, model: opts.primaryModel, usedFallback: false, alerts: [], attempts };
  }
  let result = outcome.failure;

  // 429 で待ちが短ければ、待って1回だけ再送
  if (result.type === "rate_limited" && result.retryAfterMs !== undefined && result.retryAfterMs <= maxWait) {
    await sleep(Math.max(0, result.retryAfterMs));
    outcome = await tryModel(opts.primaryModel);
    if (outcome.ok) {
      return { stream: outcome.stream, model: opts.primaryModel, usedFallback: false, alerts: [], attempts };
    }
    result = outcome.failure;
  }

  const fallback = opts.fallbackModel?.trim();
  if (shouldFallback(result) && fallback && fallback !== opts.primaryModel) {
    const fb = await tryModel(fallback);
    if (fb.ok) {
      return { stream: fb.stream, model: fallback, usedFallback: true, alerts: alertsFrom(), attempts };
    }
    const allBusy = attempts.every((a) => a.failure.type === "rate_limited");
    throw new AiChatUnavailableError(allBusy ? "busy" : "unavailable", attempts, [
      ...alertsFrom(),
      "all_failed",
    ]);
  }

  // 予備に切り替えない（401 / 400 / 413）か、予備が無い
  const kind: MemberFacingKind = result.type === "rate_limited" ? "busy" : "unavailable";
  const alerts = alertsFrom();
  if (!alerts.some((a) => a === "auth" || a === "bad_request" || a === "too_large")) alerts.push("all_failed");
  throw new AiChatUnavailableError(kind, attempts, alerts);
}
