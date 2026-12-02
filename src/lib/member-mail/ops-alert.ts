import "server-only";
import { reasonLabel } from "./member-labels";

/**
 * 会員メール（#264）の運用通知（327-J で、カイクンの DM に名前つきで出す形にした）。
 *
 * 宛先:
 *   1. SLACK_OWNER_DM_WEBHOOK_URL（カイクンの DM。毎朝の健康チェックと同じ置き場）… 名前つき（people）で出す
 *   2. 1 が未設定・送れなかったとき SLACK_OPS_WEBHOOK_URL … 名前（people）を落として、件数だけ出す
 *      （止めた・失敗の知らせを消さないため。名前は DM 以外に出さない）
 *      ただし定例の報告（routine）はここに出さない（DM だけ）
 * ★メンバー向けの SLACK_WEBHOOK_URL には絶対にフォールバックしない（質問chへの誤爆防止）。
 * ★ログ（console）には名前・アドレスを出さない（件数だけ）。
 * ★呼び出し側（Resend の webhook など）が try で囲んでいないので、この関数は例外を投げない。
 */

export interface MailOpsPeople {
  /** 見出し（固定文言。例: 「送るとしたら」） */
  heading: string;
  /** 1人1行（名前・理由など）。DM にだけ出す */
  lines: string[];
}

export interface MailOpsAlert {
  /** 見出し（固定文言） */
  title: string;
  /** 例: { sent: 80, needs_review: 1 } */
  counts: Record<string, number>;
  /** 補足（固定文言のみ。個人情報を入れない） */
  note?: string;
  /** 誰に送った・送らなかったか（名前入り）。カイクンの DM にだけ出す */
  people?: MailOpsPeople[];
  /**
   * 毎日の定例の報告（数えた・送る準備をした・問題なく送れた）。カイクンの DM にだけ出し、
   * DM が未設定・送れなかったときも運用チャンネルには出さない（毎朝届いてうるさいため。2026-12-03 オーナー）
   */
  routine?: boolean;
}

export type NotifyMailOps = (alert: MailOpsAlert) => Promise<void>;

/** 件数のキー → 普通の言葉（無いキーはそのまま出す） */
const COUNT_LABELS: Record<string, string> = {
  candidates: "今日が送る日の人",
  will_send: "送る（送るとしたら）",
  queued: "送る準備をした",
  cancel_scheduled: "うち解約予定の人",
  sent: "送った",
  skipped: "送らなかった（直前の見直し）",
  needs_review: "送れたか分からない（確認が必要）",
  failed: "送れなかった",
  failed_stop: "送れなかった（設定の誤りで止めた）",
  throttled: "送る速さ・1日の上限で待ち",
  blocked: "文面が承認されていない",
  error: "途中でエラー",
  paused: "スイッチが下がっていて待ち",
  not_claimed: "ほかの実行が処理中",
  not_configured: "送る設定がまだ",
  slack_candidates: "Slack の DM: 今日が送る日の人",
  slack_will_send: "Slack の DM: 送るとしたら",
  slack_not_configured: "Slack の DM: 送る設定がまだ",
  slack_unavailable: "Slack の DM: 人数を読めなかった",
};

/** 件数の行の言葉と単位。知らないキー（理由コードなど）は「件」でそのまま出す */
function countLine(key: string, n: number): string {
  if (COUNT_LABELS[key]) return `${COUNT_LABELS[key]}: ${n}人`;
  if (key.startsWith("excluded_")) return `送らない: ${reasonLabel(key.slice("excluded_".length))}: ${n}人`;
  return `${reasonLabel(key)}: ${n}件`;
}

/** 通知の文面を作る（純粋関数）。withPeople が false なら名前の欄を出さない */
export function renderMailOpsText(alert: MailOpsAlert, opts: { withPeople: boolean }): string {
  const lines = Object.entries(alert.counts)
    .filter(([, n]) => Number.isFinite(n) && n !== 0)
    .map(([key, n]) => `• ${countLine(key, n)}`);
  const parts = [`:email: *会員メール* ── ${alert.title}`];
  if (lines.length > 0) parts.push(lines.join("\n"));
  if (opts.withPeople) {
    for (const p of alert.people ?? []) {
      if (p.lines.length === 0) continue;
      parts.push(`*${p.heading}*\n${p.lines.map((l) => `・${l}`).join("\n")}`);
    }
  }
  if (alert.note) parts.push(alert.note);
  return parts.join("\n\n");
}

/** DM が落ちた日に、通知ごとに待たないための間隔（失敗したらしばらく DM を飛ばして運用チャンネルへ） */
const OWNER_DM_COOLDOWN_MS = 10 * 60 * 1000;
let ownerDmFailedAt = 0;

/**
 * カイクンの DM の宛先。会員向け（SLACK_WEBHOOK_URL）・運用チャンネル（SLACK_OPS_WEBHOOK_URL）と同じ値なら、
 * 貼り間違いとみなして使わない（名前をそちらに出さないため）
 */
export function ownerDmWebhookUrl(): string | null {
  const url = (process.env.SLACK_OWNER_DM_WEBHOOK_URL ?? "").trim();
  if (!url) return null;
  const others = [process.env.SLACK_WEBHOOK_URL, process.env.SLACK_OPS_WEBHOOK_URL].map((v) => (v ?? "").trim());
  if (others.includes(url)) {
    console.warn("[member-mail] SLACK_OWNER_DM_WEBHOOK_URL is the same as a channel webhook; ignoring");
    return null;
  }
  return url;
}

async function post(url: string, text: string, timeoutMs = 5_000): Promise<boolean> {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
      // 応答が無くても cron の実行時間（60秒）を食いつぶさないように
      signal: AbortSignal.timeout(timeoutMs),
    });
    return res.ok;
  } catch (error) {
    console.error("[member-mail] failed to send ops alert:", error instanceof Error ? error.message : "unknown");
    return false;
  }
}

export const notifyMailOps: NotifyMailOps = async (alert) => {
  try {
    const hasCounts = Object.values(alert.counts).some((n) => Number.isFinite(n));
    if (!hasCounts) return;
    const ownerDm = ownerDmWebhookUrl();
    if (ownerDm && Date.now() - ownerDmFailedAt >= OWNER_DM_COOLDOWN_MS) {
      if (await post(ownerDm, renderMailOpsText(alert, { withPeople: true }), 3_000)) return;
      ownerDmFailedAt = Date.now();
    }
    if (alert.routine) {
      console.warn("[member-mail] routine report not delivered to owner DM; skipping channel", alert.counts);
      return;
    }

    const ops = process.env.SLACK_OPS_WEBHOOK_URL;
    if (!ops) {
      console.warn("[member-mail] no Slack webhook configured, skipping ops alert", alert.counts);
      return;
    }
    const note = ownerDm ? "（カイクンの DM に送れなかったため、名前を外してこちらに出しています）" : "";
    await post(ops, renderMailOpsText({ ...alert, note: [alert.note, note].filter(Boolean).join("") }, { withPeople: false }));
  } catch {
    console.error("[member-mail] ops alert failed");
  }
};
