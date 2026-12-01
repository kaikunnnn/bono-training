/**
 * 新着・イベントのお知らせ（#366）の承認・全員に送る許可・見送り。オーナーが `!` で実行する（コマンド B など）。
 *
 *   npx tsx scripts/news-mail/decide.ts approve --campaign <id> --version <版> [--production]
 *   npx tsx scripts/news-mail/decide.ts release --campaign <id> --version <版> --at <時差つきISO 例 2026-12-07T08:00:00+09:00> --file <文面.md> [--production]
 *   npx tsx scripts/news-mail/decide.ts close   --campaign <id> [--production]
 *
 * - news の1回分の文面にだけ使える（ほかの種類・常設の文面は断る）
 * - release: --at は時差つきの ISO だけ。今より前なら止めて、次の送る枠（次の月曜 8:00 日本時間）のコマンドを出し直す
 * - release --file: 文面ファイルが DB の今の文面と同じか確かめてから許可し、通ったら送った号の控えのフォルダへ写す
 *   （先頭に campaign id・版・下書きを作った時刻・送り始めの時刻を書き足す。sent-dir.ts / src/lib/news-mail/sent-archive.ts）
 * - close: 下書き・許可済みでまだ書き出していない文面を見送りにする（オーナーにだけ実物を送ったあとでもよい）。控えがあれば消す
 * - 鍵は --keys-file（既定 ~/Library/Application Support/BONOAnalytics/news-mail.env）から読む（supabase-env.ts）
 * - ローカル以外に向けるときは --production が要る（supabase-env.ts）
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { commandB, nextMondayEightJst, parseDraftFile, ZONED_ISO_RE } from "../../src/lib/news-mail/draft";
import { removeArchives, sentDir, writeArchive } from "./sent-dir";
import { argValue, loadNewsMailEnv, supabaseFromEnv } from "./supabase-env";

const argv = process.argv.slice(2);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function stop(message: string): never {
  console.log(message);
  process.exit(2);
}

async function main() {
  const action = argv[0];
  const campaignId = argValue(argv, "--campaign") ?? "";
  if (action !== "approve" && action !== "release" && action !== "close") stop("approve / release / close のどれかを指定してください");
  if (!UUID_RE.test(campaignId)) stop("--campaign が文面の id ではありません");
  const version = Number(argValue(argv, "--version"));
  if (action !== "close" && (!Number.isInteger(version) || version < 1)) stop("--version が版番号ではありません");
  let at: Date | null = null;
  const filePath = argValue(argv, "--file");
  if (action === "release") {
    if (!filePath) stop("--file に文面ファイルを渡してください（許可が通ったら送った号の控えに写します）");
    const raw = argValue(argv, "--at") ?? "";
    if (!ZONED_ISO_RE.test(raw)) stop("--at は時差つきの日時にしてください（例: 2026-12-07T08:00:00+09:00）");
    at = new Date(raw);
    if (Number.isNaN(at.getTime())) stop("--at が日時として読めません");
    if (at.getTime() < Date.now()) {
      const next = nextMondayEightJst(new Date());
      stop(
        `--at（${raw}）はもう過ぎています。送り始めが過ぎた許可は断られます。次の送る枠で許可し直すなら:\n` +
          commandB({ campaignId, contentVersion: version, sendAt: next, draftPath: resolve(filePath!) }),
      );
    }
  }

  loadNewsMailEnv(argv);
  const { client, target } = supabaseFromEnv(argv, { required: true });
  // news の1回分の文面にだけ使う
  const { data: row, error: readError } = await client!
    .from("member_mail_campaigns")
    .select("kind, standing_key, closed_at, enqueued_at, label, subject, preheader, body, created_at")
    .eq("id", campaignId)
    .maybeSingle();
  if (readError) throw new Error(`文面を読めませんでした: ${readError.code ?? "unknown"}`);
  if (!row) stop("文面が見つかりません");
  if (row.kind !== "news" || row.standing_key !== null) stop("news の1回分の文面ではないので、このスクリプトでは扱いません");
  if (row.closed_at) stop("見送りで閉じた文面です");

  if (action === "approve") {
    const { data, error } = await client!.rpc("member_mail_approve_campaign", {
      p_campaign_id: campaignId,
      p_expected_version: version,
    });
    if (error) throw new Error(`承認できませんでした: ${error.code ?? "unknown"}`);
    console.log(data === version ? `承認しました（${target}・版 ${version}）` : "承認していません（版が今の文面と違う）");
    return;
  }
  if (action === "close") {
    const { data, error } = await client!.rpc("member_mail_close_news_draft", { p_campaign_id: campaignId });
    if (error) throw new Error(`閉じられませんでした: ${error.code ?? "unknown"}`);
    if (data !== true) {
      console.log("閉じていません（もう全員分を書き出した文面です）");
      return;
    }
    const removed = removeArchives(sentDir(argv), campaignId);
    console.log(`見送りにしました（${target}）。次の下書きを登録できます${removed.length ? `（控えから消した: ${removed.join(", ")}）` : ""}`);
    return;
  }
  // 文面ファイルが DB の今の文面と同じか（違うファイルを控えに残さない）
  const source = readFileSync(filePath!, "utf8");
  const fileDraft = parseDraftFile(source, String(row.label ?? ""));
  if (fileDraft.subject !== row.subject || fileDraft.preheader !== row.preheader || fileDraft.body !== row.body) {
    stop("--file の文面が、この文面の今の中身と違います。コマンド A で使ったファイルを渡してください");
  }
  const { data, error } = await client!.rpc("member_mail_release_campaign", {
    p_campaign_id: campaignId,
    p_expected_version: version,
    p_scheduled_at: at!.toISOString(),
  });
  if (error) throw new Error(`許可できませんでした: ${error.code ?? "unknown"}`);
  if (data !== version) {
    console.log("許可していません（承認されていない・版が違う・送り始めが過ぎた）");
    process.exit(2);
  }
  const archived = writeArchive(
    sentDir(argv),
    { campaignId, contentVersion: version, createdAt: new Date(row.created_at as string), scheduledAt: at! },
    source,
  );
  console.log(`全員に送る許可を入れました（${target}・版 ${version}・送り始め ${argValue(argv, "--at")}）`);
  console.log(`送った号の控え: ${archived}`);
}

main().catch((error) => {
  console.error("[news-mail] decide failed:", error instanceof Error ? error.message : "unknown");
  process.exit(1);
});
