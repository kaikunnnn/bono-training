/**
 * 新着・イベントのお知らせ（#366）の承認・全員に送る許可。オーナーが `!` で実行する（register-draft.ts が出すコマンド）。
 *
 *   npx tsx scripts/news-mail/decide.ts approve --campaign <id> --version <版> [--production]
 *   npx tsx scripts/news-mail/decide.ts release --campaign <id> --version <版> --at <送り始め ISO> [--production]
 *
 * - approve: member_mail_approve_campaign（見た版のときだけ承認）
 * - release: member_mail_release_campaign（承認済みの見た版のときだけ。送り始めが7日以上前なら断られる）
 * - ローカル以外に向けるときは --production が要る（supabase-env.ts）
 */
import { argValue, supabaseFromEnv } from "./supabase-env";

const argv = process.argv.slice(2);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function main() {
  const action = argv[0];
  const campaignId = argValue(argv, "--campaign") ?? "";
  const version = Number(argValue(argv, "--version"));
  if (action !== "approve" && action !== "release") throw new Error("approve か release を指定してください");
  if (!UUID_RE.test(campaignId)) throw new Error("--campaign が文面の id ではありません");
  if (!Number.isInteger(version) || version < 1) throw new Error("--version が版番号ではありません");
  const { client, target } = supabaseFromEnv(argv, { required: true });

  if (action === "approve") {
    const { data, error } = await client!.rpc("member_mail_approve_campaign", {
      p_campaign_id: campaignId,
      p_expected_version: version,
    });
    if (error) throw new Error(`承認できませんでした: ${error.code ?? "unknown"}`);
    console.log(data === version ? `承認しました（${target}・版 ${version}）` : "承認していません（版が今の文面と違う・文面が無い）");
    return;
  }
  const at = argValue(argv, "--at");
  if (!at || Number.isNaN(new Date(at).getTime())) throw new Error("--at に送り始めの日時を入れてください");
  const { data, error } = await client!.rpc("member_mail_release_campaign", {
    p_campaign_id: campaignId,
    p_expected_version: version,
    p_scheduled_at: new Date(at).toISOString(),
  });
  if (error) throw new Error(`許可できませんでした: ${error.code ?? "unknown"}`);
  console.log(
    data === version
      ? `全員に送る許可を入れました（${target}・版 ${version}・送り始め ${new Date(at).toISOString()}）`
      : "許可していません（承認されていない・版が違う・送り始めが7日以上前・常設の文面）",
  );
}

main().catch((error) => {
  console.error("[news-mail] decide failed:", error instanceof Error ? error.message : "unknown");
  process.exit(1);
});
