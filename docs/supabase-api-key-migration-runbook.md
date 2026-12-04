# Supabase 新しい API キーへの付け替え 手順書

legacy の API キー（anon / service_role の JWT）から、新しい publishable / secret キーへ付け替えて、legacy キーを無効化し、最後に legacy JWT secret を失効させるまでの手順。

- 本番に関わる操作（db dump・関数のダウンロード・デプロイ・削除・Vercel の環境変数の変更・legacy キーの無効化・署名キーの操作）は、すべてオーナーが1ステップずつ確認してから実行する
- キーの値はこの手順書・コミット・PR・ログに書かない。確認が必要なときは先頭数文字（`sb_secret_` / `sb_publishable_` の種類がわかる程度）まで
- 経緯・判断の記録は rebono/issues の「セキュリティ_Supabase鍵移行計画_2026-10-25.md」。この手順書は実行用の抜き出し

全体の順番

1. バックアップ（db dump）
2. 本番の関数ソースを保存してリポと照合
3. 済みの3本を「キーの種類のログ」入りで再デプロイ
4. 残り8本を1本ずつデプロイ
5. Vercel の環境変数を差し替え
6. legacy キーの無効化（の前の確認を含む）
7. legacy JWT secret の失効
8. 片付け

## 0. 前提（2026-12-01 時点）

- 新しい publishable / secret キー（どちらも名前は `default`）は作成済み。legacy キーも有効のまま
- 関門1（ログイン前の呼び出しが verify_jwt=true の関数を新しい公開キーで通るか）: 通過済み
- 関門2（新しい secret キーで auth.admin と RLS を通らない読み取りができるか。supabase-js 2.45.0）: 通過済み
- デプロイ済み（新しいキーで動作中）: get-training-list（v105）/ get-plan-prices（v15）/ get-training-detail（v107）。ただし「キーの種類のログ」が入る前の版
- 次にやることは「1 バックアップ」

## キーの種類のログ（PR #307 の 2026-12-01 追加分）

`_shared/supabase-keys.ts` は、どちらのキーを使ったかを起動ごとに1回だけ関数のログに出す。値や先頭文字は出さない。

- `[supabase-keys] secret=new` … 新しい secret キーを使っている（目標）
- `[supabase-keys] secret=legacy` … 新しいキーが読めず、legacy の service_role に戻っている（要調査）
- `[supabase-keys] secret=none` … どちらも無い（関数はエラーになる）
- publishable も同じ形（`publishable=new` など）

ダッシュボード > Logs Explorer（または Edge Functions > 関数 > Logs）で `[supabase-keys]` を検索して確かめる。Logs Explorer の例:

```sql
select timestamp, event_message, metadata.function_id
from function_logs
cross join unnest(metadata) as metadata
where event_message like '%[supabase-keys]%'
order by timestamp desc
limit 200
```

## 1. どこがどのキーを読んでいるか

### Edge Functions

PR #307 の後のコードは `_shared/supabase-keys.ts` を通してキーを読む。

- secret: `SUPABASE_SECRET_KEYS` の `default` → 無ければ `SUPABASE_SERVICE_ROLE_KEY`（legacy）
- publishable: `SUPABASE_PUBLISHABLE_KEYS` の `default` → 無ければ `SUPABASE_ANON_KEY`（legacy）
- `SUPABASE_SECRET_KEYS` / `SUPABASE_PUBLISHABLE_KEYS` は Supabase が自動で入れる。`supabase secrets set` で登録するものは無い（`SUPABASE_` で始まる名前は自分では登録できない）
- そのため「デプロイした瞬間に、その1本だけ新しいキーへ切り替わる」

関数ごとの状態（カッコは本番の verify_jwt）

- 新しいキーで動作中（デプロイ済み。ログ入りの版で再デプロイする → 3章）
  - get-training-list（true）: secret
  - get-plan-prices（true）: secret
  - get-training-detail（true）: secret
- 新しいキーを読むコードはあるが、本番はまだ legacy（このあとデプロイする → 4章）
  - check-migrated-user（**false**）: secret
  - clear-migrated-flag（true）: secret / publishable
  - link-stripe-subscription（true）: secret
  - get-training-content（true）: secret
  - create-customer-portal（true）: secret
  - update-subscription（true）: secret
  - create-checkout（**false**）: secret
  - stripe-webhook（**false**）: secret
