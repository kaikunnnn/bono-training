/**
 * news の下書きの登録・上書き（#366 スライス2）。register-draft.ts と prepare.ts から使う。
 * 本番に書くのは DB 関数 member_mail_create_news_draft / member_mail_replace_news_draft だけ。
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { NewsDraft } from "../../src/lib/news-mail/draft";

export interface OpenDraft {
  id: string;
  label: string;
  subject: string;
  preheader: string;
  body: string;
  contentVersion: number;
}

export type RegisterResult =
  | { kind: "created" | "replaced" | "same"; draft: OpenDraft }
  /** 別の文面の下書きがある（--replace が無いので触らない） */
  | { kind: "exists"; draft: OpenDraft };

/** 今ある news の下書き（閉じておらず・書き出し前で・今の版に承認か許可が無いもの）。無ければ null */
export async function findOpenDraft(client: SupabaseClient): Promise<OpenDraft | null> {
  const { data, error } = await client
    .from("member_mail_campaigns")
    .select("id, label, subject, preheader, body, content_version, approved_version, release_version, created_at")
    .eq("kind", "news")
    .is("standing_key", null)
    .is("enqueued_at", null)
    .is("closed_at", null)
    .order("created_at", { ascending: true });
  if (error) throw new Error(`今の下書きを読めませんでした: ${error.code ?? "unknown"}`);
  const row = (data ?? []).find(
    (r) => r.approved_version !== r.content_version || r.release_version !== r.content_version,
  );
  return row ? toDraft(row) : null;
}

function toDraft(r: Record<string, unknown>): OpenDraft {
  return {
    id: r.id as string,
    label: String(r.label ?? ""),
    subject: String(r.subject ?? ""),
    preheader: String(r.preheader ?? ""),
    body: String(r.body ?? ""),
    contentVersion: Number(r.content_version),
  };
}

async function readDraft(client: SupabaseClient, id: string): Promise<OpenDraft> {
  const { data, error } = await client
    .from("member_mail_campaigns")
    .select("id, label, subject, preheader, body, content_version")
    .eq("id", id)
    .single();
  if (error || !data) throw new Error(`下書きを読めませんでした: ${error?.code ?? "unknown"}`);
  return toDraft(data);
}

function sameContent(a: OpenDraft, b: NewsDraft): boolean {
  return a.label === b.label.trim() && a.subject === b.subject && a.preheader === b.preheader && a.body === b.body;
}

/**
 * 下書きを登録する。すでに下書きがあるとき:
 *   同じ文面 → そのまま使う（same。コマンドを何度実行しても同じ）
 *   違う文面 → replace なら上書き（版が上がり承認・許可が外れる）、なければ触らずに exists
 */
export async function registerDraft(
  client: SupabaseClient,
  draft: NewsDraft,
  options: { replace: boolean },
): Promise<RegisterResult> {
  const existing = await findOpenDraft(client);
  if (existing) {
    if (sameContent(existing, draft)) return { kind: "same", draft: existing };
    if (!options.replace) return { kind: "exists", draft: existing };
    const { data, error } = await client.rpc("member_mail_replace_news_draft", {
      p_campaign_id: existing.id,
      p_label: draft.label,
      p_subject: draft.subject,
      p_preheader: draft.preheader,
      p_body: draft.body,
    });
    if (error) throw new Error(`下書きを上書きできませんでした: ${error.code ?? "unknown"} ${error.message ?? ""}`);
    if (typeof data !== "number") throw new Error("下書きを上書きできませんでした（下書きでなくなった）");
    return { kind: "replaced", draft: await readDraft(client, existing.id) };
  }
  const { data: id, error } = await client.rpc("member_mail_create_news_draft", {
    p_label: draft.label,
    p_subject: draft.subject,
    p_preheader: draft.preheader,
    p_body: draft.body,
  });
  if (error) throw new Error(`下書きを登録できませんでした: ${error.code ?? "unknown"} ${error.message ?? ""}`);
  if (typeof id !== "string") throw new Error("下書きの関数が id を返しませんでした");
  const row = await readDraft(client, id);
  // 読んでから呼ぶまでの間に別の下書きができていたら、関数はそちらを返す
  return sameContent(row, draft) ? { kind: "created", draft: row } : { kind: "exists", draft: row };
}
