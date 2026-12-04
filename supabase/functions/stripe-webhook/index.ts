/**
 * Stripe Webhook Handler - LIVE環境専用
 * 本番環境のStripe Webhookイベントを処理します
 */

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { createStripeClient, getWebhookSecret } from "../_shared/stripe-helpers.ts";
import Stripe from "https://esm.sh/stripe@17.7.0";
import { sendEmailSafe } from "../_shared/resend.ts";
import { generateWelcomeEmail, generateCancellationEmail, generatePlanChangeEmail, getPlanDisplayName } from "../_shared/email-templates.ts";
import { resolvePlanInfo } from "../_shared/plan-utils.ts";
import { resolveSourceGroupPatch } from "../_shared/pricing-source.ts";
import {
  ATTRIBUTION_COLUMNS,
  mergeAttributionMetadata,
  resolveAttributionPatch,
} from "../_shared/purchase-attribution.ts";
import { maskEmail } from "../_shared/log-redact.ts";
import { isAccountDeletionCancellation } from "../_shared/account-deletion-check-core.ts";
import {
  ensureSubscriptionRow,
  invoicePaidActivationPatch,
  withCanceledAtCleared,
} from "../_shared/subscription-rows.ts";
import {
  decideSubscriptionEventApply,
  isFeeMigrationSubscription,
  type SubscriptionEventGuardDecision,
  type SubscriptionEventKind,
} from "../_shared/subscription-event-guard.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

// 環境変数から環境を取得（デフォルトはtest）
const ENVIRONMENT = (Deno.env.get('STRIPE_MODE') || 'test') as 'test' | 'live';
console.log(`🔍 [DEBUG] STRIPE_MODE env var: ${Deno.env.get('STRIPE_MODE')}`);
console.log(`🔍 [DEBUG] ENVIRONMENT: ${ENVIRONMENT}`);

// プランタイプに基づいてメンバーアクセス権を判定
function determineMembershipAccess(planType: string): boolean {
  // standardとfeedbackプランはメンバーアクセス権あり
  return planType === "standard" || planType === "feedback";
}

/**
 * Stripe Price から plan_type / duration を解決する（S4）。
 *
 * 判定は _shared/plan-utils.ts の resolvePlanInfo（純粋関数・テストあり）:
 *  種類: env-var の price ID 完全一致 → legacy price を derivePlanFromPrice で導出 → metadata → standard。
 *  期間: 価格の請求間隔（recurring.interval_count が 1 or 3）があれば常にそれ（種類が分からなくても 1 に倒さない）。
 *  入会時（checkout.session.completed）も metadata ではなく価格で決める（2026-12-02）。
 *
 * @param price - Stripe Price オブジェクト（items[0].price）
 * @param context - ログ用のイベント名
 * @param metadata - 決済画面に付けたメモ（入会時だけ。価格から種類が分からないときの手がかり）
 */
function resolvePlanFromPrice(
  price: any,
  context: string,
  metadata?: { plan_type?: string | null; duration?: string | number | null } | null
): { planType: string; duration: number } {
  const envPrefix = ENVIRONMENT === "test" ? "STRIPE_TEST_" : "STRIPE_";
  const resolved = resolvePlanInfo(
    price,
    {
      standard1m: Deno.env.get(`${envPrefix}STANDARD_1M_PRICE_ID`),
      standard3m: Deno.env.get(`${envPrefix}STANDARD_3M_PRICE_ID`),
      feedback1m: Deno.env.get(`${envPrefix}FEEDBACK_1M_PRICE_ID`),
      feedback3m: Deno.env.get(`${envPrefix}FEEDBACK_3M_PRICE_ID`),
    },
    metadata
  );
  const priceId = price?.id;
  if (resolved.source === "derived") {
    console.warn(
      `⚠️ [LIVE環境] 未知のPrice ID (${context}) をオブジェクトから導出: ${priceId} → ${resolved.planType}/${resolved.duration}ヶ月`
    );
  } else if (resolved.source === "metadata" || resolved.source === "fallback") {
    // fail loud で price 情報を残す（種類は価格から分からなかった。期間は請求間隔があればそれに合わせている）
    console.warn(
      `⚠️ [LIVE環境] 未知のPrice ID (${context}) の種類を価格から導出できず ${resolved.source} で決定: ${priceId} → ${resolved.planType}/${resolved.duration}ヶ月`,
      {
        unit_amount: price?.unit_amount,
        nickname: price?.nickname,
        recurring: price?.recurring,
        product: price?.product,
      }
    );
  }
  if (resolved.durationFromRecurring) {
    console.warn(`⚠️ [LIVE環境] (${context}) 期間を価格の請求間隔に合わせました: ${priceId} → ${resolved.duration}ヶ月`);
  }
  if (resolved.metadataMismatch) {
    console.warn(
      `⚠️ [LIVE環境] (${context}) 決済画面のメモと価格のプランが食い違い。価格を採用: ` +
        `メモ=${metadata?.plan_type}/${metadata?.duration} → 価格=${resolved.planType}/${resolved.duration}ヶ月 (${priceId})`
    );
  }
  return { planType: resolved.planType, duration: resolved.duration };
}

Deno.serve(async (req) => {
  // Deno環境用のcrypto providerを初期化（Webhook署名検証に必要）
  const cryptoProvider = Stripe.createSubtleCryptoProvider();

  // CORSプリフライトリクエストの処理
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    // パフォーマンス測定開始
    const requestStartTime = Date.now();
    console.log(`🚀 [LIVE環境] Webhook受信`);

    // Stripe署名を取得
    const signature = req.headers.get("stripe-signature");
    if (!signature) {
      return new Response(JSON.stringify({ error: "署名が見つかりません" }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
        status: 400,
      });
    }

    // リクエストボディを読み込む
    const body = await req.text();

    // Stripeクライアントの初期化（本番環境）
    const stripe = createStripeClient(ENVIRONMENT);

    // Webhookシークレットを取得（本番環境）
    const webhookSecret = getWebhookSecret(ENVIRONMENT);

    // イベントを検証
    let event;
    try {
      event = await stripe.webhooks.constructEventAsync(
        body,
        signature,
        webhookSecret,
        undefined,
        cryptoProvider  // Deno環境用のcrypto provider
      );
      console.log(`✅ [LIVE環境] Webhook署名検証成功: ${event.type}`);
    } catch (err) {
      console.error(`❌ [LIVE環境] Webhook署名検証エラー: ${err.message}`);
      return new Response(JSON.stringify({ error: `Webhook署名検証エラー: ${err.message}` }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
        status: 400,
      });
    }

    // Supabaseクライアントの初期化
    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
    console.log(`🔍 [DEBUG] SUPABASE_URL: ${supabaseUrl}`);
    console.log(`🔍 [DEBUG] SUPABASE_SERVICE_ROLE_KEY (first 20 chars): ${supabaseServiceKey.substring(0, 20)}...`);
    const supabase = createClient(supabaseUrl, supabaseServiceKey);

    // ========================================
    // 🔒 冪等性チェック: 同じイベントを二重処理しない
    // ========================================
    const eventId = event.id;

    // webhook_eventsテーブルで処理済みかチェック
    const { data: existingEvent, error: checkError } = await supabase
      .from("webhook_events")
      .select("event_id")
      .eq("event_id", eventId)
      .eq("environment", ENVIRONMENT)
      .single();

    if (existingEvent) {
      console.log(`⏭️ [LIVE環境] Already processed event: ${eventId}`);
      return new Response(JSON.stringify({ received: true, status: "already_processed" }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
        status: 200,
      });
    }

    if (checkError && checkError.code !== "PGRST116") {
      // PGRST116 = "not found" なので、それ以外のエラーはログ出力
      console.error(`⚠️ [LIVE環境] webhook_events check error:`, checkError);
    }

    // パフォーマンス測定: リクエスト受信からここまでの時間
    const responseTime = Date.now() - requestStartTime;
    console.log(`⏱️ [LIVE環境] 検証完了までの時間: ${responseTime}ms`);

    // 同期的に処理する: 失敗時に500を返すことでStripeが自動リトライする
    try {
      await processWebhookAsync(stripe, supabase, event, eventId, ENVIRONMENT);
    } catch (error) {
      console.error(`❌ [LIVE環境] Webhook処理失敗 → 500を返しStripeにリトライさせる:`, error);
      return new Response(JSON.stringify({ error: error.message }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
        status: 500,
      });
    }

    return new Response(
      JSON.stringify({ received: true, event_type: event.type }),
      {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" }
      }
    );
  } catch (error) {
    console.error(`❌ [LIVE環境] Webhookエラー: ${error.message}`);
    console.error(error.stack);
    return new Response(JSON.stringify({ error: error.message }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
      status: 500,
    });
  }
});

