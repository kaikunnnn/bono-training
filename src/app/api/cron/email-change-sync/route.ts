// src/app/api/cron/email-change-sync/route.ts
// 会員のメールアドレス変更（#388）の毎日の後始末。Vercel Cron から GET で叩かれる。
// 既存 cron と同じ型（CRON_SECRET の Bearer 検証・fail-closed / force-dynamic）。
//
// やること:
// 1. Stripe の顧客メールを合わせ残している会員を、Edge Function sync-customer-email でやり直す
// 2. 変えた会員（旧 → 新）と、まだ合わせられていない会員を、カイクンの DM に知らせる
//    （DM が未設定・送れないときは、運用チャンネルに件数だけ。アドレスは出さない。
//      会員向けの SLACK_WEBHOOK_URL には送らない）
// 返す JSON は件数だけ（個人情報なし）。

import { NextRequest, NextResponse } from "next/server";
import { runPendingStripeEmailSync } from "@/lib/services/stripe-email-sync";
import {
  listUnnotifiedEmailChanges,
  listUnsyncedEmailChanges,
  markOwnerNotified,
} from "@/lib/email-change-store";
import { renderEmailChangeDm, renderEmailChangeOps, staleUnsynced } from "@/lib/email-change-report";
import { ownerDmWebhookUrl } from "@/lib/member-mail/ops-alert";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function post(url: string, text: string): Promise<boolean> {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
      signal: AbortSignal.timeout(5_000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function GET(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  const authHeader = request.headers.get("authorization");
  if (!cronSecret || authHeader !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const sync = await runPendingStripeEmailSync();
  if (!sync.ok) console.error("[email-change-sync] sync failed:", sync.message);

  const [changed, unsyncedAll] = await Promise.all([listUnnotifiedEmailChanges(), listUnsyncedEmailChanges()]);
  if (changed === null || unsyncedAll === null) {
    // 表がまだ無い（移行前）か読めない
    return NextResponse.json({ skipped: "events_unavailable", sync: sync.ok ? "ok" : "failed" });
  }
  const unsynced = staleUnsynced(unsyncedAll, new Date());
  // 同期そのものが失敗していて、合わせ残しがまだ数えられないときも知らせる
  const syncBroken = !sync.ok && unsyncedAll.length > 0;
  const toReportUnsynced = syncBroken ? unsyncedAll : unsynced;

  let notified = "none";
  const dm = renderEmailChangeDm(changed, toReportUnsynced);
  if (dm) {
    const dmUrl = ownerDmWebhookUrl();
    if (dmUrl && (await post(dmUrl, dm))) {
      await markOwnerNotified(changed.map((r) => r.id));
      notified = "owner_dm";
    } else {
      // アドレスは出さず件数だけ。変えた会員の報告は、DM に届くまで毎日出し続ける（印を付けない）
      const ops = process.env.SLACK_OPS_WEBHOOK_URL;
      const text = renderEmailChangeOps(changed.length, toReportUnsynced.length);
      if (ops && text && (await post(ops, text))) notified = "ops_counts_only";
      else notified = "not_delivered";
    }
  }

  return NextResponse.json({
    sync: sync.ok ? "ok" : "failed",
    processed: sync.ok ? sync.processed : 0,
    sync_failed: sync.ok ? sync.failed : null,
    changed: changed.length,
    unsynced: toReportUnsynced.length,
    notified,
  });
}
