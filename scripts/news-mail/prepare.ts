/**
 * コマンド A（#366。毎週オーナーが `!` で実行する）:
 *   下書きの登録（または --replace で上書き）→ 見るための承認（版番号つき）→ オーナーにだけ実物 → 全員なら何人かを表示 → コマンド B を出す
 *
 *   cd /Users/kaitakumi/orca/workspaces/bono-training/news-mail-ops && npx tsx scripts/news-mail/prepare.ts <下書き.md> [--replace] --production
 *
 * - 本番の鍵は --keys-file（既定 ~/Library/Application Support/BONOAnalytics/news-mail.env）から読む。エージェントは実行しない
 * - オーナーにだけ実物を送るのは、本番の受け口 /api/member-mail/owner-preview を CRON_SECRET で叩く
 *   （向け先は鍵のファイルの NEWS_MAIL_SITE_ORIGIN か --site。既定 https://www.bo-no.design）
 * - 全員に送る許可はしない。最後に出すコマンド B（decide.ts release）をオーナーが確かめてから実行する
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { SITE_ORIGIN } from "../../src/lib/news-mail/collect";
import {
  commandB,
  commandClose,
  defaultLabel,
  draftBlockReason,
  jstIso,
  nextMondayEightJst,
  parseDraftFile,
  releaseSql,
} from "../../src/lib/news-mail/draft";
import { registerDraft } from "./draft-db";
import { argValue, loadNewsMailEnv, supabaseFromEnv } from "./supabase-env";

const argv = process.argv.slice(2);
const file = argv.find((a) => !a.startsWith("--") && a !== argValue(argv, "--site"));
const replace = argv.includes("--replace");

async function main() {
  if (!file) throw new Error("下書きのファイルを渡してください");
  const sendAt = nextMondayEightJst(new Date());
  const draft = parseDraftFile(readFileSync(file, "utf8"), defaultLabel(sendAt));
  const block = draftBlockReason(draft);
  if (block) {
    console.log(`検査: 通りません（${block}）。文面を直してください。`);
    process.exit(2);
  }
  loadNewsMailEnv(argv);
  const site = argValue(argv, "--site") || process.env.NEWS_MAIL_SITE_ORIGIN || SITE_ORIGIN;
  const { client, target } = supabaseFromEnv(argv, { required: true });

  // 1. 登録（または上書き）
  const reg = await registerDraft(client!, draft, { replace });
  if (reg.kind === "exists") {
    console.log(
      `news の下書きがすでにあります（${target}）: ${reg.draft.id}「${reg.draft.subject}」版 ${reg.draft.contentVersion}\n` +
        "この文面に取り替えるなら --replace を付けて実行し直してください。前の下書きを見送るなら:\n" +
        commandClose({ campaignId: reg.draft.id }),
    );
    process.exit(3);
  }
  const { id, contentVersion } = reg.draft;
  console.log(`1. 下書き: ${{ created: "登録", replaced: "上書き", same: "同じ文面のまま" }[reg.kind]}（${target}）${id} 版 ${contentVersion}`);
  console.log(`   件名: ${reg.draft.subject}`);

  // 2. 見るための承認（版番号つき）
  const approved = await client!.rpc("member_mail_approve_campaign", { p_campaign_id: id, p_expected_version: contentVersion });
  if (approved.error || approved.data !== contentVersion) {
    throw new Error(`承認できませんでした（${approved.error?.code ?? "版が今の文面と違う"}）`);
  }
  console.log(`2. 見るための承認: 版 ${contentVersion}（全員にはまだ送りません）`);

  // 3. オーナーにだけ実物・4. 全員なら何人か
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    console.log("3. オーナーへの実物: CRON_SECRET が無いので送っていません");
  } else {
    const res = await fetch(`${site}/api/member-mail/owner-preview?campaign=${id}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${secret}` },
    });
    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!res.ok || !json) {
      console.log(`3. オーナーへの実物: 送れませんでした（HTTP ${res.status}）`);
    } else {
      console.log(`3. オーナーへの実物: ${JSON.stringify(json.counts ?? json.outcome)}`);
      const w = json.wouldSendToAll as { candidates: number; willSend: number; excluded: Record<string, number> } | null;
      console.log(
        w
          ? `4. 全員に送るとしたら: ${w.willSend}人（課金中 ${w.candidates}人。外す人 ${JSON.stringify(w.excluded)}）※ 送り始めの週で数えた人数`
          : "4. 全員に送るとしたら: 人数を読めませんでした",
      );
    }
  }

  console.log(`
── 届いた実物を確かめてから、全員に送るならコマンド B（送り始め ${jstIso(sendAt)}＝次の月曜 8:00）──
${commandB({ campaignId: id, contentVersion, sendAt, draftPath: resolve(file) })}
（許可が通ると、この文面ファイルを送った号の控えに写します。SQL エディタで許可したときは控えが残らないので、collect の除外が効きません: ${releaseSql(id, contentVersion, sendAt)}）
※ 全員に届くのは、全体と news のスイッチが all のときだけ。月〜水の朝に分けて送ります
── 今週は見送るなら ──
${commandClose({ campaignId: id })}`);
}

main().catch((error) => {
  console.error("[news-mail] prepare failed:", error instanceof Error ? error.message : "unknown");
  process.exit(1);
});
