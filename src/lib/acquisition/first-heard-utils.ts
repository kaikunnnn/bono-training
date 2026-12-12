/**
 * 「BONOを最初に知ったのはどこですか」（rebono issue #389 / 項目59）の選択肢と値の検証。
 * 純粋関数・定数だけ（どこからでも import 可）。
 * テーブル: supabase/migrations/20261212000000_create_first_heard_answers.sql
 */

export const FIRST_HEARD_OPTIONS = [
  { key: "youtube", label: "YouTube" },
  { key: "search", label: "Googleなどの検索" },
  { key: "x", label: "X" },
  { key: "note", label: "note" },
  { key: "acquaintance", label: "知り合い・職場の人から" },
  { key: "ai", label: "ChatGPTなどのAI" },
  { key: "other", label: "覚えていない・そのほか" },
] as const;

export type FirstHeardAnswer = (typeof FIRST_HEARD_OPTIONS)[number]["key"];

const KEYS: readonly string[] = FIRST_HEARD_OPTIONS.map((o) => o.key);

/** 並びを変えずに常に最後に置く選択肢 */
export const FIRST_HEARD_LAST: FirstHeardAnswer = "other";

/** 質問を出してから答えを受け付ける時間（出した画面の中で選ぶ・選び直す分だけ） */
export const FIRST_HEARD_ANSWER_WINDOW_MS = 2 * 60 * 60 * 1000;

export function normalizeFirstHeardAnswer(value: unknown): FirstHeardAnswer | null {
  return typeof value === "string" && KEYS.includes(value) ? (value as FirstHeardAnswer) : null;
}

/** 出した並び（7つのキーの並べ替え・重複なし）として正しいときだけ返す */
export function normalizeOptionOrder(value: unknown): FirstHeardAnswer[] | null {
  if (!Array.isArray(value) || value.length !== KEYS.length) return null;
  const seen = new Set<string>();
  for (const v of value) {
    if (typeof v !== "string" || !KEYS.includes(v) || seen.has(v)) return null;
    seen.add(v);
  }
  return value as FirstHeardAnswer[];
}

/**
 * 人ごとの並び: 「覚えていない・そのほか」以外の6つをシャッフルし、最後に「覚えていない・そのほか」。
 * random は差し替え可能（テスト用）。
 */
export function shuffledFirstHeardOrder(random: () => number = Math.random): FirstHeardAnswer[] {
  const head = FIRST_HEARD_OPTIONS.map((o) => o.key).filter((k) => k !== FIRST_HEARD_LAST);
  for (let i = head.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [head[i], head[j]] = [head[j], head[i]];
  }
  return [...head, FIRST_HEARD_LAST];
}

export function firstHeardLabel(key: FirstHeardAnswer): string {
  return FIRST_HEARD_OPTIONS.find((o) => o.key === key)?.label ?? key;
}
