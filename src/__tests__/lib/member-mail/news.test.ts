// @vitest-environment node
// 新着・イベントのお知らせ（news）と「全員に送る許可」・オーナーにだけ実物を送る口（#366 スライス1）をインメモリで確かめる。
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
vi.mock("server-only", () => ({}));
import { lastPickupRun, prepareCampaign, runSendBatch, sendOwnerPreview } from "@/lib/member-mail/process";
import { ONBOARDING_DAY2_COPY } from "@/lib/member-mail/standing-copy";
import { CATEGORY_OF_KIND, FROM_OF_KIND, type Campaign } from "@/lib/member-mail/types";
import { approvedCampaign, FakeMail, makeDeps, member, MemStore, uid } from "./helpers";

const OWNER = uid(99);

/** 許可の前の news の文面（承認だけ済み） */
function newsDraft(over: Partial<Campaign> = {}): Campaign {
  return approvedCampaign({
    id: "n-1",
    kind: "news",
    label: "BONOからのお知らせ・テスト号",
    subject: "今週のBONOのお知らせ",
    releaseVersion: null,
    ...over,
  });
}

function seed(n = 3, campaign: Campaign = newsDraft()) {
  const store = new MemStore();
  store.kindModes = { news: "all" };
  store.settings.ownerUserIds = [OWNER];
  store.emails.set(OWNER, "owner@example.invalid");
  store.campaigns.set(campaign.id, campaign);
  for (let i = 1; i <= n; i++) {
    store.members.push(member(i));
    store.emails.set(uid(i), `member${i}@example.invalid`);
  }
  return { store, campaign };
}

let logSpy: ReturnType<typeof vi.spyOn>;
let errSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
  errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  // ログにメールアドレスが出ていない
  const all = JSON.stringify([...logSpy.mock.calls, ...errSpy.mock.calls]);
  expect(all).not.toContain("@example.invalid");
  vi.restoreAllMocks();
});

describe("種類 news", () => {
  it("お知らせ系（notice）に数え、リンクの印は email_news", () => {
    expect(CATEGORY_OF_KIND.news).toBe("notice");
    expect(FROM_OF_KIND.news).toBe("email_news");
  });
});

