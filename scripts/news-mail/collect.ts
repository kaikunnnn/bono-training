/**
 * 新着・イベントのお知らせ（#366 スライス2）のネタ集め。読むだけ（Sanity と、あれば Supabase を読む。どこにも書かない）。
 *
 * 実行:
 *   npx tsx scripts/news-mail/collect.ts                        # Sanity production を読む（既定）
 *   npx tsx scripts/news-mail/collect.ts --dataset development  # dev の dataset を読む
 *   npx tsx scripts/news-mail/collect.ts --since 2026-11-20T00:00:00+09:00
 *   本番の DB も読むとき（オーナーだけ）: npx tsx scripts/news-mail/collect.ts --keys-file <鍵のファイル>
 *   ★エージェントは鍵を使わない（--keys-file を付けない限り鍵のファイルは読まない）。代わりに送った号の控えのフォルダを読む
 *
 * 前の号（前回の基準と、載せ済みの URL）をどこから取るか（src/lib/news-mail/sent-archive.ts の resolvePastIssues）:
 *   - 鍵があれば DB（kind='news' で全員分を書き出した号）。控えのフォルダと食い違えば warnings
 *   - 鍵が無ければ送った号の控えのフォルダ（--sent-dir → NEWS_MAIL_SENT_DIR → 既定 rebono/issues/366_資料/news-sent/）。
 *     控えはコマンド B（decide.ts release --file）が許可の成功時に書く
 *   - どちらも無ければ外せない（warnings）
 * 前回の基準（since）: --since → 前号の下書きを作った時刻（created_at）→ 今から14日前
 *   （書き出した時刻にすると、下書きを作ってから送るまで（木〜月）に公開されたものが次の号から漏れる。重複は載せた URL の除外で防ぐ）
 * Sanity の読み方は src/lib/sanity.ts と同じ（projectId / dataset は NEXT_PUBLIC_SANITY_*、useCdn: true）。
 * --dataset（または NEWS_MAIL_SANITY_DATASET）で dataset を切り替えられる。既定は production。
 * 選び方は src/lib/news-mail/collect.ts（テストあり）。出力は JSON（標準出力）。
 */
import { createClient } from "@sanity/client";
import { NOT_DOC_FILTER } from "../../src/lib/doc-content-utils";
import { nextMondayEightJst } from "../../src/lib/member-mail/dates";
import { collectNews, sentUrlsFromCampaigns, type RawArticle, type RawEvent, type RawLesson, type RawPost } from "../../src/lib/news-mail/collect";
import { resolvePastIssues, type SentDbRow } from "../../src/lib/news-mail/sent-archive";
import { readArchives, sentDir } from "./sent-dir";
import { argValue, loadNewsMailEnv, supabaseFromEnv } from "./supabase-env";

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

/** 全員分を書き出した news の号。鍵が無ければ null */
async function readSentFromDb(): Promise<SentDbRow[] | null> {
  const { client } = supabaseFromEnv(argv, { required: false, readOnly: true });
  if (!client) return null;
  const rows: SentDbRow[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await client
      .from("member_mail_campaigns")
      .select("id, body, enqueued_at, created_at")
      .eq("kind", "news")
      .not("enqueued_at", "is", null)
      .order("enqueued_at", { ascending: false })
      .range(from, from + 999);
    if (error) throw new Error(`過去の news を読めませんでした: ${error.code ?? "unknown"}`);
    for (const r of data ?? []) {
      rows.push({
        id: r.id as string,
        body: String(r.body ?? ""),
        enqueuedAt: new Date(r.enqueued_at as string),
        createdAt: new Date(r.created_at as string),
      });
    }
    if (!data || data.length < 1000) break;
  }
  return rows;
}

async function main() {
  const nowArg = argValue(argv, "--now");
  const now = nowArg ? new Date(nowArg) : new Date();
  // 鍵のファイルは --keys-file を付けたときだけ読む（エージェントは付けない）
  loadNewsMailEnv(argv, { explicitOnly: true });
  const dir = sentDir(argv);
  const local = readArchives(dir);
  const past = resolvePastIssues({ db: await readSentFromDb(), archives: local.exists ? local.archives : null, now });
  if (local.unreadable.length) past.warnings.push(`控えのフォルダに読めないファイルがあります: ${local.unreadable.join(", ")}`);
  const given = argValue(argv, "--since");
  if (given && Number.isNaN(new Date(given).getTime())) throw new Error("--since が日時として読めません");
  const since = given ? new Date(given) : (past.since ?? new Date(now.getTime() - DEFAULT_LOOKBACK_DAYS * 86_400_000));
  const source = given ? "--since" : past.since ? past.sinceSource : `${past.sinceSource}ため${DEFAULT_LOOKBACK_DAYS}日前`;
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
  const sentUrls = past.rows ? sentUrlsFromCampaigns(past.rows) : null;
  // イベントは送り始めの予定（次の月曜 8:00 日本時間）の時点で終わっているものを外す
  const sendAtArg = argValue(argv, "--send-at");
  const sendAt = sendAtArg ? new Date(sendAtArg) : nextMondayEightJst(now);
  const result = collectNews({ since, now, sendAt, lessons, articles, guides, blogPosts, stories, events, sentUrls });
  result.warnings.unshift(...past.warnings);
  console.log(
    JSON.stringify({ dataset: DATASET, sinceSource: source, sentDir: dir, sendAt: sendAt.toISOString(), ...result }, null, 2),
  );
}

main().catch((error) => {
  console.error("[news-mail] collect failed:", error instanceof Error ? error.message : "unknown");
  process.exit(1);
});
