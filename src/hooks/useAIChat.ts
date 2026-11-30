"use client";

import { useState, useCallback, useRef } from 'react';
import { createClient } from '@/lib/supabase/client';

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  isStreaming?: boolean;
  /** 答えの途中で止まった（画面の答えの下に「途中で止まりました」を出す） */
  interrupted?: boolean;
}

// 会員向けの文。サーバー（/api/ai-chat）が返す code で出し分ける。
const AI_BUSY_MESSAGE = '混み合っています。1分ほどおいてもう一度送ってください。';
const AI_UNAVAILABLE_MESSAGE = 'いまAIが使えません。少し時間をおいてお試しください。';
const USER_RATE_LIMITED_MESSAGE =
  '短時間に多くのリクエストがありました。しばらく時間をおいてから再度お試しください。';

export function useAIChat() {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const sendMessage = useCallback(async (userInput: string) => {
    if (!userInput.trim() || isLoading) return;

    setError(null);

    const userMessage: ChatMessage = {
      id: crypto.randomUUID(),
      role: 'user',
      content: userInput.trim(),
    };

    const assistantMessage: ChatMessage = {
      id: crypto.randomUUID(),
      role: 'assistant',
      content: '',
      isStreaming: true,
    };

    setMessages((prev) => [...prev, userMessage, assistantMessage]);
    setIsLoading(true);

    // APIに送るメッセージ履歴（新しいユーザーメッセージを含む）
    const historyForApi = [
      ...messages.map((m) => ({ role: m.role, content: m.content })),
      { role: 'user' as const, content: userInput.trim() },
    ];

    abortRef.current = new AbortController();

    /**
     * 答えが途中で止まったとき。書きかけの答えがあれば残して「途中で止まりました」を付け、
     * まだ何も出ていなければ答えの枠を消して「使えません」を出す。
     */
    let gotText = false;
    const markInterrupted = () => {
      if (!gotText) {
        setError(AI_UNAVAILABLE_MESSAGE);
        setMessages((prev) => prev.filter((m) => m.id !== assistantMessage.id));
        return;
      }
      setMessages((prev) =>
        prev.map((m) => (m.id === assistantMessage.id ? { ...m, interrupted: true } : m))
      );
    };

    try {
      // /api/ai-chat はログイン必須（C-1）。Supabase セッションから Bearer トークンを付与する。
      const supabase = createClient();
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (!session?.access_token) {
        setError('ログインが必要です。ログインしてからもう一度お試しください。');
        setMessages((prev) => prev.filter((m) => m.id !== assistantMessage.id));
        setIsLoading(false);
        return;
      }

      const response = await fetch('/api/ai-chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ messages: historyForApi }),
        signal: abortRef.current.signal,
      });

      if (!response.ok) {
        const status = response.status;
        console.error(`[BONO AI] /api/ai-chat エラー status=${status}`);
        // サーバーは { error, code } を返す。混雑（ai_busy）と回数の上限（user_rate_limited）は
        // どちらも 429 なので、status ではなく code で出し分ける。
        let code: string | undefined;
        try {
          code = (await response.json())?.code;
        } catch {
          // 本文が JSON でない（Vercel 側のエラーページ等）
        }
        const fail = (message: string) => {
          setError(message);
          setMessages((prev) => prev.filter((m) => m.id !== assistantMessage.id));
          setIsLoading(false);
        };
        if (status === 401) return fail('ログインが必要です。ログインしてからもう一度お試しください。');
        if (status === 403) return fail('この機能は有料メンバー限定です。');
        if (code === 'ai_busy') return fail(AI_BUSY_MESSAGE);
        if (code === 'user_rate_limited' || status === 429) return fail(USER_RATE_LIMITED_MESSAGE);
        if (status >= 500) {
          // 原因は Vercel のログ（[ai-chat] Error）で確かめる。運用 Slack にも通知が出る。
          console.error('[BONO AI] サーバー側のエラー。Vercel のログで [ai-chat] Error を確認してください');
        } else if (status === 404) {
          console.error('[BONO AI] /api/ai-chat が見つかりません。Vercel にデプロイされていない可能性があります');
        }
        return fail(AI_UNAVAILABLE_MESSAGE);
      }

      const reader = response.body?.getReader();
      if (!reader) throw new Error('ストリームの読み取りに失敗しました');

      const decoder = new TextDecoder();
      let buffer = '';
      // 最後まで届いたら [DONE] が来る。来ないまま終わった・エラー行が来たら「途中で止まった」
      let sawDone = false;
      let sawError = false;

      while (!sawDone && !sawError) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';

        for (const line of lines) {
          if (!line.startsWith('data: ')) continue;
          const data = line.slice(6).trim();
          if (data === '[DONE]') {
            sawDone = true;
            break;
          }

          try {
            const parsed = JSON.parse(data);
            if (parsed.error) {
              sawError = true;
              break;
            }
            if (parsed.text) {
              gotText = true;
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantMessage.id
                    ? { ...m, content: m.content + parsed.text }
                    : m
                )
              );
            }
          } catch {
            // parse error - skip
          }
        }
      }

      if (!sawDone) {
        reader.cancel().catch(() => {});
        markInterrupted();
      }
    } catch (err: unknown) {
      if (err instanceof Error && err.name === 'AbortError') return;
      console.error('[BONO AI] 送信エラー:', err);
      markInterrupted();
    } finally {
      // ストリーミング完了
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantMessage.id ? { ...m, isStreaming: false } : m
        )
      );
      setIsLoading(false);
    }
  }, [messages, isLoading]);

  const clearMessages = useCallback(() => {
    setMessages([]);
    setError(null);
  }, []);

  return { messages, isLoading, error, sendMessage, clearMessages };
}
