/**
 * 送った号の控え（#366）。純粋関数のみ（ファイルの読み書きは scripts/news-mail/*.ts）。
 *
 * なぜ: 文面を書くエージェントには本番の鍵を渡さない。それでも「前回の基準」と「載せ済みの URL の除外」を効かせるため、
 *       全員に送る許可（コマンド B: decide.ts release --file）が通ったときに、その文面ファイルを控えのフォルダへ写す。
 *       collect は鍵が無いとき、このフォルダを読む。
 * - ファイル名: YYYY-MM-DD_<campaign id の先頭8桁>.md（日付は送り始めの日・日本時間）
 * - 先頭に控えの情報（campaign id・版・下書きを作った時刻・送り始めの時刻）を書き足し、その下は文面ファイルのまま
 * - 見送りで閉じた号は控えに入れない（閉じたときに消す。scripts/news-mail/decide.ts close）
 */
import { parseDraftFile, type NewsDraft } from "./draft";

/** 控えのフォルダの既定（引数 --sent-dir・環境変数 NEWS_MAIL_SENT_DIR で変えられる） */
export const DEFAULT_SENT_DIR = "/Users/kaitakumi/Documents/01_BONO事業/01_Docs/rebono/issues/366_資料/news-sent";

export interface SentHeader {
  campaignId: string;
  contentVersion: number;
  /** 下書きを作った時刻（member_mail_campaigns.created_at）。次の号の「前回の基準」 */
  createdAt: Date;
  /** 送り始めの時刻 */
  scheduledAt: Date;
}

export interface SentArchive extends SentHeader {
  draft: NewsDraft;
}

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const HEADER_RE = /^<!-- news-sent\n([\s\S]*?)\n-->\n/;

export function archiveFileName(header: Pick<SentHeader, "campaignId" | "scheduledAt">): string {
  const j = new Date(header.scheduledAt.getTime() + JST_OFFSET_MS);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${j.getUTCFullYear()}-${pad(j.getUTCMonth() + 1)}-${pad(j.getUTCDate())}_${header.campaignId.slice(0, 8)}.md`;
}

/** 控えのファイルの中身（先頭に控えの情報・その下に文面ファイルのまま） */
export function buildArchive(header: SentHeader, draftSource: string): string {
  return [
    "<!-- news-sent",
    `campaign_id: ${header.campaignId}`,
    `content_version: ${header.contentVersion}`,
    `created_at: ${header.createdAt.toISOString()}`,
    `scheduled_at: ${header.scheduledAt.toISOString()}`,
    "-->",
    draftSource.replace(/^﻿/, "").replace(/\r\n?/g, "\n"),
  ].join("\n");
}

/** 控えを読む。形が違えば null（collect は読めなかった控えを warnings に出す） */
export function parseArchive(source: string): SentArchive | null {
  const normalized = source.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  const m = HEADER_RE.exec(normalized);
  if (!m) return null;
  const head: Record<string, string> = {};
  for (const line of m[1].split("\n")) {
    const kv = /^([a-z_]+):\s*(.*)$/.exec(line.trim());
    if (kv) head[kv[1]] = kv[2].trim();
  }
  const createdAt = new Date(head.created_at ?? "");
  const scheduledAt = new Date(head.scheduled_at ?? "");
  const version = Number(head.content_version);
  if (!head.campaign_id || Number.isNaN(createdAt.getTime()) || Number.isNaN(scheduledAt.getTime()) || !Number.isInteger(version)) {
    return null;
  }
  try {
    const draft = parseDraftFile(normalized.slice(m[0].length), "");
    return { campaignId: head.campaign_id, contentVersion: version, createdAt, scheduledAt, draft };
  } catch {
    return null;
  }
}

/**
 * 控えから「前回の基準」（いちばん新しい控えの下書きを作った時刻）と、sentUrlsFromCampaigns に渡す行を作る。
 * 載せた時刻には送り始めの時刻を使う
 */
export function sentFromArchives(archives: readonly SentArchive[]): {
  since: Date | null;
  rows: { body: string; enqueuedAt: Date }[];
} {
  let since: Date | null = null;
  for (const a of archives) if (!since || a.createdAt > since) since = a.createdAt;
  return { since, rows: archives.map((a) => ({ body: a.draft.body, enqueuedAt: a.scheduledAt })) };
}

/** 全員分を書き出した news の号（DB から読んだもの） */
export interface SentDbRow {
  id: string;
  body: string;
  enqueuedAt: Date;
  createdAt: Date;
}

export interface PastIssues {
  /** 前回の基準（前号の下書きを作った時刻）。どこからも分からなければ null */
  since: Date | null;
  sinceSource: string;
  /** sentUrlsFromCampaigns に渡す行。どこからも読めなければ null（載せ済みを外せない） */
  rows: { body: string; enqueuedAt: Date }[] | null;
  warnings: string[];
}

/**
 * 前の号の情報をどこから取るか（collect）。鍵があれば DB を正とし、控えと食い違えば warnings に書く。
 * 鍵が無ければ控えのフォルダ。どちらも無ければ null（collectNews が「外せていません」の warning を出す）
 */
export function resolvePastIssues(input: {
  db: SentDbRow[] | null;
  archives: SentArchive[] | null;
  now: Date;
}): PastIssues {
  const warnings: string[] = [];
  const { db, archives, now } = input;
  if (db) {
    if (archives) {
      const archived = new Set(archives.map((a) => a.campaignId));
      const sent = new Set(db.map((r) => r.id));
      const missing = db.filter((r) => !archived.has(r.id));
      if (missing.length) warnings.push(`送った号のうち ${missing.length} 号が控えのフォルダにありません（SQL エディタで許可したなど）`);
      // 送り始めから1日たっても書き出されていない控え（スイッチが all でなかった・閉じたのに控えが残った など）
      const stale = archives.filter((a) => !sent.has(a.campaignId) && now.getTime() - a.scheduledAt.getTime() > 86_400_000);
      if (stale.length) warnings.push(`控えにあるのに全員分を書き出していない号が ${stale.length} 号あります（${stale.map((a) => a.campaignId.slice(0, 8)).join(", ")}）`);
    }
    let latest: SentDbRow | null = null;
    for (const r of db) if (!latest || r.enqueuedAt > latest.enqueuedAt) latest = r;
    return {
      since: latest ? latest.createdAt : null,
      sinceSource: latest ? "前回の号の下書きを作った時刻（DB）" : "DB に送った号が無い",
      rows: db.map((r) => ({ body: r.body, enqueuedAt: r.enqueuedAt })),
      warnings,
    };
  }
  if (archives) {
    const { since, rows } = sentFromArchives(archives);
    return {
      since,
      sinceSource: since ? "前回の号の下書きを作った時刻（送った号の控え）" : "控えのフォルダに号が無い",
      rows,
      warnings,
    };
  }
  return { since: null, sinceSource: "鍵も控えのフォルダも無い", rows: null, warnings };
}
