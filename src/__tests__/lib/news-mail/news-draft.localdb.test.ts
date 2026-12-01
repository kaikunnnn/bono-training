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
    await admin.rpc("member_mail_release_campaign", { p_campaign_id: id, p_expected_version: 1, p_scheduled_at: new Date(Date.now() + 60_000).toISOString() });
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

  it("下書きの上書き（版が上がり承認が外れる）・許可済みは上書きしない・見送りで閉じると二重登録防止から外れる", async () => {
    // 前のテストの続き: draft(2) が未承認の下書き
    const { data: open } = await admin.from("member_mail_campaigns").select("id").eq("label", `localdb-news-draft-${RUN}-2`).single();
    const id = open!.id as string;
    await admin.rpc("member_mail_approve_campaign", { p_campaign_id: id, p_expected_version: 1 });
    const replaced = await admin.rpc("member_mail_replace_news_draft", { p_campaign_id: id, ...draft(3), p_body: "直した本文" });
    expect(replaced.data).toBe(2);
    const { data: row } = await admin
      .from("member_mail_campaigns")
      .select("label, body, content_version, approved_version, release_version")
      .eq("id", id)
      .single();
    expect(row).toEqual({ label: `localdb-news-draft-${RUN}-3`, body: "直した本文", content_version: 2, approved_version: null, release_version: null });
    // 許可済みは上書きしない
    await admin.rpc("member_mail_approve_campaign", { p_campaign_id: id, p_expected_version: 2 });
    await admin.rpc("member_mail_release_campaign", { p_campaign_id: id, p_expected_version: 2, p_scheduled_at: new Date(Date.now() + 60_000).toISOString() });
    expect((await admin.rpc("member_mail_replace_news_draft", { p_campaign_id: id, ...draft(4) })).data).toBeNull();
    // 見送りで閉じる（許可済み・実物を送ったあとでも）→ 次の下書きを作れる
    expect((await admin.rpc("member_mail_close_news_draft", { p_campaign_id: id })).data).toBe(true);
    const next = await admin.rpc("member_mail_create_news_draft", draft(5));
    expect(next.data).not.toBe(id);
    created.push(next.data as string);
    // 閉じた文面は上書きできない
    expect((await admin.rpc("member_mail_replace_news_draft", { p_campaign_id: id, ...draft(6) })).data).toBeNull();
    // anon からは使えない
    const anon = createClient(URL, ANON, { auth: { persistSession: false } });
    expect((await anon.rpc("member_mail_replace_news_draft", { p_campaign_id: id, ...draft(7) })).error).not.toBeNull();
    expect((await anon.rpc("member_mail_close_news_draft", { p_campaign_id: next.data })).error).not.toBeNull();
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
