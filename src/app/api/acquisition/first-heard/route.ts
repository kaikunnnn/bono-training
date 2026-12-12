import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import {
  normalizeFirstHeardAnswer,
  normalizeOptionOrder,
} from "@/lib/acquisition/first-heard-utils";
import {
  claimFirstHeardQuestion,
  saveFirstHeardAnswer,
} from "@/lib/acquisition/first-heard-store";

/**
 * 入会直後の画面の「BONOを最初に知ったのはどこですか」（rebono issue #389）。
 *
 * - { action: "claim", order }  … 出してよいかを聞く。初めての人だけ行を作り { show: true } を返す
 * - { action: "answer", answer } … 選んだ答えを入れる
 *
 * だれの行かはサーバーのセッションで決める（ブラウザから user_id は受け取らない）。
 * 有効な課金がある人だけ（既存会員が直接このページを開いた分を混ぜない）。
 * 失敗しても例外は返さない（{ show: false } / 204）。
 */
export async function POST(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    const text = await req.text();
    if (text.length > 2000) return new NextResponse(null, { status: 413 });
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== "object") return new NextResponse(null, { status: 400 });
    body = parsed as Record<string, unknown>;
  } catch {
    return new NextResponse(null, { status: 400 });
  }

  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return NextResponse.json({ show: false });

    if (body.action === "claim") {
      const order = normalizeOptionOrder(body.order);
      if (!order) return NextResponse.json({ show: false });

      const environment = process.env.NODE_ENV === "production" ? "live" : "test";
      const { data: sub } = await supabase
        .from("user_subscriptions")
        .select("is_active")
        .eq("user_id", user.id)
        .eq("environment", environment)
        .eq("is_active", true)
        .maybeSingle();
      if (!sub) return NextResponse.json({ show: false });

      const show = await claimFirstHeardQuestion(user.id, order);
      return NextResponse.json({ show });
    }

    if (body.action === "answer") {
      const answer = normalizeFirstHeardAnswer(body.answer);
      if (!answer) return new NextResponse(null, { status: 400 });
      await saveFirstHeardAnswer(user.id, answer);
      return new NextResponse(null, { status: 204 });
    }
  } catch {
    // 記録の失敗は無視（入会直後の画面には関係しない）
  }
  return NextResponse.json({ show: false });
}
