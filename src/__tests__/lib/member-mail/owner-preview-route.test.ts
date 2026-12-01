// @vitest-environment node
// オーナーにだけ文面の実物をメールで送る受け口（/api/member-mail/owner-preview・#366 スライス1）。
import { describe, it, expect, vi, beforeEach } from "vitest";
vi.mock("server-only", () => ({}));
import { NextRequest } from "next/server";
import { approvedCampaign, FakeMail, makeDeps, member, MemStore, uid } from "./helpers";

const CAMPAIGN = "22222222-2222-4222-8222-222222222222";
let store: MemStore;
let mail: FakeMail;
vi.mock("@/lib/member-mail/runtime", () => ({
  createMailDeps: () => makeDeps(store, mail),
}));

function request(query: string, auth = "Bearer cron-test-secret") {
  return new NextRequest(`https://www.bo-no.design/api/member-mail/owner-preview${query}`, {
    method: "POST",
    headers: { authorization: auth },
  });
}

beforeEach(() => {
  process.env.CRON_SECRET = "cron-test-secret";
  vi.spyOn(console, "log").mockImplementation(() => {});
  store = new MemStore();
  store.kindModes = { news: "off" };
  store.settings.ownerUserIds = [uid(9)];
  store.emails.set(uid(9), "owner@example.invalid");
  store.members.push(member(1));
  store.emails.set(uid(1), "member1@example.invalid");
  store.campaigns.set(CAMPAIGN, approvedCampaign({ id: CAMPAIGN, kind: "news", releaseVersion: null }));
  mail = new FakeMail();
});

describe("POST /api/member-mail/owner-preview", () => {
  it("CRON_SECRET が違えば 401 で何もしない", async () => {
    const { POST } = await import("@/app/api/member-mail/owner-preview/route");
    expect((await POST(request(`?campaign=${CAMPAIGN}`, "Bearer wrong"))).status).toBe(401);
    expect(mail.sent).toHaveLength(0);
    expect(store.deliveries).toHaveLength(0);
  });

  it("campaign が UUID でなければ 400", async () => {
    const { POST } = await import("@/app/api/member-mail/owner-preview/route");
    expect((await POST(request("?campaign=x"))).status).toBe(400);
  });

  it("オーナーにだけ送り、件数だけ返す（会員には送らない）", async () => {
    const { POST } = await import("@/app/api/member-mail/owner-preview/route");
    const res = await POST(request(`?campaign=${CAMPAIGN}`));
    const json = await res.json();
    expect(json).toEqual({
      outcome: "done",
      counts: { sent: 1 },
      wouldSendToAll: { candidates: 1, willSend: 1, excluded: {} },
    });
    expect(JSON.stringify(json)).not.toContain("@");
    expect(mail.sent.map((m) => m.to)).toEqual(["owner@example.invalid"]);
  });
});
