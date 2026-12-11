// @vitest-environment node
// 3ヶ月プランの初回の更新前の声かけ（常設の文面 renewal_first_3m）をインメモリで確かめる。
// アドレスは example.invalid、テスト用アカウントの頭は架空の値だけを使う。
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
vi.mock("server-only", () => ({}));
import {
  fromMarkerOf,
  getCampaignBlockReason,
  MergeFieldMissingError,
  mergeFieldsOf,
  mergeFieldsUsedIn,
  renderMail,
  UNSUBSCRIBE_SCOPE_LINE,
  unsubscribeHeaders,
} from "@/lib/member-mail/content";
import { jstMonthDayWeekdayLabel } from "@/lib/member-mail/dates";
import { manualHoldsStaleNote, prepareCampaign, runSendBatch } from "@/lib/member-mail/process";
import { RENEWAL_FIRST_3M_COPY } from "@/lib/member-mail/standing-copy";
import {
  addMonthsClamped,
  excludeByLearning,
  RENEWAL_EXCLUDE_RECENT_LEARNERS,
  renewalFirst3mExclusions,
  isFirstRenewal,
  isRenewalDue,
  RENEWAL_FIRST_3M_TARGET,
  STANDING_CAP_MAX,
} from "@/lib/member-mail/targets";
import { FROM_OF_KIND, UNSUBSCRIBE_SCOPE, type Campaign, type MemberCandidate, type ProgressEvent } from "@/lib/member-mail/types";
import { createUnsubscribeToken, oneClickUrl, unsubscribePageUrl } from "@/lib/member-mail/unsubscribe-token";
import {
  approvedCampaign,
  FakeMail,
  LEARNING_ARTICLE,
  LEARNING_LESSON,
  makeDeps,
  member,
  MemStore,
  SECRET,
  SITE,
  uid,
} from "./helpers";

function jst(dateTime: string): Date {
  return new Date(`${dateTime}+09:00`);
}
function jstMorning(day: string): Date {
  return jst(`${day}T08:00:00`);
}
/** 2027-01-05（更新日）の k 日前の朝（日本時間） */
function daysBefore(k: number, renewal = [2027, 0, 5] as const): Date {
  const d = new Date(Date.UTC(renewal[0], renewal[1], renewal[2] - k));
  return jstMorning(d.toISOString().slice(0, 10));
}

const DAY_MS = 86400000;
const ACTIVATED = jst("2026-12-01T12:00:00");
const TEST_PREFIX = "qa-fixture";
/** 契約の最初の課金日 → 3か月後の 2027-01-05 10:00（日本時間）が初回の更新日。21日前の朝は 12/15 */
const START = "2026-10-05T10:00:00";
const SEND = jstMorning("2026-12-15");

function renewalCampaign(over: Partial<Campaign> = {}): Campaign {
  return approvedCampaign({
    id: "r-1",
    kind: "renewal",
    label: RENEWAL_FIRST_3M_COPY.label,
    subject: RENEWAL_FIRST_3M_COPY.subject,
    preheader: RENEWAL_FIRST_3M_COPY.preheader,
    body: RENEWAL_FIRST_3M_COPY.body,
    standingKey: "renewal_first_3m",
    scheduledAt: ACTIVATED,
    standingMode: "all",
    ...over,
  });
}

function seedStore(campaignOver: Partial<Campaign> = {}) {
  const store = new MemStore();
  store.kindModes.renewal = "all";
  store.testEmailPrefixes = [TEST_PREFIX];
  store.manualHoldsSyncedAt = jst("2026-12-14T09:00:00");
  const campaign = renewalCampaign(campaignOver);
  store.campaigns.set(campaign.id, campaign);
  return { store, campaign };
}

/** 3ヶ月プランの会員を1人入れる（契約の最初の課金日 start（日本時間）。更新日は既定で start + 3か月） */
function addPerson(store: MemStore, n: number, start: string = START, over: Partial<MemberCandidate> = {}) {
  const s = jst(start);
  store.members.push(
    member(n, { duration: 3, currentPeriodEnd: addMonthsClamped(s, 3), createdAt: new Date("2025-06-01T00:00:00Z"), ...over }),
  );
  store.contracts.push({ subscriptionId: `sub_test_${n}`, start: s });
  store.emails.set(uid(n), `member${n}@example.invalid`);
}

function depsAt(store: MemStore, mail: FakeMail, now: Date, alerts: unknown[] = []) {
  return makeDeps(store, mail, alerts, { now: () => now });
}

/** 毎朝の実行（常設の文面を選ぶ → 送る） */
async function morningRun(store: MemStore, mail: FakeMail, now: Date, alerts: unknown[] = []) {
  const deps = depsAt(store, mail, now, alerts);
  const results = [];
  for (const c of await store.listStandingCampaigns(now)) results.push(await prepareCampaign(deps, c));
  await runSendBatch(deps);
  return results;
}

/** 選んだ結果（全員に送るモード）。送らない */
async function prepareAt(store: MemStore, now: Date = SEND) {
  return prepareCampaign(depsAt(store, new FakeMail(), now), store.campaigns.get("r-1")!);
}

function learnedEvent(userId: string, at: Date): ProgressEvent {
  return { userId, eventType: "article_complete", articleId: LEARNING_ARTICLE, lessonId: LEARNING_LESSON, occurredAt: at, percent: null };
}

const sentTo = (mail: FakeMail) => mail.sent.map((m) => m.to).sort();

let logSpy: ReturnType<typeof vi.spyOn>;
let errSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
  errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  // ログにメールアドレス・テスト用アカウントの頭・user_id が出ていない
  const all = JSON.stringify([...logSpy.mock.calls, ...errSpy.mock.calls]);
  expect(all).not.toContain("@example.invalid");
  expect(all).not.toContain(TEST_PREFIX);
  expect(all).not.toContain(uid(1));
  vi.restoreAllMocks();
});

