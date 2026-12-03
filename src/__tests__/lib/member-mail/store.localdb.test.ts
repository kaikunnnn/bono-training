// @vitest-environment node
// ローカル Supabase の実テーブル（PostgREST 経由）で会員メール（#264）の store・トリガー・DB 関数を確かめる結合テスト。
// 通常の npm test では skip。実行するには `npx supabase start` してマイグレーションを当て、
//   MEMBER_MAIL_LOCAL_DB_SERVICE_KEY=<service_role> MEMBER_MAIL_LOCAL_DB_ANON_KEY=<anon> npx vitest run member-mail/store.localdb
// 注意: テスト用のユーザー（*@example.invalid）と行を作って消す。設定は最後に off に戻す。ローカル以外には向けないこと。
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
vi.mock("server-only", () => ({}));
import { createClient } from "@supabase/supabase-js";
import { randomUUID } from "crypto";
import { execFileSync } from "child_process";
import { readFileSync } from "fs";
import { join } from "path";
import { createSupabaseMailStore } from "@/lib/member-mail/store";
import { prepareCampaign, runSendBatch, type MailDeps } from "@/lib/member-mail/process";
import { unsubscribeByToken } from "@/lib/member-mail/unsubscribe";
import { createLegacyUnsubscribeTokenV1 } from "@/lib/member-mail/unsubscribe-token";
import { handleResendEvent } from "@/lib/member-mail/webhook";
import { FakeMail, SECRET, SITE, testLessonIndex } from "./helpers";

const URL = process.env.MEMBER_MAIL_LOCAL_DB_URL ?? "http://127.0.0.1:54321";
const SERVICE = process.env.MEMBER_MAIL_LOCAL_DB_SERVICE_KEY ?? "";
const ANON = process.env.MEMBER_MAIL_LOCAL_DB_ANON_KEY ?? "";
/** マイグレーションの SQL をそのまま流すときの DB コンテナ（埋め戻しの確認に使う） */
const DB_CONTAINER = process.env.MEMBER_MAIL_LOCAL_DB_CONTAINER ?? "supabase_db_fryogvfhymnpiqwssmuu";
const ENABLED = SERVICE !== "" && ANON !== "" && /^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(URL);
const admin = createClient(URL, SERVICE || "unused", { auth: { persistSession: false } });
const store = createSupabaseMailStore(admin);
const RUN = randomUUID().slice(0, 8);
const userIds: string[] = [];
let campaignId = "";
let standingId = "";
let newsId = "";

function deps(mail: FakeMail, alerts: unknown[] = []): MailDeps {
  return {
    store,
    mail,
    notifyOps: async (a) => {
      alerts.push(a);
    },
    // 月曜 9:00 JST（送ってよい時間帯）
    now: () => new Date(),
    newToken: () => randomUUID(),
    siteUrl: SITE,
    from: "カイくん <test@mail.example.invalid>",
    replyTo: null,
    unsubscribeSecret: SECRET,
    loadLessonIndex: async () => testLessonIndex(),
    consultWebhookConfigured: true,
  };
}

