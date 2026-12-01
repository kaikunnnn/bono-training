/**
 * 新着・イベントのお知らせ（#366 スライス2）の下書きを1つだけ登録する。
 *
 * 実行:
 *   npx tsx scripts/news-mail/register-draft.ts <下書き.md> --dry-run          # 検査と表示だけ（DB に触れない）
 *   ローカル:  SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_SERVICE_ROLE_KEY=... npx tsx scripts/news-mail/register-draft.ts <下書き.md>
 *   本番（オーナーが ! で）: bash -c 'set -a; source .env.local; set +a; npx tsx scripts/news-mail/register-draft.ts <下書き.md> --production'
 *
 * - 下書きファイルの書き方は src/lib/news-mail/draft.ts。送る処理と同じ検査（承認以外）を通らなければ登録しない
 * - 本番への書き込みは DB 関数 member_mail_create_news_draft だけ（news の下書きの行を入れるだけ。承認・許可・送る時刻・スイッチには触れない）
 * - news の下書き（承認か許可がまだで、書き出し前）がすでにあれば作らず、その文面を表示する
 * - 承認・許可・オーナーへの実物はこのスクリプトでしない。オーナーが `!` で貼るコマンドを出す
 * 出力に会員の個人情報は出ない（文面とコマンドだけ）。
 */
import { readFileSync } from "node:fs";
import { SITE_ORIGIN } from "../../src/lib/news-mail/collect";
import { defaultLabel, draftBlockReason, nextMondayEightJst, ownerCommands, parseDraftFile } from "../../src/lib/news-mail/draft";
import { supabaseFromEnv } from "./supabase-env";

const argv = process.argv.slice(2);
const file = argv.find((a) => !a.startsWith("--"));
const dryRun = argv.includes("--dry-run");

async function main() {
  if (!file) throw new Error("下書きのファイルを渡してください");
  const now = new Date();
  const sendAt = nextMondayEightJst(now);
  const draft = parseDraftFile(readFileSync(file, "utf8"), defaultLabel(sendAt));
  const block = draftBlockReason(draft);
  console.log(`件名: ${draft.subject}`);
  console.log(`プレヘッダー: ${draft.preheader}`);
  console.log(`名前（label）: ${draft.label}`);
  console.log(`本文: ${draft.body.length}文字`);
  if (block) {
    console.log(`\n検査: 通りません（${block}）。直してから登録してください。`);
    process.exit(2);
  }
  console.log("\n検査: 通りました（承認以外は送れる状態）。");
  if (dryRun) {
    console.log("--dry-run なので登録しません。");
    return;
  }

  const { client, target } = supabaseFromEnv(argv, { required: true });
  // 呼ぶ前にある news の下書き（作ったか、既存を返されたかを見分けるため）
  const before = await client!
    .from("member_mail_campaigns")
    .select("id")
    .eq("kind", "news")
    .is("enqueued_at", null);
  if (before.error) throw new Error(`今の文面を読めませんでした: ${before.error.code ?? "unknown"}`);
  const existingIds = new Set((before.data ?? []).map((r) => r.id as string));
  const { data: id, error } = await client!.rpc("member_mail_create_news_draft", {
    p_label: draft.label,
    p_subject: draft.subject,
    p_preheader: draft.preheader,
    p_body: draft.body,
  });
  if (error) throw new Error(`下書きを登録できませんでした: ${error.code ?? "unknown"} ${error.message ?? ""}`);
  if (typeof id !== "string") throw new Error("下書きの関数が id を返しませんでした");
  const { data: row, error: readError } = await client!
    .from("member_mail_campaigns")
    .select("id, label, content_version, subject")
    .eq("id", id)
    .single();
  if (readError || !row) throw new Error(`登録した下書きを読めませんでした: ${readError?.code ?? "unknown"}`);
  const created = !existingIds.has(row.id as string);
  console.log(
    created
      ? `\n登録しました（${target}）: ${row.id} 版 ${row.content_version}`
      : `\nnews の下書きがすでにあるため、新しく作りませんでした（${target}）: ${row.id}「${row.label}」版 ${row.content_version}`,
  );

  const cmd = ownerCommands({
    cwd: process.cwd(),
    campaignId: row.id as string,
    contentVersion: Number(row.content_version),
    sendAt,
    siteOrigin: SITE_ORIGIN,
  });
  console.log(`
── オーナーが実行すること（上から順に。本番の書き込みはオーナーが ! で） ──
1. 見るための承認（版 ${row.content_version}。この版の実物をオーナーに送れるようになる。全員にはまだ送らない）
${cmd.approve}
   （SQL エディタで行うとき: ${cmd.approveSql}）
2. オーナーにだけ実物を送る（承認のあと。何度叩いても同じ版は1回だけ。返り値に「全員に送るとしたら何人か」が出る）
${cmd.preview}
3. 全員に送る許可（版 ${row.content_version}・送り始め ${sendAt.toISOString()}＝次の月曜 8:00 日本時間。文面を直すと外れる）
${cmd.release}
   （SQL エディタで行うとき: ${cmd.releaseSql}）
   ※ 全員に届くのは、全体と news のスイッチが all のときだけ`);
}

main().catch((error) => {
  console.error("[news-mail] register-draft failed:", error instanceof Error ? error.message : "unknown");
  process.exit(1);
});