describe("全員に送る許可（release）", () => {
  it("承認だけで許可の前なら、スイッチが all でも全員に書き出さず、送らない", async () => {
    const { store, campaign } = seed(3);
    const mail = new FakeMail();
    const alerts: { counts: Record<string, number> }[] = [];
    const deps = makeDeps(store, mail, alerts);
    expect(await prepareCampaign(deps, campaign)).toEqual({ outcome: "blocked", reason: "message_not_released" });
    expect(store.deliveries).toHaveLength(0);
    expect(store.campaigns.get(campaign.id)!.enqueuedAt).toBeNull();
    expect(alerts.some((a) => a.counts.message_not_released === 1)).toBe(true);
    await runSendBatch(deps);
    expect(mail.sent).toHaveLength(0);
  });

  it("許可の前の文面は、送り始めの時刻があっても定期の実行で拾わない（7日の窓にも入らない）", async () => {
    const { store, campaign } = seed(1);
    const now = makeDeps(store, null).now();
    expect(await store.listDueCampaigns(now)).toEqual([]);
    store.campaigns.set(campaign.id, { ...campaign, releaseVersion: 1, scheduledAt: now });
    expect((await store.listDueCampaigns(now)).map((c) => c.id)).toEqual([campaign.id]);
  });

  it("今の版を許可したら全員に書き出して送る。課金中の会員・週1通まで・印は email_news・末尾は会員向けの一文", async () => {
    const { store } = seed(3, newsDraft({ releaseVersion: 1 }));
    // 今週もう別のお知らせ系を受け取った人は外す（週1通まで）
    await store.insertDeliveries([
      { campaignId: "other", userId: uid(3), kind: "weekly", category: "notice", audience: "all", contentVersion: 1 },
    ]);
    Object.assign(store.deliveries[0], { status: "sent", sendingAt: new Date("2026-11-08T16:00:00Z") });
    const mail = new FakeMail();
    const deps = makeDeps(store, mail);
    const prepared = await prepareCampaign(deps, store.campaigns.get("n-1")!);
    expect(prepared).toMatchObject({ outcome: "enqueued", audience: "all", inserted: 2 });
    expect(prepared.outcome === "enqueued" && prepared.count?.excluded).toEqual({ weekly_cap: 1 });
    await runSendBatch(deps);
    expect(mail.sent.map((m) => m.to).sort()).toEqual(["member1@example.invalid", "member2@example.invalid"]);
    expect(mail.sent[0].html).toContain("from=email_news");
    expect(mail.sent[0].text).toContain("このメールは、BONOの会員の方にお送りしています。");
    expect(mail.sent[0].tags).toContainEqual({ name: "kind", value: "news" });
  });

  it("許可した版と今の版が違えば（直したあと）、全員に書き出さない", async () => {
    const { store, campaign } = seed(2, newsDraft({ contentVersion: 2, approvedVersion: 2, releaseVersion: 1 }));
    expect(await prepareCampaign(makeDeps(store, new FakeMail()), campaign)).toEqual({
      outcome: "blocked",
      reason: "message_not_released",
    });
    expect(store.deliveries).toHaveLength(0);
  });

  it("書き出したあとに許可が外れたら、送る直前に止まる。知らせは文面ごとに1件・翌日まで拾い直さない", async () => {
    const { store } = seed(3, newsDraft({ releaseVersion: 1 }));
    const mail = new FakeMail();
    const alerts: { title: string; counts: Record<string, number> }[] = [];
    const deps = makeDeps(store, mail, alerts);
    await prepareCampaign(deps, store.campaigns.get("n-1")!);
    store.campaigns.get("n-1")!.releaseVersion = null;
    alerts.length = 0;
    const batch = await runSendBatch(deps);
    expect(mail.sent).toHaveLength(0);
    expect(batch.outcomes.blocked).toBe(3);
    expect(store.deliveries.every((d) => d.status === "queued" && d.reason === "message_not_released")).toBe(true);
    const holds = alerts.filter((a) => a.counts.message_not_released !== undefined);
    expect(holds).toHaveLength(1);
    expect(holds[0].counts.message_not_released).toBe(3);
    expect(holds[0].title).toContain("BONOからのお知らせ・テスト号");
    // 翌日（日本時間の0時）まで待たせる。同じ日の次の実行では拾い直さない
    expect(store.deliveries.every((d) => d.nextAttemptAt.toISOString() === "2026-11-09T15:00:00.000Z")).toBe(true);
    const again = await runSendBatch(deps);
    expect(again.processed).toBe(0);
  });

  it.each(["off", "count", "owner"] as const)(
    "許可済みで書き出し前なのに種類のスイッチが %s なら、文面ごとに1件知らせる（黙って期限切れにしない）",
    async (mode) => {
      const { store } = seed(2, newsDraft({ releaseVersion: 1, scheduledAt: new Date("2026-11-08T23:00:00Z") }));
      store.kindModes.news = mode;
      const alerts: { title: string; counts: Record<string, number>; note?: string }[] = [];
      await prepareCampaign(makeDeps(store, new FakeMail(), alerts), store.campaigns.get("n-1")!);
      const hits = alerts.filter((a) => (a.note ?? "").includes("全員に送る許可がありますが"));
      expect(hits).toHaveLength(1);
      // この文面を拾う最後の実行（news は月〜水の 8/9/10 時。翌週の月曜 8:00 は7日の窓のぎりぎりなので数えない）
      expect(hits[0].note).toContain("最後の実行は 11/11 10:00");
      expect(store.deliveries.filter((d) => d.audience === "all")).toHaveLength(0);
    },
  );

  it("許可の前の文面は、スイッチが all 未満でも「許可があるのに」の知らせを出さない", async () => {
    const { store, campaign } = seed(1);
    store.kindModes.news = "owner";
    const alerts: { note?: string }[] = [];
    await prepareCampaign(makeDeps(store, new FakeMail(), alerts), campaign);
    expect(alerts.some((a) => (a.note ?? "").includes("全員に送る許可がありますが"))).toBe(false);
  });

  it("オーナーだけ（owner モード）は、許可が無くても承認だけで送れる（今までどおり）", async () => {
    const { store, campaign } = seed(2);
    store.kindModes.news = "owner";
    const mail = new FakeMail();
    const deps = makeDeps(store, mail);
    expect(await prepareCampaign(deps, campaign)).toMatchObject({ outcome: "enqueued", audience: "owner", inserted: 1 });
    await runSendBatch(deps);
    expect(mail.sent.map((m) => m.to)).toEqual(["owner@example.invalid"]);
  });

  it("常設の文面は許可（release_version）が無くても今までどおり全員に送る", async () => {
    const store = new MemStore();
    store.kindModes.signup = "all";
    store.testEmailPrefixes = ["qa-fixture"];
    const standing = approvedCampaign({
      id: "s-1",
      kind: "signup",
      ...ONBOARDING_DAY2_COPY,
      standingKey: "onboarding_day2",
      standingMode: "all",
      releaseVersion: null,
      scheduledAt: new Date("2026-11-20T00:00:00+09:00"),
    });
    store.campaigns.set(standing.id, standing);
    store.members.push(member(1));
    store.contracts.push({ subscriptionId: "sub_test_1", start: new Date("2026-11-23T10:00:00+09:00") });
    store.emails.set(uid(1), "member1@example.invalid");
    const mail = new FakeMail();
    const deps = makeDeps(store, mail, [], { now: () => new Date("2026-11-25T08:00:00+09:00") });
    expect(await prepareCampaign(deps, standing)).toMatchObject({ outcome: "enqueued", audience: "all", inserted: 1 });
    await runSendBatch(deps, { campaignIds: [standing.id] });
    expect(mail.sent.map((m) => m.subject)).toEqual([ONBOARDING_DAY2_COPY.subject]);
  });
});

