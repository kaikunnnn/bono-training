/**
 * 会員メール（#264）の日本時間の区切り。純粋関数のみ。
 * 日本はサマータイムが無いので、+9時間ずらして UTC として計算する。
 */

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** 日本時間の「今日の0時」 */
export function jstDayStart(now: Date): Date {
  const shifted = now.getTime() + JST_OFFSET_MS;
  return new Date(Math.floor(shifted / DAY_MS) * DAY_MS - JST_OFFSET_MS);
}

/** 日本時間の「今週の月曜0時」（週の上限の区切り。264 §5-9 / 月曜・火曜に分けて送る 268） */
export function jstWeekStart(now: Date): Date {
  const dayStart = jstDayStart(now);
  const jstDow = new Date(dayStart.getTime() + JST_OFFSET_MS).getUTCDay(); // 0=日
  const sinceMonday = (jstDow + 6) % 7;
  return new Date(dayStart.getTime() - sinceMonday * DAY_MS);
}

/**
 * from の日（日本時間）から now の日（日本時間）まで何日たったか。同じ日なら0、翌日なら1。
 * 例: 11/23 23:50 JST に入会 → 11/25 8:00 JST は 2（「入会の2日後の朝」）
 */
export function jstDaysBetween(from: Date, now: Date): number {
  return Math.round((jstDayStart(now).getTime() - jstDayStart(from).getTime()) / DAY_MS);
}

/** 日本時間の日付（YYYY-MM-DD）。連絡済みの表の contacted_on（date）と比べるのに使う */
export function jstDateString(at: Date): string {
  return new Date(at.getTime() + JST_OFFSET_MS).toISOString().slice(0, 10);
}

/**
 * 次の月曜 8:00（日本時間）。今がちょうど月曜 8:00 以降なら翌週の月曜。
 * お知らせ（news）の「次の送る枠」＝送り始めの時刻（#366。月曜の朝の実行から書き出して送り始める）
 */
export function nextMondayEightJst(now: Date): Date {
  const shifted = new Date(now.getTime() + JST_OFFSET_MS);
  const dow = shifted.getUTCDay(); // 0=日
  const midnight = Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate());
  const at = (daysAhead: number) => midnight + daysAhead * DAY_MS + 8 * 60 * 60 * 1000 - JST_OFFSET_MS;
  let daysAhead = (1 - dow + 7) % 7;
  if (at(daysAhead) <= now.getTime()) daysAhead += 7;
  return new Date(at(daysAhead));
}

/** 日本時間の時（0〜23） */
export function jstHour(now: Date): number {
  return new Date(now.getTime() + JST_OFFSET_MS).getUTCHours();
}

/** 送ってよい時間帯か（start <= 時 < end） */
export function isWithinSendWindow(now: Date, startHour: number, endHour: number): boolean {
  const h = jstHour(now);
  return h >= startHour && h < endHour;
}

/** 在籍月数の区分（人数だけ出すときの内訳） */
export function tenureBucket(createdAt: Date | null, now: Date): string {
  if (!createdAt) return "unknown";
  const months = (now.getTime() - createdAt.getTime()) / (30 * DAY_MS);
  if (months < 1) return "lt_1m";
  if (months < 3) return "1_3m";
  if (months < 6) return "3_6m";
  if (months < 12) return "6_12m";
  return "12m_plus";
}

const JST_WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"] as const;

/** 日本時間の「12月11日（金）」（更新前の声かけに差し込む更新日。ロケールに頼らず +9時間で数える） */
export function jstMonthDayWeekdayLabel(at: Date): string {
  const shifted = new Date(at.getTime() + JST_OFFSET_MS);
  return `${shifted.getUTCMonth() + 1}月${shifted.getUTCDate()}日（${JST_WEEKDAYS[shifted.getUTCDay()]}）`;
}

/**
 * 日本時間の「2026年12月11日」（料金ページの次回更新日など）。メールの更新日と同じく +9時間で数える。
 * サーバーの時刻帯（Vercel は UTC）に左右されない。日付として読めなければ空文字
 */
export function jstYearMonthDayLabel(at: Date | string): string {
  const d = typeof at === "string" ? new Date(at) : at;
  if (!Number.isFinite(d.getTime())) return "";
  const shifted = new Date(d.getTime() + JST_OFFSET_MS);
  return `${shifted.getUTCFullYear()}年${shifted.getUTCMonth() + 1}月${shifted.getUTCDate()}日`;
}
