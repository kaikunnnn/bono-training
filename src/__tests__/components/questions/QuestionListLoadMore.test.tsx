import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QuestionListLoadMore } from "@/components/questions/QuestionListLoadMore";
import { getOlderQuestions, type QuestionListItem } from "@/lib/services/questions";
import type { Question } from "@/types/sanity";

vi.mock("@/lib/services/questions", () => ({
  getOlderQuestions: vi.fn(),
}));

function item(id: string): QuestionListItem {
  return {
    question: {
      _id: id,
      title: `スレッド ${id}`,
      slug: { current: id },
      publishedAt: "2026-08-01T00:00:00Z",
      questionContent: [],
      author: { displayName: "投稿者", avatarUrl: null },
    } as unknown as Question,
    commentCount: 0,
    reactionCounts: { cheer: 0, thanks: 0, insight: 0 },
    lastActivityAt: "2026-08-01T00:00:00Z",
    recentCommenters: [],
  };
}

const CURSOR0 = {
  lastActivityAt: "2026-09-01T00:00:00.000Z",
  publishedAt: "2026-09-01T00:00:00.000Z",
  id: "q-2",
};

function cursor(id: string) {
  return { lastActivityAt: "2026-08-01T00:00:00Z", publishedAt: "2026-08-01T00:00:00Z", id };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

afterEach(() => {
  vi.clearAllMocks();
  window.sessionStorage.clear();
});

describe("QuestionListLoadMore（掲示板のもっと見る）", () => {
  it("続きがなければボタンを出さない", () => {
    render(<QuestionListLoadMore initialIds={["a"]} initialHasMore={false} initialCursor={null} />);
    expect(screen.queryByRole("button", { name: "もっと見る" })).toBeNull();
  });

  it("連打しても1回しか読み込まず、カーソルを引き継いで最後まで読める", async () => {
    const first = deferred<Awaited<ReturnType<typeof getOlderQuestions>>>();
    vi.mocked(getOlderQuestions)
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce({ ok: true, items: [item("q-9")], hasMore: false, nextCursor: null });

    render(<QuestionListLoadMore initialIds={["q-1", "q-2"]} initialHasMore initialCursor={CURSOR0} />);
    const button = screen.getByRole("button", { name: "もっと見る" });
    fireEvent.click(button);
    fireEvent.click(button);
    fireEvent.click(button);
    expect(getOlderQuestions).toHaveBeenCalledTimes(1);
    expect(getOlderQuestions).toHaveBeenLastCalledWith({
      excludeIds: ["q-1", "q-2"],
      cursor: CURSOR0,
      limit: 10,
    });

    first.resolve({
      ok: true,
      // 初回表示と同じIDが紛れても二重に出さない
      items: [item("q-7"), item("q-1"), item("q-8")],
      hasMore: true,
      nextCursor: cursor("q-8"),
    });
    await screen.findByText("スレッド q-7");
    expect(screen.queryByText("スレッド q-1")).toBeNull();
    expect(screen.getByText("スレッド q-8")).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "もっと見る" }));
    await screen.findByText("スレッド q-9");
    expect(getOlderQuestions).toHaveBeenLastCalledWith({
      excludeIds: ["q-1", "q-2"],
      cursor: cursor("q-8"),
      limit: 10,
    });

    // 最後のページ: ボタンが消えて「すべて表示しました」
    expect(screen.queryByRole("button", { name: "もっと見る" })).toBeNull();
    expect(screen.getByText("すべてのスレッドを表示しました")).not.toBeNull();
  });

  it("失敗しても読み込み済みを残し、もう一度試せる", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(getOlderQuestions)
      .mockResolvedValueOnce({
        ok: true,
        items: [item("q-7")],
        hasMore: true,
        nextCursor: cursor("q-7"),
      })
      .mockResolvedValueOnce({ ok: false, error: "x" })
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce({ ok: true, items: [item("q-8")], hasMore: false, nextCursor: null });

    render(<QuestionListLoadMore initialIds={["q-1"]} initialHasMore initialCursor={CURSOR0} />);
    fireEvent.click(screen.getByRole("button", { name: "もっと見る" }));
    await screen.findByText("スレッド q-7");

    fireEvent.click(screen.getByRole("button", { name: "もっと見る" }));
    const retry = await screen.findByRole("button", { name: "もう一度読み込む" });
    expect(screen.getByRole("alert")).not.toBeNull();
    expect(screen.getByText("スレッド q-7")).not.toBeNull();

    // 例外（通信断など）でも同じく再試行できる
    fireEvent.click(retry);
    await waitFor(() => expect(getOlderQuestions).toHaveBeenCalledTimes(3));
    fireEvent.click(await screen.findByRole("button", { name: "もう一度読み込む" }));
    await screen.findByText("スレッド q-8");
    // 再試行も同じカーソルから
    expect(vi.mocked(getOlderQuestions).mock.calls[3][0]).toMatchObject({
      cursor: cursor("q-7"),
    });
    expect(screen.queryByRole("alert")).toBeNull();
    spy.mockRestore();
  });

  it("スレッドを開く前に保存し、戻ってきたら読み足した分とカーソルを復元する", async () => {
    vi.mocked(getOlderQuestions)
      .mockResolvedValueOnce({
        ok: true,
        items: [item("q-7")],
        hasMore: true,
        nextCursor: cursor("q-7"),
      })
      .mockResolvedValueOnce({ ok: true, items: [item("q-8")], hasMore: false, nextCursor: null });

    const first = render(
      <div>
        <QuestionListLoadMore initialIds={["q-1"]} initialHasMore initialCursor={CURSOR0} />
      </div>
    );
    fireEvent.click(screen.getByRole("button", { name: "もっと見る" }));
    const link = (await screen.findByText("スレッド q-7")).closest("a")!;
    link.addEventListener("click", (event) => event.preventDefault());
    fireEvent.click(link);
    first.unmount();

    // 戻ってきた（同じ初回表示で再マウント）
    render(
      <div>
        <QuestionListLoadMore initialIds={["q-1"]} initialHasMore initialCursor={CURSOR0} />
      </div>
    );
    await screen.findByText("スレッド q-7");
    fireEvent.click(screen.getByRole("button", { name: "もっと見る" }));
    await screen.findByText("スレッド q-8");
    expect(vi.mocked(getOlderQuestions).mock.calls[1][0]).toMatchObject({
      cursor: cursor("q-7"),
    });
  });

  it("初回表示が変わっていたら保存した状態は使わない", async () => {
    window.sessionStorage.setItem(
      "bono:questions:load-more:v2",
      JSON.stringify({
        key: "old-1",
        savedAt: Date.now(),
        items: [item("q-7")],
        cursor: null,
        hasMore: false,
        scrollY: 0,
      })
    );
    render(<QuestionListLoadMore initialIds={["new-1"]} initialHasMore initialCursor={CURSOR0} />);
    await waitFor(() =>
      expect(window.sessionStorage.getItem("bono:questions:load-more:v2")).toBeNull()
    );
    expect(screen.queryByText("スレッド q-7")).toBeNull();
    expect(screen.getByRole("button", { name: "もっと見る" })).not.toBeNull();
  });
});
