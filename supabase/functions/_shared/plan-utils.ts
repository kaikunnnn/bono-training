/**
 * Stripe Price ID から plan_type と duration を判定する関数
 *
 * 重要: Stripe の Price ID を使って判定することで、価格変更時にも安定した動作を保証します。
 * 価格（amount）ベースの判定は価格変更時に plan_type が変わってしまうため使用しません。
 */

export interface PlanInfo {
  planType: string;
  duration: number;
}

/**
 * Stripe Price ID から plan_type と duration を取得
 *
 * @param priceId - Stripe の Price ID (例: price_1OIiMRKUVUnt8GtyMGSJIH8H)
 * @returns PlanInfo オブジェクト { planType, duration }
 *
 * マッピング:
 * - price_1RStBiKUVUnt8GtynMfKweby → standard (1ヶ月)
 * - price_1RStCiKUVUnt8GtyKJiieo6d → standard (3ヶ月)
 * - price_1OIiMRKUVUnt8GtyMGSJIH8H → feedback (1ヶ月) [Growthプラン]
 * - price_1OIiMRKUVUnt8GtyttXJ71Hz → feedback (3ヶ月) [Growthプラン]
 *
 * デフォルト: standard (1ヶ月)
 */
export function getPlanInfo(priceId: string): PlanInfo {
  const planMap: Record<string, PlanInfo> = {
    price_1RStBiKUVUnt8GtynMfKweby: { planType: "standard", duration: 1 },
    price_1RStCiKUVUnt8GtyKJiieo6d: { planType: "standard", duration: 3 },
    price_1OIiMRKUVUnt8GtyMGSJIH8H: { planType: "feedback", duration: 1 },
    price_1OIiMRKUVUnt8GtyttXJ71Hz: { planType: "feedback", duration: 3 },
  };

  return planMap[priceId] || { planType: "standard", duration: 1 };
}

// ============================================================================
// S4: Stripe Price オブジェクトから (plan_type, duration) を導出する
//     旧サイト(Memberstack)由来の legacy price は price ID が不明なため、
//     price ID の対応表ではなく Price オブジェクトの実データから導出する。
//     「未知→standard/1 に握り潰す」ことは絶対にしない（曖昧なら null を返す）。
// ============================================================================

/** derivePlanFromPrice が受け取る Stripe Price の最小形（実SDKの Price と互換） */
export interface StripePriceLike {
  id?: string;
  unit_amount?: number | null;
  nickname?: string | null;
  recurring?: { interval?: string | null; interval_count?: number | null } | null;
  /** 文字列(未展開のproduct ID) または expand済みの Product オブジェクト */
  product?:
    | string
    | { name?: string | null; deleted?: boolean | null }
    | null;
}

/** plan_type を示唆するキーワード（product名 / nickname から拾う） */
const FEEDBACK_KEYWORDS = ["feedback", "フィードバック", "growth", "グロース"];
const STANDARD_KEYWORDS = ["standard", "スタンダード", "basic", "ベーシック"];

/**
 * Tier 3 用の unit_amount(円・JPYはゼロ小数通貨のためそのまま円額) 完全一致テーブル。
 * 現行4価格 + 確証のある legacy のみを列挙する。
 * ⚠️ 曖昧な金額（例: legacy 26,400円 = plan_type不明）は載せない。
 *    載せると誤ったプランを課金状態に書き込むため、null(fail loud)に倒す。
 */
const EXACT_AMOUNT_TABLE: Record<number, PlanInfo> = {
  6800: { planType: "standard", duration: 1 }, // 現行 standard 1ヶ月 6,800円
  17400: { planType: "standard", duration: 3 }, // 現行 standard 3ヶ月 合計17,400円
  15800: { planType: "feedback", duration: 1 }, // 現行 feedback 1ヶ月 15,800円
  41400: { planType: "feedback", duration: 3 }, // 現行 feedback 3ヶ月 合計41,400円
  11940: { planType: "standard", duration: 3 }, // legacy standard 3ヶ月 合計11,940円
};

/** recurring.interval_count から duration を導く（3ヶ月契約 → 3、その他 → 1） */
function durationFromRecurring(price: StripePriceLike): number {
  const count = price.recurring?.interval_count;
  return count === 3 ? 3 : 1;
}

/** product名 / nickname を結合した小文字テキストを返す（キーワード判定用） */
function planTextSignals(price: StripePriceLike): string {
  const parts: string[] = [];
  if (price.nickname) parts.push(price.nickname);
  if (price.product && typeof price.product === "object") {
    // deleted な product は name を持たないためスキップ
    if (!price.product.deleted && price.product.name) {
      parts.push(price.product.name);
    }
  }
  return parts.join(" ").toLowerCase();
}

/**
 * Stripe Price オブジェクトから plan_type / duration を導出する。
 *
 * 判定順（positive signal のみ。曖昧なら null）:
 *  - Tier 2: product名 / nickname のキーワード一致で plan_type を決め、
 *            duration は recurring.interval_count から決める。
 *  - Tier 3: unit_amount の完全一致テーブル（現行4価格 + 確証legacy）。
 *  - どれにも当たらなければ null（呼び出し側で fail loud）。
 *
 * ※ Tier 1（env-varのprice ID完全一致）は各呼び出し側が先に行う前提。
 *
 * @returns 導出できれば PlanInfo、判定不能なら null
 */
