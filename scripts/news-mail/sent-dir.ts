/**
 * 送った号の控えのフォルダの読み書き（#366）。中身の形は src/lib/news-mail/sent-archive.ts。
 * フォルダ: --sent-dir → 環境変数 NEWS_MAIL_SENT_DIR → 既定（rebono/issues/366_資料/news-sent/）
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  archiveFileName,
  buildArchive,
  DEFAULT_SENT_DIR,
  parseArchive,
  type SentArchive,
  type SentHeader,
} from "../../src/lib/news-mail/sent-archive";
import { argValue } from "./supabase-env";

export function sentDir(argv: readonly string[]): string {
  return argValue(argv, "--sent-dir") || process.env.NEWS_MAIL_SENT_DIR || DEFAULT_SENT_DIR;
}

/** 控えを全部読む。読めなかったファイルは unreadable に */
export function readArchives(dir: string): { archives: SentArchive[]; unreadable: string[]; exists: boolean } {
  if (!existsSync(dir)) return { archives: [], unreadable: [], exists: false };
  const archives: SentArchive[] = [];
  const unreadable: string[] = [];
  for (const name of readdirSync(dir).filter((n) => n.endsWith(".md")).sort()) {
    const a = parseArchive(readFileSync(join(dir, name), "utf8"));
    if (a) archives.push(a);
    else unreadable.push(name);
  }
  return { archives, unreadable, exists: true };
}

/** その文面の控えを消す（見送りで閉じたとき・許可し直す前） */
export function removeArchives(dir: string, campaignId: string): string[] {
  if (!existsSync(dir)) return [];
  const removed: string[] = [];
  for (const name of readdirSync(dir).filter((n) => n.endsWith(`_${campaignId.slice(0, 8)}.md`))) {
    const a = parseArchive(readFileSync(join(dir, name), "utf8"));
    if (a && a.campaignId !== campaignId) continue;
    unlinkSync(join(dir, name));
    removed.push(name);
  }
  return removed;
}

/** 控えを書く（同じ文面の古い控えは先に消す）。書いたパスを返す */
export function writeArchive(dir: string, header: SentHeader, draftSource: string): string {
  mkdirSync(dir, { recursive: true });
  removeArchives(dir, header.campaignId);
  const path = join(dir, archiveFileName(header));
  writeFileSync(path, buildArchive(header, draftSource), "utf8");
  return path;
}
