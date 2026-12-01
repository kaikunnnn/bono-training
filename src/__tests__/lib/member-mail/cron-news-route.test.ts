// @vitest-environment node
// お知らせ（news）を月〜水の朝の実行で送り切れるか（#366）。cron の受け口（/api/cron/member-mail）を時刻を進めながら叩く。
import { describe, it, expect, vi, beforeEach } from "vitest";
vi.mock("server-only", () => ({}));
import { NextRequest } from "next/server";
import { approvedCampaign, FakeMail, makeDeps, member, MemStore, uid } from "./helpers";

let store: MemStore;
let mail: FakeMail;
let now = new Date();
vi.mock("@/lib/member-mail/runtime", () => ({
  createMailDeps: () => makeDeps(store, mail, [], { now: () => now }),
}));

/** vercel.json の member-mail の回（日本時間）。水曜は ?only=standing&news=1 */
const RUNS: { at: string; query: string }[] = [
  { at: "2026-12-07T08:00:00+09:00", query: "?run=8" },
  { at: "2026-12-07T09:00:00+09:00", query: "?run=9" },
  { at: "2026-12-07T10:00:00+09:00", query: "?run=10" },
  { at: "2026-12-08T08:00:00+09:00", query: "?run=8" },
  { at: "2026-12-08T09:00:00+09:00", query: "?run=9" },
  { at: "2026-12-08T10:00:00+09:00", query: "?run=10" },
  { at: "2026-12-09T08:00:00+09:00", query: "?run=wed8&only=standing&news=1" },
  { at: "2026-12-09T09:00:00+09:00", query: "?run=wed9&only=standing&news=1" },
  { at: "2026-12-09T10:00:00+09:00", query: "?run=wed10&only=standing&news=1" },
];

/** 常設の文面などで、その日にもう送った通数（1日の上限を分け合う） */
const STANDING_PER_DAY = 5;
const MEMBERS = 173; // 課金中の会員（2026-12-01 本番）

function request(query: string) {
  return new NextRequest(`https://www.bo-no.design/api/cron/member-mail${query}`, {
    headers: { authorization: "Bearer cron-test-secret" },
  });
}

async function spendDailyQuota(day: string) {
  for (let i = 0; i < STANDING_PER_DAY; i++) {
    await store.insertDeliveries([
      { campaignId: `standing-${day}`, userId: uid(5000 + i), kind: "signup", category: "signup", audience: "all", contentVersion: 1 },
    ]);
    Object.assign(store.deliveries[store.deliveries.length - 1], {
      status: "sent",
      sendingAt: new Date(`${day}T07:30:00+09:00`),
    });
  }
}

beforeEach(() => {
  process.env.CRON_SECRET = "cron-test-secret";
  vi.spyOn(console, "log").mockImplementation(() => {});
  store = new MemStore();
  mail = new FakeMail();
  store.kindModes = { news: "all", weekly: "all" };
  store.settings.dailyLimit = 80;
  store.settings.sendHourStart = 8;
  store.settings.sendHourEnd = 21;
  for (let i = 1; i <= MEMBERS; i++) {
    store.members.push(member(i));
    store.emails.set(uid(i), `member${i}@example.invalid`);
  }
  store.campaigns.set(
    "n-1",
    approvedCampaign({ id: "n-1", kind: "news", label: "BONOからのお知らせ・12/7号", subject: "お知らせ", scheduledAt: new Date("2026-12-07T08:00:00+09:00") }),
  );
});

describe("お知らせ（news）を月〜水で送り切る", () => {
  it(`1日80通・常設の文面などで1日${STANDING_PER_DAY}通使っても、${MEMBERS}人に水曜までに送り切る（weekly の行は水曜に送らない）`, async () => {
    const { GET } = await import("@/app/api/cron/member-mail/route");
    const sentByDay: Record<string, number> = {};
    for (const run of RUNS) {
      const day = run.at.slice(0, 10);
      if (!(day in sentByDay)) {
        await spendDailyQuota(day);
        sentByDay[day] = 0;
        if (day === "2026-12-09") {
          // 水曜の朝に weekly の行が待っていても、水曜の回では送らない
          store.campaigns.set("w-1", approvedCampaign({ id: "w-1", scheduledAt: new Date("2026-12-07T08:00:00+09:00") }));
          await store.insertDeliveries([
            { campaignId: "w-1", userId: uid(1), kind: "weekly", category: "notice", audience: "all", contentVersion: 1 },
          ]);
        }
      }
      now = new Date(run.at);
      const before = mail.sent.length;
      const res = await GET(request(run.query));
      expect(res.status).toBe(200);
      sentByDay[day] += mail.sent.length - before;
    }
    const newsSent = store.deliveries.filter((d) => d.campaignId === "n-1" && d.status === "sent").length;
    expect(newsSent).toBe(MEMBERS);
    expect(sentByDay).toEqual({ "2026-12-07": 75, "2026-12-08": 75, "2026-12-09": MEMBERS - 150 });
    const weeklyRow = store.deliveries.find((d) => d.campaignId === "w-1")!;
    expect(weeklyRow).toMatchObject({ status: "queued", attempts: 0 });
  });

  it("水曜の回は、許可済みでまだ書き出していない news の号を拾って書き出す（weekly の号は拾わない）", async () => {
    store.campaigns.set("w-2", approvedCampaign({ id: "w-2", scheduledAt: new Date("2026-12-07T08:00:00+09:00") }));
    now = new Date("2026-12-09T08:00:00+09:00");
    const { GET } = await import("@/app/api/cron/member-mail/route");
    expect((await GET(request("?run=wed8&only=standing&news=1"))).status).toBe(200);
    expect(store.campaigns.get("n-1")!.enqueuedAt).not.toBeNull();
    expect(store.campaigns.get("w-2")!.enqueuedAt).toBeNull();
    expect(store.deliveries.some((d) => d.campaignId === "w-2")).toBe(false);
  });

  it("水曜以外の毎日の回（news=1 なし）は news を扱わない", async () => {
    now = new Date("2026-12-10T08:00:00+09:00");
    const { GET } = await import("@/app/api/cron/member-mail/route");
    expect((await GET(request("?run=daily&only=standing"))).status).toBe(200);
    expect(store.campaigns.get("n-1")!.enqueuedAt).toBeNull();
    expect(mail.sent).toHaveLength(0);
  });
});
