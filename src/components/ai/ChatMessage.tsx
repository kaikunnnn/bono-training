"use client";

import React from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { cn } from '@/lib/utils';
import type { ChatMessage as ChatMessageType } from '@/hooks/useAIChat';
import { AIAvatar } from './AIAvatar';

interface ChatMessageProps {
  message: ChatMessageType;
}

const ChatMessage = ({ message }: ChatMessageProps) => {
  const isUser = message.role === 'user';

  if (isUser) {
    return (
      <div className="flex justify-end">
        <div className="max-w-[80%] bg-foreground text-background rounded-2xl rounded-tr-sm px-4 py-3 text-sm leading-relaxed">
          {message.content}
        </div>
      </div>
    );
  }

  return (
    <div className="flex justify-start gap-3">
      {/* アバター（AIAvatar 共通コンポーネント） */}
      <AIAvatar />

      {/* メッセージ本文 */}
      <div className="max-w-[85%] min-w-0">
        <div
          className={cn(
            'text-sm leading-relaxed text-foreground',
            '[&>*+*]:mt-3',
            '[&_p]:leading-relaxed',
            '[&_ul]:list-disc [&_ul]:pl-5 [&_ul]:space-y-1',
            '[&_ol]:list-decimal [&_ol]:pl-5 [&_ol]:space-y-1',
            '[&_li]:leading-relaxed',
            '[&_strong]:font-bold',
            '[&_a]:text-blue-600 [&_a]:underline [&_a]:underline-offset-2 [&_a]:hover:text-blue-700',
            '[&_h2]:text-base [&_h2]:font-bold [&_h2]:mt-4',
            '[&_h3]:text-sm [&_h3]:font-bold [&_h3]:mt-3',
            '[&_code]:bg-muted [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:rounded [&_code]:text-xs',
            '[&_table]:w-full [&_table]:border-collapse [&_table]:text-xs',
            '[&_th]:border [&_th]:border-border [&_th]:bg-muted [&_th]:px-2 [&_th]:py-1.5 [&_th]:text-left [&_th]:font-bold',
            '[&_td]:border [&_td]:border-border [&_td]:px-2 [&_td]:py-1.5 [&_td]:align-top',
          )}
        >
          {message.content ? (
            <ReactMarkdown
              // AI は比較の答えで表を使うことがあるため、表（GFM）を表示できるようにする
              remarkPlugins={[remarkGfm]}
              components={{
                // 幅の狭い画面でも表がはみ出さないよう、横にスクロールできる箱で包む
                table: ({ children }) => (
                  <div className="overflow-x-auto">
                    <table>{children}</table>
                  </div>
                ),
                a: ({ href, children }) => (
                  <a href={href} target={href?.startsWith('http') ? '_blank' : undefined} rel="noopener noreferrer">
                    {children}
                  </a>
                ),
              }}
            >
              {message.content}
            </ReactMarkdown>
          ) : null}
          {message.isStreaming && (
            <span className="inline-block w-1.5 h-4 bg-foreground/40 rounded-sm animate-pulse ml-0.5 align-middle" />
          )}
        </div>
        {message.interrupted && (
          <p className="mt-2 text-xs text-destructive">途中で止まりました。もう一度お試しください</p>
        )}
      </div>
    </div>
  );
};

export default ChatMessage;
