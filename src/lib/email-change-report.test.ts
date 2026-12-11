import { describe, it, expect } from "vitest";
import { renderEmailChangeDm, renderEmailChangeOps, staleUnsynced } from "./email-change-report";

const row = (over: Partial<Parameters<typeof renderEmailChangeDm>[0][number]> = {}) => ({
  user_id: "u1",
  old_email: "old@example.com",
  new_email: "new@example.com",
  changed_at: "2026-12-10T00:30:00Z",
  stripe_synced_at: "2026-12-10T00:31:00Z",
  attempts: 1,
  ...over,
});

describe("renderEmailChangeDm", () => {
  it("変えた会員を 旧 → 新 で並べ、contacted.json の直し方を添える", () => {
    const t = renderEmailChangeDm([row()], [])!;
    expect(t).toContain("12/10 old@example.com → new@example.com");
    expect(t).toContain("contacted.json");
    expect(t).not.toContain("Stripe はまだ古いまま");
  });
  it("Stripe が合わせ残しなら分かるようにする", () => {
    const t = renderEmailChangeDm([row({ stripe_synced_at: null })], [row({ stripe_synced_at: null, attempts: 3 })])!;
    expect(t).toContain("Stripe はまだ古いまま");
    expect(t).toContain("3回失敗");
    expect(t).toContain("user_id u1");
  });
  it("何も無ければ null", () => {
    expect(renderEmailChangeDm([], [])).toBeNull();
  });
});

describe("renderEmailChangeOps", () => {
  it("件数だけでアドレスを出さない", () => {
    const t = renderEmailChangeOps(2, 1)!;
    expect(t).toContain("2人");
    expect(t).toContain("1人");
    expect(t).not.toContain("@");
  });
  it("0件なら null", () => {
    expect(renderEmailChangeOps(0, 0)).toBeNull();
  });
});

describe("staleUnsynced", () => {
  it("1時間以上たったものだけ", () => {
    const now = new Date("2026-12-10T02:00:00Z");
    const rows = [row({ changed_at: "2026-12-10T00:30:00Z" }), row({ changed_at: "2026-12-10T01:30:00Z" })];
    expect(staleUnsynced(rows, now)).toHaveLength(1);
  });
});
