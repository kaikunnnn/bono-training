import { describe, it, expect } from "vitest";
import { parseSignupPlanIntent, getSignupPlanLabel } from "@/lib/pricing/intent";

// PlanCtaButton が作る形（useSearchParams で読んだあとのデコード済みの値）
const rt = (path: string, plan: string, duration: string) =>
  `${path}?intent_plan=${plan}&intent_duration=${duration}`;

describe("parseSignupPlanIntent", () => {
  it.each([
    ["standard", "3", { plan: "standard", duration: 3 }, "スタンダード・3ヶ月"],
    ["standard", "1", { plan: "standard", duration: 1 }, "スタンダード・毎月払い"],
    ["feedback", "3", { plan: "feedback", duration: 3 }, "フィードバック・3ヶ月"],
    ["feedback", "1", { plan: "feedback", duration: 1 }, "フィードバック・毎月払い"],
  ])("正常: %s / %s", (plan, duration, expected, label) => {
    const intent = parseSignupPlanIntent(rt("/subscription", plan, duration));
    expect(intent).toEqual(expected);
    expect(getSignupPlanLabel(intent!)).toBe(label);
  });

  it("料金ページの3つのパスを受け付ける", () => {
    for (const path of ["/subscription", "/dev/pricing-final", "/dev/pricing-consult"]) {
      expect(parseSignupPlanIntent(rt(path, "standard", "3"))).not.toBeNull();
    }
  });

  it("不正なプランは null", () => {
    for (const plan of ["foo", "", "Standard", "toString", "__proto__"]) {
      expect(parseSignupPlanIntent(rt("/subscription", plan, "3"))).toBeNull();
    }
  });

  it("不正な期間は null（2 / 03 / 3abc / 空）", () => {
    for (const d of ["2", "03", "3abc", "", " 3", "3.0"]) {
      expect(parseSignupPlanIntent(rt("/subscription", "standard", d))).toBeNull();
    }
  });

  it("欠け・重複は null", () => {
    expect(parseSignupPlanIntent("/subscription?intent_plan=standard")).toBeNull();
    expect(parseSignupPlanIntent("/subscription?intent_duration=3")).toBeNull();
    expect(parseSignupPlanIntent("/subscription")).toBeNull();
    expect(
      parseSignupPlanIntent("/subscription?intent_plan=standard&intent_plan=feedback&intent_duration=3"),
    ).toBeNull();
    expect(
      parseSignupPlanIntent("/subscription?intent_plan=standard&intent_duration=3&intent_duration=3"),
    ).toBeNull();
  });

  it("外部URL・//evil・料金ページ以外のパス・null は null", () => {
    expect(parseSignupPlanIntent(null)).toBeNull();
    expect(parseSignupPlanIntent("")).toBeNull();
    expect(parseSignupPlanIntent(rt("https://evil.example/subscription", "standard", "3"))).toBeNull();
    expect(parseSignupPlanIntent(rt("//evil.example/subscription", "standard", "3"))).toBeNull();
    expect(parseSignupPlanIntent(rt("/\\evil.example/subscription", "standard", "3"))).toBeNull();
    expect(parseSignupPlanIntent(rt("/", "standard", "3"))).toBeNull();
    expect(parseSignupPlanIntent(rt("/lessons", "standard", "3"))).toBeNull();
    expect(parseSignupPlanIntent(rt("/subscription/success", "standard", "3"))).toBeNull();
    expect(parseSignupPlanIntent(rt("/subscription/", "standard", "3"))).toBeNull();
  });
});
