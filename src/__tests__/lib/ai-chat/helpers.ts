import { APIConnectionError, APIError } from "groq-sdk";
import type { CompletionChunk } from "@/lib/ai-chat/groq-call";

/** Groq が返すのと同じ形のエラー（本物の SDK のクラスで作る） */
export function groqError(status: number, code: string, headers: Record<string, string> = {}) {
  return APIError.generate(
    status,
    { error: { message: `fake ${code}`, type: "invalid_request_error", code } },
    undefined,
    new Headers(headers)
  );
}

export const rateLimited = (retryAfterSec?: number) =>
  groqError(429, "rate_limit_exceeded", retryAfterSec !== undefined ? { "retry-after": String(retryAfterSec) } : {});
export const modelGone = () => groqError(404, "model_not_found");
export const badKey = () => groqError(401, "invalid_api_key");
export const serverDown = () => groqError(503, "service_unavailable");
export const networkDown = () => new APIConnectionError({ message: "fake connection error" });

/** 文字を順に流す作り物のストリーム。failAfter を指定すると、その数だけ流してから例外 */
export function fakeStream(parts: string[], failAfter?: number): AsyncIterable<CompletionChunk> {
  return {
    async *[Symbol.asyncIterator]() {
      for (let i = 0; i < parts.length; i++) {
        if (failAfter !== undefined && i === failAfter) throw new Error("fake stream broke");
        yield { choices: [{ delta: { content: parts[i] } }] };
      }
      if (failAfter !== undefined && failAfter >= parts.length) throw new Error("fake stream broke");
    },
  };
}
