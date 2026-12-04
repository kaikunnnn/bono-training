"use client";

import { useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { QuestionCard } from "@/components/questions/QuestionCard";
import {
  getOlderQuestions,
  type OlderQuestionsCursor,
  type QuestionListItem,
} from "@/lib/services/questions";

/** 「もっと見る」1回で読み込む件数 */
export const LOAD_MORE_PAGE_SIZE = 10;

interface QuestionListLoadMoreProps {
  /** 初回表示（最新6件・浮上ソート）で出しているスレッドID。続きからは除く */
  initialIds: string[];
  /** 初回表示の続きがありそうか（初回が上限件数ちょうどなら true） */
  initialHasMore: boolean;
}

type Status = "idle" | "loading" | "error";

/**
 * 掲示板一覧の「もっと見る」。初回の6件の下に、残りのスレッドを公開日の新しい順で
 * 10件ずつ読み足す。あとから入った会員でも過去のスレッドを全部さかのぼれるようにする。
 *
 * - 読み込み中はボタンを無効化し、ref でも二重実行を止める（連打・ダブルクリック対策）
 * - 失敗時は読み込み済みのカードを残したまま、文言とボタンでもう一度試せるようにする
 * - 最後まで読んだらボタンを消し「すべて表示しました」を出す
 */
export function QuestionListLoadMore({
  initialIds,
  initialHasMore,
}: QuestionListLoadMoreProps) {
  const [items, setItems] = useState<QuestionListItem[]>([]);
  const [hasMore, setHasMore] = useState(initialHasMore);
  const [status, setStatus] = useState<Status>("idle");
  const [loadedOnce, setLoadedOnce] = useState(false);
  const cursorRef = useRef<OlderQuestionsCursor | null>(null);
  const inFlightRef = useRef(false);
  const seenIdsRef = useRef<Set<string>>(new Set(initialIds));

  async function handleLoadMore() {
    if (inFlightRef.current || !hasMore) return;
    inFlightRef.current = true;
    setStatus("loading");

    try {
      const result = await getOlderQuestions({
        excludeIds: initialIds,
        cursor: cursorRef.current,
        limit: LOAD_MORE_PAGE_SIZE,
      });

      if (!result.ok) {
        setStatus("error");
        return;
      }

      // 念のためIDで重複を除く（初回表示分・読み込み済み分）
      const fresh = result.items.filter((item) => {
        const id = item.question._id;
        if (seenIdsRef.current.has(id)) return false;
        seenIdsRef.current.add(id);
        return true;
      });

      cursorRef.current = result.nextCursor;
      setItems((prev) => [...prev, ...fresh]);
      setHasMore(result.hasMore);
      setLoadedOnce(true);
      setStatus("idle");
    } catch (error) {
      // ネットワーク断・デプロイ直後のアクション不一致など
      console.error("[QuestionListLoadMore]", error);
      setStatus("error");
    } finally {
      inFlightRef.current = false;
    }
  }

  const isLoading = status === "loading";

  return (
    <>
      {items.map((item) => (
        <QuestionCard key={item.question._id} item={item} showEngagement />
      ))}

      <div className="flex flex-col items-center gap-2 pt-4" aria-live="polite">
        {status === "error" && (
          <p className="text-sm text-muted-foreground" role="alert">
            スレッドを読み込めませんでした。時間をおいてもう一度お試しください。
          </p>
        )}

        {hasMore ? (
          <Button
            type="button"
            variant="secondary"
            onClick={handleLoadMore}
            disabled={isLoading}
            aria-busy={isLoading}
          >
            {isLoading && <Loader2 className="animate-spin" aria-hidden="true" />}
            {isLoading
              ? "読み込み中…"
              : status === "error"
                ? "もう一度読み込む"
                : "もっと見る"}
          </Button>
        ) : (
          loadedOnce && (
            <p className="text-sm text-muted-foreground">
              すべてのスレッドを表示しました
            </p>
          )
        )}
      </div>
    </>
  );
}
