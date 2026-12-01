# Supabase 新しい API キーへの付け替え 手順書

legacy の API キー（anon / service_role の JWT）から、新しい publishable / secret キーへ付け替えて、最後に legacy キーを無効化するまでの手順。

- 本番への操作（db dump・関数のデプロイ・Vercel の環境変数の変更・legacy キーの無効化）は、すべてオーナーが1ステップずつ確認してから実行する
- キーの値はこの手順書・コミット・PR・ログに書かない。確認が必要なときは先頭数文字（`sb_secret_` / `sb_publishable_` の種類がわかる程度）まで
- 経緯・判断の記録は rebono/issues の「セキュリティ_Supabase鍵移行計画_2026-10-25.md」。この手順書は実行用の抜き出し

## 0. 前提（2026-12-01 時点）

- 新しい publishable / secret キー（どちらも名前は `default`）は作成済み。legacy キーも有効のまま
- 関門1（ログイン前の呼び出しが verify_jwt=true の関数を新しい公開キーで通るか）: 通過済み
- 関門2（新しい secret キーで auth.admin と RLS を通らない読み取りができるか。supabase-js 2.45.0）: 通過済み
- デプロイ済み（新しいキーで動作中）: get-training-list（v105）/ get-plan-prices（v15）/ get-training-detail（v107）
- 次に進めるのは「4 check-migrated-user」から

## 1. どこがどのキーを読んでいるか

### Edge Functions

PR #307 の後のコードは `_shared/supabase-keys.ts` を通してキーを読む。

- secret: `SUPABASE_SECRET_KEYS` の `default` → 無ければ `SUPABASE_SERVICE_ROLE_KEY`（legacy）
- publishable: `SUPABASE_PUBLISHABLE_KEYS` の `default` → 無ければ `SUPABASE_ANON_KEY`（legacy）
- `SUPABASE_SECRET_KEYS` / `SUPABASE_PUBLISHABLE_KEYS` は Supabase が自動で入れる。`supabase secrets set` で登録するものは無い（`SUPABASE_` で始まる名前は自分では登録できない）
- そのため「デプロイした瞬間に、その1本だけ新しいキーへ切り替わる」

関数ごとの状態（カッコは本番の verify_jwt）

- 新しいキーで動作中（デプロイ済み）
  - get-training-list（true）: secret
  - get-plan-prices（true）: secret
  - get-training-detail（true）: secret
- 新しいキーを読むコードはあるが、本番はまだ legacy（このあとデプロイする）
  - check-migrated-user（false）: secret
  - clear-migrated-flag（true）: secret / publishable
  - link-stripe-subscription（true）: secret
  - get-training-content（true）: secret
  - create-customer-portal（true）: secret
  - update-subscription（true）: secret
  - create-checkout（false）: secret
  - stripe-webhook（false）: secret
- コードは直してあるが、デプロイしない（サイトから呼ばれていない。本番の中身とリポがずれている可能性）。legacy 無効化で止まる想定
  - check-subscription（true）: secret / publishable
  - get-content（true）: secret
  - preview-subscription-change（true）: secret
  - stripe-webhook-test（false）: secret
  - webflow-series（false）: Supabase のキーを読まない（WEBFLOW_API_TOKEN のみ）
- キーを読まない: fetch-ogp（true）。デプロイ不要
- リポに無い（中身未確認、legacy を読んでいれば無効化で止まる想定）: get-mdx-content（true）/ get-task-content（true）/ get-training-meta（false）/ debug-storage（false）

### サイト本体（Vercel）

変数名は変えず、値だけ新しいキーに差し替える。どこも `@supabase/supabase-js` / `@supabase/ssr` の `createClient` に渡すだけで、キーを自分で Bearer ヘッダーに入れている所は無い。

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

### サイト以外（オーナーの Mac で動くもの）

- scripts/news-mail（11/6 以降に追加）: `SUPABASE_SERVICE_ROLE_KEY` を `~/Library/Application Support/BONOAnalytics/news-mail.env` から読む。Vercel とは別に、このファイルの値も差し替える
- scripts/fix-book-lending-contamination.ts: 単発の修復スクリプト。使うときに手元の環境変数を新しい値で渡す
- ローカルの `.env.local`: 本番の値を入れているなら差し替える（ローカル Supabase 向けなら対象外）

