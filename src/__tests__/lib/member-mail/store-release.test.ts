// @vitest-environment node
// store.ts の listDueCampaigns が「全員に送る許可」（release_version・#366）で文面を外すか（偽の Supabase クライアント）。
// とくに列が無い（20261201000000 のマイグレーション前）ときは、1回分の文面がすべて拾われない（送らない側に倒れる）こと。
import { describe, it, expect, vi } from "vitest";
vi.mock("server-only", () => ({}));
import type { SupabaseClient } from "@supabase/supabase-js";
import { createSupabaseMailStore } from "@/lib/member-mail/store";

/** from().select().lte().gte().is().order().limit() の形だけ真似て、決まった行を返す */
function fakeClient(rows: Record<string, unknown>[]) {
  const builder: Record<string, unknown> = {};
  for (const m of ["select", "lte", "gte", "is", "order", "limit", "not", "eq"]) builder[m] = () => builder;
  builder.then = (resolve: (v: unknown) => unknown) => resolve({ data: rows, error: null });
  return { from: () => builder } as unknown as SupabaseClient;
}

function row(over: Record<string, unknown>) {
  return {
    id: "c-1",
    kind: "weekly",
    label: "テスト号",
    subject: "件名",
    preheader: "",
    body: "本文",
    content_version: 1,
    approved_version: 1,
    scheduled_at: "2026-11-09T00:00:00Z",
    enqueued_at: null,
    standing_key: null,
    ...over,
  };
}

describe("listDueCampaigns と全員に送る許可", () => {
  it("release_version の列が無い（マイグレーション前）なら、1回分の文面はすべて拾わない", async () => {
    const store = createSupabaseMailStore(fakeClient([row({ id: "w-1" }), row({ id: "n-1", kind: "news" })]));
    expect(await store.listDueCampaigns(new Date("2026-11-09T01:00:00Z"))).toEqual([]);
  });

  it("許可のある文面だけを拾い、許可の無い文面・常設の文面は外す", async () => {
    const store = createSupabaseMailStore(
      fakeClient([
        row({ id: "released", release_version: 1 }),
        row({ id: "draft", release_version: null }),
        row({ id: "standing", kind: "signup", standing_key: "onboarding_day2", release_version: 1 }),
      ]),
    );
    const due = await store.listDueCampaigns(new Date("2026-11-09T01:00:00Z"));
    expect(due.map((c) => c.id)).toEqual(["released"]);
    expect(due[0].releaseVersion).toBe(1);
  });
});
