// src/app/api/member-mail/owner-preview/route.ts
// 1回分の文面（news など）の実物を、オーナー（member_mail_settings.owner_user_ids）にだけ、すぐメールで送る（#366 スライス1）。
//
// 使い方（手動だけ。cron には入れない）:
//   curl -X POST -H "Authorization: Bearer $CRON_SECRET" "https://www.bo-no.design/api/member-mail/owner-preview?campaign=<member_mail_campaigns.id>"
//
// - 「見るための承認」（member_mail_approve_campaign）をした版だけ。「全員に送る許可」（member_mail_release_campaign）は要らない
// - その文面の、今の版の、オーナー確認用の行だけを書き出して送る。全員分の行・ほかの文面の待ち行列には触れない
// - 全体のスイッチが off（迷惑報告での自動停止を含む）なら送らない。count（人数だけ）なら送る。種類ごとのスイッチは見ない
//   （理由は src/lib/member-mail/process.ts の sendOwnerPreview）
// - 常設の文面（standing_key あり）は対象外（文面ごとのスイッチ standing_mode を owner にして確かめる今の決まりのまま）
// 返す JSON は件数だけ（個人情報なし）。

import { NextRequest, NextResponse } from "next/server";
import { sendOwnerPreview } from "@/lib/member-mail/process";
import { createMailDeps } from "@/lib/member-mail/runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret || request.headers.get("authorization") !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const campaignId = request.nextUrl.searchParams.get("campaign") ?? "";
  if (!UUID_RE.test(campaignId)) return NextResponse.json({ error: "invalid_campaign" }, { status: 400 });

  const deps = createMailDeps();
  if (!deps) return NextResponse.json({ skipped: "not_configured" });
  try {
    return NextResponse.json(await sendOwnerPreview(deps, campaignId));
  } catch (error) {
    console.error("[member-mail] owner preview failed:", error instanceof Error ? error.message : "unknown");
    return NextResponse.json({ error: "owner_preview_failed" }, { status: 500 });
  }
}
