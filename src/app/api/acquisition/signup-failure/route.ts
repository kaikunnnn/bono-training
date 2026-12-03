import { NextRequest, NextResponse } from "next/server";
import {
  normalizeAttemptId,
  normalizeSignupFailureReason,
} from "@/lib/acquisition/acquisition-utils";
import { insertSignupFailure } from "@/lib/acquisition/store";

/**
 * ブラウザで止まった登録の失敗（文字数・メール形式・通信失敗）を DB に数える（rebono #378）。
 *
 * - 未ログインで呼ばれる。受け付けるのは決まった理由・試行番号・プランの有無だけ（メールは受け取らない）
 * - 乱用対策: 直近1時間の行数の上限・同じ試行と理由は1行（store.ts）
 * - 記録できなくても 204 を返す（ブラウザ側は結果を見ない）
 */
export async function POST(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    const text = await req.text();
    if (text.length > 1000) return new NextResponse(null, { status: 413 });
    body = JSON.parse(text);
  } catch {
    return new NextResponse(null, { status: 400 });
  }
  const reason = normalizeSignupFailureReason(body?.reason);
  if (!reason) return new NextResponse(null, { status: 400 });

  await insertSignupFailure({
    reason,
    stage: "browser",
    attemptId: normalizeAttemptId(body.attemptId),
    hasPlan: body.hasPlan === true,
  });
  return new NextResponse(null, { status: 204 });
}