describe.skipIf(!ENABLED)("ローカルDB実テーブル（会員メール）", () => {
  beforeAll(async () => {
    for (let i = 1; i <= 3; i++) {
      const { data, error } = await admin.auth.admin.createUser({
        email: `mm-${RUN}-${i}@example.invalid`,
        password: `Pw-${randomUUID()}`,
        email_confirm: true,
      });
      if (error) throw error;
      userIds.push(data.user.id);
    }
    // 1・2 は課金中（live）、3 は登録だけ
    for (const [i, id] of userIds.entries()) {
      const paid = i < 2;
      const { error } = await admin.from("user_subscriptions").upsert(
        {
          user_id: id,
          plan_type: "standard",
          duration: 1,
          is_active: paid,
          environment: "live",
          stripe_subscription_id: paid ? `sub_localdb_${RUN}_${i}` : null,
        },
        { onConflict: "user_id,environment" },
      );
      if (error) throw error;
    }
    // 他の課金中の会員が既にいても、このテストは自分の3人だけを見る
    await admin.from("member_mail_settings").update({ mode: "count", owner_user_ids: [userIds[2]], daily_limit: 1000, send_hour_start: 0, send_hour_end: 24 }).eq("id", 1);
    await admin.from("member_mail_kind_settings").update({ mode: "all" }).eq("kind", "weekly");
  });

  afterAll(async () => {
    await admin.from("member_mail_settings").update({ mode: "off", owner_user_ids: [], daily_limit: 80, send_hour_start: 8, send_hour_end: 21, run_locked_until: null, auto_stopped_reason: null, auto_stopped_at: null }).eq("id", 1);
    await admin.from("member_mail_kind_settings").update({ mode: "off" }).eq("kind", "weekly");
    if (campaignId) {
      const { data: ds } = await admin.from("member_mail_deliveries").select("id").eq("campaign_id", campaignId);
      const ids = (ds ?? []).map((d) => d.id as string);
      if (ids.length) await admin.from("member_mail_webhook_events").delete().in("delivery_id", ids);
      await admin.from("member_mail_deliveries").delete().eq("campaign_id", campaignId);
      await admin.from("member_mail_campaigns").delete().eq("id", campaignId);
    }
    if (newsId) {
      await admin.from("member_mail_deliveries").delete().eq("campaign_id", newsId);
      await admin.from("member_mail_campaigns").delete().eq("id", newsId);
    }
    if (standingId) {
      await admin.from("member_mail_deliveries").delete().eq("campaign_id", standingId);
      await admin.from("member_mail_campaigns").delete().eq("id", standingId);
    }
    await admin.from("member_mail_settings").update({ test_email_prefixes: [] }).eq("id", 1);
    await admin.from("member_mail_consult_bookings").delete().like("booking_uid", `localdb-${RUN}-%`);
    for (const id of userIds) {
      await admin.from("member_activity_events").delete().eq("user_id", id);
      await admin.from("subscriptions").delete().eq("user_id", id);
      await admin.from("user_subscriptions").delete().eq("user_id", id);
      await admin.auth.admin.deleteUser(id);
    }
  });

  it("anon からは読めない（service_role 専用）", async () => {
    const anon = createClient(URL, ANON, { auth: { persistSession: false } });
    const { data, error } = await anon.from("member_mail_deliveries").select("id").limit(1);
    expect(error !== null || (data ?? []).length === 0).toBe(true);
    const rpc = await anon.rpc("member_mail_approve_campaign", { p_campaign_id: randomUUID() });
    expect(rpc.error).not.toBeNull();
  });

  it("文面が変わると承認が外れ、承認し直せる（トリガーと承認の関数）", async () => {
    const { data, error } = await admin
      .from("member_mail_campaigns")
      .insert({
        kind: "weekly",
        label: `localdb-${RUN}`,
        subject: "テストの件名",
        body: "テストの本文\n\n[見る](https://www.bo-no.design/lessons)",
        scheduled_at: new Date().toISOString(),
        approved_version: 1, // INSERT では承認できない
      })
      .select("id, content_version, approved_version")
      .single();
    if (error) throw error;
    campaignId = data.id;
    expect(data).toMatchObject({ content_version: 1, approved_version: null });

    const ok = await admin.rpc("member_mail_approve_campaign", { p_campaign_id: campaignId, p_expected_version: 1 });
    expect(ok.data).toBe(1);
    await admin.from("member_mail_campaigns").update({ body: "直した本文", approved_version: 1 }).eq("id", campaignId);
    let c = await store.getCampaign(campaignId);
    expect(c).toMatchObject({ contentVersion: 2, approvedVersion: null });
    const stale = await admin.rpc("member_mail_approve_campaign", { p_campaign_id: campaignId, p_expected_version: 1 });
    expect(stale.data).toBeNull();
    await admin.rpc("member_mail_approve_campaign", { p_campaign_id: campaignId, p_expected_version: 2 });
    c = await store.getCampaign(campaignId);
    expect(c).toMatchObject({ contentVersion: 2, approvedVersion: 2 });
  });

  it("全員に送る許可（#366）: 承認済みの今の版だけ・直すと外れる・常設の文面には使えない・news の種類が入る", async () => {
    // news の種類とスイッチ（off で入る）
    const { data: kindRow } = await admin.from("member_mail_kind_settings").select("mode").eq("kind", "news").single();
    expect(kindRow).toMatchObject({ mode: "off" });
    const { data, error } = await admin
      .from("member_mail_campaigns")
      .insert({ kind: "news", label: `localdb-news-${RUN}`, subject: "件名", body: "本文", release_version: 1 })
      .select("id, content_version, approved_version, release_version, scheduled_at")
      .single();
    if (error) throw error;
    newsId = data.id;
    // INSERT では許可できない。許可の前は送り始めの時刻も無い
    expect(data).toMatchObject({ content_version: 1, approved_version: null, release_version: null, scheduled_at: null });

    // 送り始めは今より後（今より前の許可は断られる）
    const at = new Date(Date.now() + 10 * 60_000).toISOString();
    const later = new Date(Date.now() + 20 * 60_000);
    // 承認の前は許可できない
    const early = await admin.rpc("member_mail_release_campaign", { p_campaign_id: newsId, p_expected_version: 1, p_scheduled_at: at });
    expect(early.data).toBeNull();
    await admin.rpc("member_mail_approve_campaign", { p_campaign_id: newsId, p_expected_version: 1 });
    // 許可の前は定期の実行で拾わない
    expect((await store.listDueCampaigns(new Date())).map((c) => c.id)).not.toContain(newsId);
    // 見た版と違えば許可しない・送り始めの時刻が無ければ許可しない
    expect((await admin.rpc("member_mail_release_campaign", { p_campaign_id: newsId, p_expected_version: 2, p_scheduled_at: at })).data).toBeNull();
    expect((await admin.rpc("member_mail_release_campaign", { p_campaign_id: newsId, p_expected_version: 1, p_scheduled_at: null })).data).toBeNull();
    // 送り始めが今より前なら断る（遅れた許可で黙って送られない・送り切れないのを防ぐ）
    const past = new Date(Date.now() - 60_000).toISOString();
    expect((await admin.rpc("member_mail_release_campaign", { p_campaign_id: newsId, p_expected_version: 1, p_scheduled_at: past })).data).toBeNull();
    // 直接 UPDATE では許可を付けられない（関数の中からだけ）
    const direct = await admin.from("member_mail_campaigns").update({ release_version: 1 }).eq("id", newsId);
    expect(direct.error).not.toBeNull();
    expect(await store.getCampaign(newsId)).toMatchObject({ releaseVersion: null });
    expect((await admin.rpc("member_mail_release_campaign", { p_campaign_id: newsId, p_expected_version: 1, p_scheduled_at: at })).data).toBe(1);
    let c = await store.getCampaign(newsId);
    expect(c).toMatchObject({ contentVersion: 1, approvedVersion: 1, releaseVersion: 1 });
    expect(c?.scheduledAt?.toISOString()).toBe(at);
    expect((await store.listDueCampaigns(later)).map((x) => x.id)).toContain(newsId);
    expect((await store.listDueCampaigns(new Date())).map((x) => x.id)).not.toContain(newsId); // 送り始めの前

    // 文面を直すと承認と許可が外れる（同じ UPDATE で付けても外れる）
    await admin.from("member_mail_campaigns").update({ body: "直した本文", approved_version: 2, release_version: 2 }).eq("id", newsId);
    c = await store.getCampaign(newsId);
    expect(c).toMatchObject({ contentVersion: 2, approvedVersion: null, releaseVersion: null });
    expect((await store.listDueCampaigns(later)).map((x) => x.id)).not.toContain(newsId);
    // 承認を手で外すと許可も外れる
    await admin.rpc("member_mail_approve_campaign", { p_campaign_id: newsId, p_expected_version: 2 });
    await admin.rpc("member_mail_release_campaign", { p_campaign_id: newsId, p_expected_version: 2, p_scheduled_at: at });
    await admin.from("member_mail_campaigns").update({ approved_version: null }).eq("id", newsId);
    expect(await store.getCampaign(newsId)).toMatchObject({ approvedVersion: null, releaseVersion: null });

    // オーナーの行の一覧: その文面・その版のオーナー確認用の行だけ
    await admin.from("member_mail_deliveries").insert([
      { campaign_id: newsId, user_id: userIds[2], kind: "news", category: "notice", audience: "owner", content_version: 2 },
      { campaign_id: newsId, user_id: userIds[2], kind: "news", category: "notice", audience: "owner", content_version: 1 },
      { campaign_id: newsId, user_id: userIds[1], kind: "news", category: "notice", audience: "all", content_version: 2 },
    ]);
    const owners = await store.listOwnerDeliveries(newsId, 2, [userIds[2]]);
    expect(owners).toHaveLength(1);
    expect(owners[0].status).toBe("queued");

    // anon からは許可の関数を使えない
    const anon = createClient(URL, ANON, { auth: { persistSession: false } });
    const rpc = await anon.rpc("member_mail_release_campaign", { p_campaign_id: newsId, p_expected_version: 2, p_scheduled_at: at });
    expect(rpc.error).not.toBeNull();
    // 許可済みの文面の許可を直接 UPDATE で別の版に変えても、付かずに外れるだけ。外す（NULL）のはできる
    await admin.rpc("member_mail_approve_campaign", { p_campaign_id: newsId, p_expected_version: 2 });
    expect((await admin.rpc("member_mail_release_campaign", { p_campaign_id: newsId, p_expected_version: 2, p_scheduled_at: at })).data).toBe(2);
    await admin.from("member_mail_campaigns").update({ release_version: 1 }).eq("id", newsId);
    expect(await store.getCampaign(newsId)).toMatchObject({ releaseVersion: null });
    expect((await admin.rpc("member_mail_release_campaign", { p_campaign_id: newsId, p_expected_version: 2, p_scheduled_at: at })).data).toBe(2);
    expect((await admin.from("member_mail_campaigns").update({ release_version: null }).eq("id", newsId)).error).toBeNull();
    expect(await store.getCampaign(newsId)).toMatchObject({ releaseVersion: null });

    // 見送りで閉じる: 許可が外れ、もう許可できない・定期の実行で拾わない
    expect((await admin.rpc("member_mail_release_campaign", { p_campaign_id: newsId, p_expected_version: 2, p_scheduled_at: at })).data).toBe(2);
    expect((await admin.rpc("member_mail_close_news_draft", { p_campaign_id: newsId })).data).toBe(true);
    c = await store.getCampaign(newsId);
    expect(c?.releaseVersion).toBeNull();
    expect(c?.closedAt).not.toBeNull();
    expect((await admin.rpc("member_mail_release_campaign", { p_campaign_id: newsId, p_expected_version: 2, p_scheduled_at: at })).data).toBeNull();
    expect((await admin.rpc("member_mail_close_news_draft", { p_campaign_id: newsId })).data).toBe(false);
    expect((await store.listDueCampaigns(later)).map((x) => x.id)).not.toContain(newsId);
    await admin.from("member_mail_campaigns").update({ closed_at: null }).eq("id", newsId);

    // 埋め戻し（マイグレーションの BEGIN backfill〜END backfill の SQL をそのまま流す。関数は流したあと消える）:
    // 書き出し済みで承認済みの1回分の文面だけに今の版の許可を入れる
    await admin.from("member_mail_campaigns").update({ enqueued_at: new Date().toISOString() }).eq("id", newsId);
    const { data: draft2, error: draftErr } = await admin
      .from("member_mail_campaigns")
      .insert({ kind: "news", label: `localdb-news-draft-${RUN}`, subject: "件名", body: "本文" })
      .select("id")
      .single();
    if (draftErr) throw draftErr;
    await admin.rpc("member_mail_approve_campaign", { p_campaign_id: draft2.id, p_expected_version: 1 });
    const migration = readFileSync(
      join(process.cwd(), "supabase/migrations/20261201000000_member_mail_news_release.sql"),
      "utf8",
    );
    const backfill = migration.slice(migration.indexOf("-- BEGIN backfill"), migration.indexOf("-- END backfill"));
    expect(backfill).toContain("DROP FUNCTION public.member_mail_release_enqueued_campaigns()");
    execFileSync("docker", ["exec", "-i", DB_CONTAINER, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-1", "-q"], {
      input: backfill,
      stdio: ["pipe", "ignore", "inherit"],
    });
    expect(await store.getCampaign(newsId)).toMatchObject({ releaseVersion: 2 });
    // 書き出し前の文面には入れない
    expect(await store.getCampaign(draft2.id)).toMatchObject({ releaseVersion: null });
    await admin.from("member_mail_campaigns").delete().eq("id", draft2.id);
    // 埋め戻しの関数は残っていない
    expect((await admin.rpc("member_mail_release_enqueued_campaigns")).error).not.toBeNull();

    // 待っている行を残さない（あとのテストの送る処理が拾わないように）
    await admin.from("member_mail_deliveries").delete().eq("campaign_id", newsId);
  });

  it("人数だけ出す: 人数だけが記録され、送信の記録は作られない", async () => {
    const c = (await store.getCampaign(campaignId))!;
    const result = await prepareCampaign(deps(new FakeMail()), c);
    expect(result.outcome).toBe("counted");
    const { data } = await admin.from("member_mail_campaigns").select("last_count").eq("id", campaignId).single();
    const json = JSON.stringify(data?.last_count);
    expect(json).not.toContain("@");
    for (const id of userIds) expect(json).not.toContain(id);
    const { count } = await admin.from("member_mail_deliveries").select("id", { count: "exact", head: true }).eq("campaign_id", campaignId);
    expect(count).toBe(0);
  });

  it("オーナーだけ → 全員: 二重に送らない。配信停止した人には送らない。webhook と届かないの記録", async () => {
    // オーナーだけ（登録だけのユーザー3をオーナーに見立てる）
    await admin.from("member_mail_settings").update({ mode: "owner" }).eq("id", 1);
    const mail = new FakeMail();
    let c = (await store.getCampaign(campaignId))!;
    expect(await prepareCampaign(deps(mail), c)).toMatchObject({ outcome: "enqueued", audience: "owner", inserted: 1 });
    expect(await prepareCampaign(deps(mail), c)).toMatchObject({ inserted: 0 });
    await runSendBatch(deps(mail));
    expect(mail.sent.map((m) => m.to)).toEqual([`mm-${RUN}-3@example.invalid`]);

    // ユーザー1がワンクリックで止める
    await unsubscribeByToken(store, SECRET, createLegacyUnsubscribeTokenV1(SECRET, userIds[0], "notice"), "one_click", new Date());

    // 全員に送る（#366: 承認だけでは全員に書き出さない。今の版に「全員に送る許可」を入れてから）
    await admin.from("member_mail_settings").update({ mode: "all" }).eq("id", 1);
    c = (await store.getCampaign(campaignId))!;
    expect(await prepareCampaign(deps(mail), c)).toEqual({ outcome: "blocked", reason: "message_not_released" });
    const released = await admin.rpc("member_mail_release_campaign", {
      p_campaign_id: campaignId,
      p_expected_version: c.contentVersion,
      p_scheduled_at: new Date(Date.now() + 60_000).toISOString(),
    });
    expect(released.data).toBe(c.contentVersion);
    c = (await store.getCampaign(campaignId))!;
    const prepared = await prepareCampaign(deps(mail), c);
    expect(prepared.outcome).toBe("enqueued");
    const mine = await admin.from("member_mail_deliveries").select("user_id, audience, status").eq("campaign_id", campaignId);
    const allRows = (mine.data ?? []).filter((r) => r.audience === "all");
    expect(allRows.map((r) => r.user_id)).not.toContain(userIds[0]);
    expect(allRows.map((r) => r.user_id)).toContain(userIds[1]);
    // 書き出しの印を外して再実行しても、一意制約で増えない
    await admin.from("member_mail_campaigns").update({ enqueued_at: null }).eq("id", campaignId);
    c = (await store.getCampaign(campaignId))!;
    expect(await prepareCampaign(deps(mail), c)).toMatchObject({ inserted: 0 });

    await runSendBatch(deps(mail));
    await runSendBatch(deps(mail));
    const toUser2 = mail.sent.filter((m) => m.to === `mm-${RUN}-2@example.invalid`);
    expect(toUser2).toHaveLength(1);
    expect(mail.sent.some((m) => m.to === `mm-${RUN}-1@example.invalid`)).toBe(false);

    // webhook: 開いた（同じ番号2回で1回）→ 届かなかった → 以後送らない
    const row = await admin
      .from("member_mail_deliveries")
      .select("id, resend_email_id")
      .eq("campaign_id", campaignId)
      .eq("user_id", userIds[1])
      .eq("audience", "all")
      .single();
    const emailId = row.data!.resend_email_id as string;
    const wdeps = { store, notifyOps: async () => {}, now: () => new Date() };
    expect(await handleResendEvent(wdeps, `w-${RUN}-1`, { type: "email.opened", data: { email_id: emailId } })).toBe("recorded");
    expect(await handleResendEvent(wdeps, `w-${RUN}-1`, { type: "email.opened", data: { email_id: emailId } })).toBe("duplicate");
    expect(
      await handleResendEvent(wdeps, `w-${RUN}-2`, {
        type: "email.clicked",
        data: { email_id: emailId, click: { link: "https://www.bo-no.design/lessons?from=email_weekly&x=1" } },
      }),
    ).toBe("recorded");
    expect(await handleResendEvent(wdeps, `w-${RUN}-3`, { type: "email.bounced", data: { email_id: emailId } })).toBe("suppressed");
    const after = await admin
      .from("member_mail_deliveries")
      .select("open_count, click_count, first_opened_at, first_clicked_at, bounced_at")
      .eq("id", row.data!.id)
      .single();
    expect(after.data).toMatchObject({ open_count: 1, click_count: 1 });
    expect(after.data!.bounced_at).not.toBeNull();
    expect(await store.isSuppressed(userIds[1])).toBe(true);
    const ev = await admin.from("member_mail_webhook_events").select("link_path").eq("webhook_id", `w-${RUN}-2`).single();
    expect(ev.data!.link_path).toBe("www.bo-no.design/lessons?from=email_weekly");

    // 全員分を書き出した号は、次の回から拾い直さない
    const due = await store.listDueCampaigns(new Date());
    expect(due.map((d) => d.id)).not.toContain(campaignId);

    // 送信記録にメールアドレスの列は無い
    const sample = await admin.from("member_mail_deliveries").select("*").eq("id", row.data!.id).single();
    expect(JSON.stringify(sample.data)).not.toContain("@");
  });
  it("常設の文面（327-D）: 一覧・14日の通数・活動ログ・テスト用の頭・送る行の絞り込み", async () => {
    const now = new Date();
    const { data, error } = await admin
      .from("member_mail_campaigns")
      .insert({
        kind: "signup",
        label: `localdb-standing-${RUN}`,
        subject: "件名",
        body: "本文",
        standing_key: "onboarding_day2",
        scheduled_at: new Date(now.getTime() - 60_000).toISOString(),
      })
      .select("id")
      .single();
    if (error) throw error;
    standingId = data.id;

    // 常設の文面は「全員に送る許可」の関数で送り始めの時刻（有効にした時刻）を書き換えられない（#366）
    await admin.rpc("member_mail_approve_campaign", { p_campaign_id: standingId, p_expected_version: 1 });
    const rel = await admin.rpc("member_mail_release_campaign", {
      p_campaign_id: standingId,
      p_expected_version: 1,
      p_scheduled_at: new Date(now.getTime() + 86400_000).toISOString(),
    });
    expect(rel.data).toBeNull();
    // 常設の文面は listStandingCampaigns だけに出て、listDueCampaigns には出ない
    expect((await store.listStandingCampaigns(now)).map((c) => c.id)).toContain(standingId);
    expect((await store.listDueCampaigns(now)).map((c) => c.id)).not.toContain(standingId);
    // 同じ standing_key の文面は2つ作れない
    const dup = await admin
      .from("member_mail_campaigns")
      .insert({ kind: "signup", label: `localdb-standing-dup-${RUN}`, standing_key: "onboarding_day2" });
    expect(dup.error?.code).toBe("23505");

    // 14日の通数: 常設の文面の送信だけを数える（weekly の送信は数えない）
    await admin.from("member_mail_deliveries").insert({
      campaign_id: standingId,
      user_id: userIds[1],
      kind: "signup",
      category: "signup",
      audience: "all",
      content_version: 1,
      status: "sent",
      sending_at: now.toISOString(),
    });
    const counts = await store.countStandingMailsSince(new Date(now.getTime() - 14 * 86400_000), userIds);
    expect(counts.get(userIds[1])).toBe(1);
    expect(counts.get(userIds[0]) ?? 0).toBe(0);

    // 活動ログ: 進めた系だけ・%は文字のまま
    const ins = await admin.from("member_activity_events").insert([
      { user_id: userIds[0], event_type: "video_progress", article_id: "a-localdb", lesson_id: "l-localdb", meta: { percent: 80 } },
      { user_id: userIds[0], event_type: "article_view", article_id: "a-localdb", lesson_id: "l-localdb", meta: {} },
    ]);
    if (ins.error) throw ins.error;
    const events = await store.listProgressEvents([userIds[0]], new Date(now.getTime() - 60_000));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ eventType: "video_progress", articleId: "a-localdb", percent: "80" });

    // テスト用の頭
    expect(await store.getTestEmailPrefixes()).toEqual([]);
    await admin.from("member_mail_settings").update({ test_email_prefixes: ["qa-fixture"] }).eq("id", 1);
    expect(await store.getTestEmailPrefixes()).toEqual(["qa-fixture"]);

    // 入会日 = 今の契約の最初の課金日（subscriptions の min(start_timestamp)・live だけ）
    const day = 86400_000;
    const subRows = [
      { stripe_subscription_id: `sub_localdb_new_${RUN}`, start: now.getTime() - 2 * day, environment: "live" },
      { stripe_subscription_id: `sub_localdb_new_${RUN}`, start: now.getTime() - 1 * day, environment: "live" },
      { stripe_subscription_id: `sub_localdb_old_${RUN}`, start: now.getTime() - 1 * day, environment: "live" },
      { stripe_subscription_id: `sub_localdb_old_${RUN}`, start: now.getTime() - 90 * day, environment: "live" },
      { stripe_subscription_id: `sub_localdb_test_${RUN}`, start: now.getTime() - 1 * day, environment: "test" },
    ].map((r) => ({
      user_id: userIds[0],
      stripe_subscription_id: r.stripe_subscription_id,
      start_timestamp: new Date(r.start).toISOString(),
      end_timestamp: new Date(r.start + 30 * day).toISOString(),
      environment: r.environment,
    }));
    const subIns = await admin.from("subscriptions").insert(subRows);
    if (subIns.error) throw subIns.error;
    const starts = await store.listContractStartsSince(new Date(now.getTime() - 5 * day));
    expect(starts.get(`sub_localdb_new_${RUN}`)?.getTime()).toBe(now.getTime() - 2 * day);
    expect(starts.has(`sub_localdb_old_${RUN}`)).toBe(false);
    expect(starts.has(`sub_localdb_test_${RUN}`)).toBe(false);
    expect((await store.getContractStart(`sub_localdb_old_${RUN}`))?.getTime()).toBe(now.getTime() - 90 * day);
    expect(await store.getContractStart(`sub_localdb_none_${RUN}`)).toBeNull();
    const paid = await store.getPaidMember(userIds[0]);
    expect(paid?.stripeSubscriptionId).toBe(`sub_localdb_${RUN}_0`);

    // 送る行の絞り込み（常設の文面だけを送る実行）
    await admin.from("member_mail_deliveries").insert({
      campaign_id: standingId,
      user_id: userIds[0],
      kind: "signup",
      category: "signup",
      audience: "all",
      content_version: 1,
    });
    const ids = await store.listDueDeliveryIds(new Date(Date.now() + 1000), 100, [standingId]);
    const rows = await admin.from("member_mail_deliveries").select("campaign_id").in("id", ids);
    expect((rows.data ?? []).every((r) => r.campaign_id === standingId)).toBe(true);
    expect(ids.length).toBeGreaterThan(0);
  });

  it("30分相談の予約（327-F）: 記録・取り消しが勝つ・user_id とアドレスで突き合わせ・anon からは使えない", async () => {
    const bk = (n: number) => `localdb-${RUN}-${n}`;
    // 会員1: アカウントのアドレス（大文字で届いても小文字で記録し、user_id が結びつく）
    expect(
      await store.recordConsultBooking({ bookingUid: bk(1), attendeeEmail: `MM-${RUN}-1@Example.invalid`, status: "booked", startTime: new Date() }),
    ).toBe("booked");
    const { data: row1 } = await admin.from("member_mail_consult_bookings").select("attendee_email, user_id, status").eq("booking_uid", bk(1)).single();
    expect(row1).toMatchObject({ attendee_email: `mm-${RUN}-1@example.invalid`, user_id: userIds[0], status: "booked" });
    // 同じ予約が2回届いても1行
    await store.recordConsultBooking({ bookingUid: bk(1), attendeeEmail: `mm-${RUN}-1@example.invalid`, status: "booked", startTime: null });
    const { count } = await admin.from("member_mail_consult_bookings").select("booking_uid", { count: "exact", head: true }).eq("booking_uid", bk(1));
    expect(count).toBe(1);
    // 会員2: 取り消しのあとに予約が届いても cancelled のまま
    expect(await store.recordConsultBooking({ bookingUid: bk(2), attendeeEmail: `mm-${RUN}-2@example.invalid`, status: "cancelled", startTime: null })).toBe("cancelled");
    expect(await store.recordConsultBooking({ bookingUid: bk(2), attendeeEmail: `mm-${RUN}-2@example.invalid`, status: "booked", startTime: null })).toBe("cancelled");
    // 会員3: user_id が無い行（アドレスだけ）でも、読むときにアカウントのアドレスで突き合わせる
    await admin.from("member_mail_consult_bookings").insert({ booking_uid: bk(3), attendee_email: `mm-${RUN}-3@example.invalid`, user_id: null, status: "booked" });
    expect(await store.listConsultBookedUserIds(userIds)).toEqual(new Set([userIds[0], userIds[2]]));

    const anon = createClient(URL, ANON, { auth: { persistSession: false } });
    const read = await anon.from("member_mail_consult_bookings").select("booking_uid").limit(1);
    expect(read.error !== null || (read.data ?? []).length === 0).toBe(true);
    const rpc = await anon.rpc("member_mail_consult_booked_user_ids", { p_user_ids: userIds });
    expect(rpc.error).not.toBeNull();
  });

  it("連絡済みの表（renewal_first_3m）: 日付で絞って読む・同期した時刻・anon からは読めない・会員を消すと行も消える", async () => {
    // 行は afterAll でユーザーを消すと外部キー（ON DELETE CASCADE）で消える
    const ins = await admin.from("member_mail_manual_holds").upsert(
      [
        { user_id: userIds[0], contacted_on: "2026-11-15" },
        { user_id: userIds[1], contacted_on: "2026-11-14" },
      ],
      { onConflict: "user_id" },
    );
    expect(ins.error).toBeNull();
    expect(await store.listManualHoldUserIds(userIds, "2026-11-15")).toEqual(new Set([userIds[0]]));
    const before = await store.getManualHoldsSyncedAt();
    await admin.from("member_mail_settings").update({ manual_holds_synced_at: "2026-12-14T00:00:00Z" }).eq("id", 1);
    expect(await store.getManualHoldsSyncedAt()).toEqual(new Date("2026-12-14T00:00:00Z"));
    await admin.from("member_mail_settings").update({ manual_holds_synced_at: before ? before.toISOString() : null }).eq("id", 1);

    const anon = createClient(URL, ANON, { auth: { persistSession: false } });
    const read = await anon.from("member_mail_manual_holds").select("user_id").limit(1);
    expect(read.error !== null || (read.data ?? []).length === 0).toBe(true);
    const write = await anon.from("member_mail_manual_holds").insert({ user_id: userIds[2], contacted_on: "2026-12-01" });
    expect(write.error).not.toBeNull();
  });

  it("課金中の会員の問い合わせで cancel_at・current_period_end が返る。更新前の声かけの候補・契約の行・ログインの有無", async () => {
    const periodEnd = "2027-01-05T01:00:00.000Z";
    const cancelAt = "2027-01-05T01:00:00.000Z";
    const up = await admin
      .from("user_subscriptions")
      .update({ duration: 3, current_period_end: periodEnd, cancel_at: cancelAt })
      .eq("user_id", userIds[0])
      .eq("environment", "live");
    expect(up.error).toBeNull();
    const sub = await admin.from("subscriptions").insert({
      user_id: userIds[0],
      stripe_subscription_id: `sub_localdb_${RUN}_0`,
      start_timestamp: "2026-10-05T01:00:00Z",
      end_timestamp: periodEnd,
      environment: "live",
    });
    expect(sub.error).toBeNull();
    try {
      const m = await store.getPaidMember(userIds[0]);
      expect(m).toMatchObject({ duration: 3, currentPeriodEnd: new Date(periodEnd), cancelAt: new Date(cancelAt) });
      const all = await store.listPaidMembers();
      expect(all.find((x) => x.userId === userIds[0])).toMatchObject({ currentPeriodEnd: new Date(periodEnd), cancelAt: new Date(cancelAt) });
      // 候補: 3ヶ月・更新日が [from, to) の人だけ（1ヶ月の会員2は入らない・範囲の外なら入らない）
      const inWindow = await store.listRenewalCandidates(new Date("2027-01-03T00:00:00Z"), new Date("2027-01-06T00:00:00Z"));
      expect(inWindow.map((x) => x.userId).filter((id) => userIds.includes(id))).toEqual([userIds[0]]);
      const outside = await store.listRenewalCandidates(new Date("2027-01-05T01:00:01Z"), new Date("2027-01-06T00:00:00Z"));
      expect(outside.map((x) => x.userId)).not.toContain(userIds[0]);
      // 契約の行（user_id で読む）
      expect(await store.listUserContracts(userIds)).toContainEqual({
        userId: userIds[0],
        stripeSubscriptionId: `sub_localdb_${RUN}_0`,
        start: new Date("2026-10-05T01:00:00Z"),
        end: new Date(periodEnd),
      });
      // 管理の API で作っただけのアカウントは、一度もログインしていない
      expect(await store.hasSignedIn(userIds[0])).toBe(false);
      expect(await store.hasSignedIn(randomUUID())).toBe(false);
    } finally {
      await admin.from("subscriptions").delete().eq("stripe_subscription_id", `sub_localdb_${RUN}_0`);
      await admin
        .from("user_subscriptions")
        .update({ duration: 1, current_period_end: null, cancel_at: null })
        .eq("user_id", userIds[0])
        .eq("environment", "live");
    }
  });

  it("週1通の上限: kind=renewal の送信記録は数えず、kind=comeback は数える（listUsersMailedSince・hasMailedSince）", async () => {
    const mk = async (kind: string) => {
      const { data, error } = await admin
        .from("member_mail_campaigns")
        .insert({ kind, label: `localdb-${kind}-${RUN}`, subject: "件名", body: "本文" })
        .select("id")
        .single();
      if (error) throw error;
      return data.id as string;
    };
    const renewalCampaign = await mk("renewal");
    const comebackCampaign = await mk("comeback");
    const sendingAt = new Date(Date.now() - 60_000).toISOString();
    const row = (campaignId: string, userId: string, kind: string) => ({
      campaign_id: campaignId,
      user_id: userId,
      kind,
      category: "comeback",
      audience: "all",
      content_version: 1,
      status: "sent",
      sending_at: sendingAt,
      sent_at: sendingAt,
    });
    try {
      const ins = await admin
        .from("member_mail_deliveries")
        .insert([row(renewalCampaign, userIds[0], "renewal"), row(comebackCampaign, userIds[1], "comeback")]);
      expect(ins.error).toBeNull();
      const since = new Date(Date.now() - 10 * 60_000);
      const other = randomUUID();
      const mailed = await store.listUsersMailedSince(since, ["notice", "comeback"], other);
      expect(mailed.has(userIds[0])).toBe(false);
      expect(mailed.has(userIds[1])).toBe(true);
      expect(await store.hasMailedSince(userIds[0], since, ["notice", "comeback"], other)).toBe(false);
      expect(await store.hasMailedSince(userIds[1], since, ["notice", "comeback"], other)).toBe(true);
      // 1日の通数には renewal も数える（変えていない）
      expect(await store.countSentSince(since)).toBeGreaterThanOrEqual(2);
    } finally {
      await admin.from("member_mail_deliveries").delete().in("campaign_id", [renewalCampaign, comebackCampaign]);
      await admin.from("member_mail_campaigns").delete().in("id", [renewalCampaign, comebackCampaign]);
    }
  });
});
