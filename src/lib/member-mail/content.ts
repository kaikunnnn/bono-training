/**
 * 会員メール（#264）の文面の検査と組み立て。純粋関数のみ。
 *
 * 本文（campaign.body）の書き方（オーナーが毎週書く「差し込み型の入れ物」）:
 *   - 段落は空行で区切る。段落の中の改行はそのまま改行になる
 *   - 行頭 "## " は見出し、行頭 "- " は箇条書き
 *   - リンクは [文字](https://...)。BONO のサイトへのリンクには ?from=email_xxx を自動で付ける（264 §5-10）
 *   - 大事なリンクは、1行だけの段落に「ボタン：[文字](https://...)」と書くとボタンになる（item 47）。
 *     印の無いリンクは今までどおり下線つきの文字のまま（送っている文面の見た目は変わらない）
 *   - HTML は書けない（すべて文字としてエスケープする）
 *
 * 末尾には必ず法定表示（特定電子メール法: 送り主・受信拒否できること・配信停止リンク・住所と問い合わせ先の場所）を付ける（264 §5-12）。
 *
 * ★メールの HTML では CSS 変数（デザイントークン）が使えない（多くのメールソフトが非対応）。
 *   色は .claude/design-system/colors_and_type.css のトークンの値をここに写して使う（EMAIL_COLORS）。
 */
import {
  FROM_OF_KIND,
  FROM_OF_STANDING,
  isStandingKey,
  UNSUBSCRIBE_SCOPE,
  type Campaign,
  type MailKind,
  type StandingKey,
} from "./types";

/** colors_and_type.css の値の写し（メール用） */
const EMAIL_COLORS = {
  textPrimary: "#021710", // --text-primary
  textSecondary: "#354540", // --text-secondary
  textMuted: "#677470", // --text-muted
  bgBase: "#F9F9F7", // --bg-base
  bgSurface: "#FFFFFF", // --bg-surface
  borderLight: "#D4D6CC", // --border-light
  ctaPrimaryBg: "#102720", // --cta-primary-bg（サイトの主ボタン）
  textInverse: "#FAFBFB", // --text-inverse
} as const;

/** ボタンの角丸（--radius-md） */
const EMAIL_BUTTON_RADIUS = "12px";

/** 法定表示の送り主名（/tokushoho の事業者名と合わせる。264 §5-12） */
export const SENDER_LEGAL_NAME = "カイクン（BONO）";

/**
 * 配信停止で止まる範囲の一文（UNSUBSCRIBE_SCOPE が all のとき＝お知らせ系のメールがまとめて止まる）。
 * 決済・ログインのメールはこの仕組みの外なので「お知らせメール」と書く
 */
export const UNSUBSCRIBE_SCOPE_LINE = "停止すると、BONOからのお知らせメールはすべて届かなくなります。";

const MEMBER_AUDIENCE_LINE = "このメールは、BONOの会員の方にお送りしています。";

/** 誰に送っているかの一文（相手に合った言葉にする。264 §8-2） */
const AUDIENCE_LINE: Record<MailKind, string> = {
  weekly: "このメールは、BONOの会員の方にお送りしています。",
  comeback: "このメールは、BONOの会員の方にお送りしています。",
  renewal: "このメールは、BONOの会員の方にお送りしています。",
  signup: "このメールは、BONOにご登録いただいた方にお送りしています。",
  winback: "このメールは、以前BONOをご利用いただいた方にお送りしています。",
  // 当面は課金中の会員だけに送る（#366。登録だけの人に広げるときは、人ごとに出し分ける＝スライス5）
  news: "このメールは、BONOの会員の方にお送りしています。",
};

export const LINK_RE = /\[([^\]\n]+)\]\(([^)\s]+)\)/g;

/** ボタンの行の頭（「ボタン：」。半角の「:」も受ける） */
const BUTTON_PREFIX_RE = /^ボタン[:：]/;
/** ボタンの1行（「ボタン：[文字](URL)」だけで、前後にほかの文字が無い） */
const BUTTON_LINE_RE = /^ボタン[:：]\s*\[([^\]\n]+)\]\(([^)\s]+)\)$/;

/**
 * 1人ずつ差し込む欄（本文に {{名前}} と書く）。常設の文面ごとに、使ってよい欄だけを決める。
 * ここに無い {{...}} は今までどおり仮の文字として送らない（message_placeholder）。
 *   renewal_date … 次の更新日（日本時間の「12月11日（金）」）。送る直前に契約から読み直す。
 *                  読めない人には送らない（空のまま送らない。process.ts の renewal_date_unavailable）
 */
export const MERGE_FIELDS_OF_STANDING: Partial<Record<StandingKey, readonly MergeField[]>> = {
  renewal_first_3m: ["renewal_date"],
};
export type MergeField = "renewal_date";

