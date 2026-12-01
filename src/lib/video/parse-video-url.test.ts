import { describe, expect, it } from "vitest";
import {
  buildVideoPageUrl,
  buildVimeoEmbedUrl,
  buildYouTubeEmbedUrl,
  parsePlayableVideo,
  parseStartSeconds,
  parseVideoUrl,
  vimeoPlayerSource,
} from "./parse-video-url";

// テスト用の鍵はダミー（実データの鍵は書かない）
const HASH = "abc123def0";

describe("parseVideoUrl: Vimeo", () => {
  const cases: Array<[string, string, string | null]> = [
    ["https://vimeo.com/872416462", "872416462", null],
    ["http://vimeo.com/872416462", "872416462", null],
    ["https://www.vimeo.com/872416462", "872416462", null],
    ["vimeo.com/872416462", "872416462", null],
    ["  https://vimeo.com/872416462 \n", "872416462", null],
    ["https://vimeo.com/872416462?share=copy", "872416462", null],
    ["https://vimeo.com/1157453114?share=copy&fl=sv&fe=ci", "1157453114", null],
    ["https://vimeo.com/872416462#t=30s", "872416462", null],
    [`https://vimeo.com/872416462/${HASH}`, "872416462", HASH],
    [`https://vimeo.com/872416462/${HASH}?share=copy`, "872416462", HASH],
    [`https://vimeo.com/872416462/${HASH}?share=copy&fl=sv&fe=ci`, "872416462", HASH],
    [`https://vimeo.com/872416462?h=${HASH}`, "872416462", HASH],
    ["https://player.vimeo.com/video/872416462", "872416462", null],
    [`https://player.vimeo.com/video/872416462?h=${HASH}`, "872416462", HASH],
    [`https://player.vimeo.com/video/872416462?h=${HASH}&badge=0&autopause=0`, "872416462", HASH],
    ["https://vimeo.com/channels/staffpicks/872416462", "872416462", null],
    ["https://vimeo.com/groups/design/videos/872416462", "872416462", null],
    ["https://vimeo.com/showcase/11223344/video/872416462", "872416462", null],
    ["https://vimeo.com/album/11223344/video/872416462", "872416462", null],
    ["https://vimeo.com/manage/videos/872416462", "872416462", null],
    ["872416462", "872416462", null],
  ];

  it.each(cases)("%s", (input, id, hash) => {
    expect(parseVideoUrl(input)).toMatchObject({ platform: "vimeo", id, hash });
  });

  it("iframe の埋め込みコードを丸ごと貼っても src から読む", () => {
    const code = `<div style="padding:56.25% 0 0 0;position:relative;"><iframe src="https://player.vimeo.com/video/872416462?h=${HASH}&amp;badge=0&amp;autopause=0" frameborder="0" allow="autoplay; fullscreen" title="x"></iframe></div><script src="https://player.vimeo.com/api/player.js"></script>`;
    expect(parseVideoUrl(code)).toMatchObject({ platform: "vimeo", id: "872416462", hash: HASH });
  });

  it("Sanity の { url } 形式も読む", () => {
    expect(parseVideoUrl({ url: `https://vimeo.com/872416462/${HASH}` })).toMatchObject({
      id: "872416462",
      hash: HASH,
    });
  });

  it("開始位置 #t= を読む", () => {
    expect(parseVideoUrl("https://vimeo.com/872416462#t=1m30s")).toMatchObject({ startSeconds: 90 });
  });

  it("名前つきURLは数字を取り違えず oEmbed で引く対象にする", () => {
    expect(parseVideoUrl("https://vimeo.com/user20428762/uilayout-threesection-03")).toEqual({
      platform: "vimeo",
      needsLookup: true,
      url: "https://vimeo.com/user20428762/uilayout-threesection-03",
    });
    expect(parsePlayableVideo("https://vimeo.com/user20428762/uilayout-threesection-03")).toBeNull();
    expect(parseVideoUrl("https://vimeo.com/bono/intro?share=copy")).toMatchObject({
      needsLookup: true,
      url: "https://vimeo.com/bono/intro",
    });
  });
});

