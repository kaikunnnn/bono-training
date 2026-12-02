/**
 * derivePlanFromPrice（S4）のユニットテスト
 *   - オフライン・外部import無し（deno test で高速に回る）
 *   - 現行4価格 + legacy + 未知(fail loud=null) を網羅
 *
 * 実行: deno test supabase/functions/_shared/plan-utils.test.ts
 */

import {
  assertEquals,
} from "https://deno.land/std@0.190.0/testing/asserts.ts";
import { derivePlanFromPrice, type StripePriceLike } from "./plan-utils.ts";

// ---- Tier 3: unit_amount 完全一致（現行4価格） ----

Deno.test("現行 standard 1ヶ月(6,800円)→ standard/1", () => {
  const price: StripePriceLike = {
    id: "price_x",
    unit_amount: 6800,
    recurring: { interval: "month", interval_count: 1 },
  };
  assertEquals(derivePlanFromPrice(price), { planType: "standard", duration: 1 });
});

Deno.test("現行 standard 3ヶ月(17,400円)→ standard/3", () => {
  const price: StripePriceLike = {
    id: "price_x",
    unit_amount: 17400,
    recurring: { interval: "month", interval_count: 3 },
  };
  assertEquals(derivePlanFromPrice(price), { planType: "standard", duration: 3 });
});

Deno.test("現行 feedback 1ヶ月(15,800円)→ feedback/1", () => {
  const price: StripePriceLike = {
    id: "price_x",
    unit_amount: 15800,
    recurring: { interval: "month", interval_count: 1 },
  };
  assertEquals(derivePlanFromPrice(price), { planType: "feedback", duration: 1 });
});

Deno.test("現行 feedback 3ヶ月(41,400円)→ feedback/3", () => {
  const price: StripePriceLike = {
    id: "price_x",
    unit_amount: 41400,
    recurring: { interval: "month", interval_count: 3 },
  };
  assertEquals(derivePlanFromPrice(price), { planType: "feedback", duration: 3 });
});

// ---- Tier 3: legacy（確証のある金額のみ） ----

Deno.test("legacy standard 3ヶ月(11,940円)→ standard/3", () => {
  const price: StripePriceLike = {
    id: "price_legacy",
    unit_amount: 11940,
    recurring: { interval: "month", interval_count: 3 },
  };
  assertEquals(derivePlanFromPrice(price), { planType: "standard", duration: 3 });
});

// ---- Tier 2: product名 / nickname キーワード ----

Deno.test("product名に feedback → feedback、duration は interval_count(3)", () => {
  const price: StripePriceLike = {
    id: "price_unknown_amount",
    unit_amount: 999999, // amountテーブルに無い
    recurring: { interval: "month", interval_count: 3 },
    product: { name: "BONO Feedback Plan" },
  };
  assertEquals(derivePlanFromPrice(price), { planType: "feedback", duration: 3 });
});

Deno.test("legacy product名 Growth → feedback（旧名Growth＝feedback）", () => {
  const price: StripePriceLike = {
    id: "price_growth",
    unit_amount: 777777,
    recurring: { interval: "month", interval_count: 1 },
    product: { name: "Growthプラン" },
  };
  assertEquals(derivePlanFromPrice(price), { planType: "feedback", duration: 1 });
});

Deno.test("nickname に standard → standard、duration 既定1", () => {
  const price: StripePriceLike = {
    id: "price_nick",
    unit_amount: 555555,
    nickname: "Standard Monthly (legacy)",
    recurring: { interval: "month", interval_count: 1 },
  };
  assertEquals(derivePlanFromPrice(price), { planType: "standard", duration: 1 });
});

Deno.test("キーワードが amount より優先される（product feedback だが amount は standard の金額）", () => {
  const price: StripePriceLike = {
    id: "price_conflict",
    unit_amount: 6800, // これはstandardの金額だが…
    recurring: { interval: "month", interval_count: 1 },
    product: { name: "Feedback (special)" }, // 名称はfeedback
  };
  // Tier2(名称)が先に効くので feedback
  assertEquals(derivePlanFromPrice(price), { planType: "feedback", duration: 1 });
});

Deno.test("deleted な product は name を無視して amount へ落ちる", () => {
  const price: StripePriceLike = {
    id: "price_deleted_prod",
    unit_amount: 6800,
    recurring: { interval: "month", interval_count: 1 },
    product: { deleted: true },
  };
  assertEquals(derivePlanFromPrice(price), { planType: "standard", duration: 1 });
});

// ---- 未知(fail loud): null を返す ----

Deno.test("未知の金額(26,400=2640000・plan_type不明)→ null（standard/1に握り潰さない）", () => {
  const price: StripePriceLike = {
    id: "price_ambiguous",
    unit_amount: 2640000,
    recurring: { interval: "month", interval_count: 3 },
  };
  assertEquals(derivePlanFromPrice(price), null);
});

Deno.test("金額もキーワードも手がかり無し → null", () => {
  const price: StripePriceLike = {
    id: "price_mystery",
    unit_amount: 123456,
    recurring: { interval: "month", interval_count: 1 },
  };
  assertEquals(derivePlanFromPrice(price), null);
});