## 2. バックアップ（付け替え直前に1回だけ）

保存先はリポジトリの外（例 `~/Documents/BONO_backup/supabase_YYYY-MM-DD/`）。このリポジトリは公開なので、リポジトリ内には絶対に書き出さない。

```bash
BK=~/Documents/BONO_backup/supabase_$(date +%F)
mkdir -p "$BK" && chmod 700 "$BK"
cd "$(mktemp -d)"   # config.toml の無い空のフォルダから実行する（CLI 3.x は config.toml の [inbucket] で止まる）

# 接続文字列はダッシュボード Connect > Session pooler のもの。パスワードは画面に出さずに入力する
read -rs DB_URL

npx supabase@2.109.0 db dump --db-url "$DB_URL" -f "$BK/roles.sql" --role-only
npx supabase@2.109.0 db dump --db-url "$DB_URL" -f "$BK/schema.sql"
npx supabase@2.109.0 db dump --db-url "$DB_URL" -f "$BK/data.sql" --use-copy --data-only
chmod 600 "$BK"/*.sql
unset DB_URL
```

- 確認: 3ファイルとも 0 バイトでない。`grep -c "^COPY" "$BK/data.sql"` が前回（2026-11-16）と同じくらい。`grep -n "COPY public.user_subscriptions\|COPY auth.users" "$BK/data.sql"` が出る
- 失敗したとき: 本番には何も書いていないので、そのままやり直す。Docker が必要（CLI が pg_dump をコンテナで動かす）
- 出典: https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore

## 3. Edge Functions を1本ずつデプロイ

### 実行場所とコマンド

- PR #307 をマージした後の main（`git pull` 済み）のリポジトリのルートで実行する
  - マージ前に進める場合は、PR のブランチ `feature/supabase-key-migration-code-prep` を `git fetch` して最新（2026-12-01 に main へ rebase 済み）にした作業フォルダから実行する
  - 1〜3 をデプロイした作業フォルダ（`.claude/worktrees/agent-a552154d07cbfd924`）は rebase 前の 7a09c33c のまま。そこで続けるなら先に `git fetch && git reset --hard origin/feature/supabase-key-migration-code-prep`（未コミットの変更が無いことを確認してから）
- 毎回このコマンドで、関数名だけ変える

```bash
npx supabase@2.109.0 functions deploy <関数名> --project-ref fryogvfhymnpiqwssmuu --use-api
```

- `--use-api` は必須（Docker 不要、deno.land への間接依存でバンドルが失敗するのを避ける）
- 新しい版の CLI だと本番確認で止まるので、そのときは `--yes`
- `supabase/config.toml` に全関数の verify_jwt を本番の値で書いてある。これを書き換えたり、古い config.toml で実行したりしない（create-checkout・check-migrated-user が true に変わり、決済とログイン案内が止まる）

### 毎回の確認（1本ごと）

- `list_edge_functions`（Supabase MCP、読み取り）またはダッシュボードで、version が1つ増え、verify_jwt が上の一覧どおりか
- 関数のログ（ダッシュボード Edge Functions > 関数 > Logs、または `query_logs` の function_edge_logs）で 5xx と 401 が増えていないか
- 下の「動作確認」

### 順番と動作確認

1〜3 は完了済み。4 から。

- 4 check-migrated-user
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
- 10 create-checkout
  - 確認: 本番では決済が動くので、関数ログで 500 が出ていないことと、次の実際の呼び出しが 200 であることを見る（計画書どおり。テスト用アカウントで Stripe の決済画面が開くところまで見るかはオーナー判断。支払いはしない）
- 11 stripe-webhook（必ず最後）
  - 確認: Stripe ダッシュボード > 開発者 > Webhook > 本番の宛先 > 最近のイベントから1件「再送」し、200 が返る。関数ログにエラーが無い。その後の実イベントの処理もログで確認
  - 失敗していたら、すぐ下の「戻し方」で旧コードへ戻し、失敗したイベントを Stripe から再送する

### 戻し方（関数1本）

