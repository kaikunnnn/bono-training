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
 *   2. Supabase（鍵があるとき）の member_mail_campaigns で kind='news' の、全員分を書き出した最新の号の下書きを作った時刻（created_at）
 *      （書き出した時刻にすると、下書きを作ってから送るまで（木〜月）に公開されたものが次の号から漏れる。重複は載せた URL の除外で防ぐ）
 *   3. 今から14日前
 * 前のお知らせに載せたもの: Supabase の鍵があれば、全員分を書き出した news の文面の本文から BONO の URL を集めて外す
 *   （出力の alreadySent）。鍵が無いと外せないので warnings に出る。
 * Sanity の読み方は src/lib/sanity.ts と同じ（projectId / dataset は NEXT_PUBLIC_SANITY_*、useCdn: true）。
 * --dataset（または NEWS_MAIL_SANITY_DATASET）で dataset を切り替えられる。既定は production。
 * 選び方は src/lib/news-mail/collect.ts（テストあり）。出力は JSON（標準出力）。
 */
import { createClient } from "@sanity/client";
import { NOT_DOC_FILTER } from "../../src/lib/doc-content-utils";
import { nextMondayEightJst } from "../../src/lib/member-mail/dates";
import { collectNews, sentUrlsFromCampaigns, type RawArticle, type RawEvent, type RawLesson, type RawPost } from "../../src/lib/news-mail/collect";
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
  "articlePremiums": *[_type == "quest" && lesson._ref == ^._id].articles[]->isPremium,
  "articleTotal": count(*[_type == "quest" && lesson._ref == ^._id].articles[])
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

/** 全員分を書き出した news の文面（本文・書き出した時刻）。鍵が無ければ null */
async function readSentCampaigns(): Promise<{
  rows: { body: string; enqueuedAt: Date; createdAt: Date }[];
  target: string;
} | null> {
  const { client, target } = supabaseFromEnv(argv, { required: false, readOnly: true });
  if (!client) return null;
  const rows: { body: string; enqueuedAt: Date; createdAt: Date }[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await client
      .from("member_mail_campaigns")
      .select("body, enqueued_at, created_at")
      .eq("kind", "news")
      .not("enqueued_at", "is", null)
      .order("enqueued_at", { ascending: false })
      .range(from, from + 999);
    if (error) throw new Error(`過去の news を読めませんでした: ${error.code ?? "unknown"}`);
    for (const r of data ?? []) {
      rows.push({
        body: String(r.body ?? ""),
        enqueuedAt: new Date(r.enqueued_at as string),
        createdAt: new Date(r.created_at as string),
      });
    }
    if (!data || data.length < 1000) break;
  }
  return { rows, target };
}

function resolveSince(
  now: Date,
  sent: Awaited<ReturnType<typeof readSentCampaigns>>,
): { since: Date; source: string } {
  const given = argValue(argv, "--since");
  if (given) {
    const d = new Date(given);
    if (Number.isNaN(d.getTime())) throw new Error("--since が日時として読めません");
    return { since: d, source: "--since" };
  }
  // rows は書き出しの新しい順
  if (sent && sent.rows.length > 0) {
    return { since: sent.rows[0].createdAt, source: `前回の news の下書きを作った時刻（${sent.target}）` };
  }
  return {
    since: new Date(now.getTime() - DEFAULT_LOOKBACK_DAYS * 86_400_000),
    source: sent ? `前回の news が無いため${DEFAULT_LOOKBACK_DAYS}日前` : `Supabase の鍵が無いため${DEFAULT_LOOKBACK_DAYS}日前`,
  };
}

async function main() {
  const nowArg = argValue(argv, "--now");
  const now = nowArg ? new Date(nowArg) : new Date();
  const sent = await readSentCampaigns();
  const { since, source } = resolveSince(now, sent);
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
  const sentUrls = sent ? sentUrlsFromCampaigns(sent.rows) : null;
  // イベントは送り始めの予定（次の月曜 8:00 日本時間）の時点で終わっているものを外す
  const sendAtArg = argValue(argv, "--send-at");
  const sendAt = sendAtArg ? new Date(sendAtArg) : nextMondayEightJst(now);
  const result = collectNews({ since, now, sendAt, lessons, articles, guides, blogPosts, stories, events, sentUrls });
  console.log(JSON.stringify({ dataset: DATASET, sinceSource: source, sendAt: sendAt.toISOString(), ...result }, null, 2));
}

main().catch((error) => {
  console.error("[news-mail] collect failed:", error instanceof Error ? error.message : "unknown");
  process.exit(1);
});