- コードは直してあるが、デプロイしない（サイトから呼ばれていない。本番の中身とリポがずれている可能性）。legacy 無効化で止まる想定
  - check-subscription（true）: secret / publishable
  - get-content（true）: secret
  - preview-subscription-change（true）: secret
  - stripe-webhook-test（**false**）: secret
  - webflow-series（false）: Supabase のキーを読まない（WEBFLOW_API_TOKEN のみ）
- キーを読まない: fetch-ogp（true）。デプロイ不要
- リポに無い（中身未確認 → 6章で保存して読む）: get-mdx-content（true）/ get-task-content（true）/ get-training-meta（false）/ debug-storage（false）

### サイト本体（Vercel）

変数名は変えず、値だけ新しいキーに差し替える。サイト本体（src/）はどこも `@supabase/supabase-js` / `@supabase/ssr` の `createClient` に渡すだけで、キーを自分で Authorization ヘッダーに入れている所は無い（会員のアクセストークンを Bearer で送る fetch はあるが、それはキーではない）。

- `NEXT_PUBLIC_SUPABASE_ANON_KEY`（→ 新しい publishable キーの値に差し替える）
  - src/lib/supabase/client.ts / src/lib/supabase/server.ts
  - src/app/auth/update-password/page.tsx
  - src/lib/services/training/training-detail.ts
  - src/app/(auth)/actions.ts（check-migrated-user を `apikey` ヘッダーで呼ぶ。PR #307 で変更）
- `SUPABASE_SERVICE_ROLE_KEY`（→ 新しい secret キーの値に差し替える）
  - src/app/api/ai-chat/route.ts
  - src/app/api/cron/onboarding-funnel/route.ts
  - src/app/api/cron/storage-usage/route.ts
  - src/app/api/feedback-apply/submit/route.ts
  - src/app/api/questions/submit/route.ts
  - src/app/questions/[slug]/actions.ts
  - src/lib/events/registration.ts
  - src/lib/member-mail/store.ts（11/6 以降に追加。auth.admin.getUserById を使う）
  - src/lib/member-mail/runtime.ts（11/6 以降に追加。説明コメントのみ）
  - src/lib/member-mail/slack-dm-store.ts（11/6 以降に追加）
  - src/lib/questions/board-user-stats.ts
  - src/lib/services/notifications-create.ts
  - src/lib/services/web-push-send.ts
  - src/lib/slack-member-sync/store.ts
  - src/lib/slack-welcome/store.ts
  - src/lib/acquisition/store.ts（12/3 に追加。#378 の登録・決済ボタン時点の経路の記録）

### サイト以外（オーナーの Mac で動くもの）

- scripts/news-mail（11/6 以降に追加）: `~/Library/Application Support/BONOAnalytics/news-mail.env` の `SUPABASE_SERVICE_ROLE_KEY` を読む。このファイルにはすでに新しい secret キー（`sb_secret_`）が入っているので、差し替えは不要。5章で先頭が `sb_secret_` のままかだけ確認する
- scripts/member-mail/sync-manual-holds.ts（12/3 に追加）: news-mail.env と同じファイルの `SUPABASE_SERVICE_ROLE_KEY` を読む（すでに `sb_secret_`）。差し替え不要
- scripts/fix-book-lending-contamination.ts: 単発の修復スクリプト。**キーを `Authorization: Bearer` と `apikey` の両方に直接入れている**（173〜174 行）。新しい secret キーは「apikey と同じ値なら Authorization に入れてもよい」ので両方に同じ値を入れれば通る見込みだが未確認。使うときは手元の環境変数に新しい値を渡し、まず読み取りだけで試す
- ローカルの `.env.local`: 本番の値を入れているなら差し替える（ローカル Supabase 向けなら対象外）

## 2. バックアップ（付け替え直前に1回だけ）

保存先はリポジトリの外。このリポジトリは公開なので、リポジトリ内には絶対に書き出さない。

### 先にオーナーが決めること

- 保存先の守り方（どちらか）
  - 暗号化したディスクイメージ（dmg）に入れる（おすすめ。Mac を失くしても、Time Machine のバックアップから読まれても中身が見えない）
  - 普通のフォルダに置いて、Time Machine の対象から外す（`tmutil addexclusion`）
