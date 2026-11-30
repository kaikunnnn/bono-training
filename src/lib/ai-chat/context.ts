/**
 * AIチャットに渡す「BONOで学べるコンテンツ一覧」を組み立てる（純粋関数）。
 *
 * Groq の無料枠は 1分あたりのトークン数に上限がある（gpt-oss-20b は 8,000）。
 * 旧版は説明文まで入れて 1回 約6,000 トークンになり、同じ1分に2人目が来ると 429 で止まっていた。
 * AI が答えで使うのは「タイトルとリンク」なので、説明文は入れずにタイトル＋リンク中心にする。
 */

export interface SanityQuest {
  questNumber?: number;
  title: string;
}
export interface SanityLesson {
  title: string;
  slug: string;
  category?: string;
  isPremium?: boolean;
  quests?: SanityQuest[];
}
export interface SanityGuide {
  title: string;
  slug: string;
  category?: string;
  isPremium?: boolean;
}
export interface SanityRoadmap {
  title: string;
  slug: string;
  estimatedDuration?: string;
}

/**
 * タイトルの半角 | を全角 ｜ にする。
 * gpt-oss は比較の答えで表（| 区切り）をよく使う。タイトルに半角 | が残っていると
 * 表のセルが途中で割れ、リンクも壊れるため、AI に渡す前に置き換えておく。
 */
export const safeTitle = (s: string): string => s.replace(/\|/g, "｜");

/** 文字列を最大 N 文字に切り詰め */
export const truncate = (s: string | undefined, max: number): string =>
  s && s.length > max ? s.slice(0, max) + "…" : s || "";

/** Quest タイトルの上限。長い Quest 名は頭だけで何の回か十分わかる */
const QUEST_TITLE_MAX = 14;
/** 1レッスンに並べる Quest の数の上限。それ以上は「他N」とだけ書く */
const QUESTS_PER_LESSON_MAX = 6;
/** ガイドのタイトルの上限。SEO 用の長い副題は答えに要らない（リンク先 URL は正しいまま） */
const GUIDE_TITLE_MAX = 45;
/**
 * ガイドのタイトルを短くする。SEO 用の副題（｜ や — の後ろ）を落とし、それでも長ければ切る。
 * AI が答えのリンク文字にそのまま使うので「…」は付けない（途中で切れた見た目にしない）。
 */
export function shortGuideTitle(title: string): string {
  const t = safeTitle(title).trim();
  const main = t.split(/\s*[｜—。]\s*|\s+-\s+/)[0];
  const base = main.length >= 8 ? main : t;
  return base.length > GUIDE_TITLE_MAX ? base.slice(0, GUIDE_TITLE_MAX) : base;
}

/** 中身を表さない仮の Quest 名（一覧に入れても答えの役に立たない） */
const PLACEHOLDER_QUEST_TITLES = new Set(["コンテンツ"]);

export function buildContextText(
  lessons: SanityLesson[],
  guides: SanityGuide[],
  roadmaps: SanityRoadmap[]
): string {
  const lines: string[] = [];

  lines.push("## ロードマップ（学習パス）");
  for (const r of roadmaps) {
    const duration = r.estimatedDuration ? ` 目安${r.estimatedDuration}` : "";
    lines.push(`- [${safeTitle(r.title)}](/roadmaps/${r.slug})${duration}`);
  }

  lines.push("", "## レッスン（[有料]は有料。Q=中のQuest）");
  for (const l of lessons) {
    const premium = l.isPremium ? "[有料]" : "";
    const cat = l.category ? ` ${l.category}` : "";
    let line = `- [${safeTitle(l.title)}](/lessons/${l.slug})${premium}${cat}`;
    const quests = (l.quests ?? []).filter(
      (q) => q.title && !PLACEHOLDER_QUEST_TITLES.has(q.title.trim())
    );
    if (quests.length) {
      const shown = quests.slice(0, QUESTS_PER_LESSON_MAX);
      const rest = quests.length - shown.length;
      const questText =
        shown.map((q) => truncate(safeTitle(q.title), QUEST_TITLE_MAX)).join("/") +
        (rest > 0 ? `/他${rest}` : "");
      line += ` Q:${questText}`;
    }
    lines.push(line);
  }

  lines.push("", "## ガイド（読み物）");
  for (const g of guides) {
    const premium = g.isPremium ? "[有料]" : "";
    lines.push(`- [${shortGuideTitle(g.title)}](/guide/${g.slug})${premium}`);
  }

  return lines.join("\n");
}