describe("送る日: 更新日の21日前の朝（日本時間）。19日前の朝まで", () => {
  it("22日前×・21日前○・20日前○・19日前○・18日前×", () => {
    const cpe = addMonthsClamped(jst(START), 3);
    const due = [22, 21, 20, 19, 18].map((k) => isRenewalDue(RENEWAL_FIRST_3M_TARGET, cpe, ACTIVATED, daysBefore(k)));
    expect(due).toEqual([false, true, true, true, false]);
  });

  it("毎朝（1日2回）実行しても、届くのは21日前の朝の1通だけ", async () => {
    const { store } = seedStore();
    addPerson(store, 1);
    const mail = new FakeMail();
    const sentOn: number[] = [];
    for (let k = 23; k >= 16; k--) {
      const before = mail.sent.length;
      await morningRun(store, mail, daysBefore(k));
      await morningRun(store, mail, new Date(daysBefore(k).getTime() + 60 * 60 * 1000));
      if (mail.sent.length > before) sentOn.push(k);
    }
    expect(sentOn).toEqual([21]);
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0].subject).toBe(RENEWAL_FIRST_3M_COPY.subject);
  });

  it("21・20日前の朝を取りこぼしたら19日前の朝に送る。18日前の朝からは送らない", async () => {
    const { store } = seedStore();
    addPerson(store, 1); // 更新日 1/5 → 12/17 が19日前
    addPerson(store, 2, "2026-10-04T10:00:00"); // 更新日 1/4 → 12/17 は18日前
    const mail = new FakeMail();
    await morningRun(store, mail, daysBefore(19));
    expect(sentTo(mail)).toEqual(["member1@example.invalid"]);
  });

  it("日本時間の日付で数える（更新日が 1/5 23:30 なら12/15は21日前、1/6 0:30 なら22日前）", async () => {
    expect(isRenewalDue(RENEWAL_FIRST_3M_TARGET, jst("2027-01-05T23:30:00"), ACTIVATED, SEND)).toBe(true);
    expect(isRenewalDue(RENEWAL_FIRST_3M_TARGET, jst("2027-01-06T00:30:00"), ACTIVATED, SEND)).toBe(false);
    const { store } = seedStore();
    addPerson(store, 1, "2026-10-05T23:30:00");
    addPerson(store, 2, "2026-10-06T00:30:00");
    const mail = new FakeMail();
    await morningRun(store, mail, SEND);
    expect(sentTo(mail)).toEqual(["member1@example.invalid"]);
  });

  it("送ってよい時間の外では選ばない", async () => {
    const { store } = seedStore();
    addPerson(store, 1);
    store.settings.sendHourStart = 8;
    store.settings.sendHourEnd = 21;
    const results = await morningRun(store, new FakeMail(), jst("2026-12-15T06:00:00"));
    expect(results[0]).toEqual({ outcome: "outside_window" });
    expect(store.deliveries).toHaveLength(0);
  });
});

describe("初回の判定（DB だけ: 契約の最初の課金日 + 3か月 ≒ 更新日・入り直しのつなぎでない）", () => {
  it("月末にそろえる（11/30 → 2/28・8/31 → 11/30・うるう年は 2/29）", () => {
    expect(addMonthsClamped(new Date("2026-11-30T03:00:00Z"), 3).toISOString()).toBe("2027-02-28T03:00:00.000Z");
    expect(addMonthsClamped(new Date("2026-08-31T03:00:00Z"), 3).toISOString()).toBe("2026-11-30T03:00:00.000Z");
    expect(addMonthsClamped(new Date("2027-11-30T03:00:00Z"), 3).toISOString()).toBe("2028-02-29T03:00:00.000Z");
    expect(addMonthsClamped(new Date("2026-10-05T01:00:00Z"), 3).toISOString()).toBe("2027-01-05T01:00:00.000Z");
  });

  it("11/30 に始めた契約の更新日 2/28 は初回。その21日前（2/7）の朝に届く", async () => {
    const { store } = seedStore();
    addPerson(store, 1, "2026-11-30T12:00:00");
    expect(store.members[0].currentPeriodEnd!.toISOString()).toBe("2027-02-28T03:00:00.000Z");
    const mail = new FakeMail();
    await morningRun(store, mail, jstMorning("2027-02-07"));
    expect(sentTo(mail)).toEqual(["member1@example.invalid"]);
  });

  it("更新日のずれは ±2日まで初回とみなす（3日ずれたら初回でない）", () => {
    const start = jst(START);
    const contracts = [{ userId: uid(1), stripeSubscriptionId: "sub_test_1", start, end: null }];
    const at = (shiftDays: number) =>
      member(1, { duration: 3, currentPeriodEnd: new Date(addMonthsClamped(start, 3).getTime() + shiftDays * DAY_MS) });
    expect(isFirstRenewal(at(2), contracts, 3)).toBe(true);
    expect(isFirstRenewal(at(-2), contracts, 3)).toBe(true);
    expect(isFirstRenewal(at(3), contracts, 3)).toBe(false);
    expect(isFirstRenewal(at(-3), contracts, 3)).toBe(false);
  });

  it("同じ契約で1ヶ月→3ヶ月に変えた人（契約の始まり + 3か月 ≠ 更新日）は初回でない", async () => {
    const { store } = seedStore();
    // 9/5 に1ヶ月で始め、10/5 から3ヶ月 → 更新日 1/5（9/5 + 3か月 = 12/5 と合わない）
    addPerson(store, 1, "2026-09-05T10:00:00", { currentPeriodEnd: jst("2027-01-05T10:00:00") });
    const r = await prepareAt(store);
    expect(r).toMatchObject({ outcome: "enqueued", inserted: 0, count: { candidates: 1, excluded: { not_first_renewal: 1 } } });
  });

  it("3ヶ月プランの2回目の更新には送らない", async () => {
    const { store } = seedStore();
    addPerson(store, 1, "2026-07-05T10:00:00", { currentPeriodEnd: jst("2027-01-05T10:00:00") });
    const mail = new FakeMail();
    await morningRun(store, mail, SEND);
    expect(mail.sent).toHaveLength(0);
    expect(store.counts.get("r-1")!.excluded).toEqual({ not_first_renewal: 1 });
  });

  it("同じ人の前の契約が終わって3日以内に始めた契約（入り直し・切り替え）は初回でない", async () => {
    const { store } = seedStore();
    const start = jst(START);
    addPerson(store, 1);
    store.contracts.push({ subscriptionId: "sub_old_1", userId: uid(1), start: jst("2026-06-01T10:00:00"), end: new Date(start.getTime() - 2 * DAY_MS) });
    // 切り替え: 新しい契約を作ってから古い契約を止める（古い契約の終わりが新しい契約の始まりより少し後）
    addPerson(store, 2);
    store.contracts.push({ subscriptionId: "sub_old_2", userId: uid(2), start: jst("2026-09-05T10:00:00"), end: new Date(start.getTime() + 10_000) });
    const r = await prepareAt(store);
    expect(r).toMatchObject({ outcome: "enqueued", inserted: 0, count: { excluded: { not_first_renewal: 2 } } });
  });

  it("前の契約が終わってから4日以上あけて入り直した契約は初回（届く）", async () => {
    const { store } = seedStore();
    addPerson(store, 1);
    store.contracts.push({ subscriptionId: "sub_old_1", userId: uid(1), start: jst("2026-06-01T10:00:00"), end: new Date(jst(START).getTime() - 4 * DAY_MS) });
    // ほかの人の契約がすぐ前に終わっていても関係ない
    store.contracts.push({ subscriptionId: "sub_other", userId: uid(50), start: jst("2026-06-01T10:00:00"), end: jst(START) });
    const mail = new FakeMail();
    await morningRun(store, mail, SEND);
    expect(sentTo(mail)).toEqual(["member1@example.invalid"]);
  });

  it("subscriptions に今の契約の行が無い人は初回でない", async () => {
    const { store } = seedStore();
    addPerson(store, 1);
    store.contracts = [];
    const r = await prepareAt(store);
    expect(r).toMatchObject({ outcome: "enqueued", inserted: 0, count: { candidates: 1, excluded: { not_first_renewal: 1 } } });
  });
});