Deno.test("product が未展開(文字列ID)かつ amount不明 → null", () => {
  const price: StripePriceLike = {
    id: "price_str_prod",
    unit_amount: 424242,
    product: "prod_ABC123",
  };
  assertEquals(derivePlanFromPrice(price), null);
});

Deno.test("price が null/undefined → null", () => {
  assertEquals(derivePlanFromPrice(null), null);
  assertEquals(derivePlanFromPrice(undefined), null);
});

Deno.test("standard と feedback の両キーワードが混在 → Tier2を諦め amount へ", () => {
  const price: StripePriceLike = {
    id: "price_both",
    unit_amount: 15800, // feedback 1M の金額
    recurring: { interval: "month", interval_count: 1 },
    product: { name: "Standard→Feedback upgrade" }, // 両方含む
  };
  // 名称は曖昧 → amountテーブルで feedback/1
  assertEquals(derivePlanFromPrice(price), { planType: "feedback", duration: 1 });
});

// ---- resolvePlanInfo（課金時のプラン判定。価格を優先し、メモは手がかりだけ） ----
import { resolvePlanInfo } from "./plan-utils.ts";

const IDS = {
  standard1m: "price_std1",
  standard3m: "price_std3",
  feedback1m: "price_fb1",
  feedback3m: "price_fb3",
};

Deno.test("resolvePlanInfo: 現行3ヶ月の価格でメモに期間が無い → standard/3（9/12〜14 の件）", () => {
  const r = resolvePlanInfo(
    { id: "price_std3", unit_amount: 17400, recurring: { interval: "month", interval_count: 3 } },
    IDS,
    { plan_type: "standard" },
  );
  assertEquals([r.planType, r.duration, r.source], ["standard", 3, "price_id"]);
  assertEquals(r.metadataMismatch, false);
});

Deno.test("resolvePlanInfo: メモが空 → 価格で決める", () => {
  const r = resolvePlanInfo(
    { id: "price_fb3", unit_amount: 41400, recurring: { interval: "month", interval_count: 3 } },
    IDS,
    {},
  );
  assertEquals([r.planType, r.duration], ["feedback", 3]);
});

Deno.test("resolvePlanInfo: メモと価格が食い違う → 価格を採用し、食い違いの印", () => {
  const r = resolvePlanInfo(
    { id: "price_std3", unit_amount: 17400, recurring: { interval: "month", interval_count: 3 } },
    IDS,
    { plan_type: "standard", duration: "1" },
  );
  assertEquals([r.planType, r.duration], ["standard", 3]);
  assertEquals(r.metadataMismatch, true);
});

Deno.test("resolvePlanInfo: 種類が分からない legacy 3ヶ月(26,400円)でも期間は3", () => {
  const r = resolvePlanInfo(
    { id: "price_legacy", unit_amount: 26400, recurring: { interval: "month", interval_count: 3 } },
    IDS,
    null,
  );
  assertEquals([r.planType, r.duration, r.source], ["standard", 3, "fallback"]);
});

Deno.test("resolvePlanInfo: 種類が分からない価格はメモの種類を使い、期間は価格", () => {
  const r = resolvePlanInfo(
    { id: "price_legacy", unit_amount: 99999, recurring: { interval: "month", interval_count: 3 } },
    IDS,
    { plan_type: "feedback", duration: "1" },
  );
  assertEquals([r.planType, r.duration, r.source], ["feedback", 3, "metadata"]);
  assertEquals(r.metadataMismatch, true);
});

Deno.test("resolvePlanInfo: 価格が無い（アイテム無し）→ メモで決める（以前と同じ）", () => {
  const r = resolvePlanInfo(null, IDS, { plan_type: "feedback", duration: "3" });
  assertEquals([r.planType, r.duration, r.source], ["feedback", 3, "metadata"]);
});

Deno.test("resolvePlanInfo: 価格もメモも無い → standard/1（以前と同じ）", () => {
  const r = resolvePlanInfo(null, IDS, null);
  assertEquals([r.planType, r.duration, r.source], ["standard", 1, "fallback"]);
});

Deno.test("resolvePlanInfo: 現行1ヶ月の価格 → standard/1、メモの変な値は無視", () => {
  const r = resolvePlanInfo(
    { id: "price_std1", unit_amount: 6800, recurring: { interval: "month", interval_count: 1 } },
    IDS,
    { plan_type: "premium", duration: "x" },
  );
  assertEquals([r.planType, r.duration, r.source], ["standard", 1, "price_id"]);
  assertEquals(r.metadataMismatch, false);
});

Deno.test("resolvePlanInfo: legacy standard 3ヶ月(11,940円) → derived standard/3", () => {
  const r = resolvePlanInfo(
    { id: "price_old", unit_amount: 11940, recurring: { interval: "month", interval_count: 3 } },
    IDS,
  );
  assertEquals([r.planType, r.duration, r.source], ["standard", 3, "derived"]);
});
