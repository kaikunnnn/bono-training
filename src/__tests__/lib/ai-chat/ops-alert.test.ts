// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("server-only", () => ({}));

import { ALERT_COOLDOWN_MS, notifyAiChatOps, resetAiChatAlertCooldown } from "@/lib/ai-chat/ops-alert";

const fetchMock = vi.fn(async () => new Response("ok"));
const attempts = [{ model: "openai/gpt-oss-20b", failure: { type: "model_gone" as const, status: 404, code: "model_not_found" } }];

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockClear();
  resetAiChatAlertCooldown();
  process.env.SLACK_OPS_WEBHOOK_URL = "https://hooks.slack.test/ops";
});
afterEach(() => {
  delete process.env.SLACK_OPS_WEBHOOK_URL;
});

describe("notifyAiChatOps", () => {
  it("同じ種類は1時間に1回。1時間たてばまた送る。別の種類はすぐ送る", async () => {
    const t0 = 1_000_000;
    await notifyAiChatOps(["model_gone"], attempts, t0);
    await notifyAiChatOps(["model_gone"], attempts, t0 + ALERT_COOLDOWN_MS - 1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await notifyAiChatOps(["auth"], attempts, t0 + 10);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await notifyAiChatOps(["model_gone"], attempts, t0 + ALERT_COOLDOWN_MS);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("運用用の webhook が無ければ送らない（会員向けの SLACK_WEBHOOK_URL には流さない）", async () => {
    delete process.env.SLACK_OPS_WEBHOOK_URL;
    process.env.SLACK_WEBHOOK_URL = "https://hooks.slack.test/members";
    await notifyAiChatOps(["all_failed"], attempts);
    expect(fetchMock).not.toHaveBeenCalled();
    delete process.env.SLACK_WEBHOOK_URL;
  });
});