- 2026-11-16 に書き出した dump（`~/Documents/BONO_backup/supabase_2026-11-16/`）を消すか残すか。残すなら同じ守り方に移す

### 手順（暗号化 dmg の場合）

```bash
# 1回だけ: 暗号化したディスクイメージを作る（パスワードを聞かれる。鍵とは別のパスワード）
hdiutil create -size 2g -fs APFS -encryption AES-256 -volname bono_backup ~/Documents/BONO_backup/bono_backup.dmg
hdiutil attach ~/Documents/BONO_backup/bono_backup.dmg      # /Volumes/bono_backup にマウントされる

BK=/Volumes/bono_backup/supabase_$(date +%F)
mkdir -p "$BK" && chmod 700 "$BK"
cd "$(mktemp -d)"   # config.toml の無い空のフォルダから実行する（CLI 3.x は config.toml の [inbucket] で止まる）

# 接続文字列はダッシュボード Connect > Session pooler のもの。画面に出さずに入力する
read -rs DB_URL

npx supabase@2.109.0 db dump --db-url "$DB_URL" -f "$BK/roles.sql" --role-only
npx supabase@2.109.0 db dump --db-url "$DB_URL" -f "$BK/schema.sql"
npx supabase@2.109.0 db dump --db-url "$DB_URL" -f "$BK/data.sql" --use-copy --data-only
chmod 600 "$BK"/*.sql
unset DB_URL

hdiutil detach /Volumes/bono_backup
```

- 普通のフォルダにする場合は `BK=~/Documents/BONO_backup/supabase_$(date +%F)` にして、`tmutil addexclusion ~/Documents/BONO_backup` を先に実行する
- 注意: `--db-url` に入れた接続文字列（DB のパスワード入り）は、実行中は `ps` のプロセス一覧から見える。この Mac をオーナー1人で使っているなら実害は小さい。気になる場合は、空のフォルダで `supabase link --project-ref fryogvfhymnpiqwssmuu` して `SUPABASE_DB_PASSWORD` を環境変数で渡し、`--linked` で書き出す
- 確認: 3ファイルとも 0 バイトでない。`grep -c "^COPY" "$BK/data.sql"` が前回（2026-11-16）と同じくらい。`grep -n "COPY public.user_subscriptions\|COPY auth.users" "$BK/data.sql"` が出る
- 失敗したとき: 本番には何も書いていないので、そのままやり直す。Docker が必要（CLI が pg_dump をコンテナで動かす）
- このバックアップに入らないもの
  - Edge Functions のソース（→ 次の 3章の前で別に保存する）
  - Storage のファイル本体（画像・添付など。DB には一覧だけが入る）
  - 環境変数・secrets・ダッシュボードの設定
- 復元は試していない（復元できるかは未検証）。手順は出典のページの Restore を参照
- 出典: https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore

## 3. 本番の関数ソースを保存してリポと照合する（デプロイの前に）

戻すときは、このとき保存した「本番で今動いているソース」をデプロイし直す。古いコミット（81153ad4）のコードは本番と一致する保証が無く、deno.land の `serve` を読む関数もあるので使わない。

### 保存（読み取りだけ。本番は変わらない）

```bash
FB=/Volumes/bono_backup/functions_$(date +%F)    # 2章と同じ守り方の場所。リポの外
mkdir -p "$FB" && cd "$FB"
for f in check-migrated-user clear-migrated-flag link-stripe-subscription get-training-content \
         create-customer-portal update-subscription create-checkout stripe-webhook \
         get-training-list get-plan-prices get-training-detail; do
  npx supabase@2.109.0 functions download "$f" --project-ref fryogvfhymnpiqwssmuu --use-api
done
ls supabase/functions   # 11 個のフォルダがある
```

### 照合

```bash
REPO=<PR #307 を最新にしたリポのルート>
for f in check-migrated-user clear-migrated-flag link-stripe-subscription get-training-content \
         create-customer-portal update-subscription create-checkout stripe-webhook; do
  echo "===== $f"; diff -ru "$FB/supabase/functions/$f" "$REPO/supabase/functions/$f"
done
```