describe("除外（上から順に、最初に当たった理由で数える）", () => {
  it("1ヶ月プランの人は候補にもしない（人数に出さない）", async () => {
    const { store } = seedStore();
    addPerson(store, 1, START, { duration: 1 });
    const r = await prepareAt(store);
    expect(r).toMatchObject({ outcome: "enqueued", inserted: 0, count: { candidates: 0, excluded: {} } });
  });

  it("解約予約中（cancel_at_period_end・cancel_at のどちらでも）", async () => {
    const { store } = seedStore();
    addPerson(store, 1, START, { cancelAtPeriodEnd: true });
    addPerson(store, 2, START, { cancelAt: jst("2027-01-05T10:00:00") });
    const r = await prepareAt(store);
    expect(r).toMatchObject({ inserted: 0, count: { excluded: { cancel_scheduled: 2 } } });
  });

  it("新サイトに一度もログインしていない人", async () => {
    const { store } = seedStore();
    addPerson(store, 1);
    store.neverSignedIn.add(uid(1));
    const r = await prepareAt(store);
    expect(r).toMatchObject({ inserted: 0, count: { excluded: { never_signed_in: 1 } } });
  });

  it("送る日の前14日（今日の0時の14日前から）に学んだ人は外す。その1秒前の学習なら届く", async () => {
    const { store } = seedStore();
    addPerson(store, 1);
    addPerson(store, 2);
    const from = jst("2026-12-01T00:00:00"); // 12/15 の0時の14日前
    store.progress.push(learnedEvent(uid(1), from));
    store.progress.push(learnedEvent(uid(2), new Date(from.getTime() - 1000)));
    const mail = new FakeMail();
    await morningRun(store, mail, SEND);
    expect(sentTo(mail)).toEqual(["member2@example.invalid"]);
    expect(store.counts.get("r-1")!.excluded).toEqual({ learned_recently: 1 });
  });

  it("オーナーが送る日の前30日以内に連絡した人は外す（30日前は外す・31日前は届く）", async () => {
    const { store } = seedStore();
    addPerson(store, 1);
    addPerson(store, 2);
    store.manualHolds.set(uid(1), "2026-11-15"); // 12/15 の30日前
    store.manualHolds.set(uid(2), "2026-11-14"); // 31日前
    const mail = new FakeMail();
    await morningRun(store, mail, SEND);
    expect(sentTo(mail)).toEqual(["member2@example.invalid"]);
    expect(store.counts.get("r-1")!.excluded).toEqual({ contacted_by_owner: 1 });
  });

  it("テスト用アカウント・配信停止（comeback）・届かない・常設の文面14日3通", async () => {
    const { store } = seedStore();
    for (const n of [1, 2, 3, 4, 5]) addPerson(store, n);
    store.emails.set(uid(1), `${TEST_PREFIX}-1@example.invalid`);
    store.unsubscribes.set(`${uid(2)}:comeback`, { method: "link", resubscribed: false });
    store.suppressed.set(uid(3), "bounced");
    for (let i = 0; i < STANDING_CAP_MAX; i++) {
      const id = `other-${i}`;
      store.campaigns.set(id, approvedCampaign({ id, kind: "signup", standingKey: "onboarding_day2" }));
      store.deliveries.push({
        id: `pre-${i}`, campaignId: id, userId: uid(4), kind: "signup", category: "signup", audience: "all",
        contentVersion: 1, status: "sent", attempts: 1, reason: null, nextAttemptAt: new Date(0), claimToken: null,
        lockedUntil: null, resendEmailId: null, sendingAt: jst("2026-12-10T09:00:00"), sentAt: null,
        updatedAt: new Date(0), openCount: 0, clickCount: 0,
      });
    }
    const mail = new FakeMail();
    await morningRun(store, mail, SEND);
    expect(sentTo(mail)).toEqual(["member5@example.invalid"]);
    expect(store.counts.get("r-1")!.excluded).toEqual({
      test_account: 1,
      unsubscribed: 1,
      suppressed: 1,
      standing_cap: 1,
    });
  });

  it("30分相談を予約した人は外さない", async () => {
    const { store } = seedStore();
    addPerson(store, 1);
    await store.recordConsultBooking({ bookingUid: "b-1", attendeeEmail: "member1@example.invalid", status: "booked", startTime: null });
    const mail = new FakeMail();
    await morningRun(store, mail, SEND);
    expect(sentTo(mail)).toEqual(["member1@example.invalid"]);
    expect(store.consultBookingReads).toBe(0);
  });

  it("理由が重なったときは計画の順（初回でない → 解約予約 → 未ログイン → 学んだ → 連絡済み → 共通）", async () => {
    const { store } = seedStore();
    // 1: 初回でない＋解約予約
    addPerson(store, 1, "2026-07-05T10:00:00", { currentPeriodEnd: jst("2027-01-05T10:00:00"), cancelAtPeriodEnd: true });
    // 2: 解約予約＋未ログイン
    addPerson(store, 2, START, { cancelAtPeriodEnd: true });
    store.neverSignedIn.add(uid(2));
    // 3: 未ログイン＋学んだ
    addPerson(store, 3);
    store.neverSignedIn.add(uid(3));
    store.progress.push(learnedEvent(uid(3), jst("2026-12-10T10:00:00")));
    // 4: 学んだ＋連絡済み
    addPerson(store, 4);
    store.progress.push(learnedEvent(uid(4), jst("2026-12-10T10:00:00")));
    store.manualHolds.set(uid(4), "2026-12-01");
    // 5: 連絡済み＋テスト用アカウント
    addPerson(store, 5);
    store.manualHolds.set(uid(5), "2026-12-01");
    store.emails.set(uid(5), `${TEST_PREFIX}-5@example.invalid`);
    const r = await prepareAt(store);
    expect(r).toMatchObject({
      inserted: 0,
      count: {
        candidates: 5,
        excluded: { not_first_renewal: 1, cancel_scheduled: 1, never_signed_in: 1, learned_recently: 1, contacted_by_owner: 1 },
      },
    });
  });
});

