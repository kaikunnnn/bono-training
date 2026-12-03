import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import {
  buildAcquisitionTouchRow,
  normalizeTouchPayload,
} from "@/lib/acquisition/acquisition-utils";
import { insertAcquisitionTouch } from "@/lib/acquisition/store";

/**
 * 決済ボタンを押したときの経路（最初に来た経路・直前に来た経路）を記録する（rebono #378）。
 *
 * - だれの行かはサーバーのセッションで決める（ブラウザから user_id は受け取らない）。未ログインは記録しない
 * - 決済そのもの（create-checkout）とは別の呼び出し。ブラウザは待たない（sendBeacon）
 * - 同じ人の10分以内の2回目は書かない（store.ts）
 */
export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    const text = await req.text();
    if (text.length > 4000) return new NextResponse(null, { status: 413 });
    body = JSON.parse(text);
  } catch {
    return new NextResponse(null, { status: 400 });
  }

  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return new NextResponse(null, { status: 204 });

    const payload = normalizeTouchPayload(body);
    await insertAcquisitionTouch(
      buildAcquisitionTouchRow(user.id, "checkout_start", { ...payload, attemptId: null })
    );
  } catch {
    // 記録の失敗は無視（決済には関係しない）
  }
  return new NextResponse(null, { status: 204 });
}