- 期待する差: この PR の変更だけ（`_shared/supabase-keys.ts` の import とキーの読み方、`Deno.serve` への置き換え、キーの先頭のログの削除）
- それ以外の差があれば、その関数のデプロイは止めて、本番だけにある変更か・リポだけにある変更かを調べる（デプロイするとリポの中身で上書きされる）
- 特に決済系の5本は1行ずつ見る: create-checkout / update-subscription / create-customer-portal / link-stripe-subscription / stripe-webhook
- `_shared/` は本番の版に含まれていないことがある（使っていない関数では差に出る）。その差は問題ない

## 4. Edge Functions をデプロイする

### 実行場所とコマンド

- PR #307 をマージした後の main（`git pull` 済み）のリポジトリのルートで実行する
  - マージ前に進める場合は、PR のブランチ `feature/supabase-key-migration-code-prep` を `git fetch` して最新にした作業フォルダから実行する
  - 1〜3 本目をデプロイした作業フォルダ（`.claude/worktrees/agent-a552154d07cbfd924`）は rebase 前の 7a09c33c のまま。そこで続けるなら先に `git fetch && git reset --hard origin/feature/supabase-key-migration-code-prep`（未コミットの変更が無いことを確認してから）
- verify_jwt=true の関数

```bash
npx supabase@2.109.0 functions deploy <関数名> --project-ref fryogvfhymnpiqwssmuu --use-api
```

- verify_jwt=false の関数（check-migrated-user / create-checkout / stripe-webhook / stripe-webhook-test）は、config.toml に頼らず必ず `--no-verify-jwt` を付ける

```bash
npx supabase@2.109.0 functions deploy <関数名> --project-ref fryogvfhymnpiqwssmuu --use-api --no-verify-jwt
```

- `--use-api` は必須（Docker 不要、deno.land への間接依存でバンドルが失敗するのを避ける）
- 新しい版の CLI だと本番確認で止まるので、そのときは `--yes`
- `supabase/config.toml` に全関数の verify_jwt を本番の値で書いてある。書き換えない

### 1本ごとの確認（この順番で）

1. **verify_jwt を最初に確認する（動作確認より先）**: `list_edge_functions`（Supabase MCP、読み取り）またはダッシュボードで、version が1つ増え、verify_jwt が 1章の一覧どおりか。違っていたら動作確認はせず、すぐ正しい付け方でデプロイし直す（false の関数が true になっていると、決済の開始・Stripe からの通知・ログイン案内が 401 で止まる）
2. 関数を1回呼んで（下の動作確認）、ログに `[supabase-keys] secret=new` が出るか。`legacy` なら新しいキーが読めていないので、その関数は 3章で保存したソースへ戻して調べる
3. 関数のログ（ダッシュボード Edge Functions > 関数 > Logs、または `query_logs` の function_edge_logs）で 5xx と 401 が増えていないか

### 4-0. 済みの3本をログ入りの版で再デプロイする

1〜3 本目はキーの種類のログが入る前の版なので、もう一度デプロイする（中身の動きは同じ）。

- get-training-list → 直接1回呼んで 200、ログに `secret=new`
- get-plan-prices → /subscription の価格表示、ログに `secret=new`
- get-training-detail → 直接1回呼んで 200、ログに `secret=new`

### 4-1. 残り8本（影響が小さい順）

- 4 check-migrated-user（`--no-verify-jwt`）
  - 確認: /login で存在するメールアドレスに間違ったパスワードを入れて、通常のエラー表示が出る。関数ログに 200
- 5 clear-migrated-flag
  - 確認: テストアカウントでパスワードを変更（/account または再設定メール）→ 関数ログに 200
- 6 link-stripe-subscription
  - 確認: テストアカウントでログイン → 関数ログに 200（ログイン自体が止まらないこと）
- 7 get-training-content
  - 確認: 未ログインと有料会員の両方で課題ページを開く。有料本文の出し分けが変わらない
- 8 create-customer-portal
  - 確認: 有料会員で /account から Stripe の管理画面が開く
- 9 update-subscription
  - 確認: 本番では決済が動くので実際のプラン変更はしない。関数ログで 500 が出ていないことと、次の実際の呼び出しが 200 であることを見る
- 10 create-checkout（`--no-verify-jwt`）
  - 確認: 関数ログで 500 が出ていないことと、次の実際の呼び出しが 200 であることを見る（テスト用アカウントで Stripe の決済画面が開くところまで見るかはオーナー判断。支払いはしない）
