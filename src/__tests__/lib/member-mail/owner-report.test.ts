// @vitest-environment node
// 327-J: 会員メールの報告を、カイクンの DM に名前つきで出す。
// - 文面は普通の言葉。名前は DM にだけ出し、運用チャンネル・ログ・保存する人数には出さない
// - 名前は無害化する（< > & と @）。取れなくても止めない
// アドレスは example.invalid、名前は架空の値だけを使う。
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
vi.mock("server-only", () => ({}));
import { memberLabel, peopleLines, sanitizeLabel, MAX_LISTED_PEOPLE } from "@/lib/member-mail/member-labels";
import { notifyMailOps, renderMailOpsText, type MailOpsAlert } from "@/lib/member-mail/ops-alert";
import { prepareCampaign, runSendBatch } from "@/lib/member-mail/process";
import { ONBOARDING_DAY2_COPY } from "@/lib/member-mail/standing-copy";
import type { Campaign } from "@/lib/member-mail/types";
import { approvedCampaign, FakeMail, LEARNING_ARTICLE, LEARNING_LESSON, makeDeps, member, MemStore, uid } from "./helpers";

const TEST_PREFIX = "qa-fixture";
const jst = (s: string) => new Date(`${s}+09:00`);
const morning = (day: string) => jst(`${day}T08:00:00`);

function standingCampaign(): Campaign {
  return approvedCampaign({
    id: "s-day2",
    kind: "signup",
    ...ONBOARDING_DAY2_COPY,
    standingKey: "onboarding_day2",
    scheduledAt: jst("2026-11-01T12:00:00"),
    standingMode: "all",
  });
}

class NamedStore extends MemStore {
  names = new Map<string, string>();
  async getMemberLabel(userId: string) {
    return this.names.get(userId) ?? null;
  }
}

function seed(mode: "count" | "all") {
  const store = new NamedStore();
  store.kindModes.signup = mode;
  store.testEmailPrefixes = [TEST_PREFIX];
  const c = standingCampaign();
  store.campaigns.set(c.id, c);
  for (const i of [1, 2]) {
    store.members.push(member(i, { createdAt: new Date("2025-06-01T00:00:00Z") }));
    store.contracts.push({ subscriptionId: `sub_test_${i}`, start: jst("2026-11-23T10:00:00") });
    store.emails.set(uid(i), `member${i}@example.invalid`);
  }
  store.names.set(uid(1), "山田テスト");
  store.names.set(uid(2), "佐藤テスト");
  // 会員2は入会翌日に学んだ → はじめの案内は送らない
  store.progress.push({
    userId: uid(2),
    eventType: "article_complete",
    articleId: LEARNING_ARTICLE,
    lessonId: LEARNING_LESSON,
    occurredAt: jst("2026-11-24T10:00:00"),
    percent: null,
  });
  return store;
}

type Alert = MailOpsAlert;

