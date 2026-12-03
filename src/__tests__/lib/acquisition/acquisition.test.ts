import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  buildAcquisitionTouchRow,
  classifyDevice,
  classifySupabaseSignupError,
  isExternalTouch,
  normalizeAttemptId,
  normalizeSignupFailureReason,
  normalizeTouchPayload,
  parseTouchPayloadJson,
} from "@/lib/acquisition/acquisition-utils";
import {
  CHECKOUT_DEDUP_MS,
  SIGNUP_FAILURE_HOURLY_CAP,
  insertAcquisitionTouch,
  insertSignupFailure,
} from "@/lib/acquisition/store";
import { buildFirstTouch } from "@/lib/first-touch";
import { parseAttributionMetadata } from "../../../../supabase/functions/_shared/purchase-attribution";

const NOW = new Date("2026-12-03T12:00:00Z");

describe("経路の判定（#378）", () => {
  it("YouTube アプリ（Android）の参照元はパッケージ名で残り、外からの来訪として扱う", () => {
    const t = buildFirstTouch({
      href: "https://www.bo-no.design/lessons/a",
      referrer: "android-app://com.google.android.youtube/",
      now: NOW,
    });
    expect(t?.referrer_host).toBe("com.google.android.youtube");
    expect(isExternalTouch(t)).toBe(true);
  });

  it("?yt= と utm は参照元が空でも外から", () => {
    const yt = buildFirstTouch({ href: "https://www.bo-no.design/?yt=abc", referrer: "", now: NOW });
    const utm = buildFirstTouch({
      href: "https://www.bo-no.design/?utm_source=youtube&utm_medium=video",
      referrer: "",
      now: NOW,
    });
    expect(isExternalTouch(yt)).toBe(true);
    expect(isExternalTouch(utm)).toBe(true);
  });

  it("直接の来訪・Stripe や認証からの戻りは上書きしない", () => {
    const direct = buildFirstTouch({ href: "https://www.bo-no.design/", referrer: "", now: NOW });
    const stripe = buildFirstTouch({
      href: "https://www.bo-no.design/subscription/success",
      referrer: "https://checkout.stripe.com/c/pay/cs_x",
      now: NOW,
    });
    const supa = buildFirstTouch({
      href: "https://www.bo-no.design/auth/callback",
      referrer: "https://abc.supabase.co/auth/v1/verify",
      now: NOW,
    });
    expect(isExternalTouch(direct)).toBe(false);
    expect(isExternalTouch(stripe)).toBe(false);
    expect(isExternalTouch(supa)).toBe(false);
    expect(isExternalTouch(null)).toBe(false);
  });

  it("Google 検索から来たら外から", () => {
    const g = buildFirstTouch({
      href: "https://www.bo-no.design/guide/x",
      referrer: "https://www.google.com/",
      now: NOW,
    });
    expect(isExternalTouch(g)).toBe(true);
  });

  it("YouTube アプリの値は決済の metadata の解析（webhook）でもそのまま通る", () => {
    const parsed = parseAttributionMetadata(
      { first_touch_referrer_host: "com.google.android.youtube" },
      NOW
    );
    expect(parsed.first_touch_referrer_host).toBe("com.google.android.youtube");
  });
});

describe("端末の区分", () => {
  it.each([
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1", "ios_safari"],
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 CriOS/130.0 Mobile/15E148 Safari/604.1", "other"],
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Instagram 300.0", "in_app"],
    ["Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP; wv) AppleWebKit/537.36 Version/4.0 Chrome/130 Mobile Safari/537.36", "in_app"],
    ["Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/130 Mobile Safari/537.36", "android"],
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15", "desktop"],
    ["", "other"],
  ])("%s → %s", (ua, kind) => {
    expect(classifyDevice(ua)).toBe(kind);
  });
});

describe("値の検証", () => {
  it("試行番号は英数とハイフン 8〜64 文字だけ", () => {
    expect(normalizeAttemptId("3f2a8c1e-1111-4a4a-9b9b-123456789abc")).not.toBeNull();
    expect(normalizeAttemptId("short")).toBeNull();
    expect(normalizeAttemptId("a@b.com-xxxxxx")).toBeNull();
    expect(normalizeAttemptId(123)).toBeNull();
  });

  it("失敗の理由は決まった値だけ", () => {
    expect(normalizeSignupFailureReason("password_too_short")).toBe("password_too_short");
    expect(normalizeSignupFailureReason("drop table")).toBeNull();
  });

  it("Supabase のエラーを理由に分ける", () => {
    expect(classifySupabaseSignupError("weak_password", "")).toBe("password_too_short");
    expect(classifySupabaseSignupError(undefined, "Password should be at least 12 characters.")).toBe(
      "password_too_short"
    );
    expect(classifySupabaseSignupError("user_already_exists", "")).toBe("already_registered");
    expect(classifySupabaseSignupError(undefined, "User already registered")).toBe("already_registered");
    expect(classifySupabaseSignupError("over_email_send_rate_limit", "")).toBe("rate_limited");
    expect(classifySupabaseSignupError("email_address_invalid", "")).toBe("invalid_email");
    expect(classifySupabaseSignupError(undefined, "Database error")).toBe("server_other");
  });

  it("壊れた payload でも落ちず、不正な部分は null", () => {
    expect(parseTouchPayloadJson("{not json", NOW)).toEqual({
      first: null,
      last: null,
      device: null,
      attemptId: null,
      hasPlan: false,
    });
    const p = normalizeTouchPayload(
      {
        first: { path: "/a?email=x@y.com", at: "2026-12-01T00:00:00Z", utm_source: "a@b" },
        device: "hacker",
        attemptId: "abcdefgh12",
        hasPlan: "yes",
      },
      NOW
    );
    expect(p.first?.path).toBe("/a");
    expect(p.first?.utm_source).toBeNull();
    expect(p.device).toBeNull();
    expect(p.attemptId).toBe("abcdefgh12");
    expect(p.hasPlan).toBe(false);
  });

  it("行には first_/last_ の列が揃う", () => {
    const row = buildAcquisitionTouchRow("u1", "signup", {
      first: { path: "/", yt: "v1", utm_source: null, utm_medium: null, utm_campaign: null, utm_content: null, utm_term: null, referrer_host: null, at: "2026-12-01T00:00:00.000Z" },
      last: null,
      device: "desktop",
      attemptId: "abcdefgh12",
      hasPlan: true,
    });
    expect(row.first_touch_yt).toBe("v1");
    expect(row.last_touch_yt).toBeNull();
    expect(row.first_touch_at).toBe("2026-12-01T00:00:00.000Z");
    expect(row).not.toHaveProperty("email");
  });
});

