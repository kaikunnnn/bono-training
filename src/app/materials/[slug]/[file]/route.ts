import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { NextResponse, type NextRequest } from "next/server";
import { getSubscriptionStatus } from "@/lib/subscription";
import {
  checkMaterialAccess,
  findVersionByFile,
  getMaterial,
} from "@/lib/materials-utils";

/**
 * /materials/{slug}/{key}.html — 触れるUIの各版の HTML 本体（#383）。
 * 切り替えページ（/materials/{slug}）の iframe が読む。単体で開いてもよい。
 *
 * Route Handler は外から直接叩ける API と同じ扱いにし、ここでもログインと課金を確かめる
 * （ページ側で iframe を出さないだけでは、URL を直接開けば見えてしまうため）。
 * https://nextjs.org/docs/app/guides/authentication#route-handlers
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PRIVATE_HEADERS = {
  // 人によって中身が変わるので、CDN やブラウザの共有キャッシュに残さない
  "Cache-Control": "private, no-store",
  "X-Robots-Tag": "noindex, nofollow",
};

function htmlResponse(body: string, status = 200) {
  return new Response(body, {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8", ...PRIVATE_HEADERS },
  });
}

/** 見られないときに返す短いページ。リンクは枠の外（ページ全体）で開く */
function noticePage(title: string, text: string, href: string, linkText: string) {
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;font-family:system-ui,-apple-system,"Hiragino Sans",sans-serif;color:#1a1a1a;background:#fafafa}main{max-width:360px;padding:24px;text-align:center}h1{font-size:18px;margin:0 0 8px}p{font-size:14px;line-height:1.7;color:#555;margin:0 0 20px}a{display:inline-block;padding:10px 20px;border-radius:12px;background:#102720;color:#fff;text-decoration:none;font-weight:700;font-size:14px}</style>
</head><body><main><h1>${title}</h1><p>${text}</p><a href="${href}" target="_top">${linkText}</a></main></body></html>`;
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string; file: string }> }
) {
  const { slug, file } = await params;

  // 登録簿に無いものは、ログイン判定より前に 404（/materials/sbd/無いファイル.html 等をログインへ飛ばさない）
  const material = getMaterial(slug);
  const version = material ? findVersionByFile(material, file) : undefined;
  if (!material || !version) {
    return new Response("Not Found", { status: 404, headers: PRIVATE_HEADERS });
  }

  const status = await getSubscriptionStatus();
  const result = checkMaterialAccess(version, status);
  const pageUrl = `/materials/${slug}?v=${version.key}`;
  const inFrame = request.headers.get("sec-fetch-dest") === "iframe";

  if (result === "need-login") {
    if (inFrame) {
      // 枠の中にログイン画面を出さない（開いたあとにログインが切れた場合など）
      return htmlResponse(
        noticePage("ログインが切れました", "ページを読み込み直して、もう一度ログインしてください。", pageUrl, "読み込み直す"),
        401
      );
    }
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.search = "";
    // reauth=1: 無効な cookie が残っていても /login → /mypage へ飛ばされないようにする（proxy.ts 参照）
    url.searchParams.set("reauth", "1");
    url.searchParams.set("redirectTo", request.nextUrl.pathname);
    const res = NextResponse.redirect(url);
    res.headers.set("Cache-Control", PRIVATE_HEADERS["Cache-Control"]);
    return res;
  }

  if (result === "need-paid") {
    return htmlResponse(
      noticePage(
        "メンバー限定の版です",
        "この版はメンバーシップに登録すると触れます。",
        "/subscription?from=content_lock",
        "メンバーシップ登録へ"
      ),
      403
    );
  }

  // 読むのは登録簿に書いた固定のパスだけ。同梱は next.config の outputFileTracingIncludes で明示しているので、
  // ここでの自動追跡は止める（止めないとプロジェクト全体がサーバーに載る）
  const html = await readFile(join(/*turbopackIgnore: true*/ process.cwd(), version.htmlPath), "utf8");
  return htmlResponse(html);
}