const MERGE_TOKEN_RE = /\{\{\s*([a-z_]+)\s*\}\}/g;

/** この文面で差し込んでよい欄 */
export function mergeFieldsOf(campaign: Pick<Campaign, "standingKey">): readonly MergeField[] {
  return isStandingKey(campaign.standingKey) ? (MERGE_FIELDS_OF_STANDING[campaign.standingKey] ?? []) : [];
}

/** 本文に書かれている差し込み欄（重なりは1つ） */
export function mergeFieldsUsedIn(body: string): string[] {
  return [...new Set([...body.matchAll(MERGE_TOKEN_RE)].map((m) => m[1]))];
}

/** 差し込みの値が足りない・空のとき（送らない側に倒す印） */
export class MergeFieldMissingError extends Error {
  constructor(readonly field: string) {
    super("merge_field_missing");
    this.name = "MergeFieldMissingError";
  }
}

/** 本文の {{欄}} を値に置きかえる。値が無い・空白だけなら MergeFieldMissingError（空のまま送らない） */
export function fillMergeFields(body: string, values: Partial<Record<MergeField, string>>): string {
  return body.replace(MERGE_TOKEN_RE, (_w, field: string) => {
    const v = (values as Record<string, string | undefined>)[field];
    if (typeof v !== "string" || v.trim().length === 0) throw new MergeFieldMissingError(field);
    return v;
  });
}

/** 送れない理由。null なら送ってよい（承認・空・仮の文字・https 以外のURL） */
export function getCampaignBlockReason(campaign: Campaign): string | null {
  if (campaign.approvedVersion === null || campaign.approvedVersion !== campaign.contentVersion) {
    return "message_not_approved";
  }
  if (campaign.subject.trim().length === 0) return "subject_empty";
  if (campaign.body.trim().length === 0) return "body_empty";
  // 本文の差し込み欄は、この文面で使ってよい欄だけ外して見る（件名・プレヘッダーには差し込まない）
  const allowed = new Set<string>(mergeFieldsOf(campaign));
  const body = campaign.body.replace(MERGE_TOKEN_RE, (w, field: string) => (allowed.has(field) ? "" : w));
  const all = `${campaign.subject}\n${campaign.preheader}\n${body}`;
  if (/TBD|XXXX|\{\{[^}]*\}\}/i.test(all)) return "message_placeholder";
  for (const m of campaign.body.matchAll(LINK_RE)) {
    if (!isHttpsUrl(m[2])) return "message_non_https_url";
  }
  // リンク記法の外に書かれた http:// などのURL
  const outside = campaign.body.replace(LINK_RE, "");
  for (const m of outside.matchAll(/\b([a-z][a-z0-9+.-]*):\/\//gi)) {
    if (m[1].toLowerCase() !== "https") return "message_non_https_url";
  }
  if (/\b(javascript|data|vbscript):/i.test(campaign.body)) return "message_non_https_url";
  // 「ボタン：」で始まる行が、1行だけの段落の「ボタン：[文字](URL)」になっていない（書きまちがいを文字のまま送らない）
  for (const b of parseBlocks(campaign.body)) {
    if (b.type !== "button" && b.lines.some((l) => BUTTON_PREFIX_RE.test(l.trim()))) return "message_bad_button";
  }
  return null;
}

/**
 * 全員（audience=all）に送れない理由（#366）。null なら全員に送ってよい。
 * 1回分の文面は、承認（見るため）に加えて「全員に送る許可」（release_version）が今の版に付いているときだけ全員に送る。
 * 常設の文面（standingKey あり）は見ない（文面ごとのスイッチ standing_mode で上げる今の決まりのまま）。
 * 承認の検査（getCampaignBlockReason）とは別に呼ぶ。オーナーだけに送るときは呼ばない
 */
export function getReleaseBlockReason(campaign: Campaign): string | null {
  if (isStandingKey(campaign.standingKey)) return null;
  if (campaign.closedAt) return "message_closed";
  const released = campaign.releaseVersion ?? null;
  if (released === null || released !== campaign.contentVersion) return "message_not_released";
  return null;
}

function isHttpsUrl(value: string): boolean {
  try {
    const u = new URL(value);
    return u.protocol === "https:";
  } catch {
    return false;
  }
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** BONO のサイトへのリンクなら ?from=email_xxx を付ける（既にあれば上書き） */
export function withFromParam(href: string, from: string, siteUrl: string): string {
  let url: URL;
  let site: URL;
  try {
    url = new URL(href);
    site = new URL(siteUrl);
  } catch {
    return href;
  }
  const bare = (h: string) => h.replace(/^www\./, "");
  if (bare(url.hostname) !== bare(site.hostname)) return href;
  url.searchParams.set("from", from);
  return url.toString();
}

export interface Block {
  /** button の lines は [文字, URL] */
  type: "p" | "h" | "ul" | "button";
  lines: string[];
}

export function parseBlocks(body: string): Block[] {
  const blocks: Block[] = [];
  for (const chunk of body.replace(/\r\n?/g, "\n").split(/\n{2,}/)) {
    const lines = chunk.split("\n").map((l) => l.trimEnd()).filter((l) => l.trim().length > 0);
    if (lines.length === 0) continue;
    const button = lines.length === 1 ? lines[0].trim().match(BUTTON_LINE_RE) : null;
    if (button) {
      blocks.push({ type: "button", lines: [button[1], button[2]] });
    } else if (lines.length === 1 && lines[0].startsWith("## ")) {
      blocks.push({ type: "h", lines: [lines[0].slice(3).trim()] });
    } else if (lines.every((l) => l.startsWith("- "))) {
      blocks.push({ type: "ul", lines: lines.map((l) => l.slice(2).trim()) });
    } else {
      blocks.push({ type: "p", lines });
    }
  }
  return blocks;
}

function inlineHtml(line: string, from: string, siteUrl: string): string {
  let out = "";
  let last = 0;
  for (const m of line.matchAll(LINK_RE)) {
    out += escapeHtml(line.slice(last, m.index));
    const href = withFromParam(m[2], from, siteUrl);
    out += `<a href="${escapeHtml(href)}" style="color:${EMAIL_COLORS.textPrimary};text-decoration:underline;">${escapeHtml(m[1])}</a>`;
    last = (m.index ?? 0) + m[0].length;
  }
  return out + escapeHtml(line.slice(last));
}

function inlineText(line: string, from: string, siteUrl: string): string {
  return line.replace(LINK_RE, (_w, label: string, href: string) => {
    const url = withFromParam(href, from, siteUrl);
    // [URL](URL) のように文字が URL そのものなら、URL を1回だけ書く
    return label === href ? url : `${label}（${url}）`;
  });
}

export interface FooterLinks {
  unsubscribeUrl: string;
  tokushohoUrl: string;
}

/**
 * 誰に送っているかの一文。常設の文面（入会後の案内）は課金した会員に送るので「会員の方」にそろえる
 * （signup の種類の一文「ご登録いただいた方」は、登録だけの人向けの回のため）
 */
export function audienceLineOf(campaign: Pick<Campaign, "kind" | "standingKey">): string {
  return isStandingKey(campaign.standingKey) ? MEMBER_AUDIENCE_LINE : AUDIENCE_LINE[campaign.kind];
}

/** 法定表示（テキスト版）。audienceLine を渡さなければ種類の一文 */
export function renderFooterText(kind: MailKind, links: FooterLinks, audienceLine: string = AUDIENCE_LINE[kind]): string {
  return [
    "――――――――",
    audienceLine,
    `送り主：${SENDER_LEGAL_NAME}`,
    "このメールの受け取りをやめる場合は、こちらから手続きできます。",
    links.unsubscribeUrl,
    ...(UNSUBSCRIBE_SCOPE === "all" ? [UNSUBSCRIBE_SCOPE_LINE] : []),
    "住所・お問い合わせ先は、特定商取引法に基づく表記のページに載せています。",
    links.tokushohoUrl,
  ].join("\n");
}

/** 法定表示（HTML 版）。audienceLine を渡さなければ種類の一文 */
export function renderFooterHtml(kind: MailKind, links: FooterLinks, audienceLine: string = AUDIENCE_LINE[kind]): string {
  const p = (inner: string) =>
    `<p style="margin:0 0 8px;font-size:12px;line-height:1.7;color:${EMAIL_COLORS.textMuted};">${inner}</p>`;
  const a = (href: string, label: string) =>
    `<a href="${escapeHtml(href)}" style="color:${EMAIL_COLORS.textMuted};text-decoration:underline;">${escapeHtml(label)}</a>`;
  return [
    `<hr style="border:none;border-top:1px solid ${EMAIL_COLORS.borderLight};margin:32px 0 16px;">`,
    p(escapeHtml(audienceLine)),
    p(`送り主：${escapeHtml(SENDER_LEGAL_NAME)}`),
    p(
      `このメールの受け取りをやめる場合は、${a(links.unsubscribeUrl, "こちらから配信停止")}の手続きができます。` +
        (UNSUBSCRIBE_SCOPE === "all" ? escapeHtml(UNSUBSCRIBE_SCOPE_LINE) : ""),
    ),
    p(`住所・お問い合わせ先は、${a(links.tokushohoUrl, "特定商取引法に基づく表記")}のページに載せています。`),
  ].join("\n");
}

export interface RenderedMail {
  subject: string;
  html: string;
  text: string;
}

/**
 * リンクに付ける印（常設の文面はその文面ごとの印。文面ごとの印が無い常設の文面は種類の印。
 * どちらも中身を推測しにくい名前。types.ts の対応表）
 */
export function fromMarkerOf(campaign: Pick<Campaign, "kind" | "standingKey">): string {
  const own = isStandingKey(campaign.standingKey) ? FROM_OF_STANDING[campaign.standingKey] : undefined;
  return own ?? FROM_OF_KIND[campaign.kind];
}

/**
 * 1通分を組み立てる（差し込むのは配信停止のURLと、文面が使う差し込み欄だけ。名前などは入れない）。
 * 本文に差し込み欄があるのに値が無い・空なら MergeFieldMissingError（空のまま送らない）
 */
export function renderMail(
  campaign: Campaign,
  opts: { siteUrl: string; unsubscribeUrl: string; mergeValues?: Partial<Record<MergeField, string>> },
): RenderedMail {
  const from = fromMarkerOf(campaign);
  const links: FooterLinks = {
    unsubscribeUrl: opts.unsubscribeUrl,
    tokushohoUrl: `${opts.siteUrl}/tokushoho`,
  };
  const blocks = parseBlocks(fillMergeFields(campaign.body, opts.mergeValues ?? {}));

  const bodyHtml = blocks
    .map((b) => {
      if (b.type === "button") {
        // メールソフトで崩れにくい「表の形で作るボタン」。押せる範囲は a 全体（横いっぱい）
        const href = withFromParam(b.lines[1], from, opts.siteUrl);
        return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:8px 0 28px;"><tr><td align="center" style="border-radius:${EMAIL_BUTTON_RADIUS};background:${EMAIL_COLORS.ctaPrimaryBg};"><a href="${escapeHtml(href)}" style="display:block;padding:16px 20px;font-size:16px;line-height:1.4;font-weight:700;color:${EMAIL_COLORS.textInverse};text-decoration:none;text-align:center;border-radius:${EMAIL_BUTTON_RADIUS};">${escapeHtml(b.lines[0])}</a></td></tr></table>`;
      }
      if (b.type === "h") {
        return `<h2 style="margin:28px 0 12px;font-size:18px;line-height:1.5;font-weight:700;color:${EMAIL_COLORS.textPrimary};">${inlineHtml(b.lines[0], from, opts.siteUrl)}</h2>`;
      }
      if (b.type === "ul") {
        const items = b.lines
          .map((l) => `<li style="margin:0 0 6px;">${inlineHtml(l, from, opts.siteUrl)}</li>`)
          .join("");
        return `<ul style="margin:0 0 16px;padding-left:20px;font-size:16px;line-height:1.8;color:${EMAIL_COLORS.textSecondary};">${items}</ul>`;
      }
      return `<p style="margin:0 0 16px;font-size:16px;line-height:1.8;color:${EMAIL_COLORS.textSecondary};">${b.lines
        .map((l) => inlineHtml(l, from, opts.siteUrl))
        .join("<br>")}</p>`;
    })
    .join("\n");

  const preheader = campaign.preheader.trim()
    ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(campaign.preheader.trim())}</div>`
    : "";

  const html = `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(campaign.subject)}</title>