// ---------------------------------------------------------------------------
// store: 数を返す select と insert だけの小さな偽クライアント
// ---------------------------------------------------------------------------
function fakeClient(opts: { counts?: number[]; insertError?: unknown; throwOnFrom?: boolean } = {}) {
  const counts = [...(opts.counts ?? [])];
  const inserts: unknown[] = [];
  const query = () => {
    const q: Record<string, unknown> = {};
    const chain = () => q;
    Object.assign(q, {
      eq: chain,
      gte: chain,
      then: (resolve: (v: unknown) => void) => resolve({ count: counts.shift() ?? 0, error: null }),
    });
    return q;
  };
  const client = {
    from: () => {
      if (opts.throwOnFrom) throw new Error("no table");
      return {
        select: () => query(),
        insert: async (row: unknown) => {
          inserts.push(row);
          return { error: opts.insertError ?? null };
        },
      };
    },
  };
  return { client: client as never, inserts };
}

const ROW = buildAcquisitionTouchRow("u1", "checkout_start", {
  first: null,
  last: null,
  device: null,
  attemptId: null,
  hasPlan: true,
});

describe("store（記録の失敗で止めない・重複と上限）", () => {
  it("決済ボタン: 10分以内に同じ人の行があれば書かない", async () => {
    const dup = fakeClient({ counts: [1] });
    expect(await insertAcquisitionTouch(ROW, dup.client, NOW)).toBe(false);
    expect(dup.inserts).toHaveLength(0);
    const fresh = fakeClient({ counts: [0] });
    expect(await insertAcquisitionTouch(ROW, fresh.client, NOW)).toBe(true);
    expect(fresh.inserts).toHaveLength(1);
    expect(CHECKOUT_DEDUP_MS).toBe(600000);
  });

  it("登録の行は重複確認なしで書く", async () => {
    const f = fakeClient();
    const signupRow = { ...ROW, event: "signup" as const };
    expect(await insertAcquisitionTouch(signupRow, f.client, NOW)).toBe(true);
    expect(f.inserts).toHaveLength(1);
  });

  it("テーブルが無い・クライアントが無いときも例外を出さない", async () => {
    const broken = fakeClient({ throwOnFrom: true });
    await expect(insertAcquisitionTouch(ROW, broken.client, NOW)).resolves.toBe(false);
    await expect(insertAcquisitionTouch(ROW, null, NOW)).resolves.toBe(false);
    await expect(
      insertSignupFailure({ reason: "connection", stage: "browser", attemptId: null, hasPlan: false }, broken.client, NOW)
    ).resolves.toBe(false);
  });

  it("登録の失敗: 1時間の上限を超えたら書かない", async () => {
    const f = fakeClient({ counts: [SIGNUP_FAILURE_HOURLY_CAP] });
    expect(
      await insertSignupFailure({ reason: "connection", stage: "browser", attemptId: null, hasPlan: false }, f.client, NOW)
    ).toBe(false);
    expect(f.inserts).toHaveLength(0);
  });

  it("登録の失敗: 同じ試行・同じ理由は1行。違う理由なら書く", async () => {
    const dup = fakeClient({ counts: [0, 1] });
    expect(
      await insertSignupFailure({ reason: "password_too_short", stage: "browser", attemptId: "abcdefgh12", hasPlan: true }, dup.client, NOW)
    ).toBe(false);
    const fresh = fakeClient({ counts: [0, 0] });
    expect(
      await insertSignupFailure({ reason: "already_registered", stage: "server", attemptId: "abcdefgh12", hasPlan: true }, fresh.client, NOW)
    ).toBe(true);
    expect(fresh.inserts[0]).toEqual({
      reason: "already_registered",
      stage: "server",
      attempt_id: "abcdefgh12",
      has_plan: true,
    });
  });
});
