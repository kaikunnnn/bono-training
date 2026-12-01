/**
 * 新着・イベントのお知らせ（#366 スライス2）の下書きファイルの読み取りと検査、オーナーに渡すコマンドの組み立て。純粋関数のみ。
 * 呼び出し: scripts/news-mail/register-draft.ts
 *
 * 下書きファイルの書き方（Markdown）:
 *   ---
 *   subject: 件名
 *   preheader: 受信箱で件名の横に見える1行
 *   label: BONOからのお知らせ・12/8号   ← 省略すると「BONOからのお知らせ・<送る月曜の日付>号」
 *   ---
 *   本文（src/lib/member-mail/content.ts の書き方: 段落は空行・行頭 "## " は見出し・行頭 "- " は箇条書き・リンクは [文字](https://...)）
 */
import { getCampaignBlockReason } from "@/lib/member-mail/content";
import type { Campaign } from "@/lib/member-mail/types";

export interface NewsDraft {
  label: string;
  subject: string;
  preheader: string;
  body: string;
}

export class DraftFormatError extends Error {}

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** 次の月曜 8:00（日本時間）。今がちょうど月曜 8:00 以降なら翌週の月曜 */
export function nextMondayEightJst(now: Date): Date {
  const shifted = new Date(now.getTime() + JST_OFFSET_MS);
  const dow = shifted.getUTCDay(); // 0=日
  const midnight = Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate());
  let daysAhead = (1 - dow + 7) % 7;
  let candidate = midnight + daysAhead * DAY_MS + 8 * 60 * 60 * 1000 - JST_OFFSET_MS;
  if (candidate <= now.getTime()) {
    daysAhead += 7;
    candidate = midnight + daysAhead * DAY_MS + 8 * 60 * 60 * 1000 - JST_OFFSET_MS;
  }
  return new Date(candidate);
}

/** 「12/8」のような日本時間の月/日 */
export function jstMonthDay(at: Date): string {
  const j = new Date(at.getTime() + JST_OFFSET_MS);
  return `${j.getUTCMonth() + 1}/${j.getUTCDate()}`;
}

export function defaultLabel(sendAt: Date): string {
  return `BONOからのお知らせ・${jstMonthDay(sendAt)}号`;
}

/** 下書きファイルを読む。先頭の --- で囲んだ部分に subject / preheader（/ label）を書く */
export function parseDraftFile(source: string, fallbackLabel: string): NewsDraft {
  const normalized = source.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(normalized);
  if (!m) throw new DraftFormatError("先頭に --- で囲んだ subject / preheader がありません");
  const head: Record<string, string> = {};
  for (const line of m[1].split("\n")) {
    if (!line.trim()) continue;
    const kv = /^([a-z]+):\s*(.*)$/.exec(line.trim());
    if (!kv) throw new DraftFormatError(`読めない行があります: ${line.trim().slice(0, 40)}`);
    if (!["subject", "preheader", "label"].includes(kv[1])) throw new DraftFormatError(`知らない項目です: ${kv[1]}`);
    head[kv[1]] = kv[2].trim();
  }
  return {
    label: head.label || fallbackLabel,
    subject: head.subject ?? "",
    preheader: head.preheader ?? "",
    body: m[2].trim(),
  };
}

/**
 * 送れない理由（承認以外）。null なら登録してよい。
 * 送る処理と同じ検査（src/lib/member-mail/content.ts の getCampaignBlockReason）を、承認済みとみなして通す
 */
export function draftBlockReason(draft: NewsDraft): string | null {
  if (!draft.label.trim()) return "label_empty";
  const asCampaign: Campaign = {
    id: "draft",
    kind: "news",
    label: draft.label,
    subject: draft.subject,
    preheader: draft.preheader,
    body: draft.body,
    contentVersion: 1,
    approvedVersion: 1,
    scheduledAt: null,
    enqueuedAt: null,
  };
  return getCampaignBlockReason(asCampaign);
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * オーナーが `!` で貼って実行するコマンド（本番の書き込みはオーナーが手で行う決まり）。
 * .env.local の鍵を読み込んで、scripts/news-mail/decide.ts（承認・許可）を呼ぶ。owner-preview は受け口を叩く
 */
export function ownerCommands(input: {
  cwd: string;
  campaignId: string;
  contentVersion: number;
  sendAt: Date;
  siteOrigin: string;
}): { preview: string; approve: string; release: string; approveSql: string; releaseSql: string } {
  const wrap = (inner: string) => `! cd ${shellQuote(input.cwd)} && bash -c ${shellQuote(`set -a; source .env.local; set +a; ${inner}`)}`;
  const at = input.sendAt.toISOString();
  return {
    preview: wrap(
      `curl -sS -X POST -H "Authorization: Bearer $CRON_SECRET" "${input.siteOrigin}/api/member-mail/owner-preview?campaign=${input.campaignId}"`,
    ),
    approve: wrap(
      `npx tsx scripts/news-mail/decide.ts approve --campaign ${input.campaignId} --version ${input.contentVersion} --production`,
    ),
    release: wrap(
      `npx tsx scripts/news-mail/decide.ts release --campaign ${input.campaignId} --version ${input.contentVersion} --at ${at} --production`,
    ),
    approveSql: `SELECT public.member_mail_approve_campaign('${input.campaignId}', ${input.contentVersion});`,
    releaseSql: `SELECT public.member_mail_release_campaign('${input.campaignId}', ${input.contentVersion}, '${at}');`,
  };
}