let logSpy: ReturnType<typeof vi.spyOn>;
let errSpy: ReturnType<typeof vi.spyOn>;
let warnSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
  errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  // ログに名前・アドレスが出ていない
  const all = JSON.stringify([...logSpy.mock.calls, ...errSpy.mock.calls, ...warnSpy.mock.calls]);
  expect(all).not.toContain("テスト");
  expect(all).not.toContain("example.invalid");
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("報告の中身（毎朝の実行）", () => {
  it("数えるだけ: 誰にも送っていないこと・送るとしたら誰か・送らない人と理由を名前で出す", async () => {
    const store = seed("count");
    const alerts: Alert[] = [];
    const mail = new FakeMail();
    const deps = makeDeps(store, mail, alerts, { now: () => morning("2026-11-25"), ownerReportNames: true });
    const result = await prepareCampaign(deps, store.campaigns.get("s-day2")!);
    expect(result.outcome).toBe("counted");
    expect(alerts).toHaveLength(1);
    expect(alerts[0].title).toContain("今日は誰にも送っていません（数えるだけの設定）");
    // 毎日の定例の報告なので、DM が無くても運用チャンネルには出さない印が付く
    expect(alerts[0].routine).toBe(true);
    expect(alerts[0].people).toEqual([
      { heading: "送るとしたら", lines: ["山田テスト"] },
      { heading: "送らない", lines: ["佐藤テスト ── もう学び始めている"] },
    ]);
    // 保存する人数・返す結果には名前も user_id も入れない
    const json = JSON.stringify({ result, saved: store.counts.get("s-day2") });
    expect(json).not.toContain("テスト");
    expect(json).not.toContain(uid(1));
    expect(mail.sent).toHaveLength(0);
  });

  it("数えるだけ: 今日が送る日の人がいなければ黙る", async () => {
    const store = seed("count");
    const alerts: Alert[] = [];
    const deps = makeDeps(store, new FakeMail(), alerts, { now: () => morning("2026-11-28"), ownerReportNames: true });
    const result = await prepareCampaign(deps, store.campaigns.get("s-day2")!);
    expect(result.outcome).toBe("counted");
    expect(alerts).toHaveLength(0);
  });

  it("全員に送る: 送る準備と送信の結果に、誰に何を送ったかを名前で出す", async () => {
    const store = seed("all");
    const alerts: Alert[] = [];
    const mail = new FakeMail();
    const deps = makeDeps(store, mail, alerts, { now: () => morning("2026-11-25"), ownerReportNames: true });
    await prepareCampaign(deps, store.campaigns.get("s-day2")!);
    await runSendBatch(deps);
    expect(mail.sent).toHaveLength(1);
    const queued = alerts.find((a) => a.title.startsWith("今日の対象を送る準備をしました"));
    expect(queued?.people?.[0]).toEqual({ heading: "送る", lines: ["山田テスト"] });
    const sent = alerts.find((a) => a.title.startsWith("送信の結果"));
    expect(sent?.people?.[0]).toEqual({ heading: "送った", lines: [`山田テスト ── ${ONBOARDING_DAY2_COPY.label}`] });
    expect(queued?.routine).toBe(true);
    expect(sent?.routine).toBe(true);
  });

  it("カイクンの DM が未設定なら名前を引かない（people を付けない）", async () => {
    const store = seed("count");
    let calls = 0;
    store.getMemberLabel = async () => {
      calls += 1;
      return "x";
    };
    const alerts: Alert[] = [];
    await prepareCampaign(makeDeps(store, new FakeMail(), alerts, { now: () => morning("2026-11-25") }), store.campaigns.get("s-day2")!);
    expect(alerts).toHaveLength(1);
    expect(alerts[0].people).toBeUndefined();
    expect(calls).toBe(0);
  });

  it("名前が取れない実装・失敗でも止めずに「名前不明」", async () => {
    const plain = new MemStore();
    expect(await memberLabel(plain, uid(1))).toBe("名前不明");
    const broken = { getMemberLabel: async () => { throw new Error("boom"); } };
    expect(await memberLabel(broken, uid(1))).toBe("名前不明");
  });
});

describe("名前の扱い", () => {
  it("Slack で効く記号を無害化し、1行・40文字までにする", () => {
    expect(sanitizeLabel("<!channel> a&b\nx@example.invalid")).toBe("&lt;!channel&gt; a&amp;b x＠example.invalid");
    expect(sanitizeLabel("あ".repeat(50))).toBe(`${"あ".repeat(40)}…`);
  });

  it("上限を超えた分は名前を引かずに「ほかN人」", async () => {
    let calls = 0;
    const store = { getMemberLabel: async () => { calls += 1; return "名前"; } };
    const people = Array.from({ length: MAX_LISTED_PEOPLE + 5 }, (_, i) => ({ userId: `u${i}` }));
    const lines = await peopleLines(store, people);
    expect(lines).toHaveLength(MAX_LISTED_PEOPLE + 1);
    expect(lines.at(-1)).toBe("ほか5人");
    expect(calls).toBe(MAX_LISTED_PEOPLE);
  });
});