```bash
git checkout 81153ad4 -- supabase/functions/<関数名>   # 変更前のコード。config.toml は戻さない
npx supabase@2.109.0 functions deploy <関数名> --project-ref fryogvfhymnpiqwssmuu --use-api
git checkout HEAD -- supabase/functions/<関数名>        # 作業フォルダを元に戻す
```

- 旧コードは legacy キーを読むので、legacy キーが有効なあいだだけ使える
- `_shared/` を使わない旧コードでも、`--use-api` で同じようにデプロイできる

## 4. Vercel の環境変数を差し替える

前提: PR #307 がマージ済みで、3 の 11本が終わっていること。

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

### 戻し方

- 同じ画面で値を legacy キー（Supabase ダッシュボード > Settings > API Keys の「Legacy API Keys」タブ）に戻して Redeploy

### サイト以外

- `~/Library/Application Support/BONOAnalytics/news-mail.env` の `SUPABASE_SERVICE_ROLE_KEY` を新しい secret キーに変える。次の木曜の news-mail の実行（オーナーが `!` で行う本番向けの読み取り）でエラーにならないこと

## 5. legacy キーを無効化する

前提: 3 の 11本と 4 が終わり、1日以上エラーが増えていないこと。利用の少ない時間帯（深夜〜早朝）に行う。

### 無効化の前に

- Supabase のログ（API Gateway / edge_logs）で、legacy キー（`apikey` が `eyJ` で始まるもの）の利用が直近で残っていないか見る。残っていれば利用元を特定してから進める
- 間隔の長い処理は、無効化の後に1回は動いたことを確認する（時刻は日本時間。vercel.json の crons より）
  - 週1回: storage-usage（月曜 6:00）/ onboarding-funnel（月曜 7:00）。どちらも SUPABASE_SERVICE_ROLE_KEY を使う
  - 毎日: sanity-health（9:00）/ slack-member-sync（9:00）/ slack-welcome（10:00）/ member-mail（朝 8〜10 時台、曜日ごとに複数）
  - 木曜のお知らせメール（scripts/news-mail、オーナーの Mac から実行）
- デプロイしない関数（check-subscription / get-content / preview-subscription-change / stripe-webhook-test / リポに無い4本）は、無効化で止まる想定。Stripe のテスト用 Webhook の宛先に stripe-webhook-test が残っていないかを確認しておく

### 手順

1. Supabase ダッシュボード > Project Settings > API Keys > 「Legacy API Keys」タブ
2. 「Disable JWT-based API keys」（anon と service_role がまとめて止まる）

### 確認

- 4 の確認をもう一度すべて行う
- Stripe から stripe-webhook のイベントを1件再送して 200
- 関数ログ・Vercel の Runtime Errors で 401 が増えていない
- 古いキー（legacy の service_role）で REST を叩くと拒否されること。値を画面に出さずに行う

```bash
read -rs OLD_KEY
curl -s -o /dev/null -w "%{http_code}\n" \
  "https://fryogvfhymnpiqwssmuu.supabase.co/rest/v1/user_subscriptions?select=id&limit=1" \
  -H "apikey: $OLD_KEY" -H "Authorization: Bearer $OLD_KEY"   # 401 なら止まっている
unset OLD_KEY
```

### 戻し方

- 同じ画面で legacy キーを再有効化する（公式に戻せると明記されている）。再有効化すると旧コードの関数・旧値の環境変数も元どおり動く
- 新しい secret キーは一度消すと戻せない。問題があっても消さない

## 6. 片付け（無効化が安定してから）

- 使っていない関数（debug-storage・リポに無い4本・check-subscription など）の削除を検討する
- 必要なら環境変数名を新しい名前（例 `SUPABASE_SECRET_KEY`）へ変える。今回はしない

## 出典

- 新しいキーへの移行: https://supabase.com/docs/guides/getting-started/migrating-to-new-api-keys
- API キーの仕組み: https://supabase.com/docs/guides/api/api-keys
- Edge Functions の環境変数: https://supabase.com/docs/guides/functions/secrets
- verify_jwt とヘッダー: https://supabase.com/docs/guides/functions/auth-headers
- バックアップ: https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore
