/**
 * /materials「触れるUI」の登録簿（#383）。
 *
 * レッスンで扱った、コードで作った試作品（押して動かせるUI）をここに1件ずつ足す。
 * 版ごとに「誰が見られるか」を access で決める。無料／有料の切り替えはここを書き換えるだけ。
 *   - "login": ログインした人なら誰でも（無料会員も）
 *   - "paid":  課金している人だけ（hasLearningAccess = 有効な standard / feedback）
 *
 * HTML の本体は src/content/materials/ に置き、Route Handler（/materials/[slug]/[file]）が
 * ここに書いた固定のパスだけを読んで返す。
 * ⚠ public/ に HTML を置くと動的ルートより先に返り、誰でも開けてしまう。public に置くのは画像だけ。
 * ⚠ 新しい HTML を足したら next.config の outputFileTracingIncludes にも足す（本番サーバーに載せるため）。
 */

export type MaterialAccess = "login" | "paid";

export interface MaterialVersion {
  /** URL の ?v= と /materials/{slug}/{key}.html に使う */
  key: string;
  label: string;
  /** タブの下に出す一言 */
  note: string;
  access: MaterialAccess;
  /** リポジトリのルートからの HTML のパス */
  htmlPath: string;
}

export interface Material {
  slug: string;
  title: string;
  description: string;
  /** どのレッスンの題材か（一覧のカードに出す） */
  lesson: string;
  versions: MaterialVersion[];
}

export const MATERIALS: Material[] = [
  {
    slug: "hanaso-signup",
    title: "ハナソ 新規登録",
    description:
      "語学交換SNS「ハナソ」の新規登録を、スマホの画面で押して進められる試作品。AIが最初に作った版、リサーチを渡して作り直した版、人が手で直した版の3つを切り替えて比べられます。",
    lesson: "AIリサーチではじめるUIデザイン",
    versions: [
      {
        key: "before",
        label: "AIが最初に作った版",
        note: "リサーチなしでAIに作らせた版。どこがいけないかを探してみましょう。",
        access: "login",
        htmlPath: "src/content/materials/ai-research-ui/hanaso-signup.html",
      },
      {
        key: "ai-after",
        label: "リサーチ後にAIが直した版",
        note: "リサーチの結果を渡して、AIに作り直させた版。",
        access: "paid",
        htmlPath: "src/content/materials/ai-research-ui/hanaso-signup-after.html",
      },
      {
        key: "owner",
        label: "人が仕上げた版",
        note: "AIの版をもとに、人が見て手で直した版。",
        access: "paid",
        htmlPath: "src/content/materials/hanaso-signup/owner.html",
      },
    ],
  },
];

export function getMaterial(slug: string): Material | undefined {
  return MATERIALS.find((m) => m.slug === slug);
}

/** ?v= の値から版を引く。無い・不正なら最初の版に倒す */
export function resolveVersion(material: Material, key: string | undefined): MaterialVersion {
  return material.versions.find((v) => v.key === key) ?? material.versions[0];
}

/** /materials/{slug}/{key}.html の file 部分から版を引く。登録簿に無ければ undefined */
export function findVersionByFile(material: Material, file: string): MaterialVersion | undefined {
  return material.versions.find((v) => `${v.key}.html` === file);
}

export function versionHtmlUrl(slug: string, version: MaterialVersion): string {
  return `/materials/${slug}/${version.key}.html`;
}

export interface MaterialViewer {
  isLoggedIn: boolean;
  /** getSubscriptionStatus().hasLearningAccess（is_active を見た値）だけを渡すこと */
  hasLearningAccess: boolean;
}

export type MaterialAccessResult = "ok" | "need-login" | "need-paid";

/**
 * 見られるかの判定。ページと Route Handler の両方からこの関数だけを使う。
 * planType や canAccessContent は is_active を見ないので使わない（解約済みの人が通るため）。
 */
export function checkMaterialAccess(
  version: MaterialVersion,
  viewer: MaterialViewer
): MaterialAccessResult {
  if (!viewer.isLoggedIn) return "need-login";
  if (version.access === "paid" && !viewer.hasLearningAccess) return "need-paid";
  return "ok";
}

export const ACCESS_LABEL: Record<MaterialAccess, string> = {
  login: "無料会員",
  paid: "メンバー限定",
};
