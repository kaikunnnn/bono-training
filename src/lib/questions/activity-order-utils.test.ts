import { describe, expect, it } from "vitest";
import {
  buildActivityOrder,
  compareActivity,
  pickActivityPage,
  type ActivityEntry,
} from "./activity-order-utils";

function iso(day: number, hour = 0) {
  return new Date(Date.UTC(2026, 6, day, hour)).toISOString();
}

/** 28件: 同じ公開日・同じコメント時刻の組（同着）も混ぜる */
function sampleQuestions() {
  const questions = Array.from({ length: 28 }, (_, i) => ({
    _id: `q-${String(i).padStart(2, "0")}`,
    // 2件ずつ同じ公開日にして同着を作る
    publishedAt: iso(1 + Math.floor(i / 2)),
  }));
  const latest = new Map<string, string>([
    ["q-00", iso(30)], // いちばん古いスレッドに最近コメント → 先頭へ
    ["q-01", iso(30)], // 同じ時刻（同着）
    ["q-05", iso(20, 5)],
    ["q-27", iso(2)], // 公開日より古いコメント時刻（食い違い）→ 公開日を使う
  ]);
  return { questions, latest };
}

function readAll(order: ActivityEntry[], firstLimit: number, pageLimit: number) {
  const first = pickActivityPage(order, { limit: firstLimit });
  const shown = first.entries.map((e) => e.id);
  const initialIds = [...shown];
  let cursor = first.nextCursor;
  let hasMore = first.hasMore;
  while (hasMore) {
    const page = pickActivityPage(order, { cursor, excludeIds: initialIds, limit: pageLimit });
    shown.push(...page.entries.map((e) => e.id));
    cursor = page.nextCursor;
    hasMore = page.hasMore;
  }
  return shown;
}

describe("掲示板の並び順（新しくコメントが付いた順）", () => {
  it("コメント時刻 → 公開日 → _id の順で並び、同着も順番が決まる", () => {
    const { questions, latest } = sampleQuestions();
    const order = buildActivityOrder(questions, latest);

    // q-00 と q-01 はコメント時刻が同じ → 公開日も同じ → _id の降順
    expect(order.slice(0, 3).map((e) => e.id)).toEqual(["q-01", "q-00", "q-05"]);
    // コメントのないスレッドは公開日で並ぶ
    expect(order[3].id).toBe("q-27");
    expect(order[3].lastActivityAt).toBe(questions[27].publishedAt);
    // 全体が比較関数どおりに並んでいる
    for (let i = 1; i < order.length; i++) {
      expect(compareActivity(order[i - 1], order[i])).toBeLessThan(0);
    }
  });

  it.each([
    [6, 10],
    [6, 1],
    [6, 3],
    [1, 7],
    [27, 10],
    [28, 10],
  ])("最初 %i 件＋%i 件ずつ読んでも、28件が重複・抜けなく同じ順で出る", (firstLimit, pageLimit) => {
    const { questions, latest } = sampleQuestions();
    const order = buildActivityOrder(questions, latest);
    const shown = readAll(order, firstLimit, pageLimit);
    expect(shown).toEqual(order.map((e) => e.id));
    expect(new Set(shown).size).toBe(28);
  });

  it("最後のページは続きなし・カーソルなし", () => {
    const { questions, latest } = sampleQuestions();
    const order = buildActivityOrder(questions, latest);
    const page = pickActivityPage(order, { cursor: { ...order[25] }, limit: 10 });
    expect(page.entries.map((e) => e.id)).toEqual([order[26].id, order[27].id]);
    expect(page.hasMore).toBe(false);
    expect(page.nextCursor).toBeNull();
  });

  it("読んでいる途中に別のスレッドへコメントが付いても、重複して出ない", () => {
    const { questions, latest } = sampleQuestions();
    const before = buildActivityOrder(questions, latest);
    const first = pickActivityPage(before, { limit: 6 });
    const initialIds = first.entries.map((e) => e.id);
    const page2 = pickActivityPage(before, { cursor: first.nextCursor, excludeIds: initialIds, limit: 10 });
    const shown = [...initialIds, ...page2.entries.map((e) => e.id)];

    // すでに表示済みのスレッド（page2 の2件目）に新しいコメントが付き、一番上へ移る
    const bumped = page2.entries[1].id;
    const after = buildActivityOrder(questions, new Map([...latest, [bumped, iso(31)]]));
    const page3 = pickActivityPage(after, { cursor: page2.nextCursor, excludeIds: initialIds, limit: 30 });
    const all = [...shown, ...page3.entries.map((e) => e.id)];
    expect(new Set(all).size).toBe(all.length);
    expect(new Set(all).size).toBe(28);
  });

  it("Supabase の時刻表記（+00:00・マイクロ秒）でも Sanity の表記と正しく比べる", () => {
    const order = buildActivityOrder(
      [
        { _id: "a", publishedAt: "2026-07-10T00:00:00.000Z" },
        { _id: "b", publishedAt: "2026-07-11T00:00:00.000Z" },
      ],
      new Map([["a", "2026-07-12T09:00:00.123456+00:00"]]),
    );
    expect(order.map((e) => e.id)).toEqual(["a", "b"]);
    expect(order[0].lastActivityAt).toBe("2026-07-12T09:00:00.123Z");
  });
});
