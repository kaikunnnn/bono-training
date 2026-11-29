"use client";

import { useState, useCallback, useRef } from 'react';
import { createClient } from '@/lib/supabase/client';

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  isStreaming?: boolean;
}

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
        if (status === 401) {
          setError('ログインが必要です。ログインしてからもう一度お試しください。');
          setMessages((prev) => prev.filter((m) => m.id !== assistantMessage.id));
          setIsLoading(false);
          return;
        } else if (status === 403) {
          setError('この機能は有料メンバー限定です。');
          setMessages((prev) => prev.filter((m) => m.id !== assistantMessage.id));
          setIsLoading(false);
          return;
        } else if (status === 429) {
          setError('短時間に多くのリクエストがありました。しばらく時間をおいてから再度お試しください。');
          setMessages((prev) => prev.filter((m) => m.id !== assistantMessage.id));
          setIsLoading(false);
          return;
        } else if (status >= 500) {
          // 500 の原因はキー未設定に限らない（例: AI のモデルが提供終了して 404 が返り、500 になった）。
          // 原因は Vercel のログ（[ai-chat] Error）で確かめる。
          console.error('[BONO AI] サーバー側のエラー。Vercel のログで [ai-chat] Error を確認してください');
        } else if (status === 404) {
          console.error('[BONO AI] /api/ai-chat が見つかりません。Vercel にデプロイされていない可能性があります');
        } else if (status === 405) {
          console.error('[BONO AI] Method Not Allowed — POST 以外のリクエストが送られています');
        }
        throw new Error(`APIエラー (${status})`);
      }

      const reader = response.body?.getReader();
      if (!reader) throw new Error('ストリームの読み取りに失敗しました');

      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';

        for (const line of lines) {
          if (!line.startsWith('data: ')) continue;
          const data = line.slice(6).trim();
          if (data === '[DONE]') break;

          try {
            const parsed = JSON.parse(data);
            if (parsed.text) {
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
    } catch (err: unknown) {
      if (err instanceof Error && err.name === 'AbortError') return;
      console.error('[BONO AI] 送信エラー:', err);
      setError('いまAIが使えません。少し時間をおいてお試しください。');
      setMessages((prev) => prev.filter((m) => m.id !== assistantMessage.id));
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
