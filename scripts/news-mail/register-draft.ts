/**
 * 新着・イベントのお知らせ（#366 スライス2）の下書きファイルを検査し、登録する。
 *
 * 運用（2026-12-01 決定）: エージェントには本番の鍵を渡さない。エージェントは文面ファイルを書き、
 *   `--dry-run` で検査してから、オーナーが `!` で貼るコマンド A（prepare.ts）を出すだけ。
 *
 *   npx tsx scripts/news-mail/register-draft.ts <下書き.md> --dry-run   # 検査と表示・コマンド A を出す（DB に触れない・鍵が要らない）
 *   npx tsx scripts/news-mail/register-draft.ts <下書き.md> [--replace] # 登録だけ（ローカルの確認用。本番は --production が要る）
 *
 * - 下書きファイルの書き方は src/lib/news-mail/draft.ts。送る処理と同じ検査（承認以外）を通らなければ止まる（終了コード 2）
 * - news の下書きがすでにあって文面が違うとき: --replace なら上書き（版が上がり承認・許可が外れる）。
 *   無ければ既存の件名を出して終了コード 3 で止まり、コマンドは出さない
 * 出力に会員の個人情報は出ない。
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { commandA, defaultLabel, draftBlockReason, nextMondayEightJst, parseDraftFile } from "../../src/lib/news-mail/draft";
import { registerDraft } from "./draft-db";
import { loadNewsMailEnv, supabaseFromEnv } from "./supabase-env";

const argv = process.argv.slice(2);
const file = argv.find((a) => !a.startsWith("--"));
const dryRun = argv.includes("--dry-run");
const replace = argv.includes("--replace");

async function main() {
  if (!file) throw new Error("下書きのファイルを渡してください");
  const sendAt = nextMondayEightJst(new Date());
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
    console.log(`--dry-run なので登録しません。
── オーナーが実行するコマンド A（登録 → 見るための承認 → オーナーにだけ実物 → 全員なら何人か）──
${commandA({ draftPath: resolve(file), replace })}
（オーナーの本体のチェックアウトを git pull してから。前の下書きが残っていて取り替えるときは --replace を付けたものを使う）`);
    return;
  }

  loadNewsMailEnv(argv);
  const { client, target } = supabaseFromEnv(argv, { required: true });
  const result = await registerDraft(client!, draft, { replace });
  if (result.kind === "exists") {
    console.log(
      `\nnews の下書きがすでにあります（${target}）: ${result.draft.id}「${result.draft.subject}」版 ${result.draft.contentVersion}\n` +
        "取り替えるときは --replace を付けて実行し直すか、decide.ts close で見送りにしてください。",
    );
    process.exit(3);
  }
  const what = { created: "登録しました", replaced: "上書きしました", same: "同じ文面の下書きがすでにあります" }[result.kind];
  console.log(`\n${what}（${target}）: ${result.draft.id} 版 ${result.draft.contentVersion}`);
}

main().catch((error) => {
  console.error("[news-mail] register-draft failed:", error instanceof Error ? error.message : "unknown");
  process.exit(1);
});
