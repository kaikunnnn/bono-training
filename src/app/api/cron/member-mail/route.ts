// src/app/api/cron/member-mail/route.ts
// 会員メール（#264 スライス1）の送る処理。Vercel Cron（月曜・火曜の 8:00 / 9:00 / 10:00 JST。1回で送り切れない分を次の回で送る）と、
// 手動の実行（同じ CRON_SECRET）から GET で叩く。?run= は cron の区別用で、処理には使わない。
//
// 常設の文面（327-D〜。入会2日後の朝の「はじめの案内」など）は毎朝 8:00 JST に選んで送る:
// - 月曜・火曜は上の run=8 / 9 の回が、1回分の文面と一緒に扱う。同じ回の中で常設の文面の行を先に送る
//   （weekly の行が多くて時間・1日の上限を使い切っても、入会2日後の朝の1通を後回しにしない）
// - 水曜〜日曜は ?only=standing の回（vercel.json。8:00 と、送り残しを救う 9:00）。常設の文面だけを選び、常設の文面の行だけを送る
//   （週1回のメルマガの残りを平日に送ったり、承認の遅れた号を週の途中に書き出したりしない＝今の weekly の動きを変えない）
// 水曜の 8:00 / 9:00 / 10:00 は ?only=standing&news=1 の回（#366）。常設の文面に加えて、お知らせ（news）の文面を拾い、
//   news の行だけを送る（月〜水の3日で送り切るため。weekly の行・号は水曜には扱わない＝今の weekly の動きを変えない）。
//   1日80通×3日＝240通。課金中の会員 173人（2026-12-01）＋常設の文面（1日数通）を送り切れる（テスト: cron-route.test.ts）。
//   7日の窓（store.ts の DUE_WINDOW_MS）: 月曜 8:00 に送り始める号は、その週の月〜水のどの回でも拾える
// 1日の通数は member_mail_settings.daily_limit（既定80）で止まる（264 決定: Resend 無料枠のため2日に分けて送る）。
// 対象が 上限×2 を超えると火曜に送り切れず、次の月曜の回で残りが送られる。その前に上限の見直しが要る。
// 既存 cron と同じ型（CRON_SECRET の Bearer 検証・fail-closed / force-dynamic）。
//
// やること:
// 1. 送り始めてよい文面（scheduled_at <= 今）ごとに、スイッチに合わせて対象を選ぶ
//    （人数だけ → 人数を記録して運用 Slack へ / オーナーだけ・全員 → 送信の記録に書く）
//    1回分の文面は「全員に送る許可」（release_version。#366）がある文面だけを拾う。全員分の書き出しも許可した今の版だけ。
//    許可の前の実物の確認は /api/member-mail/owner-preview（オーナーにだけすぐ送る）で行う
// 2. 常設の文面ごとに、今日が送る日の人を選ぶ（1つめと別に失敗を受け止め、weekly を巻き込まない）
// 3. 送信の記録から1回分（数十人・1日の上限・8〜21時）を送る
// 4. メールを送り終えたら、残りの時間で、送れた常設の文面の分の Slack DM を送る（#327-H。残りが15秒未満なら次の回へ）
// 返す JSON は件数だけ（個人情報なし）。

import { NextRequest, NextResponse } from "next/server";
import { prepareCampaign, runSendBatch, type MailDeps, type PrepareResult } from "@/lib/member-mail/process";
import { createMailDeps } from "@/lib/member-mail/runtime";
import { runSlackDmBatch } from "@/lib/member-mail/slack-dm";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** 1通の処理中に締め切りを超えても60秒に収まるよう、新しい1通に着手するのはここまで */
const SEND_BUDGET_MS = 45_000;

