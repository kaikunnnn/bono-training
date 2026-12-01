/**
 * 新着・イベントのお知らせ（#366 スライス2）のネタ集め。読むだけ（Sanity と、あれば Supabase を読む。どこにも書かない）。
 *
 * 実行:
 *   npx tsx scripts/news-mail/collect.ts                        # Sanity production を読む（既定）
 *   npx tsx scripts/news-mail/collect.ts --dataset development  # dev の dataset を読む
 *   npx tsx scripts/news-mail/collect.ts --since 2026-11-20T00:00:00+09:00
 *   本番の「前回送った日」も読むとき: bash -c 'set -a; source .env.local; set +a; npx tsx scripts/news-mail/collect.ts'
 *
 * 前回送った日（since）の決め方（上から順に）:
 *   1. --since の指定
 *   2. Supabase（鍵があるとき）の member_mail_campaigns で kind='news' の、全員分を書き出した最新の enqueued_at
 *   3. 今から14日前
 * Sanity の読み方は src/lib/sanity.ts と同じ（projectId / dataset は NEXT_PUBLIC_SANITY_*、useCdn: true）。
 * --dataset（または NEWS_MAIL_SANITY_DATASET）で dataset を切り替えられる。既定は production。
 * 選び方は src/lib/news-mail/collect.ts（テストあり）。出力は JSON（標準出力）。
 */
import { createClient } from "@sanity/client";
import { NOT_DOC_FILTER } from "../../src/lib/doc-content-utils";
import { collectNews, type RawArticle, type RawEvent, type RawLesson, type RawPost } from "../../src/lib/news-mail/collect";
import { argValue, supabaseFromEnv } from "./supabase-env";

const argv = process.argv.slice(2);
const DATASET = argValue(argv, "--dataset") || process.env.NEWS_MAIL_SANITY_DATASET || "production";
const PROJECT_ID = process.env.NEXT_PUBLIC_SANITY_PROJECT_ID || "cqszh4up";
const DEFAULT_LOOKBACK_DAYS = 14;

const sanity = createClient({
  projectId: PROJECT_ID,
  dataset: DATASET,
  apiVersion: process.env.NEXT_PUBLIC_SANITY_API_VERSION || "2024-01-01",
  useCdn: true,
});

const LESSONS = `*[_type == "lesson" && isHidden != true && ${NOT_DOC_FILTER}] {
  _id, title, "slug": slug.current, description, isPremium, "createdAt": _createdAt,
  "thumbnailUrl": coalesce(thumbnailUrl, thumbnail.asset->url, iconImageUrl, iconImage.asset->url),
  "articlePublishedAts": array::compact(*[_type == "quest" && lesson._ref == ^._id].articles[]->publishedAt),
  "articlePremiums": *[_type == "quest" && lesson._ref == ^._id].articles[]->isPremium
}`;

const ARTICLES = `*[_type == "article" && defined(publishedAt) && publishedAt >= $since && ${NOT_DOC_FILTER}] {
  _id, title, "slug": slug.current, excerpt, isPremium, publishedAt,
  "thumbnailUrl": coalesce(thumbnailUrl, thumbnail.asset->url),
  "lessonId": *[_type == "quest" && ^._id in articles[]._ref][0].lesson._ref,
  "lessonTitle": *[_type == "quest" && ^._id in articles[]._ref][0].lesson->title,
  "lessonSlug": *[_type == "quest" && ^._id in articles[]._ref][0].lesson->slug.current
}`;

const GUIDES = `*[_type == "guide" && defined(content) && length(content) > 0 && publishedAt >= $since] {
  _id, title, "slug": slug.current, "summary": description, isPremium, publishedAt,
  "thumbnailUrl": thumbnail.asset->url
}`;

const BLOG_POSTS = `*[_type == "blogPost" && publishedAt >= $since] {
  _id, title, "slug": slug.current, "summary": description, publishedAt,
  "thumbnailUrl": coalesce(thumbnail.asset->url, thumbnailUrl)
}`;

const STORIES = `*[_type == "story" && defined(slug.current) && publishedAt >= $since] {
  _id, title, "slug": slug.current, "summary": excerpt, isPremium, publishedAt,
  "thumbnailUrl": heroImage.asset->url
}`;

const EVENTS = `*[_type == "event"] {
  _id, title, "slug": slug.current, summary,
  "thumbnailUrl": coalesce(thumbnailUrl, thumbnail.asset->url),
  "publishedAt": coalesce(publishedAt, _createdAt),
  eventStartAt, eventEndAt, eventYear, eventMonth, eventPeriod
}`;

async function resolveSince(now: Date): Promise<{ since: Date; source: string }> {
  const given = argValue(argv, "--since");
  if (given) {
    const d = new Date(given);
    if (Number.isNaN(d.getTime())) throw new Error("--since が日時として読めません");
    return { since: d, source: "--since" };
  }
  const { client, target } = supabaseFromEnv(argv, { required: false, readOnly: true });
  if (client) {
    const { data, error } = await client
      .from("member_mail_campaigns")
      .select("enqueued_at")
      .eq("kind", "news")
      .not("enqueued_at", "is", null)
      .order("enqueued_at", { ascending: false })
      .limit(1);
    if (error) throw new Error(`前回の news を読めませんでした: ${error.code ?? "unknown"}`);
    const last = data?.[0]?.enqueued_at as string | undefined;
    if (last) return { since: new Date(last), source: `前回の news の書き出し（${target}）` };
  }
  return {
    since: new Date(now.getTime() - DEFAULT_LOOKBACK_DAYS * 86_400_000),
    source: client ? `前回の news が無いため${DEFAULT_LOOKBACK_DAYS}日前` : `Supabase の鍵が無いため${DEFAULT_LOOKBACK_DAYS}日前`,
  };
}

async function main() {
  const nowArg = argValue(argv, "--now");
  const now = nowArg ? new Date(nowArg) : new Date();
  const { since, source } = await resolveSince(now);
  // GROQ では文字の比較なので1日広めに読み、正確な範囲は collectNews で絞る
  const params = { since: new Date(since.getTime() - 86_400_000).toISOString() };
  const [lessons, articles, guides, blogPosts, stories, events] = await Promise.all([
    sanity.fetch<RawLesson[]>(LESSONS),
    sanity.fetch<RawArticle[]>(ARTICLES, params),
    sanity.fetch<RawPost[]>(GUIDES, params),
    sanity.fetch<RawPost[]>(BLOG_POSTS, params),
    sanity.fetch<RawPost[]>(STORIES, params),
    sanity.fetch<RawEvent[]>(EVENTS),
  ]);
  const result = collectNews({ since, now, lessons, articles, guides, blogPosts, stories, events });
  console.log(JSON.stringify({ dataset: DATASET, sinceSource: source, ...result }, null, 2));
}

main().catch((error) => {
  console.error("[news-mail] collect failed:", error instanceof Error ? error.message : "unknown");
  process.exit(1);
});
