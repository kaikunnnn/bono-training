// @vitest-environment node
// アカウント削除（#219）をローカル Supabase の実テーブルで確かめる結合テスト。
// 通常の npm test では skip。実行するには `npx supabase start` してマイグレーションを当て、
//   ACCOUNT_DELETION_LOCAL_DB_SERVICE_KEY=<service_role> npx vitest run account-deletion/delete-data.localdb
// 表の一覧（外部キー・user 列）は docker exec psql で DB のカタログから読む（PostgREST では読めないため）。
//   コンテナ名を変えるときは ACCOUNT_DELETION_LOCAL_DB_CONTAINER を渡す。
// 注意: テスト用の auth ユーザーを作って消す。ローカル以外には向けないこと。
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
vi.mock("server-only", () => ({}));
import { execFileSync } from "node:child_process";
import { createClient } from "@supabase/supabase-js";
import { deleteAccountData, EXPLICIT_DELETE_TABLES, prepareAccountDeletion } from "@/lib/account-deletion/delete-data";
import { WITHDRAWN_USER_NAME } from "@/lib/account-deletion/eligibility";

const URL = process.env.ACCOUNT_DELETION_LOCAL_DB_URL ?? "http://127.0.0.1:54321";
const SERVICE = process.env.ACCOUNT_DELETION_LOCAL_DB_SERVICE_KEY ?? "";
const CONTAINER = process.env.ACCOUNT_DELETION_LOCAL_DB_CONTAINER ?? "supabase_db_fryogvfhymnpiqwssmuu";
const ENABLED = SERVICE !== "" && /^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(URL);
const admin = createClient(URL, SERVICE || "unused", { auth: { persistSession: false } });

function psql(sql: string): string[][] {
  const out = execFileSync("docker", ["exec", CONTAINER, "psql", "-U", "postgres", "-d", "postgres", "-At", "-F", "\t", "-c", sql], {
    encoding: "utf8",
  });
  return out.trim().split("\n").filter(Boolean).map((l) => l.split("\t"));
}

const stamp = Date.now();
let target = "";
let other = "";
const QUESTION_ID = `q-localdb-219-${stamp}`;