describe("さかのぼり（有効にした時刻より前の入会者も対象。窓を過ぎた人には送らない）", () => {
  it("有効にする前に始めた契約の人にも届く", async () => {
    const { store } = seedStore();
    addPerson(store, 1); // 10/5 に始めた契約。有効にしたのは 12/1
    expect(jst(START).getTime()).toBeLessThan(ACTIVATED.getTime());
    const mail = new FakeMail();
    await morningRun(store, mail, SEND);
    expect(sentTo(mail)).toEqual(["member1@example.invalid"]);
  });

  it("有効にした日に窓の中の人だけに届き、窓を過ぎていた人には後の朝も届かない", async () => {
    const { store, campaign } = seedStore({ scheduledAt: jst("2026-12-16T07:00:00") });
    addPerson(store, 1); // 更新日 1/5 → 12/16 は20日前（窓の中）
    addPerson(store, 2, "2026-10-02T10:00:00"); // 更新日 1/2 → 12/16 は17日前（窓を過ぎた）
    const mail = new FakeMail();
    for (const day of ["2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18"]) await morningRun(store, mail, jstMorning(day));
    expect(sentTo(mail)).toEqual(["member1@example.invalid"]);
    expect(store.deliveries.filter((d) => d.campaignId === campaign.id)).toHaveLength(1);
  });

  it("有効にした時刻（scheduled_at）が無い文面は何もしない", async () => {
    const { store } = seedStore({ scheduledAt: null });
    addPerson(store, 1);
    const r = await prepareAt(store);
    expect(r).toMatchObject({ count: { candidates: 0 } });
    expect(store.deliveries).toHaveLength(0);
  });
});

describe("週1通の上限: 更新前の声かけは数えない・止められない", () => {
  // 2026-12-14 は月曜。更新日 2027-01-04 の21日前
  const MONDAY = jstMorning("2026-12-14");
  function seedWeek(renewalStart: string) {
    const { store, campaign } = seedStore();
    addPerson(store, 1, renewalStart);
    store.kindModes.news = "all";
    const news = approvedCampaign({ id: "n-1", kind: "news", label: "お知らせ", scheduledAt: MONDAY, releaseVersion: 1 });
    store.campaigns.set(news.id, news);
    return { store, campaign, news };
  }
  const subjects = (mail: FakeMail) => mail.sent.filter((m) => m.to === "member1@example.invalid").map((m) => m.subject);

  it("更新前の声かけ → お知らせ の順でも両方届く（お知らせを選ぶとき、更新前の声かけを数えない）", async () => {
    const { store, news } = seedWeek("2026-10-04T10:00:00");
    const mail = new FakeMail();
    await morningRun(store, mail, MONDAY);
    expect(subjects(mail)).toEqual([RENEWAL_FIRST_3M_COPY.subject]);
    const deps = depsAt(store, mail, new Date(MONDAY.getTime() + 60 * 60 * 1000));
    expect(await prepareCampaign(deps, news)).toMatchObject({ outcome: "enqueued", inserted: 1, count: { excluded: {} } });
    await runSendBatch(deps, { kinds: ["news"] });
    expect(subjects(mail)).toEqual([RENEWAL_FIRST_3M_COPY.subject, news.subject]);
  });

  it("お知らせを書き出したあとに更新前の声かけが届いても、お知らせは送る直前の見直しで止まらない", async () => {
    const { store, campaign, news } = seedWeek("2026-10-04T10:00:00");
    const mail = new FakeMail();
    const deps = depsAt(store, mail, MONDAY);
    await prepareCampaign(deps, news);
    await prepareCampaign(deps, store.campaigns.get(campaign.id)!);
    await runSendBatch(deps, { campaignIds: [campaign.id] });
    expect(subjects(mail)).toEqual([RENEWAL_FIRST_3M_COPY.subject]);
    await runSendBatch(deps, { kinds: ["news"] });
    expect(subjects(mail)).toEqual([RENEWAL_FIRST_3M_COPY.subject, news.subject]);
  });

  it("お知らせ → 更新前の声かけ の順でも両方届く（同じ週の水曜）", async () => {
    const { store, news } = seedWeek("2026-10-06T10:00:00"); // 更新日 1/6 → 12/16（水）が21日前
    const mail = new FakeMail();
    const deps = depsAt(store, mail, MONDAY);
    await prepareCampaign(deps, news);
    await runSendBatch(deps, { kinds: ["news"] });
    await morningRun(store, mail, jstMorning("2026-12-16"));
    expect(subjects(mail)).toEqual([news.subject, RENEWAL_FIRST_3M_COPY.subject]);
  });

  it("renewal でない comeback の種類の行は、今までどおり週の上限に数える（種類で外していることの確かめ）", async () => {
    const { store, news } = seedWeek("2026-10-04T10:00:00");
    store.deliveries.push({
      id: "pre-comeback", campaignId: "c-old", userId: uid(1), kind: "comeback", category: "comeback", audience: "all",
      contentVersion: 1, status: "sent", attempts: 1, reason: null, nextAttemptAt: new Date(0), claimToken: null,
      lockedUntil: null, resendEmailId: null, sendingAt: MONDAY, sentAt: MONDAY, updatedAt: MONDAY, openCount: 0, clickCount: 0,
    });
    const r = await prepareCampaign(depsAt(store, new FakeMail(), MONDAY), news);
    expect(r).toMatchObject({ outcome: "enqueued", inserted: 0, count: { excluded: { weekly_cap: 1 } } });
  });
});

/** 契約の1回目の読み（送る直前の見直し）はそのまま、2回目以降（差し込み）だけ更新日を差し替える */
function breakPeriodEndAfterFirstRead(store: MemStore, broken: Date | null) {
  const real = store.getPaidMember.bind(store);
  let reads = 0;
  vi.spyOn(store, "getPaidMember").mockImplementation(async (userId: string) => {
    const m = await real(userId);
    reads += 1;
    return m && reads > 1 ? { ...m, currentPeriodEnd: broken } : m;
  });
}

