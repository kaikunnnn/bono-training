/**
 * 新着・イベントのお知らせ（#366 スライス2）のネタ集め。選び方だけの純粋関数（Sanity・DB には触れない）。
 * 呼び出し: scripts/news-mail/collect.ts（Sanity から読んだ生の行を渡す）
 *
 * 選ぶもの:
 * - 前回の news を送った日（since）以降・今より前に公開された、運営が出したコンテンツ
 *   （レッスン・記事・読みもの（guide）・ブログ・体験談（story））。会員の投稿（掲示板・アウトプット・質問）は呼び出し側で読まない
 * - 開催中・これからのイベント（開催日で選ぶ。公開日ではない）。終わったイベントは入れない
 *
 * 公開日の扱い（「新着」に数えてよいか）:
 * - レッスンは公開日の項目を持たない。/updates（getLatestMixedContent）は「紐づく記事の最新の公開日 → _createdAt →
 *   番号から作った擬似日付」で並べるが、ここでは使わない（記事を足しただけの古いレッスンが新着になる・
 *   _createdAt は下書きを作った日で公開日ではない・擬似日付は日付ではない）。
 *   「紐づく記事のいちばん古い公開日」をレッスンの公開日とし、それが無いレッスンは新着に数えない（untrusted に出す）
 * - 新しいレッスンに入っている記事は、記事としては出さず、レッスンの newArticleCount に数える
 * - 前からあるレッスンに足された記事は、レッスンごとに1項目にまとめる（articles に1本ずつ。URL はレッスンのページ）
 * - レッスンに入っていない記事は1本ずつ1項目
 * - 公開日が今より後（予約）は入れない
 */
import { formatEventDate, getEventStatus, type EventPeriod } from "@/lib/events/event-schedule";

export const SITE_ORIGIN = "https://www.bo-no.design";

/** 「送れる量がたまった」の目安（#366 未決Q3 のおすすめ: 新しいレッスンかイベントが1つ以上・項目が合わせて3つ以上） */
export const ENOUGH_MIN_ITEMS = 3;

export type NewsItemKind = "lesson" | "article" | "guide" | "blog" | "story" | "event";

export const NEWS_KIND_LABELS: Record<NewsItemKind, string> = {
  lesson: "レッスン",
  article: "記事",
  guide: "読みもの",
  blog: "ブログ",
  story: "体験談",
  event: "イベント",
};

// ----- Sanity から読んだ生の行（scripts/news-mail/collect.ts の GROQ の射影と同じ形） -----

export interface RawLesson {
  _id: string;
  title: string;
  slug: string | null;
  description?: string | null;
  thumbnailUrl?: string | null;
  isPremium?: boolean | null;
  /** 紐づく記事（quest 経由）の公開日。未入力の記事は入らない */
  articlePublishedAts: string[];
  /** 紐づく記事ごとの会員限定（isPremium）。無料の記事が1つも無ければレッスンも会員限定とみなす */
  articlePremiums?: (boolean | null)[];
  /** Sanity の _createdAt（下書きを作った日。公開日には使わない。公開日の分からないレッスンを untrusted に出すかの目安だけ） */
  createdAt?: string | null;
}

export interface RawArticle {
  _id: string;
  title: string;
  slug: string | null;
  excerpt?: string | null;
  thumbnailUrl?: string | null;
  isPremium?: boolean | null;
  publishedAt?: string | null;
  lessonId?: string | null;
  lessonTitle?: string | null;
  lessonSlug?: string | null;
}

export interface RawPost {
  _id: string;
  title: string;
  slug: string | null;
  summary?: string | null;
  thumbnailUrl?: string | null;
  isPremium?: boolean | null;
  publishedAt?: string | null;
}

export interface RawEvent {
  _id: string;
  title: string;
  slug: string | null;
  summary?: string | null;
  thumbnailUrl?: string | null;
  publishedAt?: string | null;
  eventStartAt?: string | null;
  eventEndAt?: string | null;
  eventYear?: number | null;
  eventMonth?: number | null;
  eventPeriod?: EventPeriod | null;
}

