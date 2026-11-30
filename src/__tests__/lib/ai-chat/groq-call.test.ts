// @vitest-environment node
import { describe, it, expect, vi } from "vitest";
import {
  AiChatUnavailableError,
  classifyError,
  parseGroqDuration,
  startCompletion,
  type CreateCompletion,
} from "@/lib/ai-chat/groq-call";
import { badKey, fakeStream, groqError, modelGone, networkDown, rateLimited, serverDown } from "./helpers";

const PRIMARY = "openai/gpt-oss-20b";
const FALLBACK = "openai/gpt-oss-120b";
const request = { messages: [{ role: "user" as const, content: "こんにちは" }] };

/** 呼ばれた順に結果（エラーなら投げる）を返す作り物の Groq */
function fakeCreate(results: unknown[]) {
  const calls: Record<string, unknown>[] = [];
  const create: CreateCompletion = async (params) => {
    calls.push(params);
    const r = results.shift();
    if (r instanceof Error) throw r;
    return r as AsyncIterable<never>;
  };
  return { create, calls };
}

const run = (results: unknown[], extra: { maxRetryWaitMs?: number; fallbackModel?: string } = {}) => {
  const { create, calls } = fakeCreate(results);
  const sleep = vi.fn(async () => {});
  const promise = startCompletion({
    create,
    request,
    primaryModel: PRIMARY,
    fallbackModel: "fallbackModel" in extra ? extra.fallbackModel : FALLBACK,
    maxTokens: 2048,
    maxRetryWaitMs: extra.maxRetryWaitMs,
    sleep,
  });
  return { promise, calls, sleep };
};

describe("startCompletion", () => {
  it("1回目で成功したら、そのまま使う", async () => {
    const { promise, calls } = run([fakeStream(["a"])]);
    const r = await promise;
    expect(r.model).toBe(PRIMARY);
    expect(r.usedFallback).toBe(false);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ model: PRIMARY, stream: true, reasoning_effort: "low", max_tokens: 2048 });
  });

  it("429 で待ちが数秒以内なら、待って同じモデルで1回だけ再送して成功", async () => {
    const { promise, calls, sleep } = run([rateLimited(2), fakeStream(["a"])]);
    const r = await promise;
    expect(sleep).toHaveBeenCalledWith(2000);
    expect(calls.map((c) => c.model)).toEqual([PRIMARY, PRIMARY]);
    expect(r.usedFallback).toBe(false);
    expect(r.alerts).toEqual([]);
  });

  it("429 で待ちが長いと、待たずに予備モデルへ切り替えて成功", async () => {
    const { promise, calls, sleep } = run([rateLimited(40), fakeStream(["a"])]);
    const r = await promise;
    expect(sleep).not.toHaveBeenCalled();
    expect(calls.map((c) => c.model)).toEqual([PRIMARY, FALLBACK]);
    expect(r.usedFallback).toBe(true);
    expect(r.alerts).toEqual([]); // 混雑だけなら通知しない
  });

  it("429 を待って再送しても 429 なら、予備モデルへ", async () => {
    const { promise, calls } = run([rateLimited(1), rateLimited(1), fakeStream(["a"])]);
    const r = await promise;
    expect(calls.map((c) => c.model)).toEqual([PRIMARY, PRIMARY, FALLBACK]);
    expect(r.model).toBe(FALLBACK);
  });

  it("404 model_not_found は予備モデルで成功し、運用に知らせる", async () => {
    const { promise, calls } = run([modelGone(), fakeStream(["a"])]);
    const r = await promise;
    expect(calls.map((c) => c.model)).toEqual([PRIMARY, FALLBACK]);
    expect(r.alerts).toEqual(["model_gone"]);
  });

  it("5xx・通信エラーも予備モデルへ", async () => {
    for (const err of [serverDown(), networkDown()]) {
      const { promise, calls } = run([err, fakeStream(["a"])]);
      const r = await promise;
      expect(r.model).toBe(FALLBACK);
      expect(calls).toHaveLength(2);
    }
  });

  it("401（キー無効）は予備に切り替えず、運用に知らせて『使えません』", async () => {
    const { promise, calls } = run([badKey(), fakeStream(["a"])]);
    const err = await promise.catch((e) => e);
    expect(err).toBeInstanceOf(AiChatUnavailableError);
    expect(err.kind).toBe("unavailable");
    expect(err.alerts).toContain("auth");
    expect(calls).toHaveLength(1);
  });

  it("両方とも失敗したら『使えません』＋運用に知らせる", async () => {
    const { promise } = run([modelGone(), serverDown()]);
    const err = await promise.catch((e) => e);
    expect(err.kind).toBe("unavailable");
    expect(err.alerts).toEqual(expect.arrayContaining(["model_gone", "all_failed"]));
  });

  it("両方とも混雑なら『混み合っています』（通知は all_failed）", async () => {
    const { promise } = run([rateLimited(30), rateLimited(30)]);
    const err = await promise.catch((e) => e);
    expect(err.kind).toBe("busy");
    expect(err.alerts).toEqual(["all_failed"]);
  });

  it("予備モデルを空にすると切り替えない", async () => {
    const { promise, calls } = run([rateLimited(30)], { fallbackModel: "" });
    const err = await promise.catch((e) => e);
    expect(err.kind).toBe("busy");
    expect(calls).toHaveLength(1);
  });

  it("gpt-oss 以外のモデルには reasoning_effort を付けない", async () => {
    const { create, calls } = fakeCreate([modelGone(), fakeStream(["a"])]);
    await startCompletion({ create, request, primaryModel: PRIMARY, fallbackModel: "llama-x", maxTokens: 100, sleep: async () => {} });
    expect(calls[0]).toHaveProperty("reasoning_effort");
    expect(calls[1]).not.toHaveProperty("reasoning_effort");
  });
});

describe("classifyError / parseGroqDuration", () => {
  it("retry-after が無いときは x-ratelimit-reset-tokens を使う", () => {
    const f = classifyError(groqError(429, "rate_limit_exceeded", { "x-ratelimit-reset-tokens": "7.66s" }));
    expect(f).toMatchObject({ type: "rate_limited", retryAfterMs: 7660 });
  });
  it("400 の提供終了コードもモデル切れとして扱う", () => {
    expect(classifyError(groqError(400, "model_decommissioned")).type).toBe("model_gone");
    expect(classifyError(groqError(400, "invalid_request")).type).toBe("bad_request");
  });
  it("Groq の時間表記を読む", () => {
    expect(parseGroqDuration("1m2.5s")).toBe(62500);
    expect(parseGroqDuration("120ms")).toBe(120);
    expect(parseGroqDuration("")).toBeUndefined();
  });
});

describe("413（1回の量が大きすぎる）", () => {
  it("予備に切り替えず、量の問題として知らせる", async () => {
    const { create, calls } = fakeCreate([groqError(413, "rate_limit_exceeded"), fakeStream(["a"])]);
    const err = await startCompletion({ create, request, primaryModel: PRIMARY, fallbackModel: FALLBACK, maxTokens: 10, sleep: async () => {} }).catch((e) => e);
    expect(err.kind).toBe("unavailable");
    expect(err.alerts).toEqual(["too_large"]);
    expect(calls).toHaveLength(1);
  });
});