describe("parseVideoUrl: YouTube", () => {
  const cases: Array<[string, string, number | null]> = [
    ["https://youtu.be/YJG1nnmPpgw", "YJG1nnmPpgw", null],
    ["https://youtu.be/YJG1nnmPpgw?si=AbCdEf123", "YJG1nnmPpgw", null],
    ["https://youtu.be/YJG1nnmPpgw?t=90", "YJG1nnmPpgw", 90],
    ["https://www.youtube.com/watch?v=4lPD5PtqMiE", "4lPD5PtqMiE", null],
    ["https://youtube.com/watch?v=4lPD5PtqMiE", "4lPD5PtqMiE", null],
    ["https://m.youtube.com/watch?v=4lPD5PtqMiE", "4lPD5PtqMiE", null],
    ["https://www.youtube.com/watch?feature=share&v=4lPD5PtqMiE&list=PL123", "4lPD5PtqMiE", null],
    ["https://www.youtube.com/watch?v=4lPD5PtqMiE&t=1m30s", "4lPD5PtqMiE", 90],
    ["https://www.youtube.com/embed/4lPD5PtqMiE", "4lPD5PtqMiE", null],
    ["https://www.youtube.com/embed/4lPD5PtqMiE?start=45", "4lPD5PtqMiE", 45],
    ["https://www.youtube-nocookie.com/embed/4lPD5PtqMiE", "4lPD5PtqMiE", null],
    ["https://www.youtube.com/shorts/4lPD5PtqMiE", "4lPD5PtqMiE", null],
    ["https://www.youtube.com/live/4lPD5PtqMiE?si=xyz", "4lPD5PtqMiE", null],
    ["youtube.com/watch?v=4lPD5PtqMiE", "4lPD5PtqMiE", null],
  ];

  it.each(cases)("%s", (input, id, startSeconds) => {
    expect(parseVideoUrl(input)).toEqual({ platform: "youtube", id, startSeconds });
  });

  it("iframe の埋め込みコードから読む", () => {
    expect(
      parseVideoUrl('<iframe width="560" height="315" src="https://www.youtube.com/embed/4lPD5PtqMiE?si=abc" title="YouTube video player"></iframe>'),
    ).toMatchObject({ platform: "youtube", id: "4lPD5PtqMiE" });
  });
});

describe("parseVideoUrl: 読めないもの", () => {
  it.each([
    [null],
    [undefined],
    [""],
    ["   "],
    ["https://example.com/video/123"],
    ["https://www.youtube.com/channel/UCghPjck_LzxNMs2tI4PPYlQ"],
    ["https://www.youtube.com/watch?v=short"],
    ["https://player.vimeo.com/api/player.js"],
    ["https://vimeo.com/"],
    ["javascript:alert(1)"],
    ["not a url"],
  ])("%s", (input) => {
    expect(parsePlayableVideo(input as string | null | undefined)).toBeNull();
  });
});

describe("parseStartSeconds", () => {
  it.each([
    ["90", 90],
    ["90s", 90],
    ["1m30s", 90],
    ["1h2m3s", 3723],
    ["01:30", 90],
    ["0", null],
    ["abc", null],
  ])("%s → %s", (input, expected) => {
    expect(parseStartSeconds(input)).toBe(expected);
  });
});

describe("埋め込みURL・プレーヤーに渡す値", () => {
  it("一般公開の Vimeo はプレーヤーに数字のIDだけを渡す（従来と同じ）", () => {
    expect(vimeoPlayerSource({ id: "872416462", hash: null })).toBe("872416462");
  });

  it("限定公開の Vimeo は鍵つきURLを渡す", () => {
    const source = vimeoPlayerSource({ id: "872416462", hash: HASH });
    expect(source).toBe(`https://vimeo.com/872416462/${HASH}`);
    expect(parsePlayableVideo(source)).toMatchObject({ id: "872416462", hash: HASH });
  });

  it("Vimeo の埋め込みURL", () => {
    expect(buildVimeoEmbedUrl({ id: "1", hash: null })).toBe("https://player.vimeo.com/video/1");
    expect(buildVimeoEmbedUrl({ id: "1", hash: HASH })).toBe(`https://player.vimeo.com/video/1?h=${HASH}`);
    expect(buildVimeoEmbedUrl({ id: "1", hash: null }, "autoplay=0&muted=0")).toBe(
      "https://player.vimeo.com/video/1?autoplay=0&muted=0",
    );
    expect(buildVimeoEmbedUrl({ id: "1", hash: HASH }, "title=0")).toBe(
      `https://player.vimeo.com/video/1?title=0&h=${HASH}`,
    );
  });

  it("YouTube の埋め込みURL（開始秒数なしなら従来と同じ）", () => {
    expect(buildYouTubeEmbedUrl({ id: "4lPD5PtqMiE", startSeconds: null })).toBe(
      "https://www.youtube.com/embed/4lPD5PtqMiE",
    );
    expect(buildYouTubeEmbedUrl({ id: "4lPD5PtqMiE", startSeconds: null }, "autoplay=1&playsinline=1")).toBe(
      "https://www.youtube.com/embed/4lPD5PtqMiE?autoplay=1&playsinline=1",
    );
    expect(buildYouTubeEmbedUrl({ id: "4lPD5PtqMiE", startSeconds: 90 })).toBe(
      "https://www.youtube.com/embed/4lPD5PtqMiE?start=90",
    );
  });

  it("元の動画ページのURL", () => {
    expect(buildVideoPageUrl({ platform: "vimeo", id: "1", hash: HASH, startSeconds: null })).toBe(
      `https://vimeo.com/1/${HASH}`,
    );
    expect(buildVideoPageUrl({ platform: "youtube", id: "4lPD5PtqMiE", startSeconds: null })).toBe(
      "https://www.youtube.com/watch?v=4lPD5PtqMiE",
    );
  });
});
