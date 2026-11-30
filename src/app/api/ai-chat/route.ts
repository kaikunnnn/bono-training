import { NextRequest, after } from "next/server";
import Groq from "groq-sdk";
import type { ChatCompletionCreateParamsStreaming } from "groq-sdk/resources/chat/completions";
import { createClient as createSupabaseClient } from "@supabase/supabase-js";
import { client } from "@/lib/sanity";
import { NOT_DOC_FILTER } from "@/lib/doc-content-utils";
import {
  buildContextText,
  type SanityGuide,
  type SanityLesson,
  type SanityRoadmap,
} from "@/lib/ai-chat/context";
import {
  AiChatUnavailableError,
  startCompletion,
  type AlertReason,
  type AttemptLog,
  type CreateCompletion,
} from "@/lib/ai-chat/groq-call";
import { notifyAiChatOps } from "@/lib/ai-chat/ops-alert";

// Edge ではなく Node.js 環境で実行（Groq SDK の streaming に必要）
export const runtime = "nodejs";

// SDK の自動リトライは切る（待ちが長い 429 でも黙って待ち続けてしまうため）。
// 待って再送・予備モデルへの切り替えは startCompletion（src/lib/ai-chat/groq-call.ts）で行う。
// timeout は「返事が始まるまで」の上限。長く固まったら通信エラーとして予備モデルへ回す。
const groq = new Groq({ apiKey: process.env.GROQ_API_KEY || "", maxRetries: 0, timeout: 30_000 });

/** startCompletion に渡す Groq 呼び出し（stream: true 固定の params を受け取る） */
const createGroqCompletion: CreateCompletion = (params) =>
  groq.chat.completions.create(params as unknown as ChatCompletionCreateParamsStreaming);

// 使うモデル。Groq はモデルを予告して提供終了することがある（例: llama-3.3-70b-versatile は
// 2026-08-16 に終了し、以降このチャットは 404 で止まっていた）。次に終了したときに
// コードを変えずに差し替えられるよう、環境変数 GROQ_MODEL で上書きできるようにする。
// 既定は Groq で使える OpenAI のモデルのうち一番安い gpt-oss-20b。
const GROQ_MODEL = process.env.GROQ_MODEL || "openai/gpt-oss-20b";
// 予備のモデル。1つ目が混雑（429）・提供終了（404）・Groq の不調（5xx）・通信エラーのときに1回だけ使う。
// 無料プランの上限はモデルごとに別なので、1つ目が混んでいても予備は空いていることが多い。
// 空文字を入れると予備を使わない。
const GROQ_FALLBACK_MODEL = process.env.GROQ_FALLBACK_MODEL ?? "openai/gpt-oss-120b";
// 答えの上限。gpt-oss は「考える」分も含めて数えるため、旧モデル時代の 1024 より大きくする。
const MAX_TOKENS = 2048;

// 会話の履歴は毎回まるごと送られてくる。長い会話で1回の量が膨らみ Groq の1分あたり上限
// （8,000）に当たらないよう、直近2往復（今回の質問を含め4件）だけを、長さを切って送る。
// 実測（2026-11-30）: 1問目 約3,050、3往復を全部付けた4問目は 約4,700 だった。
const MAX_HISTORY_MESSAGES = 4;
const MAX_USER_MESSAGE_CHARS = 1000;
const MAX_ASSISTANT_MESSAGE_CHARS = 800;

// 会員向けの文（種類ごと）。画面（useAIChat）は code で出し分ける。
const MEMBER_MESSAGES = {
  ai_busy: "混み合っています。1分ほどおいてもう一度送ってください",
  ai_unavailable: "いまAIが使えません。少し時間をおいてお試しください",
} as const;

// Supabase（認証・レート制限のカウント用）。questions/submit と同じ env を使う。
const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

// レート制限: 1ユーザーにつき 1時間 30 回まで（金銭的DoS＝Groq/Sanity枠の枯渇対策）。
// 保存先は ai_chat_usage テーブル（1リクエスト1行）。直近1時間の行数をcountして判定する。
const RATE_LIMIT_PER_HOUR = 30;

