/**
 * 新規課金の原因が分かる記録（rebono issue #378）のブラウザ側。
 *
 * - 直前に来た経路（last touch）: 外から来た印があるときだけ localStorage に上書き保存（90日）。
 *   直接の来訪・決済/認証の戻りでは上書きしない
 * - 登録の試行番号: 登録ページを開くたびに乱数を作り sessionStorage に置く（失敗と成功をつなぐだけ）
 * - 記録の送信は sendBeacon（待たない・画面を止めない）。失敗しても例外を出さない
 *
 * 最初に来た経路（first touch）は既存の src/lib/first-touch.ts（#233）をそのまま使う。
 */
import {
  buildFirstTouch,
  parseStoredFirstTouch,
  readFirstTouch,
  type FirstTouch,
} from "@/lib/first-touch";
import {
  classifyDevice,
  isExternalTouch,
  type SignupFailureReason,
  type TouchPayload,
} from "./acquisition-utils";

export const LAST_TOUCH_STORAGE_KEY = "bono_last_touch";
export const SIGNUP_ATTEMPT_STORAGE_KEY = "bono_signup_attempt";

/** 今回の入口が外からなら last touch を上書きする（ページを最初に開いたときに1回呼ぶ） */
export function captureLastTouch(): void {
  if (typeof window === "undefined") return;
  try {
    const t = buildFirstTouch({
      href: window.location.href,
      referrer: document.referrer,
      now: new Date(),
    });
    if (!isExternalTouch(t)) return;
    window.localStorage.setItem(LAST_TOUCH_STORAGE_KEY, JSON.stringify(t));
  } catch {
    // 保存できない環境では記録しない
  }
}

export function readLastTouch(): FirstTouch | null {
  if (typeof window === "undefined") return null;
  try {
    // 整形し直し・90日を過ぎたものは null（first touch と同じ規則）
    return parseStoredFirstTouch(
      window.localStorage.getItem(LAST_TOUCH_STORAGE_KEY),
      new Date()
    );
  } catch {
    return null;
  }
}

function randomId(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
  } catch {
    // 下の方法で作る
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/** 登録ページを開いたときに新しい試行番号を作る */
export function startSignupAttempt(): string {
  const id = randomId();
  try {
    window.sessionStorage.setItem(SIGNUP_ATTEMPT_STORAGE_KEY, id);
  } catch {
    // sessionStorage が使えなくても、呼び出し側が返り値を持つ
  }
  return id;
}

/** 送信時に記録へ載せる値をまとめる */
export function buildTouchPayload(hasPlan: boolean, attemptId: string | null): TouchPayload {
  let device: TouchPayload["device"] = null;
  try {
    device = classifyDevice(typeof navigator !== "undefined" ? navigator.userAgent : "");
  } catch {
    device = null;
  }
  return {
    first: readFirstTouch(),
    last: readLastTouch(),
    device,
    attemptId,
    hasPlan,
  };
}

function beacon(url: string, data: unknown): void {
  try {
    const body = JSON.stringify(data);
    const blob = new Blob([body], { type: "application/json" });
    if (!navigator.sendBeacon?.(url, blob)) {
      void fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
        keepalive: true,
        credentials: "same-origin",
      }).catch(() => {});
    }
  } catch {
    // 記録の失敗は無視
  }
}

/** ブラウザで止まった登録の失敗・通信失敗を DB に数える（理由と試行番号だけ。メールは送らない） */
export function recordSignupFailure(
  reason: SignupFailureReason,
  attemptId: string | null,
  hasPlan: boolean
): void {
  if (typeof window === "undefined") return;
  beacon("/api/acquisition/signup-failure", { reason, attemptId, hasPlan });
}

/** 決済ボタンを押したときの経路を記録する（待たない。ユーザーはサーバー側のセッションで決まる） */
export function recordCheckoutStart(hasPlan = true): void {
  if (typeof window === "undefined") return;
  beacon("/api/acquisition/checkout-start", buildTouchPayload(hasPlan, null));
}
