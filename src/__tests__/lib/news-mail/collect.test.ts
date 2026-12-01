// @vitest-environment node
// 新着・イベントのお知らせ（#366 スライス2）のネタの選び方。Sanity から読んだ形の行を渡して確かめる（タイトル・slug は架空）。
import { describe, it, expect } from "vitest";
import {
  collectNews,
  contentUrl,
  eventState,
  judgeEnough,
  lessonFirstPublishedAt,
  type CollectInput,
  type RawEvent,
} from "@/lib/news-mail/collect";

const NOW = new Date("2026-12-03T09:00:00+09:00"); // 木曜の朝
const SINCE = new Date("2026-11-23T08:00:00+09:00");

function input(over: Partial<CollectInput> = {}): CollectInput {
  return { since: SINCE, now: NOW, lessons: [], articles: [], guides: [], blogPosts: [], stories: [], events: [], ...over };
}

function event(over: Partial<RawEvent> = {}): RawEvent {
  return { _id: "e", title: "もくもく会", slug: "mokumoku", publishedAt: "2026-11-01T00:00:00Z", ...over };
}

describe("レッスンの公開日", () => {
  it("紐づく記事のいちばん古い公開日をレッスンの公開日にする。記事の日付が無ければ null（擬似日付・_createdAt は使わない）", () => {
    expect(lessonFirstPublishedAt({ articlePublishedAts: ["2026-11-30T00:00:00Z", "2026-11-25T00:00:00Z"] })).toBe(
      "2026-11-25T00:00:00.000Z",
    );
    expect(lessonFirstPublishedAt({ articlePublishedAts: [] })).toBeNull();
  });

  it("記事を足しただけの古いレッスンは新しいレッスンにならず、足した記事はレッスンごとに1項目にまとまる", () => {
    const r = collectNews(
      input({
        lessons: [
          { _id: "old", title: "前からあるレッスン", slug: "old", articlePublishedAts: ["2025-01-01T00:00:00Z", "2026-11-30T00:00:00Z"] },
        ],
        articles: [
          { _id: "a1", title: "追加1", slug: "a1", publishedAt: "2026-11-30T00:00:00Z", lessonId: "old", lessonTitle: "前からあるレッスン", lessonSlug: "old", isPremium: true },
          { _id: "a2", title: "追加2", slug: "a2", publishedAt: "2026-12-01T00:00:00Z", lessonId: "old", lessonTitle: "前からあるレッスン", lessonSlug: "old", isPremium: false },
        ],
      }),
    );
    expect(r.counts).toMatchObject({ lesson: 0, article: 1 });
    expect(r.items[0]).toMatchObject({
      kind: "article",
      title: "前からあるレッスン",
      url: "https://www.bo-no.design/lessons/old",
      membersOnly: false, // 無料の記事が1本ある
      publishedAt: "2026-12-01T00:00:00.000Z",
    });
    expect(r.items[0].articles?.map((a) => a.url)).toEqual([
      "https://www.bo-no.design/contents/a1",
      "https://www.bo-no.design/contents/a2",
    ]);
  });

  it("新しいレッスンの記事は記事として出さず、レッスンの newArticleCount に数える。無料の記事が無ければ会員限定", () => {
    const r = collectNews(
      input({
        lessons: [
          {
            _id: "new",
            title: "新しいレッスン",
            slug: "new-lesson",
            isPremium: false,
            articlePublishedAts: ["2026-11-28T00:00:00Z", "2026-11-29T00:00:00Z"],
            articlePremiums: [true, true],
            thumbnailUrl: "https://cdn.sanity.io/images/x.png",
          },
        ],
        articles: [
          { _id: "a1", title: "1本目", slug: "a1", publishedAt: "2026-11-28T00:00:00Z", lessonId: "new" },
          { _id: "a2", title: "2本目", slug: "a2", publishedAt: "2026-11-29T00:00:00Z", lessonId: "new" },
        ],
      }),
    );
    expect(r.items).toHaveLength(1);
    expect(r.items[0]).toMatchObject({
      kind: "lesson",
      url: "https://www.bo-no.design/lessons/new-lesson",
      publishedAt: "2026-11-28T00:00:00.000Z",
      newArticleCount: 2,
      articleCount: 2,
      freeArticleCount: 0,
      membersOnly: true,
      imageUrl: "https://cdn.sanity.io/images/x.png",
    });
  });

  it("公開日の分からないレッスンは新着に数えない。Sanity で作ったのが前回より後なら untrusted に出す（前なら黙って外す）", () => {
    const r = collectNews(
      input({
        lessons: [
          { _id: "x", title: "作ったばかり", slug: "x", articlePublishedAts: [], createdAt: "2026-11-30T00:00:00Z" },
          { _id: "y", title: "古い", slug: "y", articlePublishedAts: [], createdAt: "2024-01-01T00:00:00Z" },
        ],
      }),
    );
    expect(r.items).toHaveLength(0);
    expect(r.untrusted.map((u) => u.title)).toEqual(["作ったばかり"]);
  });
});

