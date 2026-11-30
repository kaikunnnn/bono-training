import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, renderHook, screen } from "@testing-library/react";

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ auth: { getSession: async () => ({ data: { session: { access_token: "t" } } }) } }),
}));

import { useAIChat } from "@/hooks/useAIChat";
import ChatMessage from "@/components/ai/ChatMessage";

function sseResponse(lines: string[]) {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(c) {
        for (const l of lines) c.enqueue(encoder.encode(`data: ${l}\n\n`));
        c.close();
      },
    }),
    { headers: { "Content-Type": "text/event-stream" } }
  );
}
const jsonResponse = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const fetchMock = vi.fn();
beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

async function send(text = "質問") {
  const hook = renderHook(() => useAIChat());
  await act(async () => {
    await hook.result.current.sendMessage(text);
  });
  return hook.result.current;
}

describe("useAIChat", () => {
  it("最後まで届けば、ふつうの答え（途中で止まった印なし）", async () => {
    fetchMock.mockResolvedValue(sseResponse([JSON.stringify({ text: "答え" }), "[DONE]"]));
    const r = await send();
    expect(r.messages[1]).toMatchObject({ role: "assistant", content: "答え", isStreaming: false });
    expect(r.messages[1].interrupted).toBeFalsy();
    expect(r.error).toBeNull();
  });

  it("途中でエラー行が来たら、書きかけの答えを残して『途中で止まった』印を付ける", async () => {
    fetchMock.mockResolvedValue(
      sseResponse([JSON.stringify({ text: "前半" }), JSON.stringify({ error: "interrupted", code: "ai_interrupted" })])
    );
    const r = await send();
    expect(r.messages[1]).toMatchObject({ content: "前半", interrupted: true });
  });

  it("[DONE] が来ないまま切れても『途中で止まった』", async () => {
    fetchMock.mockResolvedValue(sseResponse([JSON.stringify({ text: "前半" })]));
    const r = await send();
    expect(r.messages[1].interrupted).toBe(true);
  });

  it("何も出ないまま切れたら、答えの枠を消して『使えません』", async () => {
    fetchMock.mockResolvedValue(sseResponse([JSON.stringify({ error: "interrupted" })]));
    const r = await send();
    expect(r.messages).toHaveLength(1);
    expect(r.error).toBe("いまAIが使えません。少し時間をおいてお試しください。");
  });

  it("混雑（ai_busy）は『混み合っています』", async () => {
    fetchMock.mockResolvedValue(jsonResponse(429, { error: "x", code: "ai_busy" }));
    const r = await send();
    expect(r.error).toBe("混み合っています。1分ほどおいてもう一度送ってください。");
  });

  it("回数の上限（user_rate_limited）は、混雑とは別の文", async () => {
    fetchMock.mockResolvedValue(jsonResponse(429, { error: "x", code: "user_rate_limited" }));
    const r = await send();
    expect(r.error).toContain("短時間に多くのリクエスト");
  });

  it("それ以外の失敗（503）は『使えません』", async () => {
    fetchMock.mockResolvedValue(jsonResponse(503, { error: "x", code: "ai_unavailable" }));
    const r = await send();
    expect(r.error).toBe("いまAIが使えません。少し時間をおいてお試しください。");
  });
});

describe("ChatMessage", () => {
  it("途中で止まった答えの下に案内を出す", () => {
    render(<ChatMessage message={{ id: "1", role: "assistant", content: "前半", interrupted: true }} />);
    expect(screen.getByText("途中で止まりました。もう一度お試しください")).toBeInTheDocument();
  });
});
