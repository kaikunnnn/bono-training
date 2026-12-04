/**
 * /materials — 触れるUIの一覧（#383）。
 * レッスンで扱った、押して動かせる試作品の置き場。登録簿は src/lib/materials-utils.ts。
 */

import type { Metadata } from "next";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { ACCESS_LABEL, MATERIALS } from "@/lib/materials-utils";

export const metadata: Metadata = {
  title: "触れるUI",
  description: "レッスンで扱ったUIを、実際に押して動かせる試作品で触れられます。",
  robots: { index: false, follow: false },
};

export default function MaterialsPage() {
  return (
    <div className="mx-auto max-w-[960px] px-4 pb-16 pt-6 md:px-6">
      <header className="flex flex-col gap-2">
        <h1 className="font-rounded-mplus-bold text-3xl text-foreground md:text-4xl">
          触れるUI
        </h1>
        <p className="text-[15px] leading-relaxed text-muted-foreground">
          レッスンで扱ったUIを、実際に押して動かせる試作品で触れられます。
        </p>
      </header>

      <ul className="mt-8 flex flex-col gap-4">
        {MATERIALS.map((m) => (
          <li key={m.slug}>
            <Link
              href={`/materials/${m.slug}`}
              className="block rounded-xl border border-border bg-background p-5 transition-colors hover:bg-muted"
            >
              <p className="text-sm text-muted-foreground">{m.lesson}</p>
              <h2 className="mt-1 text-lg font-bold text-foreground">{m.title}</h2>
              <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
                {m.description}
              </p>
              <ul className="mt-3 flex flex-wrap gap-2">
                {m.versions.map((x) => (
                  <li key={x.key} className="flex items-center gap-1.5 text-sm text-foreground">
                    {x.label}
                    <Badge variant={x.access === "paid" ? "dark" : "secondary"}>
                      {ACCESS_LABEL[x.access]}
                    </Badge>
                  </li>
                ))}
              </ul>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
