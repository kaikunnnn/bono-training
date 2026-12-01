// @vitest-environment node
// ローカル Supabase の実テーブルで、お知らせの下書きを入れる DB 関数（member_mail_create_news_draft・#366 スライス2）を確かめる結合テスト。
// 通常の npm test では skip。実行するには `npx supabase start` してマイグレーションを当て、
//   MEMBER_MAIL_LOCAL_DB_SERVICE_KEY=<service_role> MEMBER_MAIL_LOCAL_DB_ANON_KEY=<anon> npx vitest run news-mail/news-draft.localdb
// 注意: テスト用の文面を作って消す。ローカル以外には向けないこと。
// ★共用のローカル DB に news の下書きが残っていると、このテストは「既存の下書きを返す」側を通るので、最初に自分の分以外の下書きが無いことを確かめる。
//   store.localdb.test.ts も news の文面を作るので、ほかの結合テストと一緒に走らせるときは --no-file-parallelism を付ける
import { describe, it, expect, afterAll } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { randomUUID } from "crypto";

const URL = process.env.MEMBER_MAIL_LOCAL_DB_URL ?? "http://127.0.0.1:54321";
const SERVICE = process.env.MEMBER_MAIL_LOCAL_DB_SERVICE_KEY ?? "";
const ANON = process.env.MEMBER_MAIL_LOCAL_DB_ANON_KEY ?? "";
const ENABLED = SERVICE !== "" && ANON !== "" && /^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(URL);
const admin = createClient(URL, SERVICE || "unused", { auth: { persistSession: false } });
const RUN = randomUUID().slice(0, 8);
const created: string[] = [];

function draft(n: number) {
  return { p_label: `localdb-news-draft-${RUN}-${n}`, p_subject: "件名", p_preheader: "一言", p_body: "本文" };
}

describe.skipIf(!ENABLED)("ローカルDB: お知らせの下書き（member_mail_create_news_draft）", () => {
  afterAll(async () => {
    if (created.length) await admin.from("member_mail_campaigns").delete().in("id", created);
  });

  it("1つだけ入れる。承認・許可・送り始めの時刻は入らない。下書きがある間は作らずにその id を返す", async () => {
    const { data: existing } = await admin
      .from("member_mail_campaigns")
      .select("id")
      .eq("kind", "news")
      .is("enqueued_at", null)
      .not("label", "like", `localdb-news-draft-${RUN}-%`);
    expect(existing ?? []).toEqual([]); // 共用のローカル DB に別の下書きが残っていない

    const first = await admin.rpc("member_mail_create_news_draft", draft(1));
    expect(first.error).toBeNull();
    const id = first.data as string;
    created.push(id);
    const { data: row } = await admin
      .from("member_mail_campaigns")
      .select("kind, label, content_version, approved_version, release_version, scheduled_at, enqueued_at, standing_key")
      .eq("id", id)
      .single();
    expect(row).toEqual({
      kind: "news",
      label: `localdb-news-draft-${RUN}-1`,
      content_version: 1,
      approved_version: null,
      release_version: null,
      scheduled_at: null,
      enqueued_at: null,
      standing_key: null,
    });

    // 未承認の下書きがある → 作らずに同じ id
    expect((await admin.rpc("member_mail_create_news_draft", draft(2))).data).toBe(id);
    // 承認だけ（未許可）でもまだ下書き
    await admin.rpc("member_mail_approve_campaign", { p_campaign_id: id, p_expected_version: 1 });
    expect((await admin.rpc("member_mail_create_news_draft", draft(2))).data).toBe(id);
    // 許可まで済んだら下書きではない → 新しく作れる
    await admin.rpc("member_mail_release_campaign", { p_campaign_id: id, p_expected_version: 1, p_scheduled_at: new Date().toISOString() });
    const second = await admin.rpc("member_mail_create_news_draft", draft(2));
    expect(second.error).toBeNull();
    expect(second.data).not.toBe(id);
    created.push(second.data as string);
    const { count } = await admin
      .from("member_mail_campaigns")
      .select("id", { count: "exact", head: true })
      .like("label", `localdb-news-draft-${RUN}-%`);
    expect(count).toBe(2);
  });

  it("空の件名・本文は入れない", async () => {
    const r = await admin.rpc("member_mail_create_news_draft", { ...draft(9), p_subject: " " });
    expect(r.error).not.toBeNull();
  });

  it("anon からは使えない", async () => {
    const anon = createClient(URL, ANON, { auth: { persistSession: false } });
    const r = await anon.rpc("member_mail_create_news_draft", draft(8));
    expect(r.error).not.toBeNull();
    const { count } = await admin
      .from("member_mail_campaigns")
      .select("id", { count: "exact", head: true })
      .eq("label", `localdb-news-draft-${RUN}-8`);
    expect(count).toBe(0);
  });
});