describe.skipIf(!ENABLED)("アカウント削除（ローカルDB・#219）", () => {
  beforeAll(async () => {
    const a = await admin.auth.admin.createUser({ email: `acctdel-target-${stamp}@example.com`, password: "TestPass123!", email_confirm: true });
    const b = await admin.auth.admin.createUser({ email: `acctdel-other-${stamp}@example.com`, password: "TestPass123!", email_confirm: true });
    target = a.data.user!.id;
    other = b.data.user!.id;

    for (const uid of [target, other]) {
      const rows: Array<[string, Record<string, unknown>]> = [
        ["user_subscriptions", { user_id: uid, plan_type: "standard", is_active: false, environment: "test" }],
        ["stripe_customers", { user_id: uid, stripe_customer_id: `cus_local_${uid.slice(0, 8)}`, environment: "test" }],
        ["subscriptions", { user_id: uid, stripe_subscription_id: `sub_local_${uid.slice(0, 8)}`, start_timestamp: new Date().toISOString(), end_timestamp: new Date().toISOString(), environment: "test" }],
        ["ai_chat_usage", { user_id: uid }],
        ["article_bookmarks", { user_id: uid, article_id: "a1" }],
        ["member_mail_consult_bookings", { booking_uid: `bk-${uid}`, attendee_email: `x-${stamp}@example.com`, user_id: uid, status: "booked", start_time: new Date().toISOString() }],
        ["question_comments", { question_id: QUESTION_ID, user_id: uid, author_name: "名前", author_avatar_url: "https://example.com/a.webp", content: "コメント" }],
        ["notifications", { recipient_id: uid, actor_id: uid === target ? other : target, actor_name: uid === target ? "他人の名前" : "本人の名前", actor_avatar_url: "https://example.com/actor.webp", type: "question_comment", entity_type: "question", entity_id: QUESTION_ID, link_url: "/questions/x", payload: { questionTitle: "質問", preview: "コメント" } }],
      ];
      for (const [table, row] of rows) {
        const { error } = await admin.from(table).insert(row);
        expect(error, `${table}: ${error?.message}`).toBeNull();
      }
      // 会員と突き合わせる前の、メールだけの相談予約
      const emailOnly = await admin.from("member_mail_consult_bookings").insert({
        booking_uid: `bk-email-${uid}`,
        attendee_email: `acctdel-${uid === target ? "target" : "other"}-${stamp}@example.com`,
        user_id: null,
        status: "booked",
        start_time: new Date().toISOString(),
      });
      expect(emailOnly.error).toBeNull();
      const up = await admin.storage.from("avatars").upload(`${uid}/avatar.webp`, new Blob(["x"], { type: "image/webp" }), { upsert: true, contentType: "image/webp" });
      expect(up.error).toBeNull();
    }
  });

  afterAll(async () => {
    if (!ENABLED) return;
    // 残した他人側の行を片付ける
    for (const t of EXPLICIT_DELETE_TABLES) await admin.from(t).delete().eq("user_id", other);
    await admin.from("question_comments").delete().eq("question_id", QUESTION_ID);
    await admin.from("member_mail_consult_bookings").delete().eq("booking_uid", `bk-email-${other}`);
    await admin.storage.from("avatars").remove([`${other}/avatar.webp`]);
    await admin.auth.admin.deleteUser(other);
    await admin.auth.admin.deleteUser(target);
  });

  it("auth.users を参照する外部キーは、CASCADE / SET NULL か、明示削除する表のどれか", () => {
    const fks = psql(`
      select c.conrelid::regclass::text, c.confdeltype
      from pg_constraint c
      where c.confrelid = 'auth.users'::regclass and c.contype = 'f' and c.connamespace = 'public'::regnamespace`);
    const offenders = fks
      .filter(([, type]) => type !== "c" && type !== "n")
      .map(([table]) => table.replace(/^public\./, ""))
      .filter((t) => !(EXPLICIT_DELETE_TABLES as readonly string[]).includes(t));
    expect(offenders).toEqual([]);
  });

  it("事前確認: マイグレーションが当たっていれば通り、何も変えない", async () => {
    const sanity = { prepare: vi.fn(async () => ({ commit: async () => undefined })) };
    const prepared = await prepareAccountDeletion({ userId: target, email: null }, { admin, sanity });
    expect(prepared.userId).toBe(target);
    expect(psql(`select count(*) from auth.users where id = '${target}'`)[0][0]).toBe("1");
    expect(psql(`select author_name from question_comments where user_id = '${target}'`)).toEqual([["名前"]]);
  });

  it("事前確認: マイグレーションの確認が通らない（関数が無い等）→ schema_check で止まり、Sanity にも触らない", async () => {
    const sanity = { prepare: vi.fn(async () => ({ commit: async () => undefined })) };
    const broken = new Proxy(admin, {
      get(t, k, r) {
        if (k === "rpc") return async () => ({ data: null, error: { code: "PGRST202", message: "not found" } });
        return Reflect.get(t, k, r);
      },
    });
    await expect(prepareAccountDeletion({ userId: target, email: null }, { admin: broken, sanity })).rejects.toThrow(/schema_check/);
    expect(sanity.prepare).not.toHaveBeenCalled();
  });

  it("Sanity の下ごしらえで失敗 → 何も変えずに止まる（コメントもユーザーも元のまま）", async () => {
    const sanity = { prepare: vi.fn(async () => { throw new Error("sanity write client is not configured"); }) };
    await expect(deleteAccountData({ userId: target, email: null }, { admin, sanity })).rejects.toThrow(/sanity_prepare/);
    expect(psql(`select author_name from question_comments where user_id = '${target}'`)).toEqual([["名前"]]);
    expect(psql(`select count(*) from auth.users where id = '${target}'`)[0][0]).toBe("1");
    expect(psql(`select count(*) from ai_chat_usage where user_id = '${target}'`)[0][0]).toBe("1");
    expect(psql(`select actor_name from notifications where actor_id = '${target}'`)).toEqual([["本人の名前"]]);
  });

  it("削除すると本人の行は全部の表から消え、コメントは匿名で残り、他人の行は残る", async () => {
    const commit = vi.fn(async () => undefined);
    const sanity = { prepare: vi.fn(async () => ({ commit })) };
    await deleteAccountData({ userId: target, email: `acctdel-target-${stamp}@example.com` }, { admin, sanity });
    expect(sanity.prepare).toHaveBeenCalledWith(target);
    expect(commit).toHaveBeenCalledTimes(1);

    // user を表しそうな uuid 列をカタログから全部拾って、本人の行が残っていないか見る
    const cols = psql(`
      select table_name, column_name from information_schema.columns
      where table_schema = 'public' and data_type = 'uuid'
        and (column_name like '%user_id' or column_name in ('recipient_id', 'actor_id'))
        and table_name in (select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE')`);
    expect(cols.length).toBeGreaterThan(10);
    // 1回の psql で全表を数える（表ごとに docker exec すると遅いため）
    const union = cols
      .map(([t, c]) => `select '${t}.${c}', count(*) from public.${t} where ${c} = '${target}'`)
      .join(" union all ");
    const leftovers = psql(union).filter(([, n]) => n !== "0");
    expect(leftovers).toEqual([]);

    expect(psql(`select count(*) from auth.users where id = '${target}'`)[0][0]).toBe("0");
    expect(psql(`select count(*) from storage.objects where bucket_id = 'avatars' and name like '${target}/%'`)[0][0]).toBe("0");

    // コメントは残り、名前・アイコン・user_id が消えている
    const kept = psql(`select coalesce(user_id::text, 'NULL'), author_name, coalesce(author_avatar_url, 'NULL') from question_comments where question_id = '${QUESTION_ID}' and author_name = '${WITHDRAWN_USER_NAME}'`);
    expect(kept).toEqual([["NULL", WITHDRAWN_USER_NAME, "NULL"]]);
    // 相談予約のメールも消えている
    expect(psql(`select count(*) from member_mail_consult_bookings where booking_uid in ('bk-${target}', 'bk-email-${target}')`)[0][0]).toBe("0");
    expect(psql(`select count(*) from member_mail_consult_bookings where booking_uid = 'bk-email-${other}'`)[0][0]).toBe("1");

    // 他人のデータは減っていない
    expect(psql(`select count(*) from user_subscriptions where user_id = '${other}'`)[0][0]).toBe("1");
    expect(psql(`select count(*) from question_comments where user_id = '${other}'`)[0][0]).toBe("1");
    expect(psql(`select count(*) from storage.objects where bucket_id = 'avatars' and name like '${other}/%'`)[0][0]).toBe("1");
    // 他人への通知は残り、「誰が」だけ消える
    // 名前・アイコンの写しも「退会したユーザー」・NULL に。payload（質問タイトル・本文の抜粋）はそのまま
    expect(
      psql(`select coalesce(actor_id::text, 'NULL'), actor_name, coalesce(actor_avatar_url, 'NULL'), payload->>'questionTitle' from notifications where recipient_id = '${other}'`),
    ).toEqual([["NULL", WITHDRAWN_USER_NAME, "NULL", "質問"]]);
  }, 30_000);

  it("もう一度実行しても失敗しない（やり直せる）", async () => {
    await expect(deleteAccountData({ userId: target, email: null }, { admin, sanity: { prepare: async () => ({ commit: async () => undefined }) } })).resolves.toBeUndefined();
  });
});
