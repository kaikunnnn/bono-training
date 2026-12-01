import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { resolveVideoUrl } from "./resolve-video-url";

const HASH = "abc123def0";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("resolveVideoUrl", () => {
  it("数字IDが読めるURLは外へ問い合わせずそのまま返す", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(resolveVideoUrl("https://vimeo.com/872416462?share=copy")).resolves.toBe(
      "https://vimeo.com/872416462?share=copy",
    );
    await expect(resolveVideoUrl("https://youtu.be/YJG1nnmPpgw")).resolves.toBe("https://youtu.be/YJG1nnmPpgw");
    await expect(resolveVideoUrl(undefined)).resolves.toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("名前つきURLは oEmbed の video_id に直す（キャッシュ指定つき）", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          video_id: 874026201,
          html: '<iframe src="https://player.vimeo.com/video/874026201?app_id=122963"></iframe>',
        }),
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      resolveVideoUrl("https://vimeo.com/user20428762/uilayout-threesection-03"),
    ).resolves.toBe("874026201");
    const [endpoint, init] = fetchMock.mock.calls[0];
    expect(endpoint).toBe(
      "https://vimeo.com/api/oembed.json?url=https%3A%2F%2Fvimeo.com%2Fuser20428762%2Fuilayout-threesection-03",
    );
    expect(init.next).toEqual({ revalidate: 86400 });
  });

  it("oEmbed の html に鍵があれば鍵ごと返す", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            video_id: 874026201,
            html: `<iframe src="https://player.vimeo.com/video/874026201?h=${HASH}&amp;app_id=122963"></iframe>`,
          }),
        ),
      ),
    );
    await expect(resolveVideoUrl("https://vimeo.com/bono/secret")).resolves.toBe(
      `https://vimeo.com/874026201/${HASH}`,
    );
  });

  it("引けなければ元の値を返し、ログに残す（URLは残さない）", async () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("", { status: 404 })));
    await expect(
      resolveVideoUrl("https://vimeo.com/user1/missing", { slug: "some-article" }),
    ).resolves.toBe("https://vimeo.com/user1/missing");
    const line = JSON.parse(errorLog.mock.calls[0][0] as string);
    expect(line).toMatchObject({ category: "video", reason: "oembed_http_404", slug: "some-article" });
    expect(JSON.stringify(line)).not.toContain("missing");

    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("boom")));
    await expect(resolveVideoUrl("https://vimeo.com/user1/missing")).resolves.toBe(
      "https://vimeo.com/user1/missing",
    );
  });
});