export async function GET(request: NextRequest) {
  const startedAt = Date.now();
  const cronSecret = process.env.CRON_SECRET;
  const authHeader = request.headers.get("authorization");
  if (!cronSecret || authHeader !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const deps = createMailDeps();
  if (!deps) return NextResponse.json({ skipped: "not_configured" });
  const standingOnly = request.nextUrl.searchParams.get("only") === "standing";
  // 水曜の回だけ: お知らせ（news）も扱う
  const withNews = standingOnly && request.nextUrl.searchParams.get("news") === "1";

  try {
    const prepared: PreparedItem[] = [];
    if (!standingOnly || withNews) {
      const campaigns = await deps.store.listDueCampaigns(deps.now());
      for (const campaign of campaigns) {
        if (standingOnly && campaign.kind !== "news") continue;
        prepared.push(describe(campaign.id, await prepareCampaign(deps, campaign)));
      }
    }
    const standing = await prepareStanding(deps, prepared);
    // 対象の書き出しに使った時間を差し引いて、maxDuration（60秒）に収める
    const timeBudgetMs = SEND_BUDGET_MS - (Date.now() - startedAt);
    let batch: unknown;
    let standingBatch: unknown;
    if (!deps.mail) batch = { skippedReason: "mail_not_configured" };
    else if (standingOnly) {
      batch =
        standing.campaignIds === null
          ? { skippedReason: "standing_unavailable" }
          : await runSendBatch(deps, { timeBudgetMs, campaignIds: standing.campaignIds });
      // 水曜: 常設の文面のあとに、news の行だけを送る
      if (withNews) {
        standingBatch = batch;
        batch = await runSendBatch(deps, { timeBudgetMs: SEND_BUDGET_MS - (Date.now() - startedAt), kinds: ["news"] });
      }
    } else {
      // 常設の文面の行を先に送り、残りの時間で weekly などを送る
      if (standing.campaignIds && standing.campaignIds.length > 0) {
        standingBatch = await runSendBatch(deps, { timeBudgetMs, campaignIds: standing.campaignIds });
      }
      batch = await runSendBatch(deps, { timeBudgetMs: SEND_BUDGET_MS - (Date.now() - startedAt) });
    }
    // Slack の DM はメールの送信が終わってから（メールの時間・上限を使わない）。失敗してもメールの結果は返す
    const slackDm = await runSlackDmBatch(deps, { timeBudgetMs: SEND_BUDGET_MS - (Date.now() - startedAt) });
    return NextResponse.json({ prepared, standingBatch, batch, slackDm });
  } catch (error) {
    console.error("[member-mail] cron failed:", error instanceof Error ? error.message : "unknown");
    return NextResponse.json({ error: "member_mail_failed" }, { status: 500 });
  }
}

type PreparedItem = { campaignId: string; outcome: PrepareResult["outcome"] | "error"; detail?: unknown };

function describe(campaignId: string, result: PrepareResult): PreparedItem {
  return {
    campaignId,
    outcome: result.outcome,
    detail:
      result.outcome === "counted"
        ? result.count
        : result.outcome === "enqueued"
          ? { audience: result.audience, inserted: result.inserted }
          : result.outcome === "blocked"
            ? result.reason
            : undefined,
  };
}

/**
 * 常設の文面を選ぶ。失敗しても weekly の送信は続ける（例: マイグレーション前で standing_key の列が無い）。
 * 返す campaignIds は、常設の文面だけを送るときの絞り込み。読めなかったら null。
 */
async function prepareStanding(deps: MailDeps, prepared: PreparedItem[]): Promise<{ campaignIds: string[] | null }> {
  let campaigns;
  try {
    campaigns = await deps.store.listStandingCampaigns(deps.now());
  } catch (error) {
    console.error("[member-mail] standing list failed:", error instanceof Error ? error.message : "unknown");
    return { campaignIds: null };
  }
  for (const campaign of campaigns) {
    try {
      prepared.push(describe(campaign.id, await prepareCampaign(deps, campaign)));
    } catch (error) {
      console.error("[member-mail] standing prepare failed:", error instanceof Error ? error.message : "unknown");
      prepared.push({ campaignId: campaign.id, outcome: "error" });
    }
  }
  return { campaignIds: campaigns.map((c) => c.id) };
}
