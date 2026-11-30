import { NextRequest } from "next/server";
import Groq from "groq-sdk";
import { createClient as createSupabaseClient } from "@supabase/supabase-js";
import { client } from "@/lib/sanity";
import { NOT_DOC_FILTER } from "@/lib/doc-content-utils";

// Edge ではなく Node.js 環境で実行（Groq SDK の streaming に必要）
export const runtime = "nodejs";

const groq = new Groq({ apiKey: process.env.GROQ_API_KEY || "" });

// 使うモデル。Groq はモデルを予告して提供終了することがある（例: llama-3.3-70b-versatile は
// 2026-08-16 に終了し、以降このチャットは 404 で止まっていた）。次に終了したときに
// コードを変えずに差し替えられるよう、環境変数 GROQ_MODEL で上書きできるようにする。
// 既定は Groq で使える OpenAI のモデルのうち一番安い gpt-oss-20b。
const GROQ_MODEL = process.env.GROQ_MODEL || "openai/gpt-oss-20b";
// reasoning_effort は考えるモデル（gpt-oss）だけが受け付ける。他のモデルに送ると 400 になるので付け分ける。
const IS_REASONING_MODEL = GROQ_MODEL.startsWith("openai/gpt-oss");
// 答えの上限。gpt-oss は「考える」分も含めて数えるため、旧モデル時代の 1024 より大きくする。
const MAX_TOKENS = 2048;

// Supabase（認証・レート制限のカウント用）。questions/submit と同じ env を使う。
const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

// レート制限: 1ユーザーにつき 1時間 30 回まで（金銭的DoS＝Groq/Sanity枠の枯渇対策）。
// 保存先は ai_chat_usage テーブル（1リクエスト1行）。直近1時間の行数をcountして判定する。
const RATE_LIMIT_PER_HOUR = 30;