/**
 * ========================================
 * Phase 6-1: 非同期Webhook処理関数
 * ========================================
 * DB更新、Stripe API呼び出しなど重い処理を実行
 * 目標: 3秒以内に完了
 */
async function processWebhookAsync(
  stripe: any,
  supabase: any,
  event: Stripe.Event,
  eventId: string,
  environment: 'test' | 'live'
) {
  const asyncStartTime = Date.now();
  console.log(`🚀 [LIVE環境] 非同期処理開始: ${event.type}`);

  try {
    // イベントタイプに基づいて処理
    switch (event.type) {
      case "checkout.session.completed":
        await handleCheckoutCompleted(stripe, supabase, event.data.object);
        break;
      case "customer.subscription.created":
        await handleSubscriptionCreated(stripe, supabase, event.data.object);
        break;
      case "customer.subscription.updated":
        await handleSubscriptionUpdated(stripe, supabase, event.data.object);
        break;
      case "invoice.paid":
        await handleInvoicePaid(stripe, supabase, event.data.object);
        break;
      case "customer.subscription.deleted":
        await handleSubscriptionDeleted(stripe, supabase, event.data.object);
        break;
      default:
        console.log(`🚀 [LIVE環境] 処理されないイベント: ${event.type}`);
    }

    // ========================================
    // 🔒 処理完了をwebhook_eventsに記録
    // ========================================
    const { error: saveError } = await supabase
      .from("webhook_events")
      .insert({
        event_id: eventId,
        event_type: event.type,
        environment: environment,
      });

    if (saveError) {
      console.error(`❌ [LIVE環境] webhook_events保存エラー:`, saveError);
      throw saveError; // エラーをcatchブロックで捕捉
    } else {
      console.log(`✅ [LIVE環境] webhook_events保存完了: ${eventId}`);
    }

    // パフォーマンス測定: 非同期処理完了までの時間
    const asyncProcessingTime = Date.now() - asyncStartTime;
    console.log(`⏱️ [LIVE環境] 非同期処理完了時間: ${asyncProcessingTime}ms`);

    // 目標チェック（3秒 = 3000ms）
    if (asyncProcessingTime > 3000) {
      console.warn(`⚠️ [LIVE環境] 非同期処理が目標時間（3000ms）を超過: ${asyncProcessingTime}ms`);
    }

  } catch (error) {
    const asyncProcessingTime = Date.now() - asyncStartTime;

    // ========================================
    // Phase 6-2: 強化されたエラーログ
    // ========================================
    console.error(`❌ [LIVE環境] 非同期処理失敗 (${asyncProcessingTime}ms)`);
    console.error(`📋 エラーコンテキスト:`, {
      event_id: eventId,
      event_type: event.type,
      environment: environment,
      processing_time_ms: asyncProcessingTime,
      error_message: error.message,
      error_stack: error.stack,
    });

    // 詳細エラー情報を記録
    if (error instanceof Error) {
      console.error(`🔍 エラー詳細:`, {
        name: error.name,
        message: error.message,
        stack: error.stack,
      });
    }

    throw error; // 上位のcatchで捕捉
  }
}

/**
 * Stripe関連テーブルからユーザーIDを検索するヘルパー関数
 * stripe_customers テーブルを優先し、見つからない場合は subscriptions テーブルにフォールバック
 */
async function findUserByStripeInfo(
  supabase: any,
  options: {
    stripeCustomerId?: string;
    stripeSubscriptionId?: string;
  },
  stripe?: any
): Promise<string | null> {
  // 1. stripe_customers テーブルで検索（checkout時に必ず作成される）
  if (options.stripeCustomerId) {
    const { data, error } = await supabase
      .from("stripe_customers")
      .select("user_id")
      .eq("stripe_customer_id", options.stripeCustomerId)
      .eq("environment", ENVIRONMENT)
      .single();

    if (!error && data) {
      return data.user_id;
    }
  }

  // 2. フォールバック: subscriptions テーブルで検索
  if (options.stripeSubscriptionId) {
    console.warn("⚠️ [LIVE環境] stripe_customersでユーザーが見つかりません。subscriptionsテーブルで再検索します");
    // #381: 同じ契約の行が2行ある（課金完了と契約の作成の両方が足していた）と .single() が失敗するので、
    // limit(1) で1行目を使う。2行のユーザーIDは同じ（本番57組で確認済み）
    const { data, error } = await supabase
      .from("subscriptions")
      .select("user_id")
      .eq("stripe_subscription_id", options.stripeSubscriptionId)
      .eq("environment", ENVIRONMENT)
      .limit(1);

    if (!error && Array.isArray(data) && data.length > 0 && data[0]?.user_id) {
      return data[0].user_id;
    }
  }

  // 3. 最終フォールバック: Stripe顧客のメールで auth.users を検索（S3補完）
  //    旧サイト時代の契約は stripe_customers/subscriptions に無く、
  //    従来はここで「見つかりません」と諦めて請求イベントが永遠にDBへ入らなかった。
  //    メール名寄せで userId を引けたら stripe_customers を「無ければ追加」する。
  //
  //    【重要】この fallback は請求(invoice.paid)等の positive/backfill イベント専用。
  //    stripe を渡さない呼び出し（subscription.deleted 等）では実行されない。
  //    また upsert は ignoreDuplicates で「行が無い場合のみ追加」し、既存の
  //    正しい customer リンクを絶対に上書きしない（dead customer への rewiring防止）。
  if (stripe && options.stripeCustomerId) {
    try {
      const customer = await stripe.customers.retrieve(options.stripeCustomerId);
      const email = customer && !customer.deleted ? customer.email : null;
      if (email) {
        console.warn(
          `⚠️ [LIVE環境] メール名寄せで再検索します: ${maskEmail(email)} (customer ${options.stripeCustomerId})`
        );
        const userId = await findAuthUserIdByEmail(supabase, email);
        if (userId) {
          // 今後この顧客のイベントが直接引けるよう stripe_customers を「無ければ」補完
          // （ignoreDuplicates: 既存リンクがある場合は上書きしない）
          const { error: upsertError } = await supabase
            .from("stripe_customers")
            .upsert(
              {
                user_id: userId,
                stripe_customer_id: options.stripeCustomerId,
                environment: ENVIRONMENT,
              },
              { onConflict: "user_id,environment", ignoreDuplicates: true }
            );
          if (upsertError) {
            console.error("❌ [LIVE環境] メール名寄せ後の stripe_customers 補完に失敗:", upsertError);
          } else {
            console.log(`✅ [LIVE環境] メール名寄せ成功 → stripe_customers を補完(無ければ追加): ${userId}`);
          }
          return userId;
        }
      }
    } catch (e) {
      console.error("❌ [LIVE環境] メール名寄せフォールバック中にエラー:", e);
    }
  }

  return null;
}

/**
 * auth.users からメールアドレスでユーザーを検索するヘルパー関数
 * listUsers は1ページ最大1000件しか返さないため、全ページを走査する
 * （ユーザー数が1000人を超えると1ページ目だけでは見つからない）
 */