export interface CollectInput {
  since: Date;
  now: Date;
  lessons: RawLesson[];
  articles: RawArticle[];
  guides: RawPost[];
  blogPosts: RawPost[];
  stories: RawPost[];
  events: RawEvent[];
}

export interface NewsItem {
  kind: NewsItemKind;
  /** 日本語の種類名（例: レッスン） */
  label: string;
  title: string;
  /** https://www.bo-no.design からの絶対 URL */
  url: string;
  /** 公開日（イベント以外）。ISO */
  publishedAt: string | null;
  /** イベントだけ: 開催の始まり（正確な日時があるとき）・終わり・表示用の開催日・状態 */
  eventStartAt?: string | null;
  eventEndAt?: string | null;
  eventDateLabel?: string | null;
  eventState?: "ongoing" | "upcoming";
  /** イベントだけ: 前回の送信より後に公開されたか（前回のお知らせで載せていない見込み） */
  newSinceLast?: boolean;
  summary: string;
  imageUrl: string | null;
  /**
   * 会員限定か（true: 会員だけ全部見られる / false: 無料で見られる / null: 分からない）。
   * イベントは Sanity に会員限定の項目が無いので null（ページの本文で確かめる）
   */
  membersOnly: boolean | null;
  /** レッスンだけ: このレッスンで since 以降に公開された記事の数 */
  newArticleCount?: number;
  /** レッスンだけ: 記事の数と、そのうち無料で見られる記事の数 */
  articleCount?: number;
  freeArticleCount?: number;
  /** 記事だけ: 入っているレッスンの名前 */
  lessonTitle?: string | null;
  /** 記事だけ（前からあるレッスンに足された記事をまとめた項目）: 足された記事 */
  articles?: { title: string; url: string; publishedAt: string; membersOnly: boolean }[];
}

export interface UntrustedItem {
  kind: NewsItemKind;
  title: string;
  url: string | null;
  reason: string;
}

export interface CollectResult {
  since: string;
  now: string;
  enough: boolean;
  reason: string;
  counts: Record<NewsItemKind, number>;
  items: NewsItem[];
  /** 新着かどうか判断できず、数えなかったもの（公開日が信用できない・URL が作れない） */
  untrusted: UntrustedItem[];
}

function toMs(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : ms;
}

function inWindow(iso: string | null | undefined, since: Date, now: Date): boolean {
  const ms = toMs(iso);
  return ms !== null && ms >= since.getTime() && ms <= now.getTime();
}

/** サイトのルート（src/app）と同じパス。slug が無ければ null */
export function contentUrl(kind: NewsItemKind, slug: string | null | undefined): string | null {
  const s = (slug ?? "").trim();
  if (!s) return null;
  const base: Record<NewsItemKind, string> = {
    lesson: "/lessons/",
    article: "/contents/",
    guide: "/guide/",
    blog: "/blog/",
    story: "/stories/",
    event: "/events/",
  };
  return `${SITE_ORIGIN}${base[kind]}${encodeURIComponent(s)}`;
}

function text(value: string | null | undefined): string {
  return (value ?? "").replace(/\s+/g, " ").trim();
}

function image(value: string | null | undefined): string | null {
  const v = (value ?? "").trim();
  return v.startsWith("https://") ? v : null;
}

/** レッスンの公開日（紐づく記事のいちばん古い公開日）。無ければ null＝信用できる日付が無い */
export function lessonFirstPublishedAt(lesson: Pick<RawLesson, "articlePublishedAts">): string | null {
  let first: number | null = null;
  for (const iso of lesson.articlePublishedAts ?? []) {
    const ms = toMs(iso);
    if (ms !== null && (first === null || ms < first)) first = ms;
  }
  return first === null ? null : new Date(first).toISOString();
}

