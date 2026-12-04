"use client";

import { useEffect, useRef, useState } from "react";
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
  /** 初回表示（新しくコメントが付いた順の先頭6件）で出しているスレッドID。続きからは除く */
  initialIds: string[];
  /** 初回表示の続きがあるか（サーバーで並び順の一覧から判定済み） */
  initialHasMore: boolean;
  /** 最初の表示の最後のスレッドの位置。「もっと見る」はここから続ける */
  initialCursor: OlderQuestionsCursor | null;
}

type Status = "idle" | "loading" | "error";

/**
 * 「もっと見る」で読み足した状態を、スレッドを開く直前に sessionStorage に残し、
 * 戻ってきたときに復元する（戻ると6件に戻ってしまい、また押し直しになるのを防ぐ）。
 * 読み書きはすべて try/catch（プライベートモード等で使えなくても普通に動く）。
 */
const RESTORE_STORAGE_KEY = "bono:questions:load-more:v2";
/** これより古い保存は使わない（一覧の中身が変わっている可能性が高いため） */
const RESTORE_MAX_AGE_MS = 30 * 60 * 1000;

interface SavedState {
  /** 初回表示のID並び。初回表示が変わっていたら復元しない */
  key: string;
  savedAt: number;
  items: QuestionListItem[];
  cursor: OlderQuestionsCursor | null;
  hasMore: boolean;
  scrollY: number;
}

function readSavedState(key: string): SavedState | null {
  try {
    const raw = window.sessionStorage.getItem(RESTORE_STORAGE_KEY);
    if (!raw) return null;
    window.sessionStorage.removeItem(RESTORE_STORAGE_KEY);
    const saved = JSON.parse(raw) as SavedState;
    if (saved.key !== key || !Array.isArray(saved.items)) return null;
    if (Date.now() - saved.savedAt > RESTORE_MAX_AGE_MS) return null;
    return saved;
  } catch {
    return null;
  }
}

function writeSavedState(state: SavedState) {
  try {
    window.sessionStorage.setItem(RESTORE_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // 保存できなくても一覧は使える（戻ったときに6件からになるだけ）
  }
}

/**
 * 掲示板一覧の「もっと見る」。初回の6件の下に、同じ並び順（新しくコメントが付いた順）のまま残りを
 * 10件ずつ読み足す。あとから入った会員でも過去のスレッドを全部さかのぼれるようにする。
 *
 * - 読み込み中はボタンを無効化し、ref でも二重実行を止める（連打・ダブルクリック対策）
 * - 失敗時は読み込み済みのカードを残したまま、文言とボタンでもう一度試せるようにする
 * - 最後まで読んだらボタンを消し「すべて表示しました」を出す
 */
export function QuestionListLoadMore({
  initialIds,
  initialHasMore,
  initialCursor,
}: QuestionListLoadMoreProps) {
  const [items, setItems] = useState<QuestionListItem[]>([]);
  const [hasMore, setHasMore] = useState(initialHasMore);
  const [status, setStatus] = useState<Status>("idle");
  const [loadedOnce, setLoadedOnce] = useState(false);
  const cursorRef = useRef<OlderQuestionsCursor | null>(initialCursor);
  const inFlightRef = useRef(false);
  const seenIdsRef = useRef<Set<string>>(new Set(initialIds));
  const containerRef = useRef<HTMLDivElement>(null);
  const restoreScrollRef = useRef<number | null>(null);
  const restoreKey = initialIds.join(",");

  // 戻ってきたとき: 読み足していた分を復元する（SSR とずらさないためマウント後に読む）
  useEffect(() => {
    const saved = readSavedState(restoreKey);
    if (!saved || saved.items.length === 0) return;
    const restored = saved.items.filter((item) => {
      const id = item?.question?._id;
      if (!id || seenIdsRef.current.has(id)) return false;
      seenIdsRef.current.add(id);
      return true;
    });
    cursorRef.current = saved.cursor;
    restoreScrollRef.current = saved.scrollY;
    // sessionStorage はマウント後にしか読めないため、ここで state に戻す
    setItems(restored);
    setHasMore(saved.hasMore);
    setLoadedOnce(true);
  }, [restoreKey]);

  // 復元したカードが描画されてから、開く前のスクロール位置へ戻す
  useEffect(() => {
    if (restoreScrollRef.current === null) return;
    const y = restoreScrollRef.current;
    restoreScrollRef.current = null;
    requestAnimationFrame(() => window.scrollTo(0, y));
  }, [items]);

  // クリック時に最新の値を読むための ref
  const itemsRef = useRef(items);
  const hasMoreRef = useRef(hasMore);
  useEffect(() => {
    itemsRef.current = items;
    hasMoreRef.current = hasMore;
  }, [items, hasMore]);

  // 一覧のどれかのスレッドを開く直前に、読み足した状態を保存する
  useEffect(() => {
    const list = containerRef.current?.parentElement;
    if (!list) return;
    function handleClick(event: MouseEvent) {
      const target = event.target as HTMLElement | null;
      if (!target?.closest("a[href^='/questions/']")) return;
      if (itemsRef.current.length === 0) return;
      writeSavedState({
        key: restoreKey,
        savedAt: Date.now(),
        items: itemsRef.current,
        cursor: cursorRef.current,
        hasMore: hasMoreRef.current,
        scrollY: window.scrollY,
      });
    }
    list.addEventListener("click", handleClick, true);
    return () => list.removeEventListener("click", handleClick, true);
  }, [restoreKey]);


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

      <div
        ref={containerRef}
        className="flex flex-col items-center gap-2 pt-4"
        aria-live="polite"
      >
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
