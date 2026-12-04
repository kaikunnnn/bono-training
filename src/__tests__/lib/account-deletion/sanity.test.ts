// @vitest-environment node
import { describe, it, expect, vi } from "vitest";
vi.mock("server-only", () => ({}));
import type { SanityClient } from "@sanity/client";
import { createSanityAnonymizer } from "@/lib/account-deletion/sanity";

function fakeClient(docs: Array<{ _id: string; _type: string }>) {
  const ops: Array<{ id: string; set?: Record<string, unknown>; unset?: string[] }> = [];
  const commit = vi.fn(async () => ({}));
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
  it("質問は「退会したユーザー」にして userId・アイコンを消し、アウトプットはメール等を消す", async () => {
    const f = fakeClient([
      { _id: "q1", _type: "question" },
      { _id: "o1", _type: "userOutput" },
    ]);
    await createSanityAnonymizer(f.client).anonymizeUserContent("u1");
    expect(f.fetch).toHaveBeenCalledWith(expect.stringContaining("author.userId == $uid"), { uid: "u1" });
    expect(f.ops).toEqual([
      { id: "q1", set: { "author.displayName": "退会したユーザー" }, unset: ["author.userId", "author.avatarUrl"] },
      { id: "o1", unset: ["author.userId", "author.email", "author.slackAccountName"] },
    ]);
    expect(f.commit).toHaveBeenCalledTimes(1);
  });

  it("投稿が無ければ書き込まない", async () => {
    const f = fakeClient([]);
    await createSanityAnonymizer(f.client).anonymizeUserContent("u1");
    expect(f.commit).not.toHaveBeenCalled();
  });

  it("書き込みに失敗したら例外を投げる（削除を先へ進めない）", async () => {
    const f = fakeClient([{ _id: "q1", _type: "question" }]);
    f.commit.mockRejectedValueOnce(new Error("sanity down"));
    await expect(createSanityAnonymizer(f.client).anonymizeUserContent("u1")).rejects.toThrow();
  });
});
