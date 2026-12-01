// @vitest-environment node
// 新着・イベントのお知らせ（#366 スライス2）の下書きファイルの読み取り・検査・オーナーに渡すコマンド。
import { describe, it, expect } from "vitest";
import {
  commandA,
  commandB,
  commandClose,
  defaultLabel,
  DraftFormatError,
  draftBlockReason,
  jstIso,
  nextMondayEightJst,
  parseDraftFile,
  releaseSql,
  ZONED_ISO_RE,
} from "@/lib/news-mail/draft";

const FILE = `---
subject: 今週のBONOのお知らせ
preheader: 新しいレッスンとイベントのご案内です
---
こんにちは。

## 新しいレッスン

- [AIリサーチ入門](https://www.bo-no.design/lessons/ai-research-ui-design)
`;

describe("下書きファイル", () => {
  it("先頭の subject / preheader と本文を読む。label を省くと既定の名前", () => {
    const d = parseDraftFile(FILE, "BONOからのお知らせ・12/7号");
    expect(d).toEqual({
      label: "BONOからのお知らせ・12/7号",
      subject: "今週のBONOのお知らせ",
      preheader: "新しいレッスンとイベントのご案内です",
      body: "こんにちは。\n\n## 新しいレッスン\n\n- [AIリサーチ入門](https://www.bo-no.design/lessons/ai-research-ui-design)",
    });
    expect(draftBlockReason(d)).toBeNull();
    expect(parseDraftFile(FILE.replace("subject:", "label: 特別号\nsubject:"), "x").label).toBe("特別号");
  });

  it("先頭が無い・知らない項目は読めない", () => {
    expect(() => parseDraftFile("本文だけ", "x")).toThrow(DraftFormatError);
    expect(() => parseDraftFile(FILE.replace("subject:", "title:"), "x")).toThrow(DraftFormatError);
  });

  it("送る処理と同じ検査（件名が空・仮の文字・https 以外のリンク）を通らなければ登録しない", () => {
    const d = parseDraftFile(FILE, "x");
    expect(draftBlockReason({ ...d, subject: " " })).toBe("subject_empty");
    expect(draftBlockReason({ ...d, body: "TBD" })).toBe("message_placeholder");
    expect(draftBlockReason({ ...d, body: "[見る](http://www.bo-no.design/x)" })).toBe("message_non_https_url");
    expect(draftBlockReason({ ...d, label: "" })).toBe("label_empty");
  });
});

describe("次の月曜 8:00（日本時間）", () => {
  it("木曜なら次の月曜。月曜の 8:00 ちょうど以降なら翌週", () => {
    expect(nextMondayEightJst(new Date("2026-12-03T09:00:00+09:00")).toISOString()).toBe("2026-12-06T23:00:00.000Z");
    expect(nextMondayEightJst(new Date("2026-12-07T07:59:00+09:00")).toISOString()).toBe("2026-12-06T23:00:00.000Z");
    expect(nextMondayEightJst(new Date("2026-12-07T08:00:00+09:00")).toISOString()).toBe("2026-12-13T23:00:00.000Z");
    // 日曜の夜（UTC ではまだ日曜の昼）
    expect(nextMondayEightJst(new Date("2026-12-06T23:30:00+09:00")).toISOString()).toBe("2026-12-06T23:00:00.000Z");
    expect(defaultLabel(new Date("2026-12-06T23:00:00Z"))).toBe("BONOからのお知らせ・12/7号");
  });
});

describe("オーナーに渡すコマンド（エージェントは本番の鍵を持たない。オーナーが ! で実行する2本）", () => {
  const ID = "11111111-1111-4111-8111-111111111111";

  it("コマンド A: 本体のチェックアウトに cd して prepare.ts（鍵は --keys-file の既定のファイル。--replace は明示したときだけ）", () => {
    expect(commandA({ draftPath: "/work/drafts/12-7.md" })).toBe(
      "! cd '/Users/kaitakumi/orca/workspaces/bono-training/news-mail-ops' && npx tsx scripts/news-mail/prepare.ts '/work/drafts/12-7.md' --production",
    );
    expect(commandA({ draftPath: "/d.md", replace: true })).toContain("prepare.ts '/d.md' --replace --production");
    expect(commandA({ draftPath: "/d.md" })).not.toContain(".env.local");
  });

  it("コマンド B: 版番号つき・送り始めは時差つきの日時・控えに写す文面ファイルつき", () => {
    const sendAt = new Date("2026-12-06T23:00:00Z");
    expect(jstIso(sendAt)).toBe("2026-12-07T08:00:00+09:00");
    expect(commandB({ campaignId: ID, contentVersion: 2, sendAt, draftPath: "/work/drafts/12-7.md" })).toBe(
      `! cd '/Users/kaitakumi/orca/workspaces/bono-training/news-mail-ops' && npx tsx scripts/news-mail/decide.ts release --campaign ${ID} --version 2 --at 2026-12-07T08:00:00+09:00 --file '/work/drafts/12-7.md' --production`,
    );
    expect(releaseSql(ID, 2, sendAt)).toBe(`SELECT public.member_mail_release_campaign('${ID}', 2, '2026-12-07T08:00:00+09:00');`);
    expect(commandClose({ campaignId: ID })).toBe(
      `! cd '/Users/kaitakumi/orca/workspaces/bono-training/news-mail-ops' && npx tsx scripts/news-mail/decide.ts close --campaign ${ID} --production`,
    );
  });

  it("--at は時差つきの ISO だけ受け付ける", () => {
    expect(ZONED_ISO_RE.test("2026-12-07T08:00:00+09:00")).toBe(true);
    expect(ZONED_ISO_RE.test("2026-12-06T23:00:00.000Z")).toBe(true);
    expect(ZONED_ISO_RE.test("2026-12-07T08:00:00")).toBe(false);
    expect(ZONED_ISO_RE.test("2026-12-07")).toBe(false);
    expect(ZONED_ISO_RE.test("12/7 8:00")).toBe(false);
  });
});