</head>
<body style="margin:0;padding:0;background:${EMAIL_COLORS.bgBase};">
${preheader}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${EMAIL_COLORS.bgBase};">
<tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:${EMAIL_COLORS.bgSurface};border-radius:16px;">
<tr><td style="padding:32px 24px;font-family:'Hiragino Sans','Hiragino Kaku Gothic ProN','Noto Sans JP',Meiryo,sans-serif;">
${bodyHtml}
${renderFooterHtml(campaign.kind, links, audienceLineOf(campaign))}
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;

  const bodyText = blocks
    .map((b) => {
      if (b.type === "button") return `${b.lines[0]}\n${withFromParam(b.lines[1], from, opts.siteUrl)}`;
      if (b.type === "h") return `■ ${inlineText(b.lines[0], from, opts.siteUrl)}`;
      if (b.type === "ul") return b.lines.map((l) => `・${inlineText(l, from, opts.siteUrl)}`).join("\n");
      return b.lines.map((l) => inlineText(l, from, opts.siteUrl)).join("\n");
    })
    .join("\n\n");
  const text = `${bodyText}\n\n${renderFooterText(campaign.kind, links, audienceLineOf(campaign))}\n`;

  return { subject: campaign.subject.trim(), html, text };
}

/** RFC 8058 のワンクリック配信停止ヘッダー（264 §5-8） */
export function unsubscribeHeaders(oneClickUrl: string): Record<string, string> {
  return {
    "List-Unsubscribe": `<${oneClickUrl}>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  };
}
