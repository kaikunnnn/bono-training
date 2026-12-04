import { beforeEach, describe, expect, it, vi } from "vitest";
import { getOlderQuestions, getQuestionListPage } from "./questions";
import { createClient, getCachedUser } from "@/lib/supabase/server";
import { getLatestCommentTimes } from "@/lib/questions/latest-comment-times";

const { liveFetch, cdnFetch } = vi.hoisted(() => ({
  liveFetch: vi.fn(),
  cdnFetch: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(),
  getCachedUser: vi.fn(),
}));
vi.mock("@/lib/sanity", () => ({
  liveClient: vi.fn(() => ({ fetch: liveFetch })),
  client: vi.fn(() => ({ fetch: cdnFetch })),
}));
vi.mock("@/lib/questions/latest-comment-times", () => ({
  getLatestCommentTimes: vi.fn(),
}));
vi.mock("@/lib/questions/board-user-stats", () => ({
  adjustBoardUserStats: vi.fn(),
}));
vi.mock("@/lib/services/notifications-create", () => ({
  createNotification: vi.fn(),
}));

/** 公開日の新しい順に q-1 … q-n（q-1 がいちばん新しい） */
function index(n: number) {
  return Array.from({ length: n }, (_, i) => ({
    _id: `q-${i + 1}`,
    publishedAt: new Date(Date.UTC(2026, 9, 30 - i)).toISOString(),
  }));
}

/** Sanity の fetch モック: 並び順用の一覧とカード取得を問い合わせで見分ける */
function sanity(all: Array<{ _id: string; publishedAt: string }>) {
  return vi.fn(async (query: string, params: { ids?: string[] }) => {
    if (query.includes("_id in $ids")) {
      // わざと順番を崩して返す（並び順はサーバー側で付け直す）
      return [...(params.ids ?? [])].reverse().map((id) => ({
        _id: id,
        title: id,
        slug: { _type: "slug", current: id },
        publishedAt: all.find((q) => q._id === id)?.publishedAt,
      }));
    }
    return all;
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getCachedUser).mockResolvedValue(null);
  vi.mocked(getLatestCommentTimes).mockResolvedValue(new Map());
});

describe("掲示板一覧: 新しくコメントが付いた順", () => {
  it("最初の表示は、古いスレッドでも最近コメントが付けば先頭に来る（ログインしていなくても）", async () => {
    const all = index(28);
    liveFetch.mockImplementation(sanity(all));
    vi.mocked(getLatestCommentTimes).mockResolvedValue(
      new Map([["q-28", "2026-11-20T00:00:00.000+00:00"]]),
    );

    const page = await getQuestionListPage({ limit: 6 });

    expect(page.items.map((i) => i.question._id)).toEqual(["q-28", "q-1", "q-2", "q-3", "q-4", "q-5"]);
    expect(page.items[0].lastActivityAt).toBe("2026-11-20T00:00:00.000Z");
    expect(page.hasMore).toBe(true);
    expect(page.nextCursor).toMatchObject({ id: "q-5" });
    // カード用の本文は表示する6件だけ取る
    const cardCall = liveFetch.mock.calls.find(([q]) => String(q).includes("_id in $ids"));
    expect(cardCall?.[1].ids).toHaveLength(6);
    // ゲストは会員用の集計を取りに行かない
    expect(createClient).not.toHaveBeenCalled();
    expect(cdnFetch).not.toHaveBeenCalled();
  });

  it("もっと見るを最後まで押すと、28件が重複・抜けなく同じ順で出る", async () => {
    const all = index(28);
    liveFetch.mockImplementation(sanity(all));
    cdnFetch.mockImplementation(sanity(all));
    vi.mocked(getLatestCommentTimes).mockResolvedValue(
      new Map([
        ["q-28", "2026-11-20T00:00:00Z"],
        ["q-15", "2026-11-19T00:00:00Z"],
      ]),
    );

    const first = await getQuestionListPage({ limit: 6 });
    const initialIds = first.items.map((i) => i.question._id);
    const shown = [...initialIds];
    let cursor = first.nextCursor;
    let hasMore = first.hasMore;
    let clicks = 0;
    while (hasMore) {
      const result = await getOlderQuestions({ excludeIds: initialIds, cursor, limit: 10 });
      if (!result.ok) throw new Error(result.error);
      shown.push(...result.items.map((i) => i.question._id));
      cursor = result.nextCursor;
      hasMore = result.hasMore;
      clicks++;
    }

    expect(clicks).toBe(3);
    expect(new Set(shown).size).toBe(28);
    expect(shown.slice(0, 3)).toEqual(["q-28", "q-15", "q-1"]);
    expect(shown.at(-1)).toBe("q-27");
    expect(cursor).toBeNull();
  });

  it("クライアントから来た不正な値は使わない（件数は上限20・不正IDとカーソルは捨てる）", async () => {
    const all = index(40);
    cdnFetch.mockImplementation(sanity(all));

    const result = await getOlderQuestions({
      excludeIds: ["q-1", "bad id\")]", 123, ...Array.from({ length: 80 }, (_, i) => `x${i}`)],
      cursor: { lastActivityAt: "not-a-date", publishedAt: "2026-01-01T00:00:00Z", id: "q" },
      limit: 9999,
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      // カーソルは捨てられて先頭から。q-1 は除外。件数は20件まで
      expect(result.items).toHaveLength(20);
      expect(result.items[0].question._id).toBe("q-2");
    }
  });

  it("会員ならそのページのIDだけでコメント数・スタンプを取りに行く", async () => {
    const all = index(3);
    cdnFetch.mockImplementation(sanity(all));
    vi.mocked(getCachedUser).mockResolvedValue({ id: "member-1" } as never);
    const summaryIn = vi.fn().mockResolvedValue({
      data: [
        { question_id: "q-1", comment_count: 3, latest_commented_at: null, recent_commenters: [] },
      ],
      error: null,
    });
    const reactionIn = vi.fn().mockResolvedValue({ data: [], error: null });
    const from = vi.fn((table: string) =>
      table === "question_comment_summaries"
        ? { select: vi.fn(() => ({ in: summaryIn })) }
        : { select: vi.fn(() => ({ eq: vi.fn(() => ({ in: reactionIn })) })) }
    );
    vi.mocked(createClient).mockResolvedValue({ from } as never);

    const result = await getOlderQuestions({ excludeIds: [], limit: 2 });

    expect(summaryIn).toHaveBeenCalledWith("question_id", ["q-1", "q-2"]);
    expect(reactionIn).toHaveBeenCalledWith("target_id", ["q-1", "q-2"]);
    expect(result.ok && result.items[0].commentCount).toBe(3);
  });

  it("Sanity の取得に失敗しても throw せず ok:false を返す", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    cdnFetch.mockRejectedValue(new Error("network"));

    const result = await getOlderQuestions({ excludeIds: [] });

    expect(result).toEqual({ ok: false, error: "スレッドを読み込めませんでした" });
    spy.mockRestore();
  });
});
