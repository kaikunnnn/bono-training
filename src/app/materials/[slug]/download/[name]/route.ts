import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { NextResponse, type NextRequest } from "next/server";
import { getSubscriptionStatus } from "@/lib/subscription";
import {
  checkMaterialAccess,
  findDownload,
  getMaterial,
} from "@/lib/materials-utils";
import { buildStoredZip } from "@/lib/zip-store";

/**
 * /materials/{slug}/download/{fileName} — 触れるUIの配布ファイル（ビフォーのHTML・リサーチのMarkdown等）。
 * 版の本体（../[file]/route.ts）と同じく、ここでもログインと課金を確かめる（URLを直接開かれても漏らさない）。
 * Content-Disposition: attachment で保存させる。
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PRIVATE_HEADERS = {
  "Cache-Control": "private, no-store",
  "X-Robots-Tag": "noindex, nofollow",
};

function noticePage(
  title: string,
  text: string,
  href: string,
  linkText: string,
) {
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;font-family:system-ui,-apple-system,"Hiragino Sans",sans-serif;color:#1a1a1a;background:#fafafa}main{max-width:360px;padding:24px;text-align:center}h1{font-size:18px;margin:0 0 8px}p{font-size:14px;line-height:1.7;color:#555;margin:0 0 20px}a{display:inline-block;padding:10px 20px;border-radius:12px;background:#102720;color:#fff;text-decoration:none;font-weight:700;font-size:14px}</style>
</head><body><main><h1>${title}</h1><p>${text}</p><a href="${href}">${linkText}</a></main></body></html>`;
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string; name: string }> },
) {
  const { slug, name } = await params;

  // 登録簿に無いものは、ログイン判定より前に 404
  const material = getMaterial(slug);
  const bundle =
    material?.bundle?.fileName === name ? material.bundle : undefined;
  const download =
    material && !bundle ? findDownload(material, name) : undefined;
  const target = bundle ?? download;
  if (!material || !target) {
    return new Response("Not Found", { status: 404, headers: PRIVATE_HEADERS });
  }

  const status = await getSubscriptionStatus();
  const result = checkMaterialAccess(target, status);
  // ログイン後の戻り先は切り替えページ（ダウンロードURLへ戻すと白い画面のまま保存だけが走るため）
  const pagePath = `/materials/${slug}`;

  if (result === "need-login") {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.search = "";
    url.searchParams.set("reauth", "1");
    url.searchParams.set("redirectTo", pagePath);
    const res = NextResponse.redirect(url);
    res.headers.set("Cache-Control", PRIVATE_HEADERS["Cache-Control"]);
    return res;
  }

  if (result === "need-paid") {
    return new Response(
      noticePage(
        "メンバー限定のファイルです",
        "このファイルはメンバーシップに登録するとダウンロードできます。",
        "/subscription?from=content_lock",
        "メンバーシップ登録へ",
      ),
      {
        status: 403,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          ...PRIVATE_HEADERS,
        },
      },
    );
  }

  if (bundle) {
    // 中身は downloads に登録したファイルだけ（登録に無い名前は入れない）
    const entries = [];
    for (const f of bundle.files) {
      const src = findDownload(material, f.fileName);
      if (!src) continue;
      const data = await readFile(
        join(/*turbopackIgnore: true*/ process.cwd(), src.path),
      );
      entries.push({
        name: `${bundle.folder}/${f.path}`,
        data: new Uint8Array(data),
      });
    }
    const zip = buildStoredZip(entries);
    return new Response(zip, {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${bundle.fileName}"`,
        "X-Content-Type-Options": "nosniff",
        ...PRIVATE_HEADERS,
      },
    });
  }

  const file = download;
  if (!file)
    return new Response("Not Found", { status: 404, headers: PRIVATE_HEADERS });
  // 読むのは登録簿に書いた固定のパスだけ（同梱は next.config の outputFileTracingIncludes で明示）
  const body = await readFile(
    join(/*turbopackIgnore: true*/ process.cwd(), file.path),
  );
  return new Response(body, {
    headers: {
      "Content-Type": file.contentType,
      "Content-Disposition": `attachment; filename="${file.fileName}"`,
      "X-Content-Type-Options": "nosniff",
      ...PRIVATE_HEADERS,
    },
  });
}