async function findAuthUserIdByEmail(supabase: any, email: string): Promise<string | null> {
  const perPage = 1000;
  const target = email.toLowerCase();

  for (let page = 1; page <= 50; page++) {
    const { data, error } = await supabase.auth.admin.listUsers({ page, perPage });
    if (error) {
      console.error(`❌ [LIVE環境] listUsersエラー (page ${page}):`, error);
      return null;
    }
    const users = data?.users ?? [];
    const found = users.find((u: any) => (u.email || "").toLowerCase() === target);
    if (found) {
      return found.id;
    }
    if (users.length < perPage) {
      break; // 最終ページまで走査完了
    }
  }
  return null;
}

/**
 * チェックアウト完了イベントの処理
 */
/**
 * subscription.created / updated は Stripe のイベント配信・処理順が無保証。
 * 特に created は status=incomplete（決済確定前）で発火することがあり、これを
 * is_active=false として書くと、並行処理された checkout.session.completed /
 * subscription.updated(active) の is_active=true を上書きしてしまう
 * （＝決済成功でも is_active=false になりアクセス不可になる不具合。BUG-1）。
 *
 * 対策:
 *  1) イベントの status スナップショットを信用せず、Stripe から現在の status を再取得する。
 *  2) incomplete / incomplete_expired（過渡状態）では is_active を書き換えない
 *     （既存の値を保持。新規行は user_subscriptions.is_active の既定 false）。
 *  3) active / trialing → true、それ以外（past_due/unpaid/canceled 等）→ false。
 *
 * 返り値を upsert/update のペイロードにスプレッドして使う（空オブジェクト＝is_activeを触らない）。
 * 参考: https://docs.stripe.com/webhooks （イベント順序は保証されない）
 */
async function resolveIsActivePatch(
  stripe: any,
  subscription: any
): Promise<{ is_active?: boolean }> {
  let status = subscription?.status;
  try {
    const fresh = await stripe.subscriptions.retrieve(subscription.id);
    if (fresh?.status) status = fresh.status;
  } catch (e) {
    console.warn("⚠️ [webhook] subscription 現在statusの再取得に失敗。イベントのstatusで続行:", e);
  }
  if (["active", "trialing"].includes(status)) return { is_active: true };
  if (["incomplete", "incomplete_expired"].includes(status)) return {};
  return { is_active: false };
}

/**
 * #213 A2: 料金ページの出どころ（source_group）を user_subscriptions に保存するためのパッチ。
 * 新しい契約（保存済みと違う subscription id）なら今回の値で上書き（無効なら null）、
 * 同じ契約の再通知・更新・プラン変更では既存値を保持する（ルールは _shared/pricing-source.ts）。
 * 読み取りに失敗したら安全側で触らない（空オブジェクト）。
 */
async function resolveSourceGroupPatchForUser(
  supabase: any,
  userId: string,
  incomingSubscriptionId: string,
  incomingSourceGroup: unknown,
  isReplacement = false
): Promise<{ source_group?: string | null }> {
  try {
    const { data, error } = await supabase
      .from("user_subscriptions")
      .select("stripe_subscription_id, source_group")
      .eq("user_id", userId)
      .eq("environment", ENVIRONMENT)
      .maybeSingle();
    if (error) {
      console.warn("⚠️ [webhook] source_group の既存値取得に失敗。source_group は更新しません:", error);
      return {};
    }
    return resolveSourceGroupPatch({
      existing: data ?? null,
      incomingSubscriptionId,
      incomingSourceGroup,
      isReplacement,
    });
  } catch (e) {
    console.warn("⚠️ [webhook] source_group の解決に失敗。source_group は更新しません:", e);
    return {};
  }
}

/**
 * #233: ボタンを押したページ・最初に来たページ（source_path / first_touch_*）のパッチ。
 * ルールは source_group と同じ（_shared/purchase-attribution.ts resolveAttributionPatch）。
 * source_group とは別に既存値を読む: 列がまだ無い（マイグレーション未適用）・読み取り失敗のときは
 * 空オブジェクトを返し、upsert に未知の列を混ぜない（source_group と契約の保存は止めない）。
 */
async function resolveAttributionPatchForUser(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- 他の webhook ヘルパーと同じ supabase クライアント
  supabase: any,
  userId: string,
  incomingSubscriptionId: string,
  incomingMetadata: Record<string, unknown>,
  isReplacement = false
): Promise<Record<string, string | null>> {
  try {
    const { data, error } = await supabase
      .from("user_subscriptions")
      .select(["stripe_subscription_id", ...ATTRIBUTION_COLUMNS].join(", "))
      .eq("user_id", userId)
      .eq("environment", ENVIRONMENT)
      .maybeSingle();
    if (error) {
      console.warn("⚠️ [webhook] attribution の既存値取得に失敗。attribution は更新しません:", error);
      return {};
    }
    return resolveAttributionPatch({
      existing: data ?? null,
      incomingSubscriptionId,
      incomingMetadata,
      isReplacement,
    });
  } catch (e) {
    console.warn("⚠️ [webhook] attribution の解決に失敗。attribution は更新しません:", e);
    return {};
  }
}

/**
 * #250: 届いた契約のイベントを user_subscriptions（ユーザーごとに1行）に反映してよいか。
 * 記録されている今の契約と違い、今の契約が Stripe でまだ生きているなら見送る
 * （Memberstack 手数料付き契約 → 新しい契約への移行中に、古い契約の終了・解約予約で
 *  会員が無効化／解約予定表示にならないように）。判定ルールは _shared/subscription-event-guard.ts。
 * Stripe への問い合わせは ids が違うときだけ行う。
 */
async function guardSubscriptionEvent(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- 他の webhook ヘルパーと同じ stripe クライアント
  stripe: any,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- 他の webhook ヘルパーと同じ supabase クライアント
  supabase: any,
  userId: string,
  kind: SubscriptionEventKind,
  subscription: { id: string; created?: number | null }
): Promise<SubscriptionEventGuardDecision> {
  const { data, error } = await supabase
    .from("user_subscriptions")
    .select("stripe_subscription_id")
    .eq("user_id", userId)
    .eq("environment", ENVIRONMENT)
    .maybeSingle();
  if (error) {
    console.error(`❌ [webhook] #250 今の契約の読み取りに失敗。${kind} の user_subscriptions 反映を見送ります:`, error);
    return { apply: false, reason: "current_unavailable" };
  }
  const currentSubscriptionId: string | null = data?.stripe_subscription_id ?? null;
  if (!currentSubscriptionId || currentSubscriptionId === subscription.id) {
    return decideSubscriptionEventApply({ kind, eventSubscription: subscription, currentSubscriptionId });
  }

  let currentSubscription: { status?: string | null; created?: number | null } | "missing" | "unavailable";
  try {
    const current = await stripe.subscriptions.retrieve(currentSubscriptionId);
    currentSubscription = { status: current?.status ?? null, created: current?.created ?? null };
  } catch (e) {
    const err = e as { code?: string; raw?: { code?: string } } | null;
    const code = err?.code ?? err?.raw?.code;
    if (code === "resource_missing") {
      currentSubscription = "missing";
    } else {
      console.error(`❌ [webhook] #250 今の契約 ${currentSubscriptionId} の取得に失敗:`, e);
      currentSubscription = "unavailable";
    }
  }
  const decision = decideSubscriptionEventApply({
    kind,
    eventSubscription: subscription,
    currentSubscriptionId,
    currentSubscription,
  });
  console.log(
    `🛡️ [webhook] #250 ${kind}: event=${subscription.id} current=${currentSubscriptionId} ` +
      `(${typeof currentSubscription === "string" ? currentSubscription : currentSubscription.status}) → ` +
      `${decision.apply ? "反映" : "見送り"} (${decision.reason})`
  );
  return decision;
}