describe("送る直前の見直し（選ぶときと同じ条件）", () => {
  async function enqueued() {
    const { store } = seedStore();
    addPerson(store, 1);
    const r = await prepareAt(store);
    expect(r).toMatchObject({ outcome: "enqueued", inserted: 1 });
    return store;
  }
  async function sendNow(store: MemStore, now: Date = SEND) {
    const mail = new FakeMail();
    await runSendBatch(depsAt(store, mail, now));
    return mail;
  }

  it.each([
    ["書き出したあとに学んだ", (s: MemStore) => s.progress.push(learnedEvent(uid(1), jst("2026-12-15T07:30:00"))), "learned_recently"],
    ["書き出したあとに解約予約した", (s: MemStore) => (s.members[0].cancelAtPeriodEnd = true), "cancel_scheduled"],
    ["書き出したあとに解約日が入った", (s: MemStore) => (s.members[0].cancelAt = jst("2027-01-05T10:00:00")), "cancel_scheduled"],
    ["書き出したあとに連絡済みになった", (s: MemStore) => s.manualHolds.set(uid(1), "2026-12-15"), "contacted_by_owner"],
    ["ログインの記録が無かった", (s: MemStore) => s.neverSignedIn.add(uid(1)), "never_signed_in"],
    ["1ヶ月プランに変えた", (s: MemStore) => (s.members[0].duration = 1), "not_3m_plan"],
    ["更新日が変わって窓の外になった", (s: MemStore) => (s.members[0].currentPeriodEnd = jst("2027-04-05T10:00:00")), "not_due"],
    ["契約が終わった", (s: MemStore) => (s.members = []), "not_eligible"],
  ])("%s → 送らない", async (_label, mutate, reason) => {
    const store = await enqueued();
    mutate(store);
    const mail = await sendNow(store);
    expect(mail.sent).toHaveLength(0);
    expect(store.deliveries[0]).toMatchObject({ status: "skipped", reason });
  });

  it("送る直前にテスト用アカウントだと分かったら送らない", async () => {
    const store = await enqueued();
    store.emails.set(uid(1), `${TEST_PREFIX}-x@example.invalid`);
    const mail = await sendNow(store);
    expect(mail.sent).toHaveLength(0);
    expect(store.deliveries[0]).toMatchObject({ status: "skipped", reason: "test_account" });
  });

  it("何も変わっていなければ送る。更新日（日本時間・曜日つき）がその人の分だけ入る", async () => {
    const store = await enqueued();
    const mail = await sendNow(store);
    expect(mail.sent).toHaveLength(1);
    // 更新日 2027-01-05 10:00 JST（火）
    expect(mail.sent[0].text).toContain("■ 次回の更新日\n\n1月5日（火）\n");
    expect(mail.sent[0].html).toMatch(/>次回の更新日<\/h2>\n<p [^>]*>1月5日（火）<\/p>/);
    expect(mail.sent[0].text).not.toContain("{{");
    expect(mail.sent[0].html).toContain('href="https://cal.com/takumikai/skillup-30"');
    expect(mail.sent[0].tags).toContainEqual({ name: "kind", value: "renewal" });
  });

  it("2人を同じ朝にまとめて送ると、それぞれに自分の更新日が入る（取り違えない）", async () => {
    const { store } = seedStore();
    addPerson(store, 1); // 更新日 2027-01-05 10:00 JST
    addPerson(store, 2, "2026-10-04T23:34:00"); // 更新日 2027-01-04 23:34 JST（20日前の朝の窓）
    const r = await prepareAt(store);
    expect(r).toMatchObject({ outcome: "enqueued", inserted: 2 });
    const mail = new FakeMail();
    await runSendBatch(depsAt(store, mail, SEND));
    expect(mail.sent).toHaveLength(2);
    const byTo = new Map(mail.sent.map((m) => [m.to, m.text]));
    expect(byTo.get("member1@example.invalid")).toContain("■ 次回の更新日\n\n1月5日（火）\n");
    expect(byTo.get("member1@example.invalid")).not.toContain("1月4日");
    expect(byTo.get("member2@example.invalid")).toContain("■ 次回の更新日\n\n1月4日（月）\n");
    expect(byTo.get("member2@example.invalid")).not.toContain("1月5日");
  });

  it("更新日は送る直前に読み直す（書き出したあとに変わったら新しい日付）", async () => {
    const store = await enqueued();
    store.members[0].currentPeriodEnd = jst("2027-01-04T23:34:00"); // 窓の中のまま1日早まった
    const mail = await sendNow(store);
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0].text).toContain("1月4日（月）");
    expect(mail.sent[0].text).not.toContain("1月5日");
  });

  it("送る直前に更新日が読めなければ送らない（空の日付で送らない）。理由 renewal_date_unavailable", async () => {
    const store = await enqueued();
    // 送る直前の見直し（1回目の読み）は通し、差し込みのために読み直したとき（2回目）だけ更新日が無い
    breakPeriodEndAfterFirstRead(store, null);
    const mail = await sendNow(store);
    expect(mail.sent).toHaveLength(0);
    expect(store.deliveries[0]).toMatchObject({ status: "skipped", reason: "renewal_date_unavailable" });
  });

  it("更新日が壊れた日付（Invalid Date）でも送らない", async () => {
    const store = await enqueued();
    breakPeriodEndAfterFirstRead(store, new Date(Number.NaN));
    const mail = await sendNow(store);
    expect(mail.sent).toHaveLength(0);
    expect(store.deliveries[0]).toMatchObject({ status: "skipped", reason: "renewal_date_unavailable" });
  });

  it("送る直前に連絡済みの表が読めなければ送らずに待たせる", async () => {
    const store = await enqueued();
    store.manualHoldsUnavailable = true;
    const mail = await sendNow(store);
    expect(mail.sent).toHaveLength(0);
    expect(store.deliveries[0]).toMatchObject({ status: "queued", reason: "manual_holds_unavailable" });
  });

  it("文面のスイッチで待たせた行は、送る日の範囲（19日前）を過ぎたら送らずに終える", async () => {
    const store = await enqueued();
    store.campaigns.get("r-1")!.standingMode = "count";
    await sendNow(store);
    expect(store.deliveries[0]).toMatchObject({ status: "queued", reason: "mode_count" });
    const mail = await sendNow(store, daysBefore(18));
    expect(mail.sent).toHaveLength(0);
    expect(store.deliveries[0]).toMatchObject({ status: "skipped", reason: "not_due" });
  });

  it("種類のスイッチ（renewal）を off にすると止まる", async () => {
    const store = await enqueued();
    store.kindModes.renewal = "off";
    const mail = await sendNow(store);
    expect(mail.sent).toHaveLength(0);
    expect(store.deliveries[0]).toMatchObject({ status: "queued", reason: "mode_off" });
  });
});

describe("連絡済みの表の読み出し・同期の古さ", () => {
  it("連絡済みの表が読めなければ書き出さない（manual_holds_unavailable）", async () => {
    const { store } = seedStore();
    addPerson(store, 1);
    store.manualHoldsUnavailable = true;
    const alerts: { counts: Record<string, number> }[] = [];
    const r = await prepareCampaign(depsAt(store, new FakeMail(), SEND, alerts), store.campaigns.get("r-1")!);
    expect(r).toEqual({ outcome: "blocked", reason: "manual_holds_unavailable" });
    expect(store.deliveries).toHaveLength(0);
    expect(alerts[0].counts).toEqual({ manual_holds_unavailable: 1 });
  });

  it("同期が7日以上前・一度も無いときだけ知らせる", () => {
    const now = SEND;
    expect(manualHoldsStaleNote(new Date(now.getTime() - 6 * DAY_MS), now)).toBe("");
    expect(manualHoldsStaleNote(new Date(now.getTime() - 7 * DAY_MS), now)).toContain("連絡済みの同期が古い");
    expect(manualHoldsStaleNote(null, now)).toContain("まだ一度も同期していません");
  });

  it("人数だけ出す日: 対象が0人でも、同期が古ければ知らせる（新しければ黙る）", async () => {
    const { store } = seedStore({ standingMode: "count" });
    store.manualHoldsSyncedAt = null;
    const alerts: { note?: string }[] = [];
    await morningRun(store, new FakeMail(), SEND, alerts);
    expect(alerts).toHaveLength(1);
    expect(alerts[0].note).toContain("連絡済みの同期が古い");
    const fresh = seedStore({ standingMode: "count" });
    const quiet: unknown[] = [];
    await morningRun(fresh.store, new FakeMail(), SEND, quiet);
    expect(quiet).toHaveLength(0);
  });

  it("全員に送る日: 同期が古い知らせは1日1回（同じ朝の2回目の実行では出さない）", async () => {
    const { store } = seedStore();
    store.manualHoldsSyncedAt = jst("2026-12-01T09:00:00");
    const alerts: { note?: string }[] = [];
    await morningRun(store, new FakeMail(), SEND, alerts);
    await morningRun(store, new FakeMail(), new Date(SEND.getTime() + 60 * 60 * 1000), alerts);
    expect(alerts.filter((a) => a.note?.includes("連絡済みの同期が古い"))).toHaveLength(1);
  });
});

