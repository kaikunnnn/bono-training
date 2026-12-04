import "server-only";
import { createClient, type SanityClient } from "@sanity/client";
import { WITHDRAWN_USER_NAME } from "./eligibility";
import type { SanityAnonymizer } from "./delete-data";

/**
 * Sanity 上の本人の投稿を匿名化する（rebono #219 決定2・6・7）。
 * - question: 残す。author.displayName を「退会したユーザー」にし、userId とアイコンを消す
 * - userOutput（アウトプット）: 残す。author の userId・メール・Slack 名を消す
 *
 * 開発環境から本番データセットへ書き込まないよう、production 以外の NODE_ENV で dataset が
 * "production" なら止める（ローカルで試すときは SANITY_DATASET=development 等にする）。
 */

function getDataset(): string {
  return (
    process.env.SANITY_DATASET || process.env.NEXT_PUBLIC_SANITY_DATASET || "production"
  );
}

export function createSanityAnonymizer(client?: SanityClient): SanityAnonymizer {
  return {
    async anonymizeUserContent(userId: string) {
      // 開発環境で書き込み用の設定が無いときは何もしない（本番では設定が無ければ止める）
      if (!client && process.env.NODE_ENV !== "production" && !process.env.SANITY_WRITE_TOKEN) {
        console.warn("[account-deletion] sanity anonymize skipped (no write token in development)");
        return;
      }
      const sanity = client ?? buildWriteClient();

      const docs = await sanity.fetch<Array<{ _id: string; _type: string }>>(
        `*[_type in ["question", "userOutput"] && author.userId == $uid]{_id, _type}`,
        { uid: userId },
      );
      if (docs.length === 0) return;

      const tx = sanity.transaction();
      for (const doc of docs) {
        if (doc._type === "question") {
          tx.patch(doc._id, (p) =>
            p
              .set({ "author.displayName": WITHDRAWN_USER_NAME })
              .unset(["author.userId", "author.avatarUrl"]),
          );
        } else {
          tx.patch(doc._id, (p) =>
            p.unset(["author.userId", "author.email", "author.slackAccountName"]),
          );
        }
      }
      await tx.commit();
    },
  };
}

function buildWriteClient(): SanityClient {
  const dataset = getDataset();
  if (process.env.NODE_ENV !== "production" && dataset === "production") {
    throw new Error("refusing to write to the production Sanity dataset outside production");
  }
  const token = process.env.SANITY_WRITE_TOKEN;
  const projectId = process.env.SANITY_PROJECT_ID || process.env.NEXT_PUBLIC_SANITY_PROJECT_ID;
  if (!token || !projectId) throw new Error("sanity write client is not configured");
  return createClient({ projectId, dataset, apiVersion: "2024-01-01", token, useCdn: false });
}
