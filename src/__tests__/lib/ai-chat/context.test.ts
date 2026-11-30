import { describe, it, expect } from "vitest";
import { buildContextText, shortGuideTitle } from "@/lib/ai-chat/context";

describe("buildContextText", () => {
  const text = buildContextText(
    [
      {
        title: "UI A|B",
        slug: "ui-ab",
        category: "情報設計",
        isPremium: true,
        quests: [
          { title: "コンテンツ" },
          ...Array.from({ length: 8 }, (_, i) => ({ questNumber: i + 1, title: `とても長いクエストのタイトルその${i + 1}です` })),
        ],
      },
    ],
    [{ title: "未経験から転職するロードマップ｜AI時代に1年で身につけるスキル", slug: "g1", isPremium: false }],
    [{ title: "ロードマップX", slug: "r1", estimatedDuration: "約1年" }]
  );

  it("タイトル＋正しいリンクで並べ、半角 | は全角にする", () => {
    expect(text).toContain("- [UI A｜B](/lessons/ui-ab)[有料] 情報設計");
    expect(text).toContain("- [ロードマップX](/roadmaps/r1) 目安約1年");
    expect(text).toContain("- [未経験から転職するロードマップ](/guide/g1)");
  });

  it("仮の Quest 名は入れず、Quest は6つまで・長い名前は切る", () => {
    expect(text).not.toContain("Q:コンテンツ");
    expect(text).toContain("/他2");
    expect(text).toContain("とても長いクエストのタイトル…");
  });
});

describe("shortGuideTitle", () => {
  it("副題を落とす。短すぎるときは元のまま。「…」は付けない", () => {
    expect(shortGuideTitle("AIとデザイナーの新しい仕事のかたち ｜ 起きている変化")).toBe("AIとデザイナーの新しい仕事のかたち");
    expect(shortGuideTitle("面接｜質問集")).toBe("面接｜質問集");
    expect(shortGuideTitle("あ".repeat(60))).toBe("あ".repeat(45));
  });
});
