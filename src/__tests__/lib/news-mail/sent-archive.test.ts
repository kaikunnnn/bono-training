// @vitest-environment node
// 送った号の控え（#366）: 書き方・読み方・前の号の取り方（DB 優先・控え・どちらも無い）。ファイルの読み書きは一時フォルダで確かめる。
import { describe, it, expect, vi, afterEach } from "vitest";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectNews, sentUrlsFromCampaigns } from "@/lib/news-mail/collect";
import {
  archiveFileName,
  buildArchive,
  parseArchive,
  resolvePastIssues,
  sentFromArchives,
  type SentArchive,
} from "@/lib/news-mail/sent-archive";
import { readArchives, removeArchives, writeArchive } from "../../../../scripts/news-mail/sent-dir";
import { parseEnvFile } from "../../../../scripts/news-mail/supabase-env";

const ID = "ab2434ec-21e4-496f-976b-0ad73a14cd5d";
const DRAFT = `---
subject: 今週のお知らせ
preheader: 一言
---
[もくもく会](https://www.bo-no.design/events/mokumoku?from=email_news)
`;
const HEADER = {
  campaignId: ID,
  contentVersion: 2,
  createdAt: new Date("2026-12-03T01:00:00Z"),
  scheduledAt: new Date("2026-12-06T23:00:00Z"), // 12/7 8:00 JST
};

let dirs: string[] = [];
function tmp() {
  const d = mkdtempSync(join(tmpdir(), "news-sent-"));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
  vi.restoreAllMocks();
});

describe("控えの形", () => {
  it("ファイル名は送り始めの日（日本時間）と campaign id の先頭8桁。先頭の情報と文面を読み戻せる", () => {
    expect(archiveFileName(HEADER)).toBe("2026-12-07_ab2434ec.md");
    const parsed = parseArchive(buildArchive(HEADER, DRAFT))!;
    expect(parsed).toMatchObject({ campaignId: ID, contentVersion: 2, createdAt: HEADER.createdAt, scheduledAt: HEADER.scheduledAt });
    expect(parsed.draft.subject).toBe("今週のお知らせ");
    expect(parsed.draft.body).toContain("/events/mokumoku");
  });

  it("先頭の情報が無い・壊れているファイルは読まない", () => {
    expect(parseArchive(DRAFT)).toBeNull();
    expect(parseArchive(buildArchive(HEADER, DRAFT).replace("created_at: 2026", "created_at: x"))).toBeNull();
  });
});

describe("控えのフォルダ（コマンド B が書く・見送りで消す）", () => {
  it("許可し直すと古い控えは消えて1つだけ。見送りで閉じると控えから消える", () => {
    const dir = tmp();
    writeArchive(dir, HEADER, DRAFT);
    writeArchive(dir, { ...HEADER, contentVersion: 3, scheduledAt: new Date("2026-12-13T23:00:00Z") }, DRAFT);
    expect(readdirSync(dir)).toEqual(["2026-12-14_ab2434ec.md"]);
    expect(readArchives(dir).archives.map((a) => a.contentVersion)).toEqual([3]);
    expect(removeArchives(dir, ID)).toEqual(["2026-12-14_ab2434ec.md"]);
    expect(readArchives(dir)).toEqual({ archives: [], unreadable: [], exists: true });
  });

  it("読めないファイルは unreadable に。フォルダが無ければ exists=false", () => {
    const dir = tmp();
    writeFileSync(join(dir, "memo.md"), "メモ");
    expect(readArchives(dir).unreadable).toEqual(["memo.md"]);
    expect(readArchives(join(dir, "none")).exists).toBe(false);
  });
});

describe("前の号をどこから取るか", () => {
  const archive: SentArchive = { ...HEADER, draft: { label: "", subject: "s", preheader: "", body: "https://www.bo-no.design/events/mokumoku" } };
  const now = new Date("2026-12-10T00:00:00Z");

  it("鍵が無ければ控え: 前回の基準はいちばん新しい控えの下書きを作った時刻。載せ済みの URL は外れる", () => {
    const older: SentArchive = { ...archive, campaignId: "older", createdAt: new Date("2026-11-26T00:00:00Z") };
    const past = resolvePastIssues({ db: null, archives: [older, archive], now });
    expect(past.since).toEqual(HEADER.createdAt);
    expect(past.sinceSource).toContain("控え");
    expect(sentFromArchives([older, archive]).since).toEqual(HEADER.createdAt);
    const r = collectNews({
      since: past.since!,
      now,
      lessons: [],
      articles: [],
      guides: [],
      blogPosts: [],
      stories: [],
      events: [{ _id: "e", title: "もくもく会", slug: "mokumoku", eventStartAt: "2026-12-16T10:00:00Z" }],
      sentUrls: sentUrlsFromCampaigns(past.rows!),
    });
    expect(r.items).toHaveLength(0);
    expect(r.alreadySent.count).toBe(1);
  });

  it("鍵があれば DB を正にし、控えと食い違えば warnings（控えに無い号・書き出されていない控え）", () => {
    const db = [{ id: "dbonly-0000", body: "", enqueuedAt: new Date("2026-11-30T23:00:00Z"), createdAt: new Date("2026-11-26T00:00:00Z") }];
    const past = resolvePastIssues({ db, archives: [archive], now });
    expect(past.since).toEqual(new Date("2026-11-26T00:00:00Z"));
    expect(past.warnings).toHaveLength(2);
    expect(resolvePastIssues({ db, archives: null, now }).warnings).toEqual([]);
  });

  it("鍵も控えも無ければ外せない（rows が null）", () => {
    expect(resolvePastIssues({ db: null, archives: null, now })).toMatchObject({ since: null, rows: null });
  });
});

describe("鍵のファイル", () => {
  it("知っている鍵だけを読む（コメント・空行・引用符・export を無視）", () => {
    expect(
      parseEnvFile(`# コメント\nSUPABASE_URL="https://fryogvfhymnpiqwssmuu.supabase.co"\nexport CRON_SECRET='s'\nOTHER=x\nNEWS_MAIL_SITE_ORIGIN=\n`),
    ).toEqual({ SUPABASE_URL: "https://fryogvfhymnpiqwssmuu.supabase.co", CRON_SECRET: "s" });
  });
});