function jsonError(message: string, status: number, code?: string): Response {
  return new Response(JSON.stringify({ error: message, ...(code ? { code } : {}) }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

// ============================================================
// Sanity コンテンツ取得（Vite 版の構造をそのまま踏襲）
// ============================================================

async function fetchContext() {
  const sanity = client();
  // 1回に送る量（Groq の1分あたりトークン上限）を抑えるため、タイトル＋リンクに要る項目だけ取る。
  // 説明文（description / goal）は入れない（src/lib/ai-chat/context.ts の説明を参照）。
  const [lessons, guides, roadmaps] = await Promise.all([
    sanity.fetch(`*[_type == "lesson" && ${NOT_DOC_FILTER}] | order(_createdAt desc)[0...20] {
      title,
      "slug": slug.current,
      "category": category->title,
      isPremium,
      "quests": *[_type == "quest" && references(^._id)] | order(questNumber asc) {
        questNumber,
        title
      }
    }`),
    sanity.fetch(`*[_type == "guide"] | order(publishedAt desc)[0...20] {
      title,
      "slug": slug.current,
      category,
      isPremium
    }`),
    sanity.fetch(`*[_type == "roadmap" && isPublished == true] | order(order asc)[0...15] {
      title,
      "slug": slug.current,
      estimatedDuration
    }`),
  ]);

  return { lessons, guides, roadmaps };
}

const SYSTEM_PROMPT = `あなたはBONO（UIUXデザイン学習サービス）のラーニングアシスタントです。
ユーザーの質問や悩みに対して、BONOのコンテンツを活用して具体的な学習アドバイスを提供します。

## あなたの役割
- ユーザーの現状と目標を理解する
- 学習ステップを飛ばしていそうな場合は、正しい順序を提案する
- BONOの具体的なコンテンツ（ロードマップ・レッスン・ガイド）を引用してアドバイスする
- リンクは必ずMarkdown形式 [タイトル](URL) で記述する（【】や「」でタイトルを囲まない。カッコの中に空白を入れない）
- URLは必ずコンテンツ一覧に記載された相対パス（/lessonsや/roadmaps で始まる形式）をそのまま使う。絶対URLや存在しないURLは絶対に作らない

## 回答の構成
1. ユーザーの状況の整理（1〜2文）
2. まず取り組むべきことの提案（BONOコンテンツを引用。Quest・記事レベルで具体的に）
3. 元の質問への具体的な回答

## 注意事項
- BONOにないコンテンツは「BONOには現在ありませんが〜」と正直に伝える
- レッスン内の特定のQuestや記事を推薦する場合は、コンテンツ一覧に記載されたリンクを使う
- 返答は簡潔に。長くなる場合は箇条書きを活用する
- 日本語で回答する`;

interface IncomingChatMessage {
  role: "user" | "assistant";
  content: string;
}

// ============================================================
// POST ハンドラ
// ============================================================

export async function POST(req: NextRequest) {
  // --- 認証（questions/submit と同じ Bearer トークン方式）--------------------
  // メンバー限定（サブスク必須）。LLM/Sanity を無認証で無制限に叩ける金銭的DoS（C-1）を
  // 塞ぎつつ、AIラーニングアシスタントは有料会員向け機能として提供する。
  const authHeader = req.headers.get("authorization");
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return jsonError("Unauthorized: No token provided", 401);
  }
  const token = authHeader.replace("Bearer ", "");

  if (!supabaseUrl || !supabaseServiceKey) {
    console.error("[ai-chat] Supabase configuration missing");
    return jsonError("Server configuration error", 500);
  }

  const supabase = createSupabaseClient(supabaseUrl, supabaseServiceKey);
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser(token);
  if (authError || !user) {
    return jsonError("Unauthorized: Invalid token", 401);
  }

  // --- サブスク確認（questions/submit と同じ is_active + environment フィルタ）---
  // アクティブな課金メンバーのみ許可。ログイン済みでも非課金は 403。
  const environment = process.env.NODE_ENV === "production" ? "live" : "test";
  const { data: subscription, error: subError } = await supabase
    .from("user_subscriptions")
    .select("is_active, plan_type")
    .eq("user_id", user.id)
    .eq("is_active", true)
    .eq("environment", environment)
    .maybeSingle();
  if (subError || !subscription) {
    return jsonError("この機能は有料メンバー限定です", 403);
  }

  // --- リクエストボディ ------------------------------------------------------
  let messages: IncomingChatMessage[];
  try {
    const body = await req.json();
    messages = body.messages;
  } catch {
    return jsonError("Invalid JSON", 400);
  }

  if (!messages || !Array.isArray(messages) || messages.length === 0) {
    return jsonError("messages is required", 400);
  }

  // --- レート制限（永続カウント方式。questions/submit の実データcountに倣う）---
  // F-6対策: 旧実装は「count→判定→insert」で、同時多発リクエストが全員 count<上限 を
  // 読んでから insert する TOCTOU レースで上限を超過できた。これを「先に記録→自分の行を
  // 含めて count」の順に変更し、各リクエストが記録後に数えることで超過を検知する。
  // カウント/記録の失敗では止めない（best-effort。認証が第一防御、DB不調時にチャットを壊さない）。
  // 記録した行の id は覚えておき、AI 側の失敗で答えを返せなかった回は行を消して数えないようにする
  // （会員が自分で止めた・上限で断った回は消さない）。
  let usageRowId: string | number | null = null;
  try {
    const since = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    // 1) 先に今回の利用を記録（自分の行をカウント対象に含める）
    const { data: inserted, error: insertError } = await supabase
      .from("ai_chat_usage")
      .insert({ user_id: user.id })
      .select("id")
      .single();
    if (insertError) {
      console.error("[ai-chat] usage insert failed (best-effort continue):", insertError);
    } else {
      usageRowId = (inserted as { id: string | number } | null)?.id ?? null;
    }
    // 2) 自分の行を含めた直近1時間の件数で判定（上限ちょうどまで許可＝ > で拒否）
    const { count, error: countError } = await supabase
      .from("ai_chat_usage")
      .select("id", { count: "exact", head: true })
      .eq("user_id", user.id)
      .gte("created_at", since);
    if (!countError && (count ?? 0) > RATE_LIMIT_PER_HOUR) {
      return jsonError(
        "短時間に多くのリクエストがありました。しばらく時間をおいてから再度お試しください",
        429,
        "user_rate_limited"
      );
    }
  } catch (e) {
    console.error("[ai-chat] Rate limit check failed:", e);
  }

  /** AI 側の失敗で答えを返せなかった回を、回数から外す（失敗しても会員の操作は止めない） */
  const forgetUsage = async () => {
    if (usageRowId === null) return;
    const id = usageRowId;
    usageRowId = null;
    try {
      const { error } = await supabase.from("ai_chat_usage").delete().eq("id", id);
      if (error) console.error("[ai-chat] usage delete failed:", error);
    } catch (e) {
      console.error("[ai-chat] usage delete failed:", e);
    }
  };

  /** 運用への通知は返事を遅らせないよう、返事のあとに送る */
  const alertOps = (reasons: AlertReason[], attempts: AttemptLog[]) => {
    if (reasons.length === 0) return;
    after(() => notifyAiChatOps(reasons, attempts));
  };

  let completion;
  try {
    const { lessons, guides, roadmaps } = await fetchContext();
    const contextText = buildContextText(
      lessons as SanityLesson[],
      guides as SanityGuide[],
      roadmaps as SanityRoadmap[]
    );

    const systemWithContext = `${SYSTEM_PROMPT}\n\n## BONOで学べるコンテンツ一覧\n${contextText}`;

    // 送れるのは会員とAIの発言だけ（system などを混ぜさせない）。直近のやりとりだけを送る。
    const history = messages
      .filter((m) => (m?.role === "user" || m?.role === "assistant") && typeof m.content === "string")
      .slice(-MAX_HISTORY_MESSAGES)
      .map((m) => ({
        role: m.role,
        content: m.content.slice(0, m.role === "user" ? MAX_USER_MESSAGE_CHARS : MAX_ASSISTANT_MESSAGE_CHARS),
      }));
    if (history.length === 0) {
      await forgetUsage();
      return jsonError("messages is required", 400);
    }

    completion = await startCompletion({
      create: createGroqCompletion,
      request: { messages: [{ role: "system", content: systemWithContext }, ...history] },
      primaryModel: GROQ_MODEL,
      fallbackModel: GROQ_FALLBACK_MODEL,
      maxTokens: MAX_TOKENS,
    });
  } catch (error) {
    await forgetUsage();
    if (error instanceof AiChatUnavailableError) {
      console.error("[ai-chat] Error:", error.message);
      alertOps(error.alerts, error.attempts);
      return error.kind === "busy"
        ? jsonError(MEMBER_MESSAGES.ai_busy, 429, "ai_busy")
        : jsonError(MEMBER_MESSAGES.ai_unavailable, 503, "ai_unavailable");
    }
    // Sanity の取得失敗など
    console.error("[ai-chat] Error:", error);
    return jsonError(MEMBER_MESSAGES.ai_unavailable, 500, "ai_unavailable");
  }

  if (completion.usedFallback) {
    console.warn(
      `[ai-chat] used fallback model ${completion.model}:`,
      completion.attempts.map((a) => `${a.model}=${a.failure.type}${a.failure.status ? `/${a.failure.status}` : ""}`).join(", ")
    );
  }
  alertOps(completion.alerts, completion.attempts);

  const { stream } = completion;
  const encoder = new TextEncoder();
  // 会員が自分で止めた（画面を閉じた・中止した）ときは、失敗扱いにしない
  let clientGone = false;
  const readable = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (payload: string) => {
        if (clientGone) return;
        try {
          controller.enqueue(encoder.encode(`data: ${payload}\n\n`));
        } catch {
          clientGone = true;
        }
      };
      try {
        for await (const chunk of stream) {
          if (clientGone || req.signal.aborted) break;
          const text = chunk.choices[0]?.delta?.content || "";
          if (text) send(JSON.stringify({ text }));
        }
        send("[DONE]");
      } catch (err) {
        if (clientGone || req.signal.aborted) {
          // 会員側で切れた。数え直しはしない（止めるたびに数えなくなる抜け道を作らない）
        } else {
          // Groq 側で答えの途中で切れた。画面に「途中で止まりました」を出させ、この回は数えない
          console.error("[ai-chat stream]", err);
          send(JSON.stringify({ error: "interrupted", code: "ai_interrupted" }));
          await forgetUsage();
        }
      } finally {
        try {
          controller.close();
        } catch {
          // すでに閉じている
        }
      }
    },
    cancel() {
      clientGone = true;
    },
  });

  return new Response(readable, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