function jsonError(message: string, status: number): Response {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

// ============================================================
// Sanity コンテンツ取得（Vite 版の構造をそのまま踏襲）
// ============================================================

async function fetchContext() {
  const sanity = client();
  // Groq の payload 制限（413）回避のため取得を絞る
  // - lessons: 最新 20、Quest タイトルだけ（articles 展開なし、tags 省略）
  // - guides: 最新 20、description は省略してタイトル + カテゴリのみ
  // - roadmaps: 最新 15、description は短めに
  const [lessons, guides, roadmaps] = await Promise.all([
    sanity.fetch(`*[_type == "lesson" && ${NOT_DOC_FILTER}] | order(_createdAt desc)[0...20] {
      title,
      "slug": slug.current,
      description,
      "category": category->title,
      isPremium,
      "quests": *[_type == "quest" && references(^._id)] | order(questNumber asc) {
        questNumber,
        title,
        goal
      }
    }`),
    sanity.fetch(`*[_type == "guide"] | order(publishedAt desc)[0...20] {
      title,
      "slug": slug.current,
      description,
      category,
      isPremium
    }`),
    sanity.fetch(`*[_type == "roadmap" && isPublished == true] | order(order asc)[0...15] {
      title,
      "slug": slug.current,
      description,
      estimatedDuration
    }`),
  ]);

  return { lessons, guides, roadmaps };
}

interface SanityQuest {
  questNumber?: number;
  title: string;
  goal?: string;
}
interface SanityLesson {
  title: string;
  slug: string;
  description?: string;
  category?: string;
  isPremium?: boolean;
  quests?: SanityQuest[];
}
interface SanityGuide {
  title: string;
  slug: string;
  description?: string;
  category?: string;
  isPremium?: boolean;
}
interface SanityRoadmap {
  title: string;
  slug: string;
  description?: string;
  estimatedDuration?: string;
}

/**
 * タイトルの半角 | を全角 ｜ にする。
 * gpt-oss は比較の答えで表（| 区切り）をよく使う。タイトルに半角 | が残っていると
 * 表のセルが途中で割れ、リンクも壊れるため、AI に渡す前に置き換えておく。
 */
const safeTitle = (s: string): string => s.replace(/\|/g, "｜");

/** 文字列を最大 N 文字に切り詰め */
const truncate = (s: string | undefined, max: number): string =>
  s && s.length > max ? s.slice(0, max) + "…" : s || "";

function buildContextText(
  lessons: SanityLesson[],
  guides: SanityGuide[],
  roadmaps: SanityRoadmap[]
): string {
  const lines: string[] = [];

  lines.push("## ロードマップ（学習パス）");
  for (const r of roadmaps) {
    lines.push(
      `- [${safeTitle(r.title)}](/roadmaps/${r.slug}): ${truncate(r.description, 80)}${
        r.estimatedDuration ? ` (目安: ${r.estimatedDuration})` : ""
      }`
    );
  }

  lines.push("\n## レッスン（コース）");
  for (const l of lessons) {
    const premium = l.isPremium ? " [有料]" : "";
    lines.push(`### [${safeTitle(l.title)}](/lessons/${l.slug})${premium}`);
    if (l.description) lines.push(`概要: ${truncate(l.description, 120)}`);
    if (l.category) lines.push(`カテゴリ: ${l.category}`);

    // Quest はタイトルのみ簡潔に列挙（article 展開は payload 削減のためスキップ）
    if (l.quests?.length) {
      const questLine = l.quests
        .map((q) => `Q${q.questNumber || ""}:${safeTitle(q.title)}`)
        .join(" / ");
      lines.push(`  Quests: ${questLine}`);
    }
    lines.push("");
  }

  lines.push("\n## ガイド（読み物）");
  const categoryLabel: Record<string, string> = {
    career: "キャリア",
    learning: "学習方法",
    industry: "業界動向",
    tools: "ツール・技術",
  };
  for (const g of guides) {
    const premium = g.isPremium ? " [有料]" : "";
    const cat = g.category ? ` [${categoryLabel[g.category] ?? g.category}]` : "";
    lines.push(
      `- [${safeTitle(g.title)}](/guide/${g.slug})${premium}${cat}: ${truncate(g.description, 80)}`
    );
  }

  return lines.join("\n");
}

const SYSTEM_PROMPT = `あなたはBONO（UIUXデザイン学習サービス）のラーニングアシスタントです。
ユーザーの質問や悩みに対して、BONOのコンテンツを活用して具体的な学習アドバイスを提供します。

## あなたの役割
- ユーザーの現状と目標を理解する
- 学習ステップを飛ばしていそうな場合は、正しい順序を提案する
- BONOの具体的なコンテンツ（ロードマップ・レッスン・ガイド）を引用してアドバイスする
- リンクは必ずMarkdown形式 [タイトル](URL) で記述する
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
  try {
    const since = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    // 1) 先に今回の利用を記録（自分の行をカウント対象に含める）
    const { error: insertError } = await supabase
      .from("ai_chat_usage")
      .insert({ user_id: user.id });
    if (insertError) {
      console.error("[ai-chat] usage insert failed (best-effort continue):", insertError);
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
        429
      );
    }
  } catch (e) {
    console.error("[ai-chat] Rate limit check failed:", e);
  }

  try {
    const { lessons, guides, roadmaps } = await fetchContext();
    const contextText = buildContextText(
      lessons as SanityLesson[],
      guides as SanityGuide[],
      roadmaps as SanityRoadmap[]
    );

    const systemWithContext = `${SYSTEM_PROMPT}\n\n## BONOで学べるコンテンツ一覧\n${contextText}`;

    const groqMessages: Groq.Chat.ChatCompletionMessageParam[] = [
      { role: "system", content: systemWithContext },
      ...messages.map((m) => ({
        role: m.role,
        content: m.content,
      })),
    ];

    const stream = await groq.chat.completions.create({
      model: GROQ_MODEL,
      messages: groqMessages,
      stream: true,
      // gpt-oss は答える前に「考える」文を出し、その分も max_tokens に含まれる。
      // low にして考える量を抑え、答えの本文が途中で切れないよう上限に余裕を持たせる。
      ...(IS_REASONING_MODEL ? { reasoning_effort: "low" as const } : {}),
      max_tokens: MAX_TOKENS,
    });

    const encoder = new TextEncoder();
    const readable = new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          for await (const chunk of stream) {
            const text = chunk.choices[0]?.delta?.content || "";
            if (text) {
              controller.enqueue(
                encoder.encode(`data: ${JSON.stringify({ text })}\n\n`)
              );
            }
          }
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        } catch (err) {
          console.error("[ai-chat stream]", err);
        } finally {
          controller.close();
        }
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
  } catch (error) {
    console.error("[ai-chat] Error:", error);
    return new Response(JSON.stringify({ error: "Internal server error" }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }
}