async function handleCheckoutCompleted(stripe: any, supabase: any, session: any) {
  console.log("🚀 [LIVE環境] checkout.session.completedイベントを処理中");

  // 🔍 DEBUG: セッションオブジェクトの詳細をログ
  console.log("🔍 DEBUG: session.mode =", session.mode);
  // #381: メモ（metadata）を丸ごとは出さない。調べものに要るのはユーザーIDだけ
  console.log("🔍 DEBUG: session.metadata.user_id =", session.metadata?.user_id ?? "(なし)");
  console.log("🔍 DEBUG: session.subscription =", session.subscription);
  console.log("🔍 DEBUG: session.customer =", session.customer);
  console.log("🔍 DEBUG: session.id =", session.id);

  if (session.mode !== "subscription") {
    console.log("❌ サブスクリプションモードではないため、処理をスキップします");
    console.log("   実際のmode:", session.mode);
    return;
  }

  const subscriptionId = session.subscription;
  if (!subscriptionId) {
    console.error("セッションにサブスクリプションIDがありません");
    return;
  }

  try {
    // サブスクリプション詳細を取得
    const subscription = await stripe.subscriptions.retrieve(subscriptionId);
    const customerId = subscription.customer as string;
    
    // カスタマーデータを取得
    const customer = await stripe.customers.retrieve(customerId);
    if (customer.deleted) {
      console.error("顧客が削除されています");
      return;
    }

    // 領収書の宛名（任意カスタムフィールド receipt_name）が入力されていれば Stripe 顧客名に反映。
    // 次回以降の請求書/領収書に表示される（初回は請求確定済みのため反映されない場合あり）。ベストエフォート。
    try {
      const receiptNameField = (session.custom_fields ?? []).find(
        (f: any) => f.key === "receipt_name"
      );
      const receiptName = receiptNameField?.text?.value?.trim();
      if (receiptName) {
        await stripe.customers.update(customerId, { name: receiptName });
        console.log(`📇 [LIVE環境] 領収書宛名を顧客名に反映 (customer ${customerId})`);
      }
    } catch (receiptNameError) {
      console.warn("⚠️ [LIVE環境] 領収書宛名の反映に失敗（続行）:", receiptNameError);
    }

    const replaceSubscriptionId = session.metadata?.replace_subscription_id; // 既存サブスクリプションのID

    // 金額情報を取得
    const items = subscription.items.data;

    // プラン情報は実際に請求している価格から決める（メモは価格から種類が分からないときの手がかりだけ）。
    // 2026-12-02: メモに期間が無く、3ヶ月の人が1ヶ月と書かれていたため
    // アイテムが無い（通常は起きない）ときは価格が無いので、メモで決める（以前と同じ動き）
    const { planType, duration } = resolvePlanFromPrice(
      items?.[0]?.price ?? null,
      "checkout.session.completed",
      session.metadata
    );
    let amount = 0;
    if (items && items.length > 0 && items[0].price.unit_amount) {
      amount = items[0].price.unit_amount;
    }
    
    // メンバーアクセス権を判定
    const hasMemberAccess = determineMembershipAccess(planType);

    // ユーザーIDを取得（メタデータから、または顧客メールから検索/作成）
    let userId = session.metadata?.user_id || subscription.metadata?.user_id;

    if (!userId) {
      // メタデータにuser_idがない場合（旧サイトからの課金など）
      // 顧客のメールアドレスからユーザーを検索または作成
      console.log("⚠️ [LIVE環境] メタデータにuser_idがありません。メールから検索します。");

      const email = customer.email;
      if (!email) {
        console.error("❌ [LIVE環境] 顧客にメールアドレスがありません。処理をスキップします。");
        return;
      }

      // Supabase auth.usersでメールからユーザーを検索（全ページ走査）
      const existingUserId = await findAuthUserIdByEmail(supabase, email);

      if (existingUserId) {
        userId = existingUserId;
        console.log(`✅ [LIVE環境] 既存ユーザーを発見: ${userId}`);
      } else {
        // ユーザーが存在しない → 新規作成
        console.log(`🔄 [LIVE環境] ユーザーを新規作成: ${maskEmail(email)} (customer ${customerId})`);

        const { data: newUser, error: createError } = await supabase.auth.admin.createUser({
          email: email,
          email_confirm: true,
          user_metadata: {
            migrated_from: "memberstack",
            migrated_at: new Date().toISOString(),
          },
        });

        if (createError) {
          console.error("❌ [LIVE環境] ユーザー作成エラー:", createError);
          return;
        }

        userId = newUser.user.id;
        console.log(`✅ [LIVE環境] 新規ユーザー作成完了: ${userId} (migrated_from: memberstack)`);
      }
    }

    // === 重複チェック: 既存のアクティブサブスクリプションを確認して非アクティブ化 ===
    console.log(`🚀 [LIVE環境] ユーザー ${userId} の既存アクティブサブスクリプションを確認`);

    const { data: existingActiveSubs, error: checkError } = await supabase
      .from("user_subscriptions")
      .select("stripe_subscription_id")
      .eq("user_id", userId)
      .eq("is_active", true)
      .eq("environment", ENVIRONMENT) // 環境フィルタ追加
      .neq("stripe_subscription_id", subscriptionId); // 新しいサブスクリプションは除外

    if (checkError) {
      console.error("既存サブスクリプション確認エラー:", checkError);
    } else if (existingActiveSubs && existingActiveSubs.length > 0) {
      console.warn(`⚠️ [LIVE環境] ユーザー ${userId} に ${existingActiveSubs.length} 件の既存アクティブサブスクリプションが存在します`);

      // 全て非アクティブ化
      for (const oldSub of existingActiveSubs) {
        console.log(`🚀 [LIVE環境] 古いサブスクリプション ${oldSub.stripe_subscription_id} を非アクティブ化`);

        // Stripe側でもキャンセル試行
        try {
          const oldStripeSubscription = await stripe.subscriptions.retrieve(oldSub.stripe_subscription_id);
          if (oldStripeSubscription.status === 'active' || oldStripeSubscription.status === 'trialing') {
            await stripe.subscriptions.cancel(oldSub.stripe_subscription_id, { prorate: true });
            console.log(`✅ [LIVE環境] Stripe側でサブスクリプション ${oldSub.stripe_subscription_id} をキャンセル完了`);
          }
        } catch (stripeError) {
          console.error(`❌ [LIVE環境] Stripe側でのキャンセル失敗 (続行します):`, stripeError);
        }

        // DB更新
        await supabase
          .from("user_subscriptions")
          .update({ is_active: false, updated_at: new Date().toISOString() })
          .eq("stripe_subscription_id", oldSub.stripe_subscription_id);
      }
    }

    // Stripe顧客情報を保存/更新（環境を含む）
    const { error: customerError } = await supabase
      .from("stripe_customers")
      .upsert({
        user_id: userId,
        stripe_customer_id: customerId,
        environment: ENVIRONMENT // 環境を記録
      }, { onConflict: 'user_id,environment' });

    if (customerError) {
      console.error("🚀 [LIVE環境] 顧客情報の保存エラー:", customerError);
    }

    // #193対策: 支払い確定前はプレミアム付与しない。
    // is_active をハードコードの true にせず、実サブスク状態（active/trialing のみ true、
    // incomplete/incomplete_expired は付与せず既存値保持）で決める。さらに
    // session.payment_status が 'paid' 以外なら安全側で is_active を付与しない。
    const isActivePatch = await resolveIsActivePatch(stripe, subscription);
    if (isActivePatch.is_active === true && session.payment_status !== "paid") {
      console.warn(
        `⚠️ [webhook] payment_status=${session.payment_status} のため is_active 付与を見送り (session=${session.id})`
      );
      delete isActivePatch.is_active;
    }
    // #381: 最終的に有効にする時だけ、前回の解約日時を消す（未払いで is_active を外した時は消さない）
    const activationPatch = withCanceledAtCleared(isActivePatch);

    // #213 A2: 出どころ（新規契約のときだけ create-checkout が metadata に載せる）
    const sourceGroupPatch = await resolveSourceGroupPatchForUser(
      supabase,
      userId,
      subscriptionId,
      session.metadata?.source_group ?? subscription.metadata?.source_group,
      !!replaceSubscriptionId
    );
    // #233: ボタンを押したページ・最初に来たページ（キーごとに session → subscription の順で拾う）
    const attributionPatch = await resolveAttributionPatchForUser(
      supabase,
      userId,
      subscriptionId,
      mergeAttributionMetadata(session.metadata, subscription.metadata),
      !!replaceSubscriptionId
    );

    // user_subscriptionsテーブルにサブスクリプション情報を保存または更新（環境を含む）
    // ※ is_active は isActivePatch で決定（空なら既存値保持 / 新規行はDB既定 false）
    const { error: userSubError } = await supabase
      .from("user_subscriptions")
      .upsert({
        user_id: userId,
        ...activationPatch,
        ...sourceGroupPatch,
        ...attributionPatch,
        plan_type: planType,
        plan_members: hasMemberAccess,
        stripe_subscription_id: subscriptionId,
        stripe_customer_id: customerId,
        duration: duration,
        environment: ENVIRONMENT, // 環境を記録
        updated_at: new Date().toISOString()
      }, { onConflict: 'user_id,environment' });

    if (userSubError) {
      console.error("🚀 [LIVE環境] ユーザーサブスクリプション情報の保存エラー:", userSubError);
      return;
    }

    // サブスクリプション情報を保存（環境を含む）
    // #381: 同じ契約の行がすでにあれば足さない（契約の作成イベントも同じ行を足すため）
    const subscriptionRow = await ensureSubscriptionRow(supabase, {
      user_id: userId,
      stripe_subscription_id: subscriptionId,
      start_timestamp: new Date(subscription.current_period_start * 1000).toISOString(),
      end_timestamp: new Date(subscription.current_period_end * 1000).toISOString(),
      plan_members: hasMemberAccess,
      environment: ENVIRONMENT, // 環境を記録
    });

    if (subscriptionRow.status === "insert_failed") {
      console.error("🚀 [LIVE環境] サブスクリプション情報の保存エラー:", subscriptionRow.error);
    } else if (subscriptionRow.status === "exists") {
      console.log(`⏭️ [LIVE環境] subscriptions に ${subscriptionId} の行があるため追加しません`);
    } else {
      console.log(`✅ [LIVE環境] ${planType}プラン（${duration}ヶ月）のサブスクリプション情報を正常に保存しました`);
    }

    // #250: 新サイト → Memberstack の同期は廃止（オーナー判断: 不要）
    const customerEmail = customer.email;

    // ========================================
    // 📧 ウェルカムメール送信
    // ========================================
    if (customerEmail) {
      console.log(`📧 [LIVE環境] ウェルカムメール送信: ${maskEmail(customerEmail)} (user ${userId}, customer ${customerId})`);
      const welcomeEmail = generateWelcomeEmail();
      // 本文で「このメールに返信して候補日を送ってください」と案内しているため、返信先をオーナーにする
      const welcomeReplyTo = Deno.env.get("WELCOME_REPLY_TO") || "takumi.kai.skywalker@gmail.com";
      await sendEmailSafe({
        to: customerEmail,
        subject: welcomeEmail.subject,
        html: welcomeEmail.html,
        text: welcomeEmail.text,
        replyTo: welcomeReplyTo,
      });
    } else {
      console.warn(`⚠️ [LIVE環境] 顧客メールアドレスがないためウェルカムメールをスキップ`);
    }

    // ========================================
    // 📧 運営者（owner）への新規課金通知
    //   新規にプランへ課金した人が出たら owner に知らせる。
    //   実際に支払いが成立したもの（payment_status==='paid'）のみ通知＝incomplete/未払いでは送らない。
    //   宛先は env OWNER_NOTIFICATION_EMAIL（未設定時は既定へ）。
    // ========================================
    if (session.payment_status === "paid") {
      try {
        const ownerEmail =
          Deno.env.get("OWNER_NOTIFICATION_EMAIL") || "takumi.kai.skywalker@gmail.com";
        const planLabel = getPlanDisplayName(planType, duration);
        const amountYen =
          typeof amount === "number" && amount > 0
            ? `¥${amount.toLocaleString("ja-JP")}`
            : "-";
        const kind = replaceSubscriptionId ? "プラン変更" : "新規";
        await sendEmailSafe({
          to: ownerEmail,
          subject: `【BONO課金通知】${kind}: ${planLabel}`,
          html: `
            <div style="font-family: sans-serif; line-height: 1.8; color: #021710;">
              <h2 style="margin:0 0 12px;">${kind}の課金がありました 🎉</h2>
              <table style="border-collapse: collapse; font-size: 14px;">
                <tr><td style="padding:4px 16px 4px 0; color:#677470;">メール</td><td>${customerEmail ?? "(不明)"}</td></tr>
                <tr><td style="padding:4px 16px 4px 0; color:#677470;">種別</td><td>${kind}</td></tr>
                <tr><td style="padding:4px 16px 4px 0; color:#677470;">プラン</td><td>${planLabel}</td></tr>
                <tr><td style="padding:4px 16px 4px 0; color:#677470;">金額</td><td>${amountYen}</td></tr>
                <tr><td style="padding:4px 16px 4px 0; color:#677470;">環境</td><td>${ENVIRONMENT}</td></tr>
                <tr><td style="padding:4px 16px 4px 0; color:#677470;">サブスクID</td><td>${subscriptionId}</td></tr>
              </table>
            </div>
          `,
        });
        console.log(`📧 [LIVE環境] owner課金通知を送信（${kind}）`);
      } catch (ownerNotifyError) {
        console.warn(`⚠️ [LIVE環境] owner課金通知の送信に失敗（続行）:`, ownerNotifyError);
      }
    }

    console.log("🚀 [LIVE環境] 新しいサブスクリプションが作成されました。既存サブスクリプションは上記で処理済みです。");

  } catch (error) {
    // Phase 6-2: 強化されたエラーログ
    console.error("❌ [LIVE環境] チェックアウト完了処理エラー");
    console.error(`📋 エラーコンテキスト:`, {
      event_type: "checkout.session.completed",
      session_id: session.id,
      subscription_id: session.subscription,
      user_id: session.metadata?.user_id || "unknown",
      plan_type: session.metadata?.plan_type || "unknown",
      duration: session.metadata?.duration || "unknown",
      error_message: error.message,
      error_stack: error.stack,
    });
  }
}

