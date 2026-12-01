/**
 * 新着・イベントのお知らせ（#366 スライス2）のネタ集め。選び方だけの純粋関数（Sanity・DB には触れない）。
 * 呼び出し: scripts/news-mail/collect.ts（Sanity から読んだ生の行を渡す）
 *
 * 選ぶもの:
 * - 前回の news を送った日（since）以降・今より前に公開された、運営が出したコンテンツ
 *   （レッスン・記事・読みもの（guide）・ブログ・体験談（story））。会員の投稿（掲示板・アウトプット・質問）は呼び出し側で読まない
 * - 開催中・これからのイベント（開催日で選ぶ。公開日ではない）。送り始めの予定（sendAt）の時点で終わっているイベントは入れない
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
 *
 * 一度お知らせに載せたものは次から載せない（2026-12-01 オーナー決定）:
 * - 全員分を書き出した news の文面の本文に出てくる BONO の URL（sentUrls）と同じ URL の項目は外し、alreadySent に出す
 * - URL はクエリ（?from= など）・#・末尾の / を除いた形でくらべる（normalizeBonoUrl）
 * - 前からあるレッスンに足された記事のまとめは、記事の URL が載っていれば外す。
 *   レッスンの URL が載っていても、その文面がその記事の公開より後に書き出されたものなら、載せた（案内した）とみなして外す
 * - 過去の文面が読めない（sentUrls が null）ときは外せないので warnings に書く
 *
 * 「送れる量」（enough）は、前回より後に公開された（newSinceLast）まだ載せていない項目だけで数える。
 * 開催中・これからでも、前回以前に公開されたイベントは一覧には載せる（まだ載せていなければ候補）が、数えない。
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
  /** 紐づく記事の数（公開日の無い記事も含む）。公開日の数と合わなければ、公開日が信用できないレッスンとして扱う */
  articleTotal?: number | null;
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
  /** 送り始めの予定（次の月曜 8:00 日本時間）。イベントはこの時点で終わっているものを外す。省略すると now */
  sendAt?: Date;
  /**
   * 前のお知らせ（全員分を書き出した news）に載せた BONO の URL（normalizeBonoUrl 済み）→ その文面を書き出した時刻（いちばん新しいもの）。
   * null なら過去の文面が読めなかった（送信済みを外せない）
   */
  sentUrls?: Map<string, Date> | null;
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
  /** 前回の送信より後に公開されたか（イベント以外は、公開日で選ぶので常に true）。送れる量の判定はこれが true の項目だけで数える */
  newSinceLast: boolean;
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
  /** 載せる候補（items）の種類ごとの数 */
  counts: Record<NewsItemKind, number>;
  /** そのうち前回より後に公開されたもの（送れる量の判定に使う数） */
  freshCounts: Record<NewsItemKind, number>;
  items: NewsItem[];
  /** 前のお知らせにもう載せたので外したもの */
  alreadySent: { count: number; items: { kind: NewsItemKind; title: string; url: string; sentAt: string }[] };
  /** 注意（例: 過去の文面が読めず、送信済みを外せていない） */
  warnings: string[];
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

/**
 * BONO のサイトの URL を比べられる形にする（https://www.bo-no.design + パス。クエリ・#・末尾の / を除く）。
 * BONO 以外・URL として読めないものは null
 */
export function normalizeBonoUrl(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  if (u.hostname.replace(/^www\./, "") !== "bo-no.design") return null;
  let path = u.pathname;
  try {
    // 日本語の slug が「そのまま」と「%エンコード」のどちらで書かれても同じにする
    path = encodeURI(decodeURI(path));
  } catch {
    // 読めない % はそのまま
  }
  path = path.replace(/\/+$/, "");
  return `${SITE_ORIGIN}${path}`;
}

/** 文面の本文から BONO の URL を集める（リンク記法 [文字](URL) と、そのまま書いた URL の両方） */
export function bonoUrlsInBody(body: string): string[] {
  const out = new Set<string>();
  for (const m of body.matchAll(/https?:\/\/[^\s)\]>"'<]+/g)) {
    const n = normalizeBonoUrl(m[0]);
    if (n) out.add(n);
  }
  return [...out];
}

/** 全員分を書き出した news の文面（本文・書き出した時刻）から、載せた URL → いちばん新しい書き出しの時刻 を作る */
export function sentUrlsFromCampaigns(rows: readonly { body: string; enqueuedAt: Date }[]): Map<string, Date> {
  const out = new Map<string, Date>();
  for (const r of rows) {
    for (const url of bonoUrlsInBody(r.body)) {
      const cur = out.get(url);
      if (!cur || r.enqueuedAt > cur) out.set(url, r.enqueuedAt);
    }
  }
  return out;
}