describe("送り先", () => {
  const alert: Alert = {
    title: "はじめの案内 ── 今日は誰にも送っていません（数えるだけの設定）",
    counts: { candidates: 2, will_send: 1, excluded_learned: 1, cancel_scheduled: 0 },
    note: "文面は承認済みです。",
    people: [{ heading: "送るとしたら", lines: ["山田テスト"] }],
  };

  it("文面は普通の言葉。0人の行は出さない", () => {
    const text = renderMailOpsText(alert, { withPeople: true });
    expect(text).toContain("今日が送る日の人: 2人");
    expect(text).toContain("送らない: もう学び始めている: 1人");
    expect(text).not.toContain("解約予定");
    expect(text).toContain("*送るとしたら*\n・山田テスト");
    expect(renderMailOpsText(alert, { withPeople: false })).not.toContain("山田テスト");
  });

  function stubFetch(okFor: (url: string) => boolean) {
    const calls: { url: string; text: string }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: { body: string }) => {
      calls.push({ url, text: JSON.parse(init.body).text });
      return { ok: okFor(url) } as Response;
    });
    return calls;
  }

  it("カイクンの DM があれば、名前つきでそこにだけ送る", async () => {
    vi.stubEnv("SLACK_OWNER_DM_WEBHOOK_URL", "https://hooks.example.invalid/dm");
    vi.stubEnv("SLACK_OPS_WEBHOOK_URL", "https://hooks.example.invalid/ops");
    const calls = stubFetch(() => true);
    await notifyMailOps(alert);
    expect(calls.map((c) => c.url)).toEqual(["https://hooks.example.invalid/dm"]);
    expect(calls[0].text).toContain("山田テスト");
  });

  it("DM に送れなければ、運用チャンネルに名前を外して出す", async () => {
    vi.stubEnv("SLACK_OWNER_DM_WEBHOOK_URL", "https://hooks.example.invalid/dm");
    vi.stubEnv("SLACK_OPS_WEBHOOK_URL", "https://hooks.example.invalid/ops");
    const calls = stubFetch((url) => !url.endsWith("/dm"));
    await notifyMailOps(alert);
    expect(calls.map((c) => c.url)).toEqual(["https://hooks.example.invalid/dm", "https://hooks.example.invalid/ops"]);
    expect(calls[1].text).not.toContain("山田テスト");
    expect(calls[1].text).toContain("DM に送れなかった");
  });

  it("DM が未設定なら、運用チャンネルに名前なしで出す。fetch が投げても例外にしない", async () => {
    vi.stubEnv("SLACK_OWNER_DM_WEBHOOK_URL", "");
    vi.stubEnv("SLACK_OPS_WEBHOOK_URL", "https://hooks.example.invalid/ops");
    const calls = stubFetch(() => true);
    await notifyMailOps(alert);
    expect(calls).toHaveLength(1);
    expect(calls[0].text).not.toContain("山田テスト");
    vi.stubGlobal("fetch", async () => {
      throw new Error("network");
    });
    await expect(notifyMailOps(alert)).resolves.toBeUndefined();
  });

  it("DM の宛先が運用チャンネル・会員向けと同じなら、貼り間違いとして名前を出さない", async () => {
    vi.stubEnv("SLACK_OWNER_DM_WEBHOOK_URL", "https://hooks.example.invalid/ops");
    vi.stubEnv("SLACK_OPS_WEBHOOK_URL", "https://hooks.example.invalid/ops");
    const calls = stubFetch(() => true);
    await notifyMailOps(alert);
    expect(calls).toHaveLength(1);
    expect(calls[0].text).not.toContain("山田テスト");
  });

  it("定例の報告は、DM が未設定でも運用チャンネル（お問い合わせ）に出さない。問題の知らせは出す", async () => {
    vi.stubEnv("SLACK_OWNER_DM_WEBHOOK_URL", "");
    vi.stubEnv("SLACK_OPS_WEBHOOK_URL", "https://hooks.example.invalid/ops");
    const calls = stubFetch(() => true);
    await notifyMailOps({ ...alert, routine: true });
    expect(calls).toHaveLength(0);
    await notifyMailOps({ title: "送信の結果（確認が必要なものがあります）", counts: { failed: 1 } });
    expect(calls.map((c) => c.url)).toEqual(["https://hooks.example.invalid/ops"]);
  });

  it("知らないキー（理由コードなど）は「件」で出す", () => {
    const text = renderMailOpsText({ title: "t", counts: { bounced: 1 } }, { withPeople: false });
    expect(text).toContain("bounced: 1件");
  });
});
