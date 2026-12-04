/**
 * 掲示板一覧の並び順（新しくコメントが付いた順）の純粋関数（#382）。
 *
 * 並び順の決まり:
 *   1. lastActivityAt（= 最新コメント時刻。コメントが無い・公開日より古い場合は公開日）の新しい順
 *   2. 同じなら publishedAt の新しい順
 *   3. それも同じなら _id の降順（文字列比較）
 * この3つで全スレッドが必ず1列に並ぶので、カーソル（最後に出したスレッドの3つの値）より
 * 後ろを取れば、ページをまたいでも重複・抜けが起きない。
 *
 * サーバー・クライアント・テストのどこからでも使えるよう、DB や Sanity には触らない。
 */

export interface ActivityEntry {
  id: string;
  publishedAt: string;
  lastActivityAt: string;
}

/** 「もっと見る」の続き位置。最後に表示したスレッドの並び順のキーそのもの */
export interface ActivityCursor {
  lastActivityAt: string;
  publishedAt: string;
  id: string;
}

function compareDesc(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? 1 : -1;
}

/** 並び順の比較。負なら a が先（上）に来る */
export function compareActivity(a: ActivityCursor, b: ActivityCursor): number {
  return (
    compareDesc(a.lastActivityAt, b.lastActivityAt) ||
    compareDesc(a.publishedAt, b.publishedAt) ||
    compareDesc(a.id, b.id)
  );
}

/** ISO 文字列は辞書順 = 時系列順。比較のため UTC の ISO 形式にそろえる（失敗したらそのまま） */
function normalizeIso(value: string | null | undefined): string {
  if (!value) return "";
  const time = Date.parse(value);
  return Number.isNaN(time) ? value : new Date(time).toISOString();
}

/**
 * Sanity の質問（id と公開日）と、Supabase の最新コメント時刻から、並び順の一覧を作る。
 * 最新コメント時刻が公開日より古い（データの食い違い）ときは公開日を使う。
 */
export function buildActivityOrder(
  questions: Array<{ _id: string; publishedAt?: string | null }>,
  latestCommentAt: Map<string, string>,
): ActivityEntry[] {
  const entries = questions.map((q) => {
    const publishedAt = normalizeIso(q.publishedAt);
    const latest = normalizeIso(latestCommentAt.get(q._id));
    return {
      id: q._id,
      publishedAt,
      lastActivityAt: latest > publishedAt ? latest : publishedAt,
    };
  });
  return entries.sort(compareActivity);
}

/**
 * 並び順の一覧から1ページ分を切り出す。
 * - cursor があれば、それより後ろ（下）だけを対象にする
 * - excludeIds（すでに画面に出ているもの）は飛ばす
 * - limit 件を返し、まだ後ろがあるかと次のカーソルを返す
 */
export function pickActivityPage(
  order: ActivityEntry[],
  params: { cursor?: ActivityCursor | null; excludeIds?: Iterable<string>; limit: number },
): { entries: ActivityEntry[]; hasMore: boolean; nextCursor: ActivityCursor | null } {
  const exclude = new Set(params.excludeIds ?? []);
  const cursor = params.cursor ?? null;
  const rest = order.filter(
    (entry) =>
      !exclude.has(entry.id) && (cursor === null || compareActivity(entry, cursor) > 0),
  );
  const entries = rest.slice(0, params.limit);
  const hasMore = rest.length > entries.length;
  const last = entries[entries.length - 1];
  return {
    entries,
    hasMore,
    nextCursor: hasMore && last ? toCursor(last) : null,
  };
}

export function toCursor(entry: ActivityEntry): ActivityCursor {
  return {
    lastActivityAt: entry.lastActivityAt,
    publishedAt: entry.publishedAt,
    id: entry.id,
  };
}