/**
 * 請求書支払い完了イベントの処理
 */
async function handleInvoicePaid(stripe: any, supabase: any, invoice: any) {
  console.log("🚀 [LIVE環境] invoice.paidイベントを処理中");
  
  const subscriptionId = invoice.subscription;
  if (!subscriptionId) {
    console.log("請求書にサブスクリプションIDがありません");
    return;
  }

  try {
    const subscription = await stripe.subscriptions.retrieve(subscriptionId);

    // プラン情報を取得
    const items = subscription.items.data;
    if (!items || items.length === 0) {
      console.error("サブスクリプションにアイテムがありません");
      return;
    }

    let amount = 0;
    if (items[0].price.unit_amount) {
      amount = items[0].price.unit_amount;
    }

    // Price からプランタイプと期間を判定（S4: env完全一致 → legacy導出 → fallback）
    const { planType, duration } = resolvePlanFromPrice(items[0].price, "invoice.paid");

    const hasMemberAccess = determineMembershipAccess(planType);

    // ユーザーを検索（stripe_customers優先 → subscriptionsフォールバック → email名寄せ）
    const userId = await findUserByStripeInfo(supabase, {
      stripeCustomerId: invoice.customer,
      stripeSubscriptionId: subscriptionId,
    }, stripe);

    if (!userId) {
      console.error("🚀 [LIVE環境] invoice.paid: ユーザーが見つかりません:", {
        customer_id: invoice.customer,
        subscription_id: subscriptionId,
      });
      return;
    }

    // データベース内のサブスクリプション情報を更新
    // #381: 請求書ID（stripe_invoice_id）は書かない。同じ契約の行が2行あると、2行に同じ請求書IDを
    // 書こうとして一意制約（subscriptions_stripe_invoice_id_key）で更新全体が弾かれていた。
    // この列はどこからも読まれておらず、請求書は Stripe に残っている。
    const { error: updateError } = await supabase
      .from("subscriptions")
      .update({
        end_timestamp: new Date(subscription.current_period_end * 1000).toISOString(),
        plan_members: hasMemberAccess
      })
      .eq("stripe_subscription_id", subscriptionId)
      .eq("environment", ENVIRONMENT);

    if (updateError) {
      console.error("🚀 [LIVE環境] サブスクリプション情報の更新エラー:", updateError);
    }

    // 次回更新日とキャンセル情報を取得
    const currentPeriodEnd = subscription.current_period_end
      ? new Date(subscription.current_period_end * 1000).toISOString()
      : null;
    const cancelAtPeriodEnd = subscription.cancel_at_period_end || false;
    const cancelAt = subscription.cancel_at
      ? new Date(subscription.cancel_at * 1000).toISOString()
      : null;

    // #250: 今の契約と違う契約の請求で、今の契約がまだ生きているなら user_subscriptions は触らない
    const guard = await guardSubscriptionEvent(stripe, supabase, userId, "invoice_paid", subscription);
    if (!guard.apply) {
      console.log(`⏭️ [LIVE環境] invoice.paid: 今の契約ではないため user_subscriptions を更新しません (${subscriptionId})`);
      return;
    }

    // #381: 有効にするのは、取り直した契約が active / trialing の時だけ（そのとき前回の解約日時も消す）。
    // 解約済みの契約の請求が後から払われても（支払い失敗で解約→後から支払い、再送で順番が前後など）、
    // 解約した会員を有効に戻さない。
    const activationPatch = invoicePaidActivationPatch(subscription.status);
    if (!activationPatch.is_active) {
      console.warn(
        `⚠️ [LIVE環境] invoice.paid: 契約 ${subscriptionId} は ${subscription.status} のため会員を有効にしません`
      );
    }

    // user_subscriptionsテーブルも更新
    const { error: userSubError } = await supabase
      .from("user_subscriptions")
      .update({
        ...activationPatch,
        plan_type: planType,
        duration: duration,
        plan_members: hasMemberAccess,
        current_period_end: currentPeriodEnd,
        cancel_at_period_end: cancelAtPeriodEnd,
        cancel_at: cancelAt,
        updated_at: new Date().toISOString()
      })
      .eq("user_id", userId)
      .eq("environment", ENVIRONMENT);

    if (userSubError) {
      console.error("🚀 [LIVE環境] ユーザーサブスクリプション情報の更新エラー:", userSubError);
    } else {
      console.log("✅ [LIVE環境] サブスクリプション更新を正常に処理しました");
    }

  } catch (error) {
    // Phase 6-2: 強化されたエラーログ
    console.error("❌ [LIVE環境] 請求書支払い完了処理エラー");
    console.error(`📋 エラーコンテキスト:`, {
      event_type: "invoice.paid",
      invoice_id: invoice.id,
      subscription_id: invoice.subscription,
      customer_id: invoice.customer,
      amount_paid: invoice.amount_paid,
      error_message: error.message,
      error_stack: error.stack,
    });
  }
}