export function derivePlanFromPrice(price: StripePriceLike | null | undefined): PlanInfo | null {
  if (!price) return null;

  // Tier 2: 名称キーワード（product名 / nickname）
  const text = planTextSignals(price);
  if (text) {
    const isFeedback = FEEDBACK_KEYWORDS.some((k) => text.includes(k));
    const isStandard = STANDARD_KEYWORDS.some((k) => text.includes(k));
    // 両方 or 片方だけ確実にヒットした場合のみ採用（feedback優先で衝突回避）
    if (isFeedback && !isStandard) {
      return { planType: "feedback", duration: durationFromRecurring(price) };
    }
    if (isStandard && !isFeedback) {
      return { planType: "standard", duration: durationFromRecurring(price) };
    }
    // 両方ヒット/両方ハズレはキーワード判定を諦め Tier 3 へ落とす
  }

  // Tier 3: unit_amount 完全一致
  if (typeof price.unit_amount === "number" && price.unit_amount in EXACT_AMOUNT_TABLE) {
    return { ...EXACT_AMOUNT_TABLE[price.unit_amount] };
  }

  // 判定不能 → null（standard/1 に握り潰さない）
  return null;
}

// ============================================================================
// 課金時のプラン判定（入会・更新の支払い・プラン変更・旧サイト同期で共通）
//   - 決めるのは Stripe の Price（実際に請求している価格）。決済画面に付けたメモ（metadata）は
//     価格から種類が分からないときの手がかりにだけ使う（2026-12-02: 入会時にメモの期間が無く
//     3ヶ月の人が1ヶ月と書かれた件の恒久対策）。
//   - 期間は Price の recurring.interval_count（1 or 3）があれば必ずそれに合わせる。
//     種類が分からない legacy 価格でも、期間まで 1 に倒さない。
// ============================================================================

/** 現行4価格の Price ID（環境変数から渡す。無いものは undefined） */
export interface CurrentPriceIds {
  standard1m?: string | null;
  standard3m?: string | null;
  feedback1m?: string | null;
  feedback3m?: string | null;
}

/** 決済画面に付けたメモ（session.metadata）のうちプランに関わるもの */
export interface PlanMetadataHint {
  plan_type?: string | null;
  duration?: string | number | null;
}

/**
 * どこから決めたか。
 * price_id: 現行価格の ID 一致 / derived: 価格の中身から導出 /
 * metadata: 種類が価格から分からずメモから / fallback: どれも無く standard
 */
export type PlanSource = "price_id" | "derived" | "metadata" | "fallback";

export interface ResolvedPlan extends PlanInfo {
  source: PlanSource;
  /** 価格から決めた結果とメモが食い違ったとき true（ログで警告を出すため） */
  metadataMismatch: boolean;
  /** 種類・期間の判定で recurring に合わせて期間を直したとき true */
  durationFromRecurring: boolean;
}

const PLAN_TYPES = ["standard", "feedback"];

function hintPlanType(hint?: PlanMetadataHint | null): string | null {
  const v = hint?.plan_type;
  return typeof v === "string" && PLAN_TYPES.includes(v) ? v : null;
}

function hintDuration(hint?: PlanMetadataHint | null): number | null {
  const raw = hint?.duration;
  const n = typeof raw === "number" ? raw : typeof raw === "string" ? parseInt(raw, 10) : NaN;
  return n === 1 || n === 3 ? n : null;
}

/** Price の請求間隔（1 or 3 ヶ月）。月単位で 1・3 以外なら null */
export function recurringMonths(price: StripePriceLike | null | undefined): number | null {
  const r = price?.recurring;
  if (!r || (r.interval && r.interval !== "month")) return null;
  return r.interval_count === 1 || r.interval_count === 3 ? r.interval_count : null;
}

/**
 * Stripe Price（＋任意で決済画面のメモ）から plan_type / duration を決める。純粋関数。
 *
 * 種類（plan_type）: 現行価格の ID 一致 → 価格の中身から導出 → メモ → standard
 * 期間（duration）: 価格の請求間隔（1 or 3）があれば常にそれ。無ければ上と同じ順
 */
export function resolvePlanInfo(
  price: StripePriceLike | null | undefined,
  ids: CurrentPriceIds,
  hint?: PlanMetadataHint | null,
): ResolvedPlan {
  const id = price?.id;
  let base: PlanInfo | null = null;
  let source: PlanSource = "fallback";
  if (id && id === ids.standard1m) base = { planType: "standard", duration: 1 };
  else if (id && id === ids.standard3m) base = { planType: "standard", duration: 3 };
  else if (id && id === ids.feedback1m) base = { planType: "feedback", duration: 1 };
  else if (id && id === ids.feedback3m) base = { planType: "feedback", duration: 3 };
  if (base) source = "price_id";
  if (!base) {
    const derived = derivePlanFromPrice(price);
    if (derived) {
      base = derived;
      source = "derived";
    }
  }
  const hintType = hintPlanType(hint);
  const hintDur = hintDuration(hint);
  if (!base) {
    if (hintType) {
      base = { planType: hintType, duration: hintDur ?? 1 };
      source = "metadata";
    } else {
      base = { planType: "standard", duration: hintDur ?? 1 };
      source = "fallback";
    }
  }
  const months = recurringMonths(price);
  const durationFromRecurring = months !== null && months !== base.duration;
  const duration = months ?? base.duration;
  const planType = base.planType;
  const metadataMismatch =
    (hintType !== null && hintType !== planType) || (hintDur !== null && hintDur !== duration);
  return { planType, duration, source, metadataMismatch, durationFromRecurring };
}
