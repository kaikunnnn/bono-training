// @vitest-environment node
// 日本時間の日付の文字（料金ページの次回更新日・更新前の声かけの更新日）。サーバーの時刻帯（Vercel は UTC）に左右されないこと
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { jstMonthDayWeekdayLabel, jstYearMonthDayLabel } from "@/lib/member-mail/dates";

describe("料金ページの次回更新日（jstYearMonthDayLabel）", () => {
  it.each([
    ["2026-12-10T20:36:00Z", "2026年12月11日"], // 日本時間 05:36。UTC の日付（10日）にしない
    ["2026-12-23T15:57:00+00:00", "2026年12月24日"], // 日本時間 00:57
    ["2026-12-31T15:00:00Z", "2027年1月1日"], // 年またぎ（日本時間 0:00）
    ["2026-12-31T14:59:59Z", "2026年12月31日"],
    ["2026-12-11T14:00:00Z", "2026年12月11日"], // 日本時間 23:00
  ])("%s → %s", (value, label) => {
    expect(jstYearMonthDayLabel(value)).toBe(label);
    expect(jstYearMonthDayLabel(new Date(value))).toBe(label);
  });

  it("メールの更新日と同じ日になる（0:00〜8:59 の更新でも前の日にならない）", () => {
    for (let h = 0; h < 24; h += 1) {
      const at = new Date(Date.UTC(2026, 11, 10, 15 + h)); // 日本時間 12/11 0:00 〜 23:00
      expect(jstYearMonthDayLabel(at)).toBe("2026年12月11日");
      expect(jstMonthDayWeekdayLabel(at)).toBe("12月11日（金）");
    }
  });

  it("読めない値は空文字（Invalid Date と出さない）", () => {
    expect(jstYearMonthDayLabel("not-a-date")).toBe("");
    expect(jstYearMonthDayLabel(new Date(Number.NaN))).toBe("");
  });

  it("料金ページはこの関数で日付を作る（toLocaleDateString の時刻帯なしの作り方に戻さない）", () => {
    const src = readFileSync(path.resolve(__dirname, "../../../app/subscription/page.tsx"), "utf8");
    expect(src).toContain("jstYearMonthDayLabel(dateString)");
    expect(src).not.toMatch(/toLocaleDateString\(/);
  });
});