/**
 * サブスクリプション削除イベントの処理
 */
async function handleSubscriptionDeleted(stripe: any, supabase: any, subscription: any) {
  console.log("🚀 [LIVE環境] customer.subscription.deletedイベントを処理中");

  const subscriptionId = subscription.id;

  try {
    // ユーザーを検索（stripe_customers優先 → subscriptionsフォールバック）
    // 注意: 削除イベントでは email名寄せフォールバックを使わない。
    //   このハンドラは user_subscriptions を user_id 単位で is_active=false 化するため、
    //   孤児サブスクの削除で別customerの課金ユーザーをメール一致で引くと、
    //   支払い中のユーザーを誤って失効させうる（rewiring/誤失効ガード）。
    const customerId = subscription.customer;
    const userId = await findUserByStripeInfo(supabase, {
      stripeCustomerId: customerId,
      stripeSubscriptionId: subscriptionId,
    });

    if (!userId) {
      console.error("🚀 [LIVE環境] subscription.deleted: ユーザーが見つかりません:", {
        customer_id: customerId,
        subscription_id: subscriptionId,
      });
      return;
    }

    // データベース内のサブスクリプション情報を更新
    const { error: updateError } = await supabase
      .from("subscriptions")
      .update({
        end_timestamp: new Date().toISOString()
      })
      .eq("stripe_subscription_id", subscriptionId)
      .eq("environment", ENVIRONMENT);

    if (updateError) {
      console.error("🚀 [LIVE環境] サブスクリプション情報の更新エラー:", updateError);
    }

    // #250: 終わったのが今の契約でなく、今の契約がまだ生きている（移行・置き換え後の古い契約）なら、
    // 会員を無効にせず、解約メールも送らない。
    const guard = await guardSubscriptionEvent(stripe, supabase, userId, "deleted", subscription);
    if (!guard.apply) {
      console.log(
        `⏭️ [LIVE環境] subscription.deleted: 古い契約 ${subscriptionId} の終了。今の契約が有効なため会員状態・解約メールは変更しません`
      );
      return;
    }

    // user_subscriptionsテーブルも更新
    const { error: userSubError } = await supabase
      .from("user_subscriptions")
      .update({
        is_active: false,
        plan_members: false,
        canceled_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
      })
      .eq("user_id", userId)
      .eq("environment", ENVIRONMENT);

    if (userSubError) {
      console.error("🚀 [LIVE環境] ユーザーサブスクリプション情報の更新エラー:", userSubError);
    } else {
      console.log("✅ [LIVE環境] サブスクリプション削除を正常に処理しました");
    }

    // ========================================
    // 📧 解約完了メール送信
    // ========================================
    // アカウント削除のための即時解約（rebono #219）には送らない。文面の「解約日まではアクセスできます」が
    // 事実と違い、会員はこの直後にアカウントごと消えるため。印は account-deletion-cancel が解約時に付ける
    if (isAccountDeletionCancellation(subscription)) {
      console.log(`⏭️ [LIVE環境] subscription.deleted: アカウント削除のための即時解約のため、解約メールは送りません (user ${userId})`);
      return;
    }
    try {
      const customer = await stripe.customers.retrieve(customerId);
      if (!customer.deleted && customer.email) {
        console.log(`📧 [LIVE環境] 解約メール送信: ${maskEmail(customer.email)} (user ${userId}, customer ${customerId})`);
        const cancellationEmail = generateCancellationEmail();
        await sendEmailSafe({
          to: customer.email,
          subject: cancellationEmail.subject,
          html: cancellationEmail.html,
        });
      }
    } catch (emailError) {
      console.warn(`⚠️ [LIVE環境] 解約メール送信失敗（続行）:`, emailError);
    }

  } catch (error) {
    // Phase 6-2: 強化されたエラーログ
    console.error("❌ [LIVE環境] サブスクリプション削除処理エラー");
    console.error(`📋 エラーコンテキスト:`, {
      event_type: "customer.subscription.deleted",
      subscription_id: subscription.id,
      customer_id: subscription.customer,
      status: subscription.status,
      error_message: error.message,
      error_stack: error.stack,
    });
  }
}