- 11 stripe-webhook（`--no-verify-jwt`、必ず最後）
  - いつ: 決済の少ない時間帯（深夜〜早朝）
  - 確認: Stripe ダッシュボード > 開発者 > Webhook > 本番の宛先 > 最近のイベントから、**すでに 200 で処理済みのイベントだけ**を1件選んで「再送」する。失敗したイベントや未処理のイベントは再送しない（課金の反映が二重・途中で動く恐れ）
    - 応答が 200 で、応答本文が `{"received":true,"status":"already_processed"}` であること（処理済みとして何も書き換えずに返った印）
    - 関数ログに `secret=new` が出て、エラーが無い
  - 直後に、同じ宛先の「失敗した配信」が0件であることを見る。その後の実イベントもログで確認
  - 失敗していたら、すぐ下の「戻し方」で保存したソースへ戻し、失敗したイベントを Stripe から再送する

### 戻し方（関数1本）

3章で保存した本番のソースをデプロイし直す。verify_jwt の付け方は上と同じ（保存フォルダには config.toml が無いので、false の関数で `--no-verify-jwt` を忘れると true になる）。

```bash
cd "$FB"    # 3章の保存先（/Volumes/bono_backup/functions_YYYY-MM-DD）
npx supabase@2.109.0 functions deploy <関数名> --project-ref fryogvfhymnpiqwssmuu --use-api            # verify_jwt=true の関数
npx supabase@2.109.0 functions deploy <関数名> --project-ref fryogvfhymnpiqwssmuu --use-api --no-verify-jwt   # false の関数
```

- 戻したあとも、verify_jwt → 動作確認 の順で確かめる
- 戻したソースは legacy キーを読むので、legacy キーが有効なあいだだけ使える
- 保存したソースの一部（Stripe を使う関数など）は deno.land を読む。`--use-api` はサーバー側でまとめるので通る見込みだが、戻すデプロイ自体は試していない

## 5. Vercel の環境変数を差し替える

前提: PR #307 がマージ済みで、4章の 11本が終わり、全部のログで `secret=new` が出ていること。

### 手順（ダッシュボード）

1. Vercel > bono-training > Settings > Environment Variables
2. `SUPABASE_SERVICE_ROLE_KEY` を検索。Production / Preview / Development のどれに入っているかを確認し、本番（Production）の値を新しい secret キーに変える
3. `NEXT_PUBLIC_SUPABASE_ANON_KEY` を同じように新しい publishable キーに変える
4. Preview / Development にも本番の legacy キーが入っていれば同じく変える（ローカル Supabase 用の値なら対象外）
5. Deployments > 最新の本番 > Redeploy（`NEXT_PUBLIC_` はビルド時に埋め込まれるので、再ビルドが必須。「Use existing Build Cache」は外す）

### 確認

- 未ログインで: トップ / レッスン一覧 / /subscription の価格表示 / 課題ページ
- テストアカウントでログインして: マイページ / 課題ページの有料本文 / /account の管理画面ボタン / 質問の投稿（questions/submit）/ 通知
- ブラウザの開発者ツールで、Supabase へのリクエストの `apikey` ヘッダーが `sb_publishable_` で始まる（`sb_secret_` がブラウザに出ていないこと）
- `npm run test:e2e`（本番向けの設定がある場合）
- Vercel の Runtime Errors（MCP の `get_runtime_errors`、直近 1〜3 時間）で 401 / 500 が増えていない
- 翌日の cron（onboarding-funnel / storage-usage）と Slack 通知が普段どおり届く
- news-mail.env の `SUPABASE_SERVICE_ROLE_KEY` の先頭が `sb_secret_` のままか（値は表示しない。例 `grep -c '^SUPABASE_SERVICE_ROLE_KEY=sb_secret_' <ファイル>` が 1）

### 戻し方

- 同じ画面で値を legacy キー（Supabase ダッシュボード > Settings > API Keys の「Legacy API Keys」タブ）に戻して Redeploy
- legacy キーを無効化した後は、この戻し方は使えない（下の「無効化の後に戻せないもの」）

## 6. legacy キーを無効化する

前提: 4章の 11本と 5章が終わり、エラーが増えていないこと。利用の少ない時間帯（深夜〜早朝）に行う。

### 無効化の前に