describe("スイッチ", () => {
  it("人数だけ出す: 送らない。理由ごとの人数を出す", async () => {
    const { store } = seedStore({ standingMode: "count" });
    addPerson(store, 1);
    addPerson(store, 2);
    store.neverSignedIn.add(uid(2));
    const mail = new FakeMail();
    const results = await morningRun(store, mail, SEND);
    expect(results[0]).toMatchObject({ outcome: "counted", count: { candidates: 2, willSend: 1, excluded: { never_signed_in: 1 } } });
    expect(mail.sent).toHaveLength(0);
  });

  it("オーナーだけ: 条件に関係なくオーナーに版ごとに1通", async () => {
    const { store } = seedStore({ standingMode: "owner" });
    addPerson(store, 1);
    store.settings.ownerUserIds = [uid(99)];
    store.emails.set(uid(99), "owner-check@example.invalid");
    const mail = new FakeMail();
    await morningRun(store, mail, SEND);
    await morningRun(store, mail, daysBefore(20));
    expect(sentTo(mail)).toEqual(["owner-check@example.invalid"]);
  });
});

describe("更新前の声かけの文面", () => {
  // 更新日は知らせるだけ: 続け方・やめ方・締め切り・迷い・返信のお願いは書かない（2026-12-08 オーナーの決まり）
  const BANNED = [
    "来ていません", "止まって", "しばらく", "学んでいない", "学んでいません", "久しぶり", "離れて", "見ていない", "進んでいない",
    "解約", "支払", "やめる", "締め切り", "までに", "迷っ", "返信", "ご返信", "このメールに", "mypage",
  ];

  /** 版2（2026-12-08 オーナー決定。本番に入っている版。版3の UPDATE が当たる前の本文） */
  const V2_BODY = [
    "こんにちは、カイクンです🙋",
    "更新日とご案内のお知らせです。",
    "",
    "【次回の更新日】",
    "{{renewal_date}}",
    "",
    "【スキルアップの進め方を相談できます】",
    "デザインをもっと上達させたい、現場で活躍できる力をつけたい。",
    "そんな目標に向けて、あなたに合ったスキルアップの計画を一緒に立てます（30分・無料・オンライン）。",
    "",
    "予約のときに、今の悩みや状態を少しだけ教えてください。それをもとに、どのレッスンをどの順で進めるといいかを考えておきます。",
    "「次は何に取り組もうかな」くらいの段階でも大丈夫です。気軽にどうぞ。",
    "",
    "→ 30分の相談を予約する",
    "[https://cal.com/takumikai/skillup-30](https://cal.com/takumikai/skillup-30)",
    "",
    "BONO　カイクン",
  ].join("\n");

  it("版3（2026-12-09）: 言葉は版2のまま、【】を見出しに・予約のリンクをボタンにした（件名・本文。プレヘッダーは無し）", () => {
    expect(RENEWAL_FIRST_3M_COPY.subject).toBe("【お知らせ】次回更新日とスキルアップ相談のご案内");
    expect(RENEWAL_FIRST_3M_COPY.preheader).toBe("");
    expect(RENEWAL_FIRST_3M_COPY.body).toBe(
      [
        "こんにちは、カイクンです🙋",
        "更新日とご案内のお知らせです。",
        "",
        "## 次回の更新日",
        "",
        "{{renewal_date}}",
        "",
        "## スキルアップの進め方を相談できます",
        "",
        "デザインをもっと上達させたい、現場で活躍できる力をつけたい。",
        "そんな目標に向けて、あなたに合ったスキルアップの計画を一緒に立てます（30分・無料・オンライン）。",
        "",
        "予約のときに、今の悩みや状態を少しだけ教えてください。それをもとに、どのレッスンをどの順で進めるといいかを考えておきます。",
        "「次は何に取り組もうかな」くらいの段階でも大丈夫です。気軽にどうぞ。",
        "",
        "ボタン：[30分の相談を予約する](https://cal.com/takumikai/skillup-30)",
        "",
        "BONO　カイクン",
      ].join("\n"),
    );
    // 書き方の記号と予約の URL を除いた言葉は、版2と同じ
    const words = (b: string) =>
      b
        .replace(/^## /gm, "")
        .replace(/[【】]/g, "")
        .replace(/^→ /gm, "")
        .replace(/ボタン：\[([^\]]+)\]\([^)]+\)/g, "$1")
        .replace(/\[(https:[^\]]+)\]\(\1\)/g, "")
        .replace(/\n+/g, "\n")
        .trim();
    expect(words(RENEWAL_FIRST_3M_COPY.body)).toBe(words(V2_BODY));
  });

  it("やめるきっかけになる言い方・返信のお願い・古いリンク（マイページ・30min）を使わない", () => {
    const all = `${RENEWAL_FIRST_3M_COPY.subject}\n${RENEWAL_FIRST_3M_COPY.preheader}\n${RENEWAL_FIRST_3M_COPY.body}`;
    for (const word of BANNED) expect(all, word).not.toContain(word);
    expect(all).not.toContain("cal.com/takumikai/30min");
  });

  it("送れる形（承認すれば送れる）。差し込み欄は renewal_date だけ", () => {
    expect(getCampaignBlockReason(renewalCampaign())).toBeNull();
    expect(mergeFieldsUsedIn(RENEWAL_FIRST_3M_COPY.body)).toEqual(["renewal_date"]);
    expect(mergeFieldsOf(renewalCampaign())).toEqual(["renewal_date"]);
    expect(RENEWAL_FIRST_3M_COPY.body.startsWith("こんにちは、カイクンです🙋")).toBe(true);
    expect(RENEWAL_FIRST_3M_COPY.body.endsWith("BONO　カイクン")).toBe(true);
  });

  it("ほかの欄（{{name}} など）や、ほかの文面の {{renewal_date}} は今までどおり仮の文字として止める", () => {
    expect(getCampaignBlockReason(renewalCampaign({ body: `${RENEWAL_FIRST_3M_COPY.body}\n{{name}}` }))).toBe("message_placeholder");
    expect(getCampaignBlockReason(renewalCampaign({ subject: "{{renewal_date}}のお知らせ" }))).toBe("message_placeholder");
    expect(getCampaignBlockReason(renewalCampaign({ standingKey: "onboarding_day2" }))).toBe("message_placeholder");
    expect(getCampaignBlockReason(renewalCampaign({ standingKey: null }))).toBe("message_placeholder");
  });

  it("差し込みの値が無い・空なら組み立てない（空の日付のメールを作らない）", () => {
    const opts = { siteUrl: SITE, unsubscribeUrl: unsubscribePageUrl(SITE, createUnsubscribeToken(SECRET, uid(1))) };
    expect(() => renderMail(renewalCampaign(), opts)).toThrow(MergeFieldMissingError);
    expect(() => renderMail(renewalCampaign(), { ...opts, mergeValues: { renewal_date: "  " } })).toThrow(MergeFieldMissingError);
    const r = renderMail(renewalCampaign(), { ...opts, mergeValues: { renewal_date: "12月11日（金）" } });
    expect(r.text).toContain("■ 次回の更新日\n\n12月11日（金）\n");
  });

  it("予約のリンクは横いっぱいのボタン（テキスト版は文字と URL を1回だけ。印は付かない）。種類・カテゴリの名前は出ない", () => {
    expect(fromMarkerOf(renewalCampaign())).toBe(FROM_OF_KIND.renewal);
    const token = createUnsubscribeToken(SECRET, uid(1));
    const r = renderMail(renewalCampaign(), {
      siteUrl: SITE,
      unsubscribeUrl: unsubscribePageUrl(SITE, token),
      mergeValues: { renewal_date: "12月11日（金）" },
    });
    expect(r.subject).toBe("【お知らせ】次回更新日とスキルアップ相談のご案内");
    expect(r.html).toContain('href="https://cal.com/takumikai/skillup-30"');
    expect(r.html).toMatch(/<a href="https:\/\/cal\.com\/takumikai\/skillup-30" style="display:block;[^"]*">30分の相談を予約する<\/a>/);
    expect(r.html).toContain("background:#102720;");
    expect(r.html).toContain(">次回の更新日</h2>");
    expect(r.html).toContain(">スキルアップの進め方を相談できます</h2>");
    expect(r.html).not.toContain("ボタン：");
    expect(r.html).not.toMatch(/【次回|【スキル/);
    expect(r.html).not.toContain("display:none"); // プレヘッダー無し
    expect(r.text).toContain("30分の相談を予約する\nhttps://cal.com/takumikai/skillup-30\n");
    expect(r.text).not.toContain("ボタン：");
    expect(r.text).not.toContain("skillup-30（");
    const visible = `${r.subject}\n${r.html}\n${r.text}\n${JSON.stringify(unsubscribeHeaders(oneClickUrl(SITE, token)))}`.toLowerCase();
    for (const word of ["comeback", "renewal", "signup", "winback", "notice", "onboarding", "standing", "first_3m"]) {
      expect(visible, word).not.toContain(word);
    }
    expect(r.text).toContain("このメールは、BONOの会員の方にお送りしています。");
  });

  it("配信停止の案内に「お知らせメールはすべて届かなくなる」が出る（HTML・テキストの両方）", () => {
    const r = renderMail(renewalCampaign(), {
      siteUrl: SITE,
      unsubscribeUrl: unsubscribePageUrl(SITE, createUnsubscribeToken(SECRET, uid(1))),
      mergeValues: { renewal_date: "12月11日（金）" },
    });
    expect(UNSUBSCRIBE_SCOPE).toBe("all");
    expect(r.text).toContain(UNSUBSCRIBE_SCOPE_LINE);
    expect(r.html).toContain(UNSUBSCRIBE_SCOPE_LINE);
  });

  it("文面の差し替え用 SQL（版2）: UPDATE だけで、件名・プレヘッダー・本文がコードの写しと一致する。承認・スイッチは触らない", () => {
    const sql = readFileSync(path.resolve(__dirname, "../../../../scripts/member-mail/update-renewal-first-3m-v2.sql"), "utf8");
    expect(sql.split("$body$")[1]).toBe(V2_BODY);
    expect(sql).toContain(`SET subject = '${RENEWAL_FIRST_3M_COPY.subject}',`);
    expect(sql).toContain("preheader = '',");
    const statements = sql.replace(/^--.*$/gm, "");
    // 版1のときだけ当たる（版が違えば UPDATE 0 で、何も変えない）
    expect(statements).toContain("$body$\n WHERE standing_key = 'renewal_first_3m'\n   AND content_version = 1;\n");
    // 手順は 1〜12 をこのファイルで1回ずつだけ振る
    for (let n = 1; n <= 12; n += 1) {
      expect(sql.match(new RegExp(`^-- +${n}\\. `, "gm")) ?? [], `手順 ${n}`).toHaveLength(1);
    }
    expect(sql.match(/^-- +13\. /m)).toBeNull();
    expect(statements).not.toMatch(/\bINSERT\b|\bDELETE\b|member_mail_approve_campaign|standing_mode|scheduled_at|kind_settings|member_mail_settings/);
  });

  it("文面の差し替え用 SQL（版3）: UPDATE だけで、本文がコードの写しと一致し、版2のときだけ当たる。承認・スイッチは触らない", () => {
    const sql = readFileSync(path.resolve(__dirname, "../../../../scripts/member-mail/update-renewal-first-3m-v3.sql"), "utf8");
    expect(sql.split("$body$")[1]).toBe(RENEWAL_FIRST_3M_COPY.body);
    expect(sql).toContain(`SET subject = '${RENEWAL_FIRST_3M_COPY.subject}',`);
    expect(sql).toContain("preheader = '',");
    const statements = sql.replace(/^--.*$/gm, "");
    expect(statements).toContain("$body$\n WHERE standing_key = 'renewal_first_3m'\n   AND content_version = 2;\n");
    expect(statements).not.toMatch(/\bINSERT\b|\bDELETE\b|member_mail_approve_campaign|standing_mode|scheduled_at|kind_settings|member_mail_settings/);
    // 承認は版3を指定する手順になっている
    expect(sql).toContain("member_mail_approve_campaign(id, 3)");
  });

  it("登録用の SQL の本文・件名・プレヘッダーがコードの写しと一致し、INSERT だけ。止め方が書いてある", () => {
    const sql = readFileSync(path.resolve(__dirname, "../../../../scripts/member-mail/register-renewal-first-3m.sql"), "utf8");
    expect(sql.split("$body$")[1]).toBe(RENEWAL_FIRST_3M_COPY.body);
    expect(sql).toContain(`'${RENEWAL_FIRST_3M_COPY.subject}'`);
    expect(sql).toContain(`'${RENEWAL_FIRST_3M_COPY.preheader}'`);
    expect(sql).toContain(`'${RENEWAL_FIRST_3M_COPY.label}'`);
    expect(sql).toMatch(/VALUES \(\n  'renewal',/);
    expect(sql).toContain("'renewal_first_3m',\n  NULL\n)\nON CONFLICT DO NOTHING;");
    const statements = sql.replace(/^--.*$/gm, "");
    expect(statements).not.toMatch(/\bUPDATE\b|member_mail_approve_campaign/);
    // この文面だけ止める手順・種類で止める手順
    expect(sql).toContain("UPDATE public.member_mail_campaigns SET standing_mode = 'off' WHERE standing_key = 'renewal_first_3m';");
    expect(sql).toContain("UPDATE public.member_mail_kind_settings SET mode = 'off' WHERE kind = 'renewal';");
    // 全員に上げる段で scheduled_at を入れ直さない（さかのぼりのため使わない）
    expect(sql).toContain("UPDATE public.member_mail_campaigns SET standing_mode = 'all' WHERE standing_key = 'renewal_first_3m';");
    expect(sql).not.toMatch(/scheduled_at = now\(\), standing_mode = 'all'/);
  });

  it("連絡済みの表のマイグレーション: 足すだけ。アドレス・名前の列は無い。RLS あり・anon/authenticated から取り上げる", () => {
    const sql = readFileSync(
      path.resolve(__dirname, "../../../../supabase/migrations/20261203100000_member_mail_manual_holds.sql"),
      "utf8",
    ).replace(/^--.*$/gm, "");
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.member_mail_manual_holds \(/);
    expect(sql).toMatch(/user_id uuid PRIMARY KEY REFERENCES auth\.users\(id\) ON DELETE CASCADE/);
    expect(sql).toMatch(/contacted_on date NOT NULL/);
    expect(sql).not.toMatch(/email|name\s+text/i);
    expect(sql).toContain("ALTER TABLE public.member_mail_manual_holds ENABLE ROW LEVEL SECURITY;");
    expect(sql).toContain("REVOKE ALL ON public.member_mail_manual_holds FROM anon, authenticated;");
    expect(sql).not.toMatch(/\b(DROP|UPDATE|GRANT|CREATE POLICY)\b|DELETE FROM/);
  });
});

