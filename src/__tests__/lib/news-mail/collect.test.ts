// @vitest-environment node
// 新着・イベントのお知らせ（#366 スライス2）のネタの選び方。Sanity から読んだ形の行を渡して確かめる（タイトル・slug は架空）。
import { describe, it, expect } from "vitest";
import {
  collectNews,
  contentUrl,
  eventState,
  bonoUrlsInBody,
  judgeEnough,
  lessonFirstPublishedAt,
  normalizeBonoUrl,
  sentUrlsFromCampaigns,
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

describe("URL の正規化", () => {
  it("クエリ・#・末尾の / を除き、www の有無・http をそろえる。BONO 以外は null", () => {
    const want = "https://www.bo-no.design/lessons/abc";
    expect(normalizeBonoUrl("https://www.bo-no.design/lessons/abc?from=email_news")).toBe(want);
    expect(normalizeBonoUrl("https://bo-no.design/lessons/abc/")).toBe(want);
    expect(normalizeBonoUrl("http://www.bo-no.design/lessons/abc#x")).toBe(want);
    expect(normalizeBonoUrl("https://example.com/lessons/abc")).toBeNull();
    expect(normalizeBonoUrl("not a url")).toBeNull();
  });

  it("日本語の slug は、そのままでも %エンコードでも同じになる。サイトの URL（contentUrl）とも一致する", () => {
    const raw = normalizeBonoUrl("https://www.bo-no.design/guide/はじめて");
    expect(raw).toBe(normalizeBonoUrl(`https://www.bo-no.design/guide/${encodeURIComponent("はじめて")}`));
    expect(raw).toBe(normalizeBonoUrl(contentUrl("guide", "はじめて")!));
  });

  it("本文のリンク記法とそのまま書いた URL の両方から集める（BONO の URL だけ）", () => {
    const body = "[レッスン](https://www.bo-no.design/lessons/a?from=email_news)\n\nhttps://bo-no.design/events/b/ と https://example.com/x";
    expect(bonoUrlsInBody(body).sort()).toEqual([
      "https://www.bo-no.design/events/b",
      "https://www.bo-no.design/lessons/a",
    ]);
  });
});

describe("前のお知らせに載せたものを外す", () => {
  const SENT_AT = new Date("2026-11-23T08:00:00+09:00");

  it("同じ URL の項目は外し、alreadySent に件数と項目を出す", () => {
    const sentUrls = sentUrlsFromCampaigns([
      { body: "[もくもく会](https://www.bo-no.design/events/sooner?from=email_news)", enqueuedAt: SENT_AT },
    ]);
    const r = collectNews(
      input({
        sentUrls,
        events: [
          event({ _id: "e1", slug: "sooner", eventStartAt: "2026-12-09T10:00:00Z" }),
          event({ _id: "e2", slug: "later", eventStartAt: "2026-12-16T10:00:00Z" }),
        ],
      }),
    );
    expect(r.items.map((i) => i.url)).toEqual(["https://www.bo-no.design/events/later"]);
    expect(r.alreadySent).toEqual({
      count: 1,
      items: [{ kind: "event", title: "もくもく会", url: "https://www.bo-no.design/events/sooner", sentAt: SENT_AT.toISOString() }],
    });
    expect(r.warnings).toEqual([]);
  });

  it("過去の文面が読めない（sentUrls が null）ときは外さず、warnings に書く", () => {
    const r = collectNews(input({ sentUrls: null, events: [event({ slug: "sooner", eventStartAt: "2026-12-09T10:00:00Z" })] }));
    expect(r.items).toHaveLength(1);
    expect(r.alreadySent.count).toBe(0);
    expect(r.warnings[0]).toContain("外せていません");
  });

  it("足された記事のまとめは記事ごとに見る。記事の URL か、記事の公開より後の号に載ったレッスンの URL があれば外す", () => {
    const lesson = { lessonId: "old", lessonTitle: "前からあるレッスン", lessonSlug: "old" };
    const articles = [
      { _id: "a1", title: "前の号に載せた記事", slug: "a1", publishedAt: "2026-11-24T00:00:00Z", ...lesson },
      { _id: "a2", title: "レッスンの案内の前に出た記事", slug: "a2", publishedAt: "2026-11-25T00:00:00Z", ...lesson },
      { _id: "a3", title: "レッスンの案内の後に出た記事", slug: "a3", publishedAt: "2026-11-30T00:00:00Z", ...lesson },
    ];
    const sentUrls = sentUrlsFromCampaigns([
      { body: "https://www.bo-no.design/contents/a1", enqueuedAt: new Date("2026-11-24T12:00:00Z") },
      { body: "[レッスン](https://www.bo-no.design/lessons/old)", enqueuedAt: new Date("2026-11-27T00:00:00Z") },
    ]);
    const r = collectNews(input({ sentUrls, articles }));
    expect(r.items).toHaveLength(1);
    expect(r.items[0].articles?.map((a) => a.title)).toEqual(["レッスンの案内の後に出た記事"]);
    expect(r.items[0].summary).toContain("1本");
    // 全部載せ済みなら、まとめごと外す
    const all = sentUrlsFromCampaigns([{ body: "https://www.bo-no.design/lessons/old", enqueuedAt: new Date("2026-12-01T00:00:00Z") }]);
    const r2 = collectNews(input({ sentUrls: all, articles }));
    expect(r2.items).toHaveLength(0);
    expect(r2.alreadySent.count).toBe(1);
  });
});

describe("送れる量は、前回より後に公開されたまだ載せていない項目だけで数える", () => {
  const guides = [
    { _id: "g1", title: "読みもの1", slug: "g1", publishedAt: "2026-11-25T00:00:00Z" },
    { _id: "g2", title: "読みもの2", slug: "g2", publishedAt: "2026-11-26T00:00:00Z" },
  ];

  it("前回以前に公開されたこれからのイベントは一覧に載るが、数えない", () => {
    const r = collectNews(
      input({ sentUrls: new Map(), guides, events: [event({ slug: "old-pub", eventStartAt: "2026-12-09T10:00:00Z" })] }),
    );
    expect(r.items.map((i) => i.kind)).toEqual(["event", "guide", "guide"]);
    expect(r.counts.event).toBe(1);
    expect(r.freshCounts).toMatchObject({ event: 0, guide: 2 });
    expect(r.enough).toBe(false);
  });

  it("前回より後に公開されたイベントなら数える", () => {
    const r = collectNews(
      input({
        sentUrls: new Map(),
        guides,
        events: [event({ slug: "new-pub", eventStartAt: "2026-12-09T10:00:00Z", publishedAt: "2026-11-26T00:00:00Z" })],
      }),
    );
    expect(r.freshCounts.event).toBe(1);
    expect(r.enough).toBe(true);
  });

  it("前の号に載せた項目は数えない（外したぶん目安に届かなくなる）", () => {
    const sentUrls = sentUrlsFromCampaigns([{ body: "https://www.bo-no.design/guide/g1", enqueuedAt: new Date("2026-11-25T12:00:00Z") }]);
    const r = collectNews(
      input({
        sentUrls,
        guides,
        events: [event({ slug: "new-pub", eventStartAt: "2026-12-09T10:00:00Z", publishedAt: "2026-11-26T00:00:00Z" })],
      }),
    );
    expect(r.freshCounts).toMatchObject({ event: 1, guide: 1 });
    expect(r.enough).toBe(false);
  });
});

describe("公開日の無い記事を持つレッスン", () => {
  it("記事の数と公開日の数が合わなければ新しいレッスンに数えず untrusted に出す（公開日のある記事が前回より前なら黙って外す）", () => {
    const r = collectNews(
      input({
        lessons: [
          { _id: "a", title: "一部の記事に公開日が無い新しめのレッスン", slug: "a", articlePublishedAts: ["2026-11-28T00:00:00Z"], articleTotal: 3 },
          { _id: "b", title: "一部の記事に公開日が無い古いレッスン", slug: "b", articlePublishedAts: ["2025-01-01T00:00:00Z"], articleTotal: 2 },
          { _id: "c", title: "全部の記事に公開日がある", slug: "c", articlePublishedAts: ["2026-11-28T00:00:00Z"], articleTotal: 1 },
        ],
      }),
    );
    expect(r.items.map((i) => i.title)).toEqual(["全部の記事に公開日がある"]);
    expect(r.untrusted).toEqual([
      {
        kind: "lesson",
        title: "一部の記事に公開日が無い新しめのレッスン",
        url: "https://www.bo-no.design/lessons/a",
        reason: "公開日の無い記事がある（記事3本のうち公開日あり1本）",
      },
    ]);
  });
});

describe("イベントは送り始めの予定の時点で選ぶ", () => {
  it("今は開催前でも、送り始め（次の月曜 8:00）までに終わるイベントは外す", () => {
    const sendAt = new Date("2026-12-07T08:00:00+09:00");
    const events = [
      event({ _id: "e1", slug: "thu", eventStartAt: "2026-12-04T10:00:00Z" }), // 12/4（金）開催 → 月曜には終わっている
      event({ _id: "e2", slug: "next-wed", eventStartAt: "2026-12-09T10:00:00Z" }),
    ];
    expect(collectNews(input({ events })).items.map((i) => i.url)).toHaveLength(2);
    expect(collectNews(input({ events, sendAt })).items.map((i) => i.url)).toEqual(["https://www.bo-no.design/events/next-wed"]);
  });
});
