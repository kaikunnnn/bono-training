import { beforeEach, describe, expect, it, vi } from "vitest";
import { getOlderQuestions } from "./questions";
import { createClient, getCachedUser } from "@/lib/supabase/server";

const { fetchQuestions } = vi.hoisted(() => ({
  fetchQuestions: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(),
  getCachedUser: vi.fn(),
}));
vi.mock("@/lib/sanity", () => ({
  liveClient: vi.fn(() => ({ fetch: vi.fn() })),
  client: vi.fn(() => ({ fetch: fetchQuestions })),
}));
vi.mock("@/lib/questions/board-user-stats", () => ({
  adjustBoardUserStats: vi.fn(),
}));
vi.mock("@/lib/services/notifications-create", () => ({
  createNotification: vi.fn(),
}));

function question(id: string, publishedAt: string) {
  return {
    _id: id,
    title: id,
    slug: { _type: "slug", current: id },
    publishedAt,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getCachedUser).mockResolvedValue(null);
});

describe("getOlderQuestions（掲示板のもっと見る）", () => {
  it("初回表示のIDを除き、1件多く取って続きの有無とカーソルを返す", async () => {
    fetchQuestions.mockResolvedValue([
      question("q-7", "2026-10-03T00:00:00.000Z"),
      question("q-8", "2026-10-02T00:00:00.000Z"),
      question("q-9", "2026-10-01T00:00:00.000Z"),
    ]);

    const result = await getOlderQuestions({ excludeIds: ["q-1", "q-2"], limit: 2 });

    const [query, params] = fetchQuestions.mock.calls[0];
    expect(query).toContain("!(_id in $excludeIds)");
    expect(query).toContain("order(publishedAt desc, _id desc)[0...3]");
    expect(query).not.toContain("$cursorAt");
    expect(params).toEqual({ excludeIds: ["q-1", "q-2"] });
    expect(result).toMatchObject({
      ok: true,
      hasMore: true,
      nextCursor: { publishedAt: "2026-10-02T00:00:00.000Z", id: "q-8" },
    });
    if (result.ok) {
      expect(result.items.map((i) => i.question._id)).toEqual(["q-7", "q-8"]);
    }
  });

  it("カーソルを渡すと、それより古いものだけを取りに行く", async () => {
    fetchQuestions.mockResolvedValue([question("q-9", "2026-10-01T00:00:00.000Z")]);

    const result = await getOlderQuestions({
      excludeIds: ["q-1"],
      cursor: { publishedAt: "2026-10-02T00:00:00.000Z", id: "q-8" },
      limit: 2,
    });

    const [query, params] = fetchQuestions.mock.calls[0];
    expect(query).toContain(
      "(publishedAt < $cursorAt || (publishedAt == $cursorAt && _id < $cursorId))"
    );
    expect(params).toEqual({
      excludeIds: ["q-1"],
      cursorAt: "2026-10-02T00:00:00.000Z",
      cursorId: "q-8",
    });
    // 最後のページは続きなし・カーソルなし
    expect(result).toMatchObject({ ok: true, hasMore: false, nextCursor: null });
  });

  it("クライアントから来た不正な値は使わない（件数は上限20・不正IDとカーソルは捨てる）", async () => {
    fetchQuestions.mockResolvedValue([]);

    await getOlderQuestions({
      excludeIds: ["ok-id", "bad id\")]", 123, ...Array.from({ length: 80 }, (_, i) => `x${i}`)],
      cursor: { publishedAt: "not-a-date", id: "q" },
      limit: 9999,
    });

    const [query, params] = fetchQuestions.mock.calls[0];
    expect(query).toContain("[0...21]");
    expect(query).not.toContain("$cursorAt");
    expect(params.excludeIds).toHaveLength(50);
    expect(params.excludeIds[0]).toBe("ok-id");
    expect(params.excludeIds).not.toContain("bad id\")]");
  });

  it("Sanity の取得に失敗しても throw せず ok:false を返す", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    fetchQuestions.mockRejectedValue(new Error("network"));

    const result = await getOlderQuestions({ excludeIds: [] });

    expect(result).toEqual({ ok: false, error: "スレッドを読み込めませんでした" });
    spy.mockRestore();
  });

  it("会員ならそのページのIDだけでコメント数・スタンプを取りに行く", async () => {
    fetchQuestions.mockResolvedValue([
      question("q-7", "2026-10-03T00:00:00.000Z"),
      question("q-8", "2026-10-02T00:00:00.000Z"),
      question("q-9", "2026-10-01T00:00:00.000Z"),
    ]);
    vi.mocked(getCachedUser).mockResolvedValue({ id: "member-1" } as never);
    const summaryIn = vi.fn().mockResolvedValue({
      data: [
        {
          question_id: "q-7",
          comment_count: 3,
          latest_commented_at: "2026-11-01T00:00:00.000Z",
          recent_commenters: [],
        },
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

    expect(summaryIn).toHaveBeenCalledWith("question_id", ["q-7", "q-8"]);
    expect(reactionIn).toHaveBeenCalledWith("target_id", ["q-7", "q-8"]);
    expect(result.ok && result.items[0].commentCount).toBe(3);
  });
});
