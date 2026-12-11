import { assertEquals } from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { headersForLog } from "./log-headers.ts";

Deno.test("headersForLog: 許可したヘッダーだけ出し、ログイン情報・鍵は有無だけにする", () => {
  const headers = new Headers({
    "content-type": "application/json",
    "user-agent": "Mozilla/5.0",
    origin: "https://www.bo-no.design",
    referer: "https://www.bo-no.design/lessons/x",
    authorization: "Bearer eyJhbGciOi.secret.sig",
    apikey: "sb_publishable_xxx",
    cookie: "sb-access-token=abc",
    "x-forwarded-for": "203.0.113.1",
    "x-real-ip": "203.0.113.1",
    "x-client-info": "supabase-js/2",
  });
  assertEquals(headersForLog(headers), {
    "content-type": "application/json",
    "user-agent": "Mozilla/5.0",
    origin: "https://www.bo-no.design",
    referer: "https://www.bo-no.design/lessons/x",
    has_authorization: true,
    has_apikey: true,
  });
});

Deno.test("headersForLog: 無いヘッダーは出さず、有無は false", () => {
  assertEquals(headersForLog(new Headers()), { has_authorization: false, has_apikey: false });
});