- **11本すべてのログで `secret=new` が数日続けて出ていること**（キーの種類のログの SQL で関数ごとに確認。`legacy` が1件でも出ていれば進まない）
- リポに無い4本（get-mdx-content / get-task-content / get-training-meta / debug-storage）
  - ソースを保存して読む: `cd "$FB" && npx supabase@2.109.0 functions download <関数名> --project-ref fryogvfhymnpiqwssmuu --use-api`（取れなければダッシュボードの関数ページからコードを保存）
  - 何をしているか、どのキーを読むかを読む（特に verify_jwt=false の debug-storage・get-training-meta は誰でも呼べる）
  - ダッシュボード > Edge Functions > 関数 > Invocations で、直近 30 日の呼び出し数を見る
  - 呼ばれていない・不要なら、無効化の前に削除する: `npx supabase@2.109.0 functions delete <関数名> --project-ref fryogvfhymnpiqwssmuu`（ソースは保存済みなので、必要になればデプロイし直せる）
- デプロイしない関数（check-subscription / get-content / preview-subscription-change / stripe-webhook-test）は、無効化で止まる想定。Stripe のテスト用 Webhook の宛先に stripe-webhook-test が残っていないかを確認しておく
- Supabase のログ（API Gateway / edge_logs）で、legacy キー（`apikey` が `eyJ` で始まるもの）の利用が直近で残っていないか見る。残っていれば利用元を特定してから進める
- 間隔の長い処理は、無効化の後に1回は動いたことを確認する（時刻は日本時間。vercel.json の crons より）
  - 週1回: storage-usage（月曜 6:00）/ onboarding-funnel（月曜 7:00）。どちらも SUPABASE_SERVICE_ROLE_KEY を使う
  - 毎日: sanity-health（9:00）/ slack-member-sync（9:00）/ slack-welcome（10:00）/ member-mail（朝 8〜10 時台、曜日ごとに複数）
  - 木曜のお知らせメール（scripts/news-mail、オーナーの Mac から実行）

### 無効化の後に戻せないもの（先に知っておく）

- Vercel で、値を差し替える前に作ったデプロイ（旧い本番・古い Preview）は legacy キーを埋め込んでいるので、無効化の後は動かない
  - Vercel の Instant Rollback で差し替え前のデプロイへ戻すと、サイトが壊れる。戻すなら差し替え後に作ったデプロイの中から選ぶ
  - 古い Preview の URL も壊れる（使っていなければ問題ない）
- 4章の「戻し方」で戻した関数も legacy キーを読むので動かない

### 手順

1. Supabase ダッシュボード > Project Settings > API Keys > 「Legacy API Keys」タブ
2. 「Disable JWT-based API keys」（anon と service_role がまとめて止まる）

### 確認

- 5章の確認をもう一度すべて行う
- Stripe から stripe-webhook の処理済みイベントを1件再送して 200 と `already_processed`（4章 11 と同じ条件）
- 関数ログ・Vercel の Runtime Errors で 401 が増えていない
- 古い service_role キーが本当に通らないこと。**apikey には新しい publishable キー、Authorization に古い service_role キー**を入れて送る（apikey に古いキーを入れると入口で弾かれるだけで、Authorization 経由で古いキーが通る道が残っていても 401 になって見分けられないため）。値は画面に出さずに入力する

```bash
read -rs NEW_PUBLISHABLE   # 新しい publishable キー
read -rs OLD_SERVICE_ROLE  # 古い legacy service_role キー
curl -s -o /dev/null -w "%{http_code}\n" \
  "https://fryogvfhymnpiqwssmuu.supabase.co/rest/v1/user_subscriptions?select=id&limit=1" \
  -H "apikey: $NEW_PUBLISHABLE" -H "Authorization: Bearer $OLD_SERVICE_ROLE"
unset NEW_PUBLISHABLE OLD_SERVICE_ROLE
```

- 401 なら止まっている。**401 以外（200 など）なら未完了**: 古いキーがまだ通る。7章（JWT secret の失効）まで終えないと止まらない
- 補足: 無効化の前に同じものを送ると 200 になるはず（基準として見ておくと結果を読み違えない）

### 戻し方

- 同じ画面で legacy キーを再有効化する（公式に戻せると明記されている）。再有効化すると旧コードの関数・旧値の環境変数も元どおり動く
- **再有効化すると漏れた service_role キーもまた使えるようになる**。戻すのは、サイトや決済が止まって他に手が無いときだけにし、原因を直したらすぐ無効化し直す
- 新しい secret キーは一度消すと戻せない。問題があっても消さない