describe("更新日の差し込み（日本時間の日付と曜日）", () => {
  it.each([
    ["2026-12-11T05:36:00", "12月11日（金）"],
    ["2026-12-24T00:57:00", "12月24日（木）"], // 日付が変わってすぐ（UTC ではまだ 12/23）
    ["2027-01-01T23:34:00", "1月1日（金）"], // 夜遅く（UTC でも 1/1）
    ["2027-01-01T00:10:00", "1月1日（金）"], // UTC では前の年の 12/31
    ["2026-12-31T23:59:59", "12月31日（木）"],
  ])("%s（日本時間）→ %s", (at, label) => {
    expect(jstMonthDayWeekdayLabel(jst(at))).toBe(label);
  });

  it("オーナー確認用の1通: オーナーが契約していなければ「今日 + 21日」の日付が入る（空にしない）", async () => {
    const { store } = seedStore({ standingMode: "owner" });
    addPerson(store, 1);
    store.settings.ownerUserIds = [uid(99)];
    store.emails.set(uid(99), "owner-check@example.invalid");
    const mail = new FakeMail();
    await morningRun(store, mail, SEND); // 12/15 の朝 → 21日後は 2027-01-05（火）
    expect(sentTo(mail)).toEqual(["owner-check@example.invalid"]);
    expect(mail.sent[0].text).toContain("■ 次回の更新日\n\n1月5日（火）\n");
  });

  it("オーナー確認用の1通: オーナーに契約があれば、その更新日が入る", async () => {
    const { store } = seedStore({ standingMode: "owner" });
    store.settings.ownerUserIds = [uid(99)];
    store.members.push(member(99, { duration: 1, currentPeriodEnd: jst("2026-12-20T09:00:00") }));
    store.emails.set(uid(99), "owner-check@example.invalid");
    const mail = new FakeMail();
    await morningRun(store, mail, SEND);
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0].text).toContain("■ 次回の更新日\n\n12月20日（日）\n");
  });
});

describe("スイッチ: 送る日の前14日に学んだ人を外すか（RENEWAL_EXCLUDE_RECENT_LEARNERS）", () => {
  it("既定は true（外す）。並びに「学んだ」が入っている", () => {
    expect(RENEWAL_EXCLUDE_RECENT_LEARNERS).toBe(true);
    expect(RENEWAL_FIRST_3M_TARGET.exclusions).toContain(excludeByLearning);
  });

  it("false にすると「学んだ」だけが抜け、ほかの順は変わらない", () => {
    const on = renewalFirst3mExclusions(true);
    const off = renewalFirst3mExclusions(false);
    expect(off).not.toContain(excludeByLearning);
    expect(off).toEqual(on.filter((e) => e !== excludeByLearning));
  });

  describe("false のとき（選ぶとき・送る直前の両方に効く）", () => {
    const original = RENEWAL_FIRST_3M_TARGET.exclusions;
    beforeEach(() => {
      (RENEWAL_FIRST_3M_TARGET as { exclusions: readonly unknown[] }).exclusions = renewalFirst3mExclusions(false);
    });
    afterEach(() => {
      (RENEWAL_FIRST_3M_TARGET as { exclusions: readonly unknown[] }).exclusions = original;
    });

    it("最近学んだ人も選ばれ、書き出したあとに学んでも送る直前に止まらない", async () => {
      const { store } = seedStore();
      addPerson(store, 1);
      addPerson(store, 2);
      store.progress.push(learnedEvent(uid(1), jst("2026-12-10T20:00:00")));
      const r = await prepareAt(store);
      expect(r).toMatchObject({ outcome: "enqueued", inserted: 2 });
      store.progress.push(learnedEvent(uid(2), jst("2026-12-15T07:30:00")));
      const mail = new FakeMail();
      await runSendBatch(depsAt(store, mail, SEND));
      expect(sentTo(mail)).toEqual(["member1@example.invalid", "member2@example.invalid"]);
    });

    it("ほかの除外（解約予約）はそのまま効く", async () => {
      const { store } = seedStore();
      addPerson(store, 1, START, { cancelAtPeriodEnd: true });
      const r = await prepareAt(store);
      expect(r).toMatchObject({ outcome: "enqueued", inserted: 0 });
    });
  });
});