describe("公開日の範囲", () => {
  it("前回より前・今より後（予約）の公開は入れない。読みもの・ブログ・体験談のURLと会員限定", () => {
    const r = collectNews(
      input({
        guides: [
          { _id: "g1", title: "読みもの", slug: "g1", publishedAt: "2026-11-25T00:00:00Z", isPremium: true },
          { _id: "g2", title: "前回より前", slug: "g2", publishedAt: "2026-11-20T00:00:00Z" },
          { _id: "g3", title: "予約", slug: "g3", publishedAt: "2026-12-10T00:00:00Z" },
        ],
        blogPosts: [{ _id: "b", title: "ブログ", slug: "b", publishedAt: "2026-11-26T00:00:00Z", isPremium: true }],
        stories: [{ _id: "s", title: "体験談", slug: "s", publishedAt: "2026-11-27T00:00:00Z" }],
      }),
    );
    expect(r.items.map((i) => [i.kind, i.url, i.membersOnly])).toEqual([
      ["guide", "https://www.bo-no.design/guide/g1", true],
      ["story", "https://www.bo-no.design/stories/s", false],
      ["blog", "https://www.bo-no.design/blog/b", false], // ブログは誰でも読める
    ]);
  });

  it("slug が無いものは URL を作れないので untrusted に出す", () => {
    const r = collectNews(input({ stories: [{ _id: "s", title: "slugなし", slug: null, publishedAt: "2026-11-27T00:00:00Z" }] }));
    expect(r.items).toHaveLength(0);
    expect(r.untrusted).toEqual([{ kind: "story", title: "slugなし", url: null, reason: "slug が無い" }]);
  });
});

describe("イベント（開催日で選ぶ）", () => {
  it("これから・開催中は入れ、終わったものは入れない。公開日が古くても開催がこれからなら入る", () => {
    expect(eventState(event({ eventStartAt: "2026-12-09T10:00:00Z" }), NOW)).toBe("upcoming");
    // 当日中はまだ開催中
    expect(eventState(event({ eventStartAt: "2026-12-03T00:00:00Z" }), NOW)).toBe("ongoing");
    expect(eventState(event({ eventStartAt: "2026-12-01T10:00:00Z" }), NOW)).toBeNull();
    // 終わりの日時が入っていれば、それまでは開催中
    expect(
      eventState(event({ eventStartAt: "2026-11-20T00:00:00Z", eventEndAt: "2026-12-10T00:00:00Z" }), NOW),
    ).toBe("ongoing");
    expect(
      eventState(event({ eventStartAt: "2026-11-20T00:00:00Z", eventEndAt: "2026-12-01T00:00:00Z" }), NOW),
    ).toBeNull();
    // 概算（下旬）と、年の無い概算（判定できないので入れない）
    expect(eventState(event({ eventYear: 2026, eventMonth: 12, eventPeriod: "late" }), NOW)).toBe("upcoming");
    expect(eventState(event({ eventMonth: 12, eventPeriod: "late" }), NOW)).toBeNull();
  });

  it("項目には開催日の表示・状態・前回より後に公開か・会員限定は分からない（null）が入る。開催の早い順", () => {
    const r = collectNews(
      input({
        events: [
          event({ _id: "e2", slug: "later", eventStartAt: "2026-12-16T10:00:00Z", publishedAt: "2026-11-26T00:00:00Z" }),
          event({ _id: "e1", slug: "sooner", eventStartAt: "2026-12-09T10:00:00Z" }),
          event({ _id: "e0", slug: "ended", eventStartAt: "2026-11-25T10:00:00Z" }),
        ],
      }),
    );
    expect(r.items.map((i) => i.url)).toEqual([
      "https://www.bo-no.design/events/sooner",
      "https://www.bo-no.design/events/later",
    ]);
    expect(r.items[1]).toMatchObject({ eventState: "upcoming", eventDateLabel: "2026年12月16日(水)", newSinceLast: true, membersOnly: null });
    expect(r.items[0].newSinceLast).toBe(false);
  });
});

describe("送れる量がたまったか", () => {
  it("新しいレッスンかイベントが1つ以上、かつ項目が3つ以上で enough", () => {
    const zero = { lesson: 0, article: 0, guide: 0, blog: 0, story: 0, event: 0 };
    expect(judgeEnough({ ...zero, article: 5 }, 5).enough).toBe(false);
    expect(judgeEnough({ ...zero, event: 1, guide: 1 }, 2).enough).toBe(false);
    expect(judgeEnough({ ...zero, event: 1, guide: 2 }, 3)).toMatchObject({ enough: true });
    expect(judgeEnough({ ...zero, lesson: 1, article: 2 }, 3).enough).toBe(true);
  });

  it("結果に理由が入る", () => {
    const r = collectNews(input());
    expect(r).toMatchObject({ enough: false, reason: expect.stringContaining("見送り") });
  });
});

describe("URL", () => {
  it("サイトのルートと同じパス（src/app の lessons / contents / guide / blog / stories / events）", () => {
    expect(contentUrl("lesson", "a")).toBe("https://www.bo-no.design/lessons/a");
    expect(contentUrl("article", "a")).toBe("https://www.bo-no.design/contents/a");
    expect(contentUrl("guide", "a")).toBe("https://www.bo-no.design/guide/a");
    expect(contentUrl("blog", "a")).toBe("https://www.bo-no.design/blog/a");
    expect(contentUrl("story", "a")).toBe("https://www.bo-no.design/stories/a");
    expect(contentUrl("event", "a")).toBe("https://www.bo-no.design/events/a");
    expect(contentUrl("event", " ")).toBeNull();
  });
});