/**
 * サブスクリプション作成イベントの処理
 * 旧サイト（Memberstack）からの課金も含め、全てのサブスクリプション作成をキャッチ
 */
async function handleSubscriptionCreated(stripe: any, supabase: any, subscription: any) {
  console.log("🚀 [LIVE環境] customer.subscription.createdイベントを処理中");

  const subscriptionId = subscription.id;
  const customerId = subscription.customer as string;

  try {
    // 1. まず既にstripe_customersに登録されているか確認
    const { data: existingCustomer } = await supabase
      .from("stripe_customers")
      .select("user_id")
      .eq("stripe_customer_id", customerId)
      .eq("environment", ENVIRONMENT)
      .single();

    // 2. Stripe Customerからメールアドレスを取得
    const customer = await stripe.customers.retrieve(customerId);
    if (customer.deleted) {
      console.error("❌ [LIVE環境] Stripe顧客が削除されています");
      return;
    }

    const email = customer.email;

    let userId: string;

    if (existingCustomer) {
      // 登録済み顧客 → そのユーザーに直接同期する
      // 注意: Memberstack購入には checkout.session.completed が発火しないため、
      // ここでスキップすると既存顧客の再契約・プラン変更が永久に反映されない
      userId = existingCustomer.user_id;
      console.log(`✅ [LIVE環境] 登録済み顧客 ${customerId} → ユーザー ${userId} に同期します`);
    } else {
      if (!email) {
        console.error("❌ [LIVE環境] Stripe顧客にメールアドレスがありません");
        return;
      }

      console.log(`🔍 [LIVE環境] 旧サイトからの課金を検出: ${maskEmail(email)} (customer ${customerId}, subscription ${subscriptionId})`);

      // 3. Supabase auth.usersでメールからユーザーを検索（全ページ走査）
      const existingUserId = await findAuthUserIdByEmail(supabase, email);

      if (existingUserId) {
        // ユーザーが存在する
        userId = existingUserId;
        console.log(`✅ [LIVE環境] 既存ユーザーを発見: ${userId}`);
      } else {
        // 4. ユーザーが存在しない → 新規作成（migrated_from: "memberstack"）
        console.log(`🔄 [LIVE環境] ユーザーを新規作成: ${maskEmail(email)} (customer ${customerId})`);

        const { data: newUser, error: createError } = await supabase.auth.admin.createUser({
          email: email,
          email_confirm: true,
          user_metadata: {
            migrated_from: "memberstack",
            migrated_at: new Date().toISOString(),
          },
        });

        if (createError) {
          console.error("❌ [LIVE環境] ユーザー作成エラー:", createError);
          return;
        }

        userId = newUser.user.id;
        console.log(`✅ [LIVE環境] 新規ユーザー作成完了: ${userId} (migrated_from: memberstack)`);
      }
    }

    // 5. プラン情報を取得
    const items = subscription.items.data;
    if (!items || items.length === 0) {
      console.error("❌ [LIVE環境] サブスクリプションにアイテムがありません");
      return;
    }

    // Price からプランタイプと期間を判定（S4: env完全一致 → legacy導出 → fallback）
    // 旧サイト(Memberstack)由来の legacy price はここで正しく解決される。
    const { planType, duration } = resolvePlanFromPrice(
      items[0].price,
      "customer.subscription.created"
    );

    const hasMemberAccess = determineMembershipAccess(planType);

    // 6. stripe_customersに登録
    const { error: customerError } = await supabase
      .from("stripe_customers")
      .upsert({
        user_id: userId,
        stripe_customer_id: customerId,
        environment: ENVIRONMENT,
      }, { onConflict: 'user_id,environment' });

    if (customerError) {
      console.error("❌ [LIVE環境] stripe_customers保存エラー:", customerError);
    } else {
      console.log(`✅ [LIVE環境] stripe_customers保存完了`);
    }

    // 7. user_subscriptionsに登録
    const currentPeriodEnd = subscription.current_period_end
      ? new Date(subscription.current_period_end * 1000).toISOString()
      : null;

    // BUG-1対策: incomplete の並行書き込みで is_active=true を潰さない
    // （現在statusをStripeから再取得＋incompleteではis_activeを書かないdowngradeガード）。
    const isActivePatch = await resolveIsActivePatch(stripe, subscription);
    // #250: Memberstack 手数料をなくす移行で作った契約は「新しい契約」ではなく既存契約の付け替え。
    // 出どころ（source_group / attribution）は既存値を保持する（置き換えと同じ扱い）。
    const isFeeMigration = isFeeMigrationSubscription(subscription.metadata);
    if (isFeeMigration) {
      console.log(
        `🔁 [LIVE環境] #250 移行契約を検出: ${subscriptionId} (from ${subscription.metadata?.migrated_from_subscription})。出どころは既存値を保持`
      );
    }
    // #213 A2: 出どころ（create-checkout が subscription_data.metadata に載せたもの）
    const sourceGroupPatch = await resolveSourceGroupPatchForUser(
      supabase,
      userId,
      subscriptionId,
      subscription.metadata?.source_group,
      isFeeMigration
    );
    // #233: ボタンを押したページ・最初に来たページ（同じく subscription_data.metadata）
    const attributionPatch = await resolveAttributionPatchForUser(
      supabase,
      userId,
      subscriptionId,
      mergeAttributionMetadata(subscription.metadata),
      isFeeMigration
    );
    const { error: userSubError } = await supabase
      .from("user_subscriptions")
      .upsert({
        user_id: userId,
        // #381: 有効にする時だけ前回の解約日時を消す
        ...withCanceledAtCleared(isActivePatch),
        ...sourceGroupPatch,
        ...attributionPatch,
        plan_type: planType,
        plan_members: hasMemberAccess,
        stripe_subscription_id: subscriptionId,
        stripe_customer_id: customerId,
        duration: duration,
        current_period_end: currentPeriodEnd,
        cancel_at_period_end: subscription.cancel_at_period_end || false,
        // #250: 前の契約の解約予約（cancel_at）を新しい契約に持ち越さない
        cancel_at: subscription.cancel_at
          ? new Date(subscription.cancel_at * 1000).toISOString()
          : null,
        environment: ENVIRONMENT,
        updated_at: new Date().toISOString(),
      }, { onConflict: 'user_id,environment' });

    if (userSubError) {
      console.error("❌ [LIVE環境] user_subscriptions保存エラー:", userSubError);
    } else {
      console.log(`✅ [LIVE環境] user_subscriptions保存完了`);
    }

    // 8. subscriptionsテーブルにも登録
    // #381: 同じ契約の行がすでにあれば足さない（課金完了イベントも同じ行を足すため）
    const subscriptionRow = await ensureSubscriptionRow(supabase, {
      user_id: userId,
      stripe_subscription_id: subscriptionId,
      start_timestamp: new Date(subscription.current_period_start * 1000).toISOString(),
      end_timestamp: new Date(subscription.current_period_end * 1000).toISOString(),
      plan_members: hasMemberAccess,
      environment: ENVIRONMENT,
    });

    if (subscriptionRow.status === "insert_failed") {
      console.warn("⚠️ [LIVE環境] subscriptions保存エラー:", subscriptionRow.error);
    } else if (subscriptionRow.status === "exists") {
      console.log(`⏭️ [LIVE環境] subscriptions に ${subscriptionId} の行があるため追加しません`);
    } else {
      console.log(`✅ [LIVE環境] subscriptions保存完了`);
    }

    console.log(`🎉 [LIVE環境] 旧サイトからの課金同期完了: user ${userId} (customer ${customerId}, subscription ${subscriptionId}) → ${planType} (${duration}ヶ月)`);

  } catch (error) {
    console.error("❌ [LIVE環境] サブスクリプション作成処理エラー");
    console.error(`📋 エラーコンテキスト:`, {
      event_type: "customer.subscription.created",
      subscription_id: subscriptionId,
      customer_id: customerId,
      status: subscription.status,
      error_message: error.message,
      error_stack: error.stack,
    });
  }
}

