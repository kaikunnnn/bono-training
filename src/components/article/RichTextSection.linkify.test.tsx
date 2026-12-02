import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { PortableTextBlock } from "@portabletext/types";
import RichTextSection from "./RichTextSection";

const FIGMA =
  "https://www.figma.com/design/pq5mP0Am8Oc6Qqkjg0DRdW/Step03---%E5%AE%9F%E9%9A%9B?node-id=2-666&t=bwRh-1";

const block = (key: string, style: string, text: string, extra: Partial<PortableTextBlock> = {}) =>
  ({
    _key: key,
    _type: "block",
    style,
    markDefs: [],
    children: [{ _key: `${key}s`, _type: "span", marks: [], text }],
    ...extra,
  }) as PortableTextBlock;

const render = (content: PortableTextBlock[]) =>
  renderToStaticMarkup(<RichTextSection content={content} bare />);

describe("RichTextSection: 文字で書かれた URL の自動リンク（#376）", () => {
  it("引用の中の URL だけの文字をリンクにし、折り返しの指定が付く", () => {
    const html = render([block("q", "blockquote", FIGMA)]);
    expect(html).toContain(`<a href="${FIGMA.replace(/&/g, "&amp;")}"`);
    expect(html).toMatch(/<blockquote[^>]*overflow-wrap:anywhere/);
  });

  it("段落の文中の URL をリンクにし、後ろの句点はリンクに含めない", () => {
    const html = render([block("p", "normal", "詳しくは https://example.com/a。です")]);
    expect(html).toContain('<a href="https://example.com/a"');
    expect(html).toContain("</a>。です");
  });

  it("箇条書きの項目の URL もリンクにする", () => {
    const html = render([block("l", "normal", "https://example.com/li", { listItem: "bullet", level: 1 })]);
    expect(html).toContain('<a href="https://example.com/li"');
  });

  it("リンクの印が付いた所は二重にリンクにしない", () => {
    const linked = {
      _key: "m",
      _type: "block",
      style: "normal",
      markDefs: [{ _key: "lk", _type: "link", href: "https://example.com/x" }],
      children: [{ _key: "ms", _type: "span", marks: ["lk"], text: "https://example.com/x" }],
    } as PortableTextBlock;
    const html = render([linked]);
    expect(html.match(/<a /g)?.length).toBe(1);
  });

  it("http/https 以外はリンクにしない", () => {
    const html = render([block("j", "normal", "javascript:alert(1) と ftp://x.example")]);
    expect(html).not.toContain("<a ");
  });
});