export function collectNews(input: CollectInput): CollectResult {
  // 公開日の無い記事を持つレッスンは、新しいレッスンに数えない（下の lessons のところ）
  const { since, now } = input;
  const items: NewsItem[] = [];
  const untrusted: UntrustedItem[] = [];

  // レッスン
  const newLessonIds = new Set<string>();
  const lessonItems = new Map<string, NewsItem>();
  for (const l of input.lessons) {
    const url = contentUrl("lesson", l.slug);
    const first = lessonFirstPublishedAt(l);
    const dated = (l.articlePublishedAts ?? []).filter((iso) => toMs(iso) !== null).length;
    if (first && typeof l.articleTotal === "number" && l.articleTotal !== dated) {
      // 公開日の無い記事がある: いちばん古い公開日が分からないので新しいレッスンに数えない。
      // 公開日のある記事がもう since より前に出ていれば、古いレッスンなので黙って外す
      if (toMs(first)! >= since.getTime() && toMs(first)! <= now.getTime()) {
        untrusted.push({
          kind: "lesson",
          title: l.title,
          url,
          reason: `公開日の無い記事がある（記事${l.articleTotal}本のうち公開日あり${dated}本）`,
        });
      }
      continue;
    }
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
      newSinceLast: true,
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
          newSinceLast: true,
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
      newSinceLast: true,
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
        newSinceLast: true,
        membersOnly: kind === "blog" ? false : p.isPremium === true,
      });
    }
  }

  // イベント（開催日で選ぶ）
  for (const e of input.events) {
    const state = eventState(e, input.sendAt ?? now);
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

  // 前のお知らせに載せたものを外す
  const sentUrls = input.sentUrls ?? null;
  const warnings: string[] = [];
  const alreadySent: CollectResult["alreadySent"] = { count: 0, items: [] };
  let candidates = items;
  if (sentUrls === null) {
    warnings.push("過去のお知らせの文面が読めない（鍵も送った号の控えのフォルダも無い）ため、前に載せたものを外せていません。載せる前に過去の号と見比べてください");
  } else {
    candidates = [];
    for (const it of items) {
      const sentAt = sentAtOf(it, sentUrls);
      if (sentAt) {
        alreadySent.items.push({ kind: it.kind, title: it.title, url: it.url, sentAt: sentAt.toISOString() });
      } else {
        candidates.push(it);
      }
    }
    alreadySent.count = alreadySent.items.length;
  }

  // 並び: レッスン → イベント → そのほか（それぞれ新しい順。イベントは開催の早い順）
  const order: Record<NewsItemKind, number> = { lesson: 0, event: 1, article: 2, guide: 3, story: 4, blog: 5 };
  candidates.sort((x, y) => {
    if (order[x.kind] !== order[y.kind]) return order[x.kind] - order[y.kind];
    if (x.kind === "event") return (toMs(x.eventStartAt) ?? Infinity) - (toMs(y.eventStartAt) ?? Infinity);
    return (toMs(y.publishedAt) ?? 0) - (toMs(x.publishedAt) ?? 0);
  });

  const counts = zeroCounts();
  const freshCounts = zeroCounts();
  for (const it of candidates) {
    counts[it.kind] += 1;
    if (it.newSinceLast) freshCounts[it.kind] += 1;
  }
  const freshTotal = Object.values(freshCounts).reduce((a, b) => a + b, 0);
  const { enough, reason } = judgeEnough(freshCounts, freshTotal);
  return {
    since: since.toISOString(),
    now: now.toISOString(),
    enough,
    reason,
    counts,
    freshCounts,
    items: candidates,
    alreadySent,
    warnings,
    untrusted,
  };
}

function zeroCounts(): Record<NewsItemKind, number> {
  return { lesson: 0, article: 0, guide: 0, blog: 0, story: 0, event: 0 };
}

/**
 * 項目がもう前のお知らせに載っていれば、その書き出しの時刻。
 * 前からあるレッスンに足された記事のまとめは、記事ごとに見る: 記事の URL が載っている、
 * またはレッスンの URL がその記事の公開より後の号に載っている記事を外し、残りが無ければまとめごと外す
 */
function sentAtOf(item: NewsItem, sentUrls: Map<string, Date>): Date | null {
  if (item.kind === "article" && item.articles) {
    const lessonSentAt = sentUrls.get(normalizeBonoUrl(item.url) ?? "") ?? null;
    let latest: Date | null = null;
    const remaining = item.articles.filter((a) => {
      const own = sentUrls.get(normalizeBonoUrl(a.url) ?? "") ?? null;
      const viaLesson = lessonSentAt && lessonSentAt.getTime() >= Date.parse(a.publishedAt) ? lessonSentAt : null;
      const at = own ?? viaLesson;
      if (at && (!latest || at > latest)) latest = at;
      return !at;
    });
    if (remaining.length === 0) return latest;
    if (remaining.length !== item.articles.length) {
      // 一部だけ載せ済み: まだの記事だけを残す
      item.articles = remaining;
      item.summary = `「${item.title}」に${remaining.length}本の記事が増えました`;
      item.membersOnly = remaining.every((a) => a.membersOnly);
      item.publishedAt = remaining.map((a) => a.publishedAt).sort().at(-1) ?? item.publishedAt;
    }
    return null;
  }
  return sentUrls.get(normalizeBonoUrl(item.url) ?? "") ?? null;
}

/**
 * 送れる量がたまったか（前回より後に公開され、まだ載せていない項目だけで数える。
 * 新しいレッスンか新しく公開されたイベントが1つ以上、かつ項目が合わせて3つ以上）
 */
export function judgeEnough(
  counts: Record<NewsItemKind, number>,
  total: number,
): { enough: boolean; reason: string } {
  const anchor = counts.lesson + counts.event;
  if (anchor === 0) {
    return { enough: false, reason: "前回より後に公開された新しいレッスンもイベントもないため見送り" };
  }
  if (total < ENOUGH_MIN_ITEMS) {
    return { enough: false, reason: `前回より後に公開された項目が${total}つで、目安の${ENOUGH_MIN_ITEMS}つに届かないため見送り` };
  }
  return {
    enough: true,
    reason: `前回より後に公開された項目が、新しいレッスン${counts.lesson}つ・イベント${counts.event}つを含めて${total}つあるため送れる`,
  };
}
