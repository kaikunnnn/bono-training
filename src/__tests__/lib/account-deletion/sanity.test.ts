// @vitest-environment node
import { describe, it, expect, vi } from "vitest";
vi.mock("server-only", () => ({}));
import type { SanityClient } from "@sanity/client";
import { createSanityAnonymizer } from "@/lib/account-deletion/sanity";

function fakeClient(docs: Array<{ _id: string; _type: string }>) {
  const ops: Array<{ id: string; set?: Record<string, unknown>; unset?: string[] }> = [];
  const commit = vi.fn(async (..._args: Array<{ dryRun?: boolean }>) => ({ args: _args.length }));
  const tx = {
    patch(id: string, fn: (p: unknown) => unknown) {
      const op: { id: string; set?: Record<string, unknown>; unset?: string[] } = { id };
      const builder = {
        set(v: Record<string, unknown>) { op.set = v; return builder; },
        unset(v: string[]) { op.unset = v; return builder; },
      };
      fn(builder);
      ops.push(op);
      return tx;
    },
    commit,
  };
  const fetch = vi.fn(async () => docs);
  return { client: { fetch, transaction: () => tx } as unknown as SanityClient, ops, fetch, commit };
}

describe("createSanityAnonymizer", () => {
  it("下ごしらえは dryRun だけ。commit で、質問は「退会したユーザー」に、アウトプットはメール等を消す", async () => {
    const f = fakeClient([
      { _id: "q1", _type: "question" },
      { _id: "o1", _type: "userOutput" },
    ]);
    const prepared = await createSanityAnonymizer(f.client).prepare("u1");
    expect(f.commit).toHaveBeenCalledTimes(1);
    expect(f.commit).toHaveBeenLastCalledWith({ dryRun: true });

    await prepared.commit();
    expect(f.commit).toHaveBeenCalledTimes(2);
    expect(f.commit.mock.calls[1]).toEqual([]);
    expect(f.fetch).toHaveBeenCalledWith(expect.stringContaining("author.userId == $uid"), { uid: "u1" });
    const real = f.ops.slice(2);
    expect(real).toEqual([
      { id: "q1", set: { "author.displayName": "退会したユーザー" }, unset: ["author.userId", "author.avatarUrl"] },
      { id: "o1", unset: ["author.userId", "author.email", "author.slackAccountName"] },
    ]);
  });

  it("投稿が無ければ dryRun も本番も書き込まない", async () => {
    const f = fakeClient([]);
    await (await createSanityAnonymizer(f.client).prepare("u1")).commit();
    expect(f.commit).not.toHaveBeenCalled();
  });

  it("dryRun が通らない（権限なし等）→ 下ごしらえで例外（何も変える前に止まる）", async () => {
    const f = fakeClient([{ _id: "q1", _type: "question" }]);
    f.commit.mockRejectedValueOnce(new Error("insufficient permissions"));
    await expect(createSanityAnonymizer(f.client).prepare("u1")).rejects.toThrow();
  });

  it("読み取りが通らない → 下ごしらえで例外", async () => {
    const f = fakeClient([]);
    f.fetch.mockRejectedValueOnce(new Error("sanity down"));
    await expect(createSanityAnonymizer(f.client).prepare("u1")).rejects.toThrow();
  });

  it("本番（NODE_ENV=production）で書き込み用トークンが無い → 下ごしらえで例外", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SANITY_WRITE_TOKEN", "");
    try {
      await expect(createSanityAnonymizer().prepare("u1")).rejects.toThrow(/not configured/);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