/** イベントが開催中・これからか（終わったもの・開催日が分からないものは null） */
export function eventState(event: RawEvent, now: Date): "ongoing" | "upcoming" | null {
  const start = toMs(event.eventStartAt);
  const end = toMs(event.eventEndAt);
  // 開催の終わりが入っていれば、それまでは開催中
  if (start !== null && end !== null && end > start) {
    if (now.getTime() >= end) return null;
    return now.getTime() >= start ? "ongoing" : "upcoming";
  }
  // それ以外は /events 一覧と同じ判定（開催日の翌日0時 JST から終了・概算は期間の終わり）
  const schedule = {
    eventStartAt: event.eventStartAt ?? null,
    eventYear: event.eventYear ?? null,
    eventMonth: event.eventMonth ?? null,
    eventPeriod: event.eventPeriod ?? null,
  };
  if (getEventStatus(schedule, now) !== "upcoming") return null;
  return start !== null && now.getTime() >= start ? "ongoing" : "upcoming";
}

export function collectNews(input: CollectInput): CollectResult {
  const { since, now } = input;
  const items: NewsItem[] = [];
  const untrusted: UntrustedItem[] = [];

  // レッスン
  const newLessonIds = new Set<string>();
  const lessonItems = new Map<string, NewsItem>();
  for (const l of input.lessons) {
    const url = contentUrl("lesson", l.slug);
    const first = lessonFirstPublishedAt(l);
    if (!first) {
      // 公開日が分からない。Sanity で作ったのが since より前なら新着ではないので黙って外す（古いレッスンで埋めない）
      const created = toMs(l.createdAt);
      if (created === null || created >= since.getTime()) {
        untrusted.push({ kind: "lesson", title: l.title, url, reason: "公開日が分からない（公開日の入った記事が無い）" });
      }
      continue;
    }
    if (!inWindow(first, since, now)) continue;
    if (!url) {
      untrusted.push({ kind: "lesson", title: l.title, url, reason: "slug が無い" });
      continue;
    }
    newLessonIds.add(l._id);
    const premiums = l.articlePremiums ?? [];
    const freeCount = premiums.filter((p) => p !== true).length;
    const item: NewsItem = {
      kind: "lesson",
      label: NEWS_KIND_LABELS.lesson,
      title: text(l.title),
      url,
      publishedAt: first,
      summary: text(l.description),
      imageUrl: image(l.thumbnailUrl),
      membersOnly: l.isPremium === true || (premiums.length > 0 && freeCount === 0),
      newArticleCount: 0,
      articleCount: premiums.length,
      freeArticleCount: freeCount,
    };
    lessonItems.set(l._id, item);
    items.push(item);
  }

  // 記事（新しいレッスンの記事はレッスンに数える・前からあるレッスンの記事はレッスンごとにまとめる）
  const addedByLesson = new Map<string, NewsItem>();
  for (const a of input.articles) {
    if (!inWindow(a.publishedAt, since, now)) continue;
    if (a.lessonId && newLessonIds.has(a.lessonId)) {
      const li = lessonItems.get(a.lessonId)!;
      li.newArticleCount = (li.newArticleCount ?? 0) + 1;
      continue;
    }
    const url = contentUrl("article", a.slug);
    if (!url) {
      untrusted.push({ kind: "article", title: a.title, url, reason: "slug が無い" });
      continue;
    }
    const publishedAt = new Date(toMs(a.publishedAt)!).toISOString();
    const lessonUrl = a.lessonId ? contentUrl("lesson", a.lessonSlug) : null;
    if (a.lessonId && lessonUrl) {
      let group = addedByLesson.get(a.lessonId);
      if (!group) {
        group = {
          kind: "article",
          label: NEWS_KIND_LABELS.article,
          title: text(a.lessonTitle),
          url: lessonUrl,
          publishedAt,
          summary: "",
          imageUrl: image(a.thumbnailUrl),
          membersOnly: true,
          lessonTitle: a.lessonTitle ?? null,
          articles: [],
        };
        addedByLesson.set(a.lessonId, group);
        items.push(group);
      }
      group.articles!.push({ title: text(a.title), url, publishedAt, membersOnly: a.isPremium === true });
      // 新しい記事の公開日をまとめの公開日にする・無料の記事が1本でもあれば無料で見られる
      if (publishedAt > (group.publishedAt ?? "")) group.publishedAt = publishedAt;
      if (a.isPremium !== true) group.membersOnly = false;
      group.summary = `「${group.title}」に${group.articles!.length}本の記事が増えました`;
      continue;
    }
    items.push({
      kind: "article",
      label: NEWS_KIND_LABELS.article,
      title: text(a.title),
      url,
      publishedAt,
      summary: text(a.excerpt),
      imageUrl: image(a.thumbnailUrl),
      membersOnly: a.isPremium === true,
      lessonTitle: a.lessonTitle ?? null,
    });
  }

  // 読みもの・ブログ・体験談（ブログは会員限定の項目が無く、誰でも読める）
  const posts: [NewsItemKind, RawPost[]][] = [
    ["guide", input.guides],
    ["blog", input.blogPosts],
    ["story", input.stories],
  ];
  for (const [kind, rows] of posts) {
    for (const p of rows) {
      if (!inWindow(p.publishedAt, since, now)) continue;
      const url = contentUrl(kind, p.slug);
      if (!url) {
        untrusted.push({ kind, title: p.title, url, reason: "slug が無い" });
        continue;
      }
      items.push({
        kind,
        label: NEWS_KIND_LABELS[kind],
        title: text(p.title),
        url,
        publishedAt: new Date(toMs(p.publishedAt)!).toISOString(),
        summary: text(p.summary),
        imageUrl: image(p.thumbnailUrl),
        membersOnly: kind === "blog" ? false : p.isPremium === true,
      });
    }
  }

  // イベント（開催日で選ぶ）
  for (const e of input.events) {
    const state = eventState(e, now);
    if (!state) continue;
    const url = contentUrl("event", e.slug);
    if (!url) {
      untrusted.push({ kind: "event", title: e.title, url, reason: "slug が無い" });
      continue;
    }
    items.push({
      kind: "event",
      label: NEWS_KIND_LABELS.event,
      title: text(e.title),
      url,
      publishedAt: e.publishedAt ? new Date(toMs(e.publishedAt) ?? 0).toISOString() : null,
      eventStartAt: e.eventStartAt ?? null,
      eventEndAt: e.eventEndAt ?? null,
      eventDateLabel: formatEventDate({
        eventStartAt: e.eventStartAt ?? null,
        eventYear: e.eventYear ?? null,
        eventMonth: e.eventMonth ?? null,
        eventPeriod: e.eventPeriod ?? null,
      }),
      eventState: state,
      newSinceLast: inWindow(e.publishedAt, since, now),
      summary: text(e.summary),
      imageUrl: image(e.thumbnailUrl),
      membersOnly: null,
    });
  }

  // 並び: レッスン → イベント → そのほか（それぞれ新しい順。イベントは開催の早い順）
  const order: Record<NewsItemKind, number> = { lesson: 0, event: 1, article: 2, guide: 3, story: 4, blog: 5 };
  items.sort((x, y) => {
    if (order[x.kind] !== order[y.kind]) return order[x.kind] - order[y.kind];
    if (x.kind === "event") return (toMs(x.eventStartAt) ?? Infinity) - (toMs(y.eventStartAt) ?? Infinity);
    return (toMs(y.publishedAt) ?? 0) - (toMs(x.publishedAt) ?? 0);
  });

  const counts: Record<NewsItemKind, number> = { lesson: 0, article: 0, guide: 0, blog: 0, story: 0, event: 0 };
  for (const it of items) counts[it.kind] += 1;
  const { enough, reason } = judgeEnough(counts, items.length);
  return { since: since.toISOString(), now: now.toISOString(), enough, reason, counts, items, untrusted };
}

/** 送れる量がたまったか（新しいレッスンか、開催中・これからのイベントが1つ以上、かつ項目が合わせて3つ以上） */
export function judgeEnough(
  counts: Record<NewsItemKind, number>,
  total: number,
): { enough: boolean; reason: string } {
  const anchor = counts.lesson + counts.event;
  if (anchor === 0) {
    return { enough: false, reason: "新しいレッスンも、開催中・これからのイベントもないため見送り" };
  }
  if (total < ENOUGH_MIN_ITEMS) {
    return { enough: false, reason: `項目が${total}つで、目安の${ENOUGH_MIN_ITEMS}つに届かないため見送り` };
  }
  return {
    enough: true,
    reason: `新しいレッスン${counts.lesson}つ・イベント${counts.event}つを含め、項目が${total}つあるため送れる`,
  };
}