/**
 * サブスクリプション更新イベントの処理
 * Customer Portalでのプラン変更時に発火
 */
async function handleSubscriptionUpdated(stripe: any, supabase: any, subscription: any) {
  console.log("🚀 [LIVE環境] customer.subscription.updatedイベントを処理中");

  const subscriptionId = subscription.id;
  const customerId = subscription.customer;

  try {
    // サブスクリプションに紐づくユーザーを検索
    const { data: customerData, error: customerError } = await supabase
      .from("stripe_customers")
      .select("user_id")
      .eq("stripe_customer_id", customerId)
      .eq("environment", ENVIRONMENT)
      .single();

    if (customerError || !customerData) {
      console.error("🚀 [LIVE環境] Stripe顧客に紐づくユーザーが見つかりません:", customerError);
      return;
    }

    const userId = customerData.user_id;

    // #250: 今の契約と違う契約の更新（例: 移行で古い契約に「期間末で終了」を付けた）で、
    // 今の契約がまだ生きているなら user_subscriptions は触らない（行が古い契約に戻り解約予定と出るのを防ぐ）。
    // subscriptions テーブル（契約ごとの行）だけは更新する。
    const guard = await guardSubscriptionEvent(stripe, supabase, userId, "updated", subscription);
    if (!guard.apply) {
      if (subscription.current_period_end) {
        const { error: subOnlyError } = await supabase
          .from("subscriptions")
          .update({
            end_timestamp: new Date(subscription.current_period_end * 1000).toISOString()
          })
          .eq("stripe_subscription_id", subscriptionId)
          .eq("environment", ENVIRONMENT);
        if (subOnlyError) {
          console.error("🚀 [LIVE環境] subscriptions更新エラー:", subOnlyError);
        }
      }
      console.log(
        `⏭️ [LIVE環境] subscription.updated: 今の契約ではないため user_subscriptions を更新しません (${subscriptionId}, cancel_at_period_end=${subscription.cancel_at_period_end})`
      );
      return;
    }

    // 現在のプラン情報を取得（プラン変更検知用）
    const { data: currentSubData } = await supabase
      .from("user_subscriptions")
      .select("plan_type, duration")
      .eq("user_id", userId)
      .eq("environment", ENVIRONMENT)
      .single();

    const previousPlanType = currentSubData?.plan_type;
    const previousDuration = currentSubData?.duration;

    // 新しいプラン情報を取得
    const items = subscription.items.data;
    if (!items || items.length === 0) {
      console.error("サブスクリプションにアイテムがありません");
      return;
    }

    const priceId = items[0].price.id;
    const amount = items[0].price.unit_amount;

    console.log("🚀 [LIVE環境] プラン変更情報:", { subscriptionId, userId, priceId, amount });

    // Price からプランタイプと期間を判定（S4: env完全一致 → legacy導出 → fallback）
    const { planType, duration } = resolvePlanFromPrice(
      items[0].price,
      "customer.subscription.updated"
    );

    console.log("🚀 [LIVE環境] 判定結果:", { planType, duration, matchedPriceId: priceId });

    // キャンセル情報を取得
    const cancelAtPeriodEnd = subscription.cancel_at_period_end || false;
    const cancelAt = subscription.cancel_at
      ? new Date(subscription.cancel_at * 1000).toISOString()
      : null;

    // 次回更新日を取得
    const currentPeriodEnd = subscription.current_period_end
      ? new Date(subscription.current_period_end * 1000).toISOString()
      : null;

    console.log("🚀 [LIVE環境] サブスクリプション情報:", {
      cancelAtPeriodEnd,
      cancelAt,
      currentPeriodEnd
    });

    // user_subscriptionsテーブルを更新
    // BUG-1対策: incomplete のスナップショットで is_active=true を潰さない（同上）。
    const isActivePatch = await resolveIsActivePatch(stripe, subscription);
    // #250: 移行契約は出どころを既存値のまま保持（created より先に updated が届いても上書きしない）
    const isFeeMigration = isFeeMigrationSubscription(subscription.metadata);
    // #213 A2: この update は stripe_subscription_id も書き換えるため、新しい契約の
    // updated が created/checkout.completed より先に届くと「同じ契約」に見えてしまう。
    // 同じルールで source_group も決める（同じ契約＝プラン変更なら既存値を保持）。
    const sourceGroupPatch = await resolveSourceGroupPatchForUser(
      supabase,
      userId,
      subscriptionId,
      subscription.metadata?.source_group,
      isFeeMigration
    );
    // #233: 同じルールで source_path / first_touch_* も決める
    const attributionPatch = await resolveAttributionPatchForUser(
      supabase,
      userId,
      subscriptionId,
      mergeAttributionMetadata(subscription.metadata),
      isFeeMigration
    );
    const { error: updateError } = await supabase
      .from("user_subscriptions")
      .update({
        plan_type: planType,
        duration: duration,
        // #381: 有効にする時だけ前回の解約日時を消す
        ...withCanceledAtCleared(isActivePatch),
        ...sourceGroupPatch,
        ...attributionPatch,
        stripe_subscription_id: subscriptionId,
        cancel_at_period_end: cancelAtPeriodEnd,
        cancel_at: cancelAt,
        current_period_end: currentPeriodEnd,
        updated_at: new Date().toISOString()
      })
      .eq("user_id", userId)
      .eq("environment", ENVIRONMENT);

    if (updateError) {
      console.error("🚀 [LIVE環境] user_subscriptions更新エラー:", updateError);
    } else {
      console.log(`✅ [LIVE環境] プラン変更完了: ${planType} (${duration}ヶ月)`);
    }

    // subscriptionsテーブルも更新
    const { error: subUpdateError } = await supabase
      .from("subscriptions")
      .update({
        end_timestamp: new Date(subscription.current_period_end * 1000).toISOString()
      })
      .eq("stripe_subscription_id", subscriptionId)
      .eq("environment", ENVIRONMENT);

    if (subUpdateError) {
      console.error("🚀 [LIVE環境] subscriptions更新エラー:", subUpdateError);
    }

    // ========================================
    // 📧 プラン変更メール送信（実際にプランが変わった場合のみ）
    // ========================================
    const planActuallyChanged = previousPlanType !== planType || previousDuration !== duration;

    if (planActuallyChanged && previousPlanType) {
      console.log(`📧 [LIVE環境] プラン変更検知: ${previousPlanType}(${previousDuration}ヶ月) → ${planType}(${duration}ヶ月)`);

      try {
        const customer = await stripe.customers.retrieve(customerId);
        if (!customer.deleted && customer.email) {
          const planDisplayName = getPlanDisplayName(planType, duration);
          const planChangeEmail = generatePlanChangeEmail(planDisplayName);
          await sendEmailSafe({
            to: customer.email,
            subject: planChangeEmail.subject,
            html: planChangeEmail.html,
          });

        }
      } catch (emailError) {
        console.warn(`⚠️ [LIVE環境] プラン変更メール送信失敗（続行）:`, emailError);
      }
    } else {
      console.log(`📧 [LIVE環境] プラン変更なし（メール送信スキップ）: cancel_at_period_end=${cancelAtPeriodEnd}`);
    }

  } catch (error) {
    // Phase 6-2: 強化されたエラーログ
    console.error("❌ [LIVE環境] サブスクリプション更新処理エラー");
    console.error(`📋 エラーコンテキスト:`, {
      event_type: "customer.subscription.updated",
      subscription_id: subscription.id,
      customer_id: subscription.customer,
      status: subscription.status,
      current_period_end: subscription.current_period_end,
      cancel_at_period_end: subscription.cancel_at_period_end,
      error_message: error.message,
      error_stack: error.stack,
    });
  }
}
