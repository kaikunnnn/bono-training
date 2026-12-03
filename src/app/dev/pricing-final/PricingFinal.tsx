"use client";

/**
 * 料金ページ L4（確定仕様）— production 志向のクリーンな合成。
 *
 * L4 の並び（pricing-layout の検証で確定）:
 *   Hero(簡潔) → 価格カード(詳細リンク付) → プラン説明 → 実績(社会的証明) → 価格カード再掲
 *
 * 部品は全て production パスの共通コンポーネント（@/components/pricing/*）を合成する。
 * 期間 state（既定=3ヶ月主軸）を上下2つの PlanCards で共有し、トグル操作を連動させる。
 * 実績・アウトプットは Server Component（Sanity 取得済み）を achievementSlot として受け取る。
 *
 * レイアウト: ページ全体を左揃え（中央寄せクラスを使わない。max-width＋読みやすい幅）。
 * 見出し階層: h1 はこのページに1つだけ。各セクションは h2 以下（PlanCards=h2 等）。
 */

import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useRouter, useSearchParams, usePathname } from "next/navigation";
import type { PlanType, PlanDuration } from "@/types/subscription";
import { PricingHero } from "@/components/pricing/PricingHero";
import { PlanCards } from "@/components/pricing/PlanCards";
import { PlanDetail } from "@/components/pricing/PlanDetail";
import { getPlanPriceView } from "@/lib/pricing/price";
import { createCheckoutSession } from "@/lib/services/stripe";
import {
  CheckoutRedirectScreen,
  type CheckoutRedirectStatus,
} from "@/components/pricing/CheckoutRedirectScreen";
import type { SignupPlanIntent } from "@/lib/pricing/intent";
import { trackBeginCheckout, trackViewPlans } from "@/lib/analytics";
import { parsePricingFrom } from "@/lib/activity-utils";
import {
  rememberPricingSource,
  rememberPricingSourcePath,
} from "@/lib/pricing-source";

interface PricingFinalProps {
  /** 実績・アウトプット（Server Component で Sanity 取得済みの ReactNode） */
  achievementSlot: ReactNode;
  /**
   * 有効契約者向けの管理ストリップ（任意）。PricingHero の直後にレンダリングする。
   * 未指定なら何も出ない（/dev/pricing-final は無影響）。/subscription 側で
   * 契約者のときだけ「現在のプラン＋プラン管理ボタン」を ReactNode として渡す。
   */
  managementSlot?: ReactNode;
  // ---- 購読状態（Server で取得済み）。上下 2 つの PlanCards へそのまま渡す。 ----
  isLoggedIn: boolean;
  isSubscribed: boolean;
  currentPlanType: PlanType | null;
  currentDuration: PlanDuration | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
}