describe("オーナーにだけ実物を送る口（sendOwnerPreview）", () => {
  it("その文面のオーナー確認用の行だけを送る。同じ文面の全員分の行・ほかの文面の行は送らない", async () => {
    const { store, campaign } = seed(2);
    // 同じ文面の全員分の行と、ほかの文面の行が待っている
    store.campaigns.set("w-1", approvedCampaign({ id: "w-1" }));
    await store.insertDeliveries([
      { campaignId: campaign.id, userId: uid(1), kind: "news", category: "notice", audience: "all", contentVersion: 1 },
      { campaignId: "w-1", userId: uid(2), kind: "weekly", category: "notice", audience: "all", contentVersion: 1 },
      { campaignId: "w-1", userId: OWNER, kind: "weekly", category: "notice", audience: "owner", contentVersion: 1 },
    ]);
    const mail = new FakeMail();
    const result = await sendOwnerPreview(makeDeps(store, mail), campaign.id);
    expect(result).toMatchObject({ outcome: "done", counts: { sent: 1 } });
    expect(mail.sent.map((m) => m.to)).toEqual(["owner@example.invalid"]);
    expect(mail.sent[0].subject).toBe("今週のBONOのお知らせ");
    expect(mail.sent[0].tags).toContainEqual({ name: "audience", value: "owner" });
    const others = store.deliveries.filter((d) => !(d.campaignId === campaign.id && d.audience === "owner"));
    expect(others).toHaveLength(3);
    expect(others.every((d) => d.status === "queued" && d.attempts === 0)).toBe(true);
  });

  it("種類のスイッチ（news）が off でも、全体が count（人数だけ）でも送る", async () => {
    const { store, campaign } = seed(1);
    store.kindModes.news = "off";
    store.settings.mode = "count";
    const mail = new FakeMail();
    expect(await sendOwnerPreview(makeDeps(store, mail), campaign.id)).toMatchObject({ outcome: "done", counts: { sent: 1 } });
    expect(mail.sent).toHaveLength(1);
  });

  it("全体が off（迷惑報告での自動停止を含む）なら送らない", async () => {
    const { store, campaign } = seed(1);
    store.settings.mode = "off";
    const mail = new FakeMail();
    expect(await sendOwnerPreview(makeDeps(store, mail), campaign.id)).toEqual({ outcome: "off" });
    expect(store.deliveries).toHaveLength(0);
    expect(mail.sent).toHaveLength(0);
  });

  it("承認の前の文面は送らない", async () => {
    const { store, campaign } = seed(1, newsDraft({ approvedVersion: null }));
    const mail = new FakeMail();
    expect(await sendOwnerPreview(makeDeps(store, mail), campaign.id)).toEqual({
      outcome: "blocked",
      reason: "message_not_approved",
    });
    expect(store.deliveries).toHaveLength(0);
  });

  it("同じ版は1回だけ。直した版（承認し直し）はもう一度送れる", async () => {
    const { store, campaign } = seed(1);
    const mail = new FakeMail();
    const deps = makeDeps(store, mail);
    await sendOwnerPreview(deps, campaign.id);
    expect(await sendOwnerPreview(deps, campaign.id)).toMatchObject({ outcome: "done", counts: { already_sent: 1 } });
    expect(mail.sent).toHaveLength(1);
    store.campaigns.set(campaign.id, { ...campaign, body: "直した本文", contentVersion: 2, approvedVersion: 2 });
    expect(await sendOwnerPreview(deps, campaign.id)).toMatchObject({ outcome: "done", counts: { sent: 1 } });
    expect(mail.sent).toHaveLength(2);
  });

  it("常設の文面・文面が無い・オーナーがいない・1日の上限は送らない", async () => {
    const { store, campaign } = seed(1);
    store.campaigns.set("s-1", approvedCampaign({ id: "s-1", kind: "signup", standingKey: "onboarding_day2" }));
    const mail = new FakeMail();
    const deps = makeDeps(store, mail);
    expect(await sendOwnerPreview(deps, "s-1")).toEqual({ outcome: "standing_campaign" });
    expect(await sendOwnerPreview(deps, "missing")).toEqual({ outcome: "campaign_missing" });
    expect(await sendOwnerPreview(makeDeps(store, null), campaign.id)).toEqual({ outcome: "not_configured" });
    store.settings.dailyLimit = 0;
    expect(await sendOwnerPreview(deps, campaign.id)).toEqual({ outcome: "daily_limit" });
    store.settings.dailyLimit = 80;
    store.settings.ownerUserIds = [];
    expect(await sendOwnerPreview(deps, campaign.id)).toEqual({ outcome: "no_owner" });
    expect(mail.sent).toHaveLength(0);
  });

  it("オーナーにだけ送っても、全員分は書き出されない（許可の前の状態のまま）", async () => {
    const { store, campaign } = seed(3);
    await sendOwnerPreview(makeDeps(store, new FakeMail()), campaign.id);
    expect(store.deliveries.filter((d) => d.audience === "all")).toHaveLength(0);
    expect(store.campaigns.get(campaign.id)!.enqueuedAt).toBeNull();
  });
  it("全員に送るとしたら何人か（除外理由ごとの人数）を返す。書き出しはしない・個人情報は入れない", async () => {
    const { store, campaign } = seed(3);
    store.suppressed.set(uid(2), "bounced");
    const result = await sendOwnerPreview(makeDeps(store, new FakeMail()), campaign.id);
    expect(result).toEqual({
      outcome: "done",
      counts: { sent: 1 },
      wouldSendToAll: { candidates: 3, willSend: 2, excluded: { suppressed: 1 } },
    });
    expect(JSON.stringify(result)).not.toContain(uid(1));
    expect(store.deliveries.filter((d) => d.audience === "all")).toHaveLength(0);
  });

  it("全員に送るとしたら何人かは、送り始めの週で数える（今週もう送った人も、送り始めの週なら外さない）", async () => {
    const { store, campaign } = seed(2);
    // 今週（11/9 の週）に別のお知らせ系を受け取った人
    await store.insertDeliveries([
      { campaignId: "other", userId: uid(1), kind: "weekly", category: "notice", audience: "all", contentVersion: 1 },
    ]);
    Object.assign(store.deliveries[0], { status: "sent", sendingAt: new Date("2026-11-08T16:00:00Z") });
    const result = await sendOwnerPreview(makeDeps(store, new FakeMail()), campaign.id);
    expect(result).toMatchObject({ wouldSendToAll: { candidates: 2, willSend: 2, excluded: {} } });
  });

  it("見送りで閉じた文面は、オーナーにも送らない", async () => {
    const { store, campaign } = seed(1, newsDraft({ closedAt: new Date("2026-11-08T00:00:00Z") }));
    const mail = new FakeMail();
    expect(await sendOwnerPreview(makeDeps(store, mail), campaign.id)).toEqual({ outcome: "closed" });
    expect(mail.sent).toHaveLength(0);
  });
});

