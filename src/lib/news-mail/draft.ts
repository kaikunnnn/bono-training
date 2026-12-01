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
import { nextMondayEightJst } from "@/lib/member-mail/dates";
import type { Campaign } from "@/lib/member-mail/types";

export interface NewsDraft {
  label: string;
  subject: string;
  preheader: string;
  body: string;
}

export class DraftFormatError extends Error {}

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

/** 次の月曜 8:00（日本時間）＝お知らせの次の送る枠（src/lib/member-mail/dates.ts） */
export { nextMondayEightJst };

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

/** 日本時間の時差つき ISO（例: 2026-12-07T08:00:00+09:00）。decide.ts の --at に渡す形 */
export function jstIso(at: Date): string {
  const j = new Date(at.getTime() + JST_OFFSET_MS);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${j.getUTCFullYear()}-${pad(j.getUTCMonth() + 1)}-${pad(j.getUTCDate())}T${pad(j.getUTCHours())}:${pad(j.getUTCMinutes())}:${pad(j.getUTCSeconds())}+09:00`;
}

/** decide.ts の --at に受け付ける形（時差つきの ISO だけ。時差の無い日時は日本時間か UTC か分からないので断る） */
export const ZONED_ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * お知らせメール専用の作業フォルダ（origin/main を detach で置いた git worktree。毎回 `git fetch && git checkout --detach origin/main` で最新にする）。コマンド A/B はここに cd して実行する。
 * 本番の鍵はリポジトリの .env.local ではなく、--keys-file（既定 ~/Library/Application Support/BONOAnalytics/news-mail.env）から読む
 */
export const MAIN_CHECKOUT = "/Users/kaitakumi/orca/workspaces/bono-training/news-mail-ops";

function ownerBang(cwd: string, inner: string): string {
  return `! cd ${shellQuote(cwd)} && ${inner}`;
}

/**
 * コマンド A（毎週・オーナーが実行）: 下書きの登録（--replace で上書き）→ 見るための承認 → オーナーにだけ実物 → 全員なら何人か。
 * 最後にコマンド B を出す
 */
export function commandA(input: { cwd?: string; draftPath: string; replace?: boolean }): string {
  const replace = input.replace ? " --replace" : "";
  return ownerBang(
    input.cwd ?? MAIN_CHECKOUT,
    `npx tsx scripts/news-mail/prepare.ts ${shellQuote(input.draftPath)}${replace} --production`,
  );
}

/**
 * コマンド B（毎週・オーナーが実行）: 全員に送る許可（版番号つき・次の送る枠）。
 * 許可が通ったら、文面ファイル（--file）を送った号の控えのフォルダへ写す
 */
export function commandB(input: {
  cwd?: string;
  campaignId: string;
  contentVersion: number;
  sendAt: Date;
  draftPath: string;
}): string {
  return ownerBang(
    input.cwd ?? MAIN_CHECKOUT,
    `npx tsx scripts/news-mail/decide.ts release --campaign ${input.campaignId} --version ${input.contentVersion} --at ${jstIso(input.sendAt)} --file ${shellQuote(input.draftPath)} --production`,
  );
}

/** 見送りで閉じるコマンド（オーナーにだけ実物を送ったあとでも閉じられる。控えにあれば消す） */
export function commandClose(input: { cwd?: string; campaignId: string }): string {
  return ownerBang(input.cwd ?? MAIN_CHECKOUT, `npx tsx scripts/news-mail/decide.ts close --campaign ${input.campaignId} --production`);
}

/** SQL エディタで同じことをするとき（コマンド B の代わり） */
export function releaseSql(campaignId: string, contentVersion: number, sendAt: Date): string {
  return `SELECT public.member_mail_release_campaign('${campaignId}', ${contentVersion}, '${jstIso(sendAt)}');`;
}