export function PricingFinal({
  achievementSlot,
  managementSlot,
  isLoggedIn,
  isSubscribed,
  currentPlanType,
  currentDuration,
  currentPeriodEnd,
  cancelAtPeriodEnd,
}: PricingFinalProps) {
  // 期間 state（既定=3ヶ月主軸）。上下の PlanCards の期間トグルで共有・連動する。
  const [duration, setDuration] = useState<PlanDuration>(3);

  const router = useRouter();
  const searchParams = useSearchParams();
  // 現在のパス（このコンポーネントは /subscription と /dev/pricing-final の両方でホスト
  // される）。intent 消費後の URL 書き換え先を現在パス基準にし、別ページへ飛ばさない。
  const pathname = usePathname();
  // intent の多重消費防止（同一マウント中に一度だけ自動 checkout を起動する）。
  const intentConsumed = useRef(false);

  // 登録直後の自動 Checkout の間は、料金ページの代わりに「お支払い画面に移動しています」を出す。
  // 以前は決済画面が開くまでの1〜2秒、料金ページがそのまま見えて「あれ？」となっていた（2026-12-02 実機）。
  // 初回描画の時点で判定する（useEffect を待つと一瞬料金ページが映るため）。
  const [autoIntent] = useState<SignupPlanIntent | null>(() => {
    if (!isLoggedIn || isSubscribed) return null;
    const plan = searchParams.get("intent_plan");
    const d = searchParams.get("intent_duration");
    if ((plan === "standard" || plan === "feedback") && (d === "1" || d === "3")) {
      return { plan, duration: Number(d) as PlanDuration };
    }
    return null;
  });
  const [redirectStatus, setRedirectStatus] = useState<CheckoutRedirectStatus | null>(
    autoIntent ? "redirecting" : null,
  );
  const [redirectMessage, setRedirectMessage] = useState<string | null>(null);

  // Stripe から「戻る」でこのページがブラウザの保存から復元されたとき、移動中の画面のまま止まらないようにする
  useEffect(() => {
    const onPageShow = (e: PageTransitionEvent) => {
      if (e.persisted) setRedirectStatus(null);
    };
    window.addEventListener("pageshow", onPageShow);
    return () => window.removeEventListener("pageshow", onPageShow);
  }, []);

  /** 決済画面を開く。開けなかったとき（以前は何も出なかった・268-C Q2）は理由ともう一度のボタンを出す */
  const openCheckout = async (plan: PlanType, intentDuration: PlanDuration) => {
    const view = getPlanPriceView(plan, intentDuration);
    const totalForDuration = intentDuration === 3 ? view.total3m : view.monthly1m;
    trackBeginCheckout(plan, totalForDuration, intentDuration);
    const returnUrl = `${window.location.origin}/subscription/success?plan=${plan}&duration=${intentDuration}`;
    try {
      const { url, error, restored, message } = await createCheckoutSession(
        returnUrl,
        plan,
        intentDuration
      );
      if (url) {
        window.location.href = url;
        return;
      }
      if (restored) {
        setRedirectMessage(
          message ||
            "既存の契約を確認し、アカウントに復元しました。ページを再読み込みすると会員として表示されます。"
        );
        setRedirectStatus(autoIntent ? "restored" : null);
        router.refresh();
        return;
      }
      setRedirectMessage(error?.message ?? null);
      setRedirectStatus(autoIntent ? "error" : null);
    } catch {
      setRedirectMessage(null);
      setRedirectStatus(autoIntent ? "error" : null);
    }
  };

  // GA4 view_plans（#213 A1）: 料金ページ表示時に1回。from=CTA の出どころ（?from=）。
  // document.referrer はクライアント遷移で更新されないため、出どころは from で見る。
  const viewPlansTracked = useRef(false);
  const fromParam = parsePricingFrom(searchParams.get("from"));
  useEffect(() => {
    if (viewPlansTracked.current) return;
    viewPlansTracked.current = true;
    trackViewPlans(document.referrer || undefined, fromParam);
  }, [fromParam]);

  // #213 A2: 出どころ（from）を決済まで持ち回る（last-click・cookie）。
  // 有効な from のときだけ上書きし、from 無し（ログイン/登録後の戻り等）では消さない。
  // 保存値は createCheckoutSession が読み、Stripe metadata.source_group に載る。
  // #233: 同じタイミングで「ボタンを押したページ」（直前に表示したパス）も cookie に写す。
  useEffect(() => {
    if (!fromParam) return;
    rememberPricingSource(fromParam);
    rememberPricingSourcePath();
  }, [fromParam]);

  // 上下 2 つの PlanCards / PlanDetail に共通で渡す購読状態。
  const subscriptionProps = {
    isLoggedIn,
    isSubscribed,
    currentPlanType,
    currentDuration,
    currentPeriodEnd,
    cancelAtPeriodEnd,
  };

  // ---- S2: 登録完了後の自動 Checkout（intent 消費） ----
  // 未ログイン CTA は /signup?redirectTo=<現在パス>?intent_plan=..&intent_duration=..
  // へ遷移する（PlanCtaButton・現在パス基準）。登録完了でこの URL に戻ってきたとき、下記条件を満たせば
  // 自動で Stripe Checkout を起動し、ユーザーの再クリックを省く。
  //
  // 発火条件（すべて満たすとき一度だけ）:
  //   ログイン済み && 未課金 && intent が有効（standard/feedback × 1/3）。
  //
  // ⚠️ email 確認が必要な設定の制約:
  //   signUp 直後にメール確認が要る場合、確認完了までセッションが張られず isLoggedIn=false。
  //   その間は何もしない（intent は URL に残す）。ユーザーが確認後に（intent 付き URL へ）
  //   再訪したときに、未消費 intent で自動起動する、という挙動になる。
  useEffect(() => {
    if (intentConsumed.current) return;

    const intentPlan = searchParams.get("intent_plan");
    const intentDurationRaw = searchParams.get("intent_duration");
    if (!intentPlan || !intentDurationRaw) return;

    // 未ログイン（セッション無し）なら何もしない。intent は URL に残す。
    if (!isLoggedIn) return;
    // 既に課金中なら checkout 不要。
    if (isSubscribed) return;

    // intent の妥当性（standard/feedback × 1/3 のみ）。
    const validPlan = intentPlan === "standard" || intentPlan === "feedback";
    const intentDuration = Number(intentDurationRaw) as PlanDuration;
    const validDuration = intentDuration === 1 || intentDuration === 3;
    if (!validPlan || !validDuration) return;

    // ここで消費確定（多重起動防止）。
    intentConsumed.current = true;
    const plan = intentPlan as PlanType;

    // intent クエリを URL から除去（scroll 維持）。戻る/再マウント時の再発火を防ぐ。
    const params = new URLSearchParams(searchParams.toString());
    params.delete("intent_plan");
    params.delete("intent_duration");
    const query = params.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, {
      scroll: false,
    });

    // 自動 Checkout 起動。openCheckout の状態更新は通信の後（同期では呼ばない）。
    // intentConsumed で一度だけ動くので、毎回作り直される openCheckout は依存に入れない。
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void openCheckout(plan, intentDuration);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, isLoggedIn, isSubscribed, router, pathname]);

  if (autoIntent && redirectStatus) {
    return (
      <CheckoutRedirectScreen
        intent={autoIntent}
        status={redirectStatus}
        message={redirectMessage}
        onRetry={() => {
          setRedirectStatus("redirecting");
          setRedirectMessage(null);
          void openCheckout(autoIntent.plan, autoIntent.duration);
        }}
        onBack={() => setRedirectStatus(null)}
      />
    );
  }

  return (
    <div className="mx-auto w-full max-w-[1040px] px-4 py-12">
      {/* ページ主見出し（h1）は PricingHero が担う（「料金プラン」→統合h1） */}
      <div className="flex flex-col gap-16">
        {/* 1. ヘッダー＋価格カード（ファーストビュー統合ブロック）。
            Hero→トグルは 24px（mt-6）。この2要素を1グループにまとめることで、
            外側 gap-16（64px）は次セクション(PlanDetail)との間にのみ効く。 */}
        <div>
          {/* ヘッダー（料金プラン／統合h1／支払いリンク・border-b無し） */}
          <PricingHero />

          {/* 有効契約者向けの管理ストリップ（任意 slot）。未指定なら描画されない
              （/dev/pricing-final は無影響）。/subscription 側で契約者のときだけ渡す。 */}
          {managementSlot}

          {/* 価格カード（トグル付き・各カード末尾に「詳細を見る」）。ヘッダーから 24px。 */}
          <div className="mt-6">
            <PlanCards
              duration={duration}
              onDurationChange={setDuration}
              detailAnchors={{
                standard: "#detail-standard",
                feedback: "#detail-feedback",
              }}
              {...subscriptionProps}
            />
          </div>
        </div>

        {/* 3. プラン説明（変化ストーリー・詳細）。CTA は共通課金フローに配線（期間連動）。 */}
        <PlanDetail duration={duration} {...subscriptionProps} />

        {/* 4. 実績・アウトプット（社会的証明。Server Component slot）。
            ②③⑤と同じセクション区切り（border-t + pt-14=56px）で整合させる。
            AchievementHighlightSection は paddingY={0} で内部上パディング無しのため二重にならない。 */}
        <section className="border-t border-border pt-14">{achievementSlot}</section>

        {/* 5. 価格カード再掲（トグル無し・簡易見出しのみ。期間は上と連動）。
            ②③④と同じセクション区切り（border-t + pt-14=56px）で整合させる。 */}
        <section className="border-t border-border pt-14">
          <PlanCards
            duration={duration}
            onDurationChange={setDuration}
            heading="まずは気になるプランから始めよう"
            showToggle={false}
            {...subscriptionProps}
          />
        </section>
      </div>
    </div>
  );
}
