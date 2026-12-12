import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  FIRST_HEARD_OPTIONS,
  normalizeFirstHeardAnswer,
  normalizeOptionOrder,
  shuffledFirstHeardOrder,
} from "@/lib/acquisition/first-heard-utils";
import {
  claimFirstHeardQuestion,
  saveFirstHeardAnswer,
} from "@/lib/acquisition/first-heard-store";

const ALL = FIRST_HEARD_OPTIONS.map((o) => o.key);

describe("first-heard utils", () => {
  it("選択肢は7つで、オーナーが決めた順・文言", () => {
    expect(FIRST_HEARD_OPTIONS.map((o) => o.label)).toEqual([
      "YouTube",
      "Googleなどの検索",
      "X",
      "note",
      "知り合い・職場の人から",
      "ChatGPTなどのAI",
      "覚えていない・そのほか",
    ]);
  });

  it("答えは決まったキーだけ通す", () => {
    expect(normalizeFirstHeardAnswer("youtube")).toBe("youtube");
    expect(normalizeFirstHeardAnswer("tiktok")).toBeNull();
    expect(normalizeFirstHeardAnswer(1)).toBeNull();
  });

  it("並びは7つのキーの並べ替え（重複・欠け・余分は不可）", () => {
    expect(normalizeOptionOrder([...ALL].reverse())).not.toBeNull();
    expect(normalizeOptionOrder(ALL.slice(1))).toBeNull();
    expect(normalizeOptionOrder([...ALL.slice(1), "youtube"].map((k, i) => (i === 0 ? "youtube" : k)))).toBeNull();
    expect(normalizeOptionOrder([...ALL.slice(0, 6), "bad"])).toBeNull();
    expect(normalizeOptionOrder("youtube")).toBeNull();
  });

  it("シャッフルしても「覚えていない・そのほか」は常に最後で、全部そろう", () => {
    for (let i = 0; i < 50; i++) {
      const order = shuffledFirstHeardOrder();
      expect(order[order.length - 1]).toBe("other");
      expect([...order].sort()).toEqual([...ALL].sort());
      expect(normalizeOptionOrder(order)).toEqual(order);
    }
  });

  it("並びは人ごとに変わる（乱数で先頭が変わる）", () => {
    const a = shuffledFirstHeardOrder(() => 0);
    const b = shuffledFirstHeardOrder(() => 0.999);
    expect(a).not.toEqual(b);
  });
});

function fakeClient(opts: { data?: unknown; error?: unknown; throwOnFrom?: boolean } = {}) {
  const calls: { op: string; args: unknown[] }[] = [];
  const chain: Record<string, unknown> = {};
  for (const op of ["upsert", "update", "eq", "gte"]) {
    chain[op] = (...args: unknown[]) => {
      calls.push({ op, args });
      return chain;
    };
  }
  chain.select = () => Promise.resolve({ data: opts.data ?? [], error: opts.error ?? null });
  const client = {
    from: () => {
      if (opts.throwOnFrom) throw new Error("boom");
      return chain;
    },
  };
  return { client: client as never, calls };
}

describe("first-heard store", () => {
  const order = shuffledFirstHeardOrder();

  it("新しく行を作れた人だけ出す（既に行がある人は出さない）", async () => {
    const fresh = fakeClient({ data: [{ id: "x" }] });
    expect(await claimFirstHeardQuestion("u1", order, fresh.client)).toBe(true);
    expect(fresh.calls[0]).toMatchObject({
      op: "upsert",
      args: [{ user_id: "u1", option_order: order }, { onConflict: "user_id", ignoreDuplicates: true }],
    });

    const dup = fakeClient({ data: [] });
    expect(await claimFirstHeardQuestion("u1", order, dup.client)).toBe(false);
  });

  it("テーブルが無い・壊れているときは出さない（例外を投げない）", async () => {
    expect(await claimFirstHeardQuestion("u1", order, fakeClient({ error: { code: "42P01" } }).client)).toBe(false);
    await expect(claimFirstHeardQuestion("u1", order, fakeClient({ throwOnFrom: true }).client)).resolves.toBe(false);
    expect(await claimFirstHeardQuestion("u1", order, null)).toBe(false);
  });

  it("答えは出してから2時間以内の行にだけ入る", async () => {
    const now = new Date("2026-12-12T10:00:00Z");
    const f = fakeClient({ data: [{ id: "x" }] });
    expect(await saveFirstHeardAnswer("u1", "youtube", f.client, now)).toBe(true);
    expect(f.calls).toContainEqual({ op: "update", args: [{ answer: "youtube", answered_at: now.toISOString() }] });
    expect(f.calls).toContainEqual({ op: "eq", args: ["user_id", "u1"] });
    expect(f.calls).toContainEqual({ op: "gte", args: ["shown_at", "2026-12-12T08:00:00.000Z"] });

    await expect(saveFirstHeardAnswer("u1", "youtube", fakeClient({ throwOnFrom: true }).client, now)).resolves.toBe(false);
  });
});
