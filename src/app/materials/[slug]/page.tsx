/**
 * /materials/{slug} — 触れるUIの版を切り替えて見るページ（#383）。
 * ?v={版のkey} で版を選ぶ。無い・不正なら最初の版。
 * 見られない版は iframe を出さずにロックのカードを出す（本体の HTML 側でも同じ判定をしている）。
 */

import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Download, ExternalLink, Lock, LogIn } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { PricingCtaLink } from "@/components/analytics/PricingCtaLink";
import { getSubscriptionStatus } from "@/lib/subscription";
import {
  ACCESS_LABEL,
  checkMaterialAccess,
  downloadUrl,
  getMaterial,
  resolveVersion,
  versionHtmlUrl,
} from "@/lib/materials-utils";

// 登録簿に無い slug は notFound()。ルートの loading.tsx があるため状態コードは 200 のまま
// 「ページが見つかりません」を出す（サイト全体と同じ挙動。このページは noindex）。

type Props = {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const material = getMaterial(slug);
  return {
    title: material ? `${material.title}｜触れるUI` : "触れるUI",
    description: material?.description,
    robots: { index: false, follow: false },
  };
}

export default async function MaterialPage({ params, searchParams }: Props) {
  const { slug } = await params;
  const material = getMaterial(slug);
  if (!material) notFound();

  const query = await searchParams;
  const v = query.v;
  const version = resolveVersion(
    material,
    typeof v === "string" ? v : undefined,
  );
  // v 以外のクエリ（例: 人が仕上げた版の ?goals=two）は本体の HTML へそのまま渡す
  const passthrough = new URLSearchParams();
  for (const [k, val] of Object.entries(query)) {
    if (k !== "v" && typeof val === "string") passthrough.set(k, val);
  }
  const status = await getSubscriptionStatus();
  const access = checkMaterialAccess(version, status);
  const pagePath = `/materials/${material.slug}?v=${version.key}`;
  const htmlUrl =
    versionHtmlUrl(material.slug, version) +
    (passthrough.size ? `?${passthrough}` : "");
  const freeVersion = material.versions.find((x) => x.access === "login");
  const downloads = (material.downloads ?? []).map((d) => ({
    ...d,
    result: checkMaterialAccess(d, status),
  }));
  const bundle = material.bundle
    ? {
        ...material.bundle,
        result: checkMaterialAccess(material.bundle, status),
      }
    : undefined;
  const hasLockedDownload =
    downloads.some((d) => d.result !== "ok") ||
    (bundle ? bundle.result !== "ok" : false);

  return (
    <div className="mx-auto max-w-[1200px] px-4 pb-16 pt-6 md:px-6">
      <Link
        href="/materials"
        className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="h-4 w-4" />
        触れるUIの一覧
      </Link>

      <header className="mt-4 flex flex-col gap-2">
        <p className="text-sm text-muted-foreground">{material.lesson}</p>
        <h1 className="font-rounded-mplus-bold text-3xl text-foreground md:text-4xl">
          {material.title}
        </h1>
        <p className="max-w-[720px] text-[15px] leading-relaxed text-muted-foreground">
          {material.description}
        </p>
        {downloads.length > 0 && (
          <div className="mt-2">
            <Button asChild size="sm" variant="outline">
              <a href="#downloads">
                <Download aria-hidden="true" />
                使うファイルをダウンロード（{downloads.length}個）
              </a>
            </Button>
          </div>
        )}
      </header>

      <section className="mt-8" aria-labelledby="ui-heading">
        <h2 id="ui-heading" className="text-xl font-bold text-foreground">
          触れるUI
        </h2>
        <nav aria-label="版の切り替え" className="mt-3 flex flex-wrap gap-2">
          {material.versions.map((x) => {
            const active = x.key === version.key;
            return (
              <Button
                key={x.key}
                asChild
                size="sm"
                variant={active ? "default" : "outline"}
              >
                <Link
                  href={`/materials/${material.slug}?v=${x.key}`}
                  aria-current={active ? "page" : undefined}
                  scroll={false}
                >
                  {x.access === "paid" && <Lock aria-hidden="true" />}
                  {x.label}
                </Link>
              </Button>
            );
          })}
        </nav>

        <div className="mt-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-col gap-1">
              <div className="flex items-center gap-2">
                <h3 className="text-lg font-bold text-foreground">
                  {version.label}
                </h3>
                <Badge
                  variant={version.access === "paid" ? "dark" : "secondary"}
                >
                  {ACCESS_LABEL[version.access]}
                </Badge>
              </div>
              <p className="text-sm text-muted-foreground">{version.note}</p>
            </div>
            {access === "ok" && (
              <Button asChild size="sm" variant="outline">
                <a href={htmlUrl} target="_blank" rel="noreferrer">
                  <ExternalLink aria-hidden="true" />
                  別タブで開く
                </a>
              </Button>
            )}
          </div>

          <div className="mt-4">
            {access === "ok" ? (
              <iframe
                key={version.key}
                src={htmlUrl}
                title={`${material.title}（${version.label}）`}
                className="h-[920px] w-full rounded-xl border border-border bg-background"
              />
            ) : (
              <div className="flex flex-col items-center gap-4 rounded-xl border border-border bg-muted px-6 py-16 text-center">
                <div className="flex h-14 w-14 items-center justify-center rounded-full bg-background">
                  <Lock
                    className="h-6 w-6 text-foreground"
                    aria-hidden="true"
                  />
                </div>
                <p className="text-base font-bold text-foreground">
                  {access === "need-login"
                    ? "ログインすると触れます"
                    : "この版はメンバー限定です"}
                </p>
                <p className="max-w-[420px] text-sm leading-relaxed text-muted-foreground">
                  {access === "need-login"
                    ? "無料の会員登録でも「" +
                      (freeVersion?.label ?? "") +
                      "」に触れます。"
                    : "メンバーシップに登録すると、すべての版を触って比べられます。"}
                </p>
                <div className="flex flex-col gap-3 sm:flex-row">
                  {access === "need-login" && (
                    <Button asChild size="large">
                      <Link
                        href={`/login?reauth=1&redirectTo=${encodeURIComponent(pagePath)}`}
                      >
                        <LogIn aria-hidden="true" />
                        ログインする
                      </Link>
                    </Button>
                  )}
                  <Button
                    asChild
                    size="large"
                    variant={access === "need-login" ? "outline" : "default"}
                  >
                    <PricingCtaLink group="content_lock">
                      メンバーシップ登録へ
                    </PricingCtaLink>
                  </Button>
                  {access === "need-paid" && freeVersion && (
                    <Button asChild size="large" variant="outline">
                      <Link
                        href={`/materials/${material.slug}?v=${freeVersion.key}`}
                        scroll={false}
                      >
                        {freeVersion.label}を見る
                      </Link>
                    </Button>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </section>

      {downloads.length > 0 && (
        <section
          id="downloads"
          className="mt-12 scroll-mt-6"
          aria-labelledby="downloads-heading"
        >
          <h2
            id="downloads-heading"
            className="text-xl font-bold text-foreground"
          >
            ファイルのダウンロード
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            レッスンで手元に置いて使うファイルです。HTMLはブラウザで開くと、そのまま画面を触れます。
          </p>
          {bundle && (
            <div className="mt-4 flex flex-col gap-3 rounded-xl border border-border bg-muted px-4 py-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex min-w-0 flex-col gap-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-[15px] font-bold text-foreground">
                    {bundle.label}
                  </h3>
                  <Badge
                    variant={bundle.access === "paid" ? "dark" : "secondary"}
                  >
                    {ACCESS_LABEL[bundle.access]}
                  </Badge>
                </div>
                <p className="text-sm text-muted-foreground">{bundle.note}</p>
                <p className="break-all text-xs text-muted-foreground">
                  {bundle.fileName} → {bundle.folder}/（
                  {bundle.files
                    .filter((f) => !f.path.includes("/"))
                    .map((f) => f.path)
                    .join("、")}
                  {bundle.files.some((f) => f.path.includes("/")) &&
                    `、research/（リサーチ${bundle.files.filter((f) => f.path.includes("/")).length}本）`}
                  ）
                </p>
              </div>
              {bundle.result === "ok" ? (
                <Button asChild size="sm" className="shrink-0">
                  <a
                    href={`/materials/${material.slug}/download/${bundle.fileName}`}
                    download={bundle.fileName}
                  >
                    <Download aria-hidden="true" />
                    まとめてダウンロード
                  </a>
                </Button>
              ) : (
                <p className="flex shrink-0 items-center gap-1 text-sm text-muted-foreground">
                  <Lock className="h-4 w-4" aria-hidden="true" />
                  {bundle.result === "need-login"
                    ? "ログインが必要です"
                    : "メンバー限定"}
                </p>
              )}
            </div>
          )}
          <ul className="mt-4 flex flex-col divide-y divide-border rounded-xl border border-border">
            {downloads.map((d) => (
              <li
                key={d.fileName}
                className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="flex min-w-0 flex-col gap-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-[15px] font-bold text-foreground">
                      {d.label}
                    </h3>
                    <Badge variant={d.access === "paid" ? "dark" : "secondary"}>
                      {ACCESS_LABEL[d.access]}
                    </Badge>
                  </div>
                  <p className="text-sm text-muted-foreground">{d.note}</p>
                  <p className="break-all text-xs text-muted-foreground">
                    {d.fileName}
                  </p>
                </div>
                {d.result === "ok" ? (
                  <Button
                    asChild
                    size="sm"
                    variant="outline"
                    className="shrink-0"
                  >
                    <a
                      href={downloadUrl(material.slug, d)}
                      download={d.fileName}
                    >
                      <Download aria-hidden="true" />
                      ダウンロード
                    </a>
                  </Button>
                ) : (
                  <p className="flex shrink-0 items-center gap-1 text-sm text-muted-foreground">
                    <Lock className="h-4 w-4" aria-hidden="true" />
                    {d.result === "need-login"
                      ? "ログインが必要です"
                      : "メンバー限定"}
                  </p>
                )}
              </li>
            ))}
          </ul>
          {hasLockedDownload && (
            <div className="mt-4 flex flex-col gap-3 sm:flex-row">
              {access === "need-login" ||
              downloads.some((d) => d.result === "need-login") ? (
                <Button asChild size="sm">
                  <Link
                    href={`/login?reauth=1&redirectTo=${encodeURIComponent(pagePath)}`}
                  >
                    <LogIn aria-hidden="true" />
                    ログインする
                  </Link>
                </Button>
              ) : (
                <Button asChild size="sm">
                  <PricingCtaLink group="content_lock">
                    メンバーシップ登録へ
                  </PricingCtaLink>
                </Button>
              )}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