describe("許可した文面を拾う最後の実行", () => {
  it("news は月〜水、ほかの種類は月・火の 8/9/10 時（日本時間）。7日の窓の終わりぎりぎりの回は数えない", () => {
    const mondayEight = new Date("2026-11-09T08:00:00+09:00");
    expect(lastPickupRun(mondayEight, "news")?.toISOString()).toBe(new Date("2026-11-11T10:00:00+09:00").toISOString());
    expect(lastPickupRun(mondayEight, "weekly")?.toISOString()).toBe(new Date("2026-11-10T10:00:00+09:00").toISOString());
    // 水曜の昼に送り始める（許可が遅れた）→ 翌週の月曜〜水曜の回も7日の窓に入る
    const wedNoon = new Date("2026-11-11T12:00:00+09:00");
    expect(lastPickupRun(wedNoon, "news")?.toISOString()).toBe(new Date("2026-11-18T10:00:00+09:00").toISOString());
  });

  it("閉じた文面は全員に送らない（許可の印が残っていても）", async () => {
    const { store } = seed(2, newsDraft({ releaseVersion: 1, closedAt: new Date("2026-11-08T00:00:00Z") }));
    expect(await prepareCampaign(makeDeps(store, new FakeMail()), store.campaigns.get("n-1")!)).toEqual({
      outcome: "blocked",
      reason: "message_closed",
    });
    expect(await store.listDueCampaigns(new Date("2026-11-09T00:00:00Z"))).toEqual([]);
  });
});