## 7. legacy JWT secret を失効させる

legacy キーを無効化しただけでは足りない。legacy の anon / service_role は「legacy JWT secret で署名された JWT」なので、その secret を信用する仕組みが残っている限り、漏れたキーが通る道が残る。公式は、漏れたのが legacy service_role なら JWT secret の失効まで行うよう案内している。

### 事前に確かめること（オーナー）

- **無料プランで使えるか**: ダッシュボード > Project Settings > JWT Keys（または API Keys の隣）に「Migrate JWT secret」が出ているか。出ていなければこの章は進めずに止める
- **verify_jwt=true の関数が、新しい署名のアクセストークンを通すか**: 公式のページ同士で書き方が違う
  - auth-headers のページ: verify_jwt の確認は legacy の HS256 と新しい非対称の署名の両方を受け付ける
  - signing-keys のページ: Verify JWT を使う関数があるとローテートで壊れるかもしれないので、設定を外すよう書いている
  - 対象（ログイン中の会員が呼ぶ verify_jwt=true の関数）: clear-migrated-flag / link-stripe-subscription / get-training-content / create-customer-portal / update-subscription
  - 確かめ方: 下の手順 3（ローテート）の直後に、テストアカウントでログインし直して（新しい署名のトークンになる）、get-training-content の有料本文・/account の管理画面ボタン・ログイン時の link-stripe-subscription が 200 か見る。401 なら手順 3 を戻す（ローテートは戻せる）
- サイトのコードは JWT を自分で legacy secret で検証していない（`SUPABASE_JWT_SECRET` などを読む所は無い。2026-12-01 確認）

### 手順（ダッシュボード）

1. 6章が終わり、legacy キーが無効のまま安定していること
2. JWT Keys で「Migrate JWT secret」→ legacy JWT secret が取り込まれ、新しい非対称の署名キーが「standby」で作られる
3. 「Rotate keys」→ 新しいログイン・トークン更新から新しい署名のトークンになる。期限内の古いトークンは使えるので、この時点でログアウトする人はいない
4. 上の「verify_jwt=true の関数が通るか」を確かめる。401 なら legacy secret を standby に戻してもう一度ローテートし、関数の verify_jwt をどうするかをオーナーが決める
5. アクセストークンの期限（本番の設定を Auth の設定で確認。config.toml のローカル値は 3600 秒）＋15 分待つ。1時間なら 1時間15分
6. legacy JWT secret を「Revoke」する

- 待たずに失効させると、期限内のトークンを持っている会員がログアウトされる。待てば誰もログアウトしない（以前の計画書の「JWT secret のローテーション＝全員ログアウト」は、新しい署名キーの仕組みでは当たらない）

### 確認

- 5章の確認をもう一度すべて行う（特にログイン・ログアウト・ログインし直し）
- 6章の curl をもう一度送り、401
- 関数ログ・Vercel の Runtime Errors で 401 が増えていない

### 戻し方

- 失効させた legacy secret は standby に戻してローテートすれば使える状態に戻せる（完全に削除した場合を除く。legacy secret は削除できない仕様）。ただし戻すと漏れたキーがまた通るので、6章と同じく最後の手段

## 8. 片付け（失効まで安定してから）

- 使っていない関数（debug-storage・リポに無い4本・check-subscription など、6章で残したもの）の削除を検討する
- 必要なら環境変数名を新しい名前（例 `SUPABASE_SECRET_KEY`）へ変える。今回はしない
- バックアップ（dump・関数ソース）をいつまで持つかを決める

## 出典

- 新しいキーへの移行: https://supabase.com/docs/guides/getting-started/migrating-to-new-api-keys
- 漏れたキーの入れ替え: https://supabase.com/docs/guides/security/rotate-leaked-api-keys
- JWT の署名キー（移行・ローテート・失効・待ち時間）: https://supabase.com/docs/guides/auth/signing-keys
- API キーの仕組み: https://supabase.com/docs/guides/api/api-keys
- Edge Functions の環境変数: https://supabase.com/docs/guides/functions/secrets
- verify_jwt とヘッダー: https://supabase.com/docs/guides/functions/auth-headers
- バックアップ: https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore
