import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  transpilePackages: ["iconsax-react"],
  experimental: {
    optimizePackageImports: ["iconsax-react", "lucide-react"],
  },
  async rewrites() {
    return {
      beforeFiles: [
        // localhost だけ識別用faviconへ差し替える。本番の app/favicon.ico と
        // app/apple-icon.png はそのまま維持するため、公開環境には影響しない。
        {
          source: "/favicon.ico",
          destination: "/favicons/local/favicon.png",
          has: [{ type: "host", value: "localhost(?::\\d+)?" }],
        },
        {
          source: "/apple-icon.png",
          destination: "/favicons/local/apple-icon.png",
          has: [{ type: "host", value: "localhost(?::\\d+)?" }],
        },
      ],
      afterFiles: [
        // /docs/xxx → public/docs/xxx.html（拡張子なしURLで静的ドキュメントを配信）
        // 配列形式の rewrites は Next.js 仕様上 afterFiles 相当の挙動なので、
        // オブジェクト形式へ移行しても動作を変えないためここに置く。
        {
          source: "/docs/:slug",
          destination: "/docs/:slug.html",
        },
        // /labs/xxx → public/labs/xxx/index.html（UI基礎ラボの見本ページ。動画の題材のUIなど）
        // afterFiles なので、画像など実在する静的ファイルはそのまま返る。
        {
          source: "/labs/:path*",
          destination: "/labs/:path*/index.html",
        },
      ],
      // サイト移行: Next.js 側のページ・静的ファイル・動的ルートの
      // いずれにもマッチしなかった場合のみ発動するフォールバック。
      // 本番ドメイン（bo-no.design / www.bo-no.design）でのアクセス時のみ、
      // まだ移植されていないパスを Webflow の裏サブドメイン legacy.bo-no.design へ転送する。
      //
      // has の host 条件は必須。これを外すと開発中の bono-training.vercel.app 等でも
      // 発動し、存在しない legacy.bo-no.design への接続エラーを招く。
      fallback: [
        {
          source: "/:path*",
          destination: "https://legacy.bo-no.design/:path*",
          has: [
            {
              type: "host",
              value: "(www\\.)?bo-no\\.design",
            },
          ],
        },
      ],
    };
  },
  // #383 /materials の HTML 本体は Route Handler が登録簿のパスを変数で読むため、
  // 自動の追跡に漏れないよう明示して本番サーバーに載せる（HTMLだけ。スクショのPNG等は載せない）
  outputFileTracingIncludes: {
    "/materials/\\[slug\\]/\\[file\\]": [
      "./src/content/materials/ai-research-ui/hanaso-signup.html",
      "./src/content/materials/ai-research-ui/hanaso-signup-after.html",
      "./src/content/materials/hanaso-signup/owner.html",
    ],
    // 配布ファイル（materials-utils の downloads）
    "/materials/\\[slug\\]/download/\\[name\\]": [
      "./src/content/materials/ai-research-ui/hanaso-signup.html",
      "./src/content/materials/ai-research-ui/hanaso-signup-after.html",
      "./src/content/materials/hanaso-signup/research/*.md",
    ],
  },
  async redirects() {
    return [
      // /settings は /account の旧入口（#258）。page.tsx の redirect() はルート loading.tsx の
      // ストリーミングで 200＋埋め込みリダイレクトになるため、描画前に返るここで 308 にする
      { source: "/settings", destination: "/account", permanent: true },
      // #383 ハナソ新規登録の試作品は /labs から /materials（会員向け・版の切り替えつき）へ移した
      {
        source: "/labs/hanaso-signup/:path*",
        destination: "/materials/hanaso-signup?v=owner",
        permanent: false,
      },
      // 数字改善チャレンジ（#252）: 構成変更前のURLを新しいURLへ。以後のURLは固定する
      ...[
        ["overview", "step0-overview"],
        ["goal-metrics", "step0-theme"],
        ["facts-and-hypotheses", "step0-facts-and-hypotheses"],
        ["steps-and-example", "step1-method"],
        ["step1-factorize", "step1-todo"],
        ["flow-and-numbers", "step2-method"],
        ["step2-find-problems", "step2-todo"],
        ["step3-prototype", "step3-todo"],
      ].map(([from, to]) => ({
        source: `/docs/number-challenge/${from}`,
        destination: `/docs/number-challenge/${to}`,
        permanent: true,
      })),
      // サイト移行 Week1: 個別記事ルートを /articles/:slug → /contents/:slug に統一。
      // ベータドメイン上で既にクロール・被リンクされている旧 URL を 308 で恒久保護する。
      {
        source: "/articles/:slug",
        destination: "/contents/:slug",
        permanent: true,
      },
      // 検索結果が過去に生成していた /lessons/:lesson/:article（実在しないルート）を
      // 記事ページ /contents/:article へ308で救済。コピー・共有済みのURLを保護する。
      // /lessons/category/:categoryId は実在ページなので正規表現で除外する。
      {
        source: "/lessons/:lesson((?!category/)[^/]+)/:article",
        destination: "/contents/:article",
        permanent: true,
      },
      // フィードバックのやり方ガイドを使い方系(/how-to)配下へ移動。旧URLを308で恒久保護。
      {
        source: "/feedback-apply/guide",
        destination: "/how-to/feedback",
        permanent: true,
      },
      // 旧「デザイナーのためのCursor入門」を新レッスンに統合（#260）。旧URLを308で恒久保護。
      { source: "/lessons/cursor-for-designers", destination: "/lessons/cursor-ui-ai-design", permanent: true },
      { source: "/contents/cursor-intro-for-designers", destination: "/lessons/cursor-ui-ai-design", permanent: true },
      // ── サイト移行 B-9: 旧サイト(Webflow)からの 301/308 リダイレクトマップ ──
      // 出典: rebono/issues/bono-training_URL移行/11_individual_301_map_2026-08-28.tsv
      // 3列目が 410 の行(80本)は next.config で 410 を返せないため実装しない
      // （切替後は legacy フォールバックで生存→解約時に自然404）。
      // /mypage・/search（NATIVE）は新サイトに実ルートがあるため 301 不要（自己リダイレクト回避）。
      // /guide 救済5本は src/proxy.ts で 308 実装済みのため重複追加しない。
      //
      // 旧シリーズページ(/series/:slug)を新レッスンルート(/lessons/:slug)へ一括救済（42本相当）。
      {
        source: "/series/:slug",
        destination: "/lessons/:slug",
        permanent: true,
      },
      // 個別301（46本・TSV11 の3列目が実パスの行を機械生成）。
      { source: "/rdm/roadmap-uiuxdesigner", destination: "/roadmap/uiux-career-change", permanent: true },
      { source: "/plan", destination: "/subscription", permanent: true },
      { source: "/rdm/users/all", destination: "/roadmap", permanent: true },
      { source: "/communityplan", destination: "/subscription", permanent: true },
      { source: "/rdm/infomationarchitect-beginner", destination: "/roadmap/information-architecture", permanent: true },
      { source: "/membership", destination: "/subscription", permanent: true },
      { source: "/rdm/lists", destination: "/roadmap", permanent: true },
      { source: "/rdm/uidezainru-men", destination: "/roadmap/ui-design-beginner", permanent: true },
      { source: "/usecase/webdesigner-to-uiuxdesigner", destination: "/roadmap/uiux-career-change", permanent: true },
      { source: "/usecase/infoarchitect-beginner", destination: "/roadmap/information-architecture", permanent: true },
      { source: "/rdm/guide/all", destination: "/roadmap", permanent: true },
      { source: "/feedback/mentalingfeedback", destination: "/how-to/feedback", permanent: true },
      { source: "/designtag/basicuipattern", destination: "/lessons/ui-layout-basic", permanent: true },
      { source: "/log_in", destination: "/login", permanent: true },
      { source: "/content/career", destination: "/roadmap/uiux-career-change", permanent: true },
      { source: "/rdm/ux-beginner", destination: "/roadmap/ux-design-basic", permanent: true },
      { source: "/designtag/uicolor", destination: "/lessons/uivisual", permanent: true },
      { source: "/bononoshi-ifang", destination: "/how-to", permanent: true },
      { source: "/bono-guide", destination: "/how-to", permanent: true },
      { source: "/usecase/uidesign-junior-designer", destination: "/roadmap/uiux-career-change", permanent: true },
      { source: "/rdm/users/success-story", destination: "/roadmap", permanent: true },
      { source: "/designtag/designguideline", destination: "/lessons/materialdesign-rindokukai", permanent: true },
      { source: "/designtag/architecture", destination: "/roadmap/information-architecture", permanent: true },
      { source: "/howtouse", destination: "/how-to", permanent: true },
      { source: "/corse/uistarter", destination: "/lessons", permanent: true },
      { source: "/corse/uivisualstarter", destination: "/lessons", permanent: true },
      { source: "/corse/infomationarchitecturebignner", destination: "/lessons", permanent: true },
      { source: "/rdm/uivisual-course", destination: "/roadmap/ui-visual", permanent: true },
      { source: "/question", destination: "/questions", permanent: true },
      { source: "/subscribe/sign-up-communityplan", destination: "/subscription", permanent: true },
      { source: "/subscribe/sign-up-standard", destination: "/subscription", permanent: true },
      { source: "/te-ding-shang-pin-qu-yin-fa-specified-commercial-transactions-act", destination: "/tokushoho", permanent: true },
      { source: "/puraibasiporisi", destination: "/privacy", permanent: true },
      { source: "/subscribe/signup-feedback-onetime", destination: "/subscription", permanent: true },
      { source: "/subscribe/sign-up-growth", destination: "/subscription", permanent: true },
      { source: "/subscribe/mentoring-begin", destination: "/subscription", permanent: true },
      { source: "/cancelmembersresumption/resumption-standard-permonth", destination: "/subscription", permanent: true },
      { source: "/termsofuse", destination: "/terms", permanent: true },
      { source: "/subscribe/sign-up-under100", destination: "/subscription", permanent: true },
      { source: "/subscribe/sign-up-standard-threemonth", destination: "/subscription", permanent: true },
      { source: "/subscribe/sign-up-growth-threemonths", destination: "/subscription", permanent: true },
      { source: "/subscribe/mentoring", destination: "/subscription", permanent: true },
      { source: "/cancelmembersresumption/resumption-standard-perthreemonth", destination: "/subscription", permanent: true },
      { source: "/cancelmembersresumption/resumption-growth-perthreemonth", destination: "/subscription", permanent: true },
      { source: "/cancelmembersresumption/resumption-growth-permonth", destination: "/subscription", permanent: true },
      { source: "/blog/sharebeginnerforuidesignfromzero", destination: "/blog", permanent: true },
      // #250 Memberstack解約準備: 旧サイト限定記事のうち、同じ動画・本文が新サイトのレッスン記事
      // （UIビジュアル基礎 6-3.シャドウの基本）にあるものは legacy プロキシではなく新記事へ308。
      // next.config の redirects は proxy より先に評価されるため、proxy の legacy rewrite より優先される。
      { source: "/contents/tips-siyadounoshi-ifang", destination: "/contents/uivisual-6-4", permanent: true },
      // #276 タイトル重複: 旧サイトの体験談記事は同じ本文が /stories/wake にある（2026-11-01 本文照合済み）。
      // 旧URLは legacy プロキシで canonical が無く、同じ title のページが2つ検索に出ていたので 308 でまとめる。
      { source: "/contents/youhadouyatedezainani-wake", destination: "/stories/wake", permanent: true },
      // 279-E / #280（2026-11-03 オーナー承認）: 解説記事「UIUXデザイナーへの始め方ロードマップ」は
      // /guide に同じ本文があり canonical を /guide に向けていたが、Google が canonical を採用せず
      // 検索の着地が /contents に集中していた（GA4: /contents 62人 vs /guide 7人）。308 で /guide にまとめる。
      // この記事はレッスン wayofuiuxdesigner 内の1本なので、レッスンから開くと /guide に飛び、
      // この1本だけ進捗・前後移動が使えなくなる（オーナー了承済み）。他の重複スラッグは canonical のまま。
      { source: "/contents/rdm-howtostart-roadmap", destination: "/guide/rdm-howtostart-roadmap", permanent: true },
      // #276（2026-11-01 オーナー回答）: 旧 Webflow の一覧・タグページのうち、同じ役割の新ページがあるもの。
      // 無いもの（410）は src/lib/migration/gone-legacy-paths.ts（proxy）。
      // 旧「新着コンテンツ一覧」（ページ送りのクエリ付きも同じ転送）→ 全記事の一覧
      { source: "/content/newvideos", destination: "/articles", permanent: true },
      // 旧「UXデザイン」カテゴリ一覧 → UXデザインのロードマップ
      { source: "/content/uxdesign", destination: "/roadmap/ux-design-basic", permanent: true },
      // 旧「面接」スキルタグ → 面接のポイントの記事
      { source: "/designskill/jobinterview", destination: "/contents/uiux-interview-tips-and-checkpoints", permanent: true },
      // rebono#22 と同じ考え方（タグ → 内容の近いレッスン）
      // 「プロトタイピング - UIパターン検証」: 載っていた記事の多くが「ゼロからはじめるUI情報設計」
      { source: "/designtag/uitest", destination: "/lessons/ui-architect-beginner", permanent: true },
    ];
  },
  // セキュリティヘッダ（段階導入）: CSP以外の安全ヘッダ＋「壊れない範囲のCSP」を全パスに enforce。
  // F-8対策: script-src/style-src/img-src 等は Sanity画像/Stripe/Supabase/YouTube/GA 依存が
  // 多く誤爆リスクが高いため付けない。代わりに副作用が無く保護効果のある3ディレクティブのみ enforce:
  //   base-uri 'self'（<base>注入によるURL乗っ取り防止）/ object-src 'none'（プラグイン埋め込み無効）/
  //   frame-ancestors 'self'（クリックジャッキング。X-Frame-Optionsを近代ヘッダで補強）。
  // 完全な script-src CSP は別ステップで Content-Security-Policy-Report-Only から段階導入する。
  // HSTS（Strict-Transport-Security）もここでは付けない（Vercelが付与済み・preload事故回避）。
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          // MIMEスニッフィングを禁止（Content-Type を尊重させる）
          {
            key: "X-Content-Type-Options",
            value: "nosniff",
          },
          // リファラは同一オリジンには full URL、クロスオリジンにはオリジンのみ送る
          {
            key: "Referrer-Policy",
            value: "strict-origin-when-cross-origin",
          },
          // クリックジャッキング対策。DENYではなくSAMEORIGIN＝将来の自サイト内
          // iframe埋め込みの余地を残す安全側の選択。
          {
            key: "X-Frame-Options",
            value: "SAMEORIGIN",
          },
          // 未使用の強権限を明示的に無効化（最小限に留める。付けすぎると壊れる）
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=()",
          },
          // F-8: 副作用の無い最小CSP（script/style/img/connect は制限しない＝外部依存を壊さない）
          {
            key: "Content-Security-Policy",
            value: "base-uri 'self'; object-src 'none'; frame-ancestors 'self'",
          },
        ],
      },
    ];
  },
  images: {
    formats: ["image/avif", "image/webp"],
    remotePatterns: [
      {
        protocol: "https",
        hostname: "cdn.sanity.io",
      },
      {
        protocol: "https",
        hostname: "*.sanity.io",
      },
      {
        protocol: "https",
        hostname: "uploads-ssl.webflow.com",
      },
      {
        protocol: "https",
        hostname: "cdn.prod.website-files.com",
      },
      {
        protocol: "https",
        hostname: "placehold.co",
      },
      {
        protocol: "https",
        hostname: "api.dicebear.com",
      },
      {
        protocol: "https",
        hostname: "bo-no.design",
      },
      {
        protocol: "https",
        hostname: "*.bo-no.design",
      },
      {
        protocol: "https",
        hostname: "*.st-note.com",
      },
      {
        protocol: "https",
        hostname: "img.youtube.com",
      },
      {
        protocol: "https",
        hostname: "vumbnail.com",
      },
    ],
  },
};

export default nextConfig;
