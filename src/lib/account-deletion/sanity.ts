import "server-only";
import { createClient, type SanityClient } from "@sanity/client";
import { WITHDRAWN_USER_NAME } from "./eligibility";
import type { SanityAnonymizer } from "./delete-data";

/**
 * Sanity 上の本人の投稿を匿名化する（rebono #219 決定2・6・7）。
 * - question: 残す。author.displayName を「退会したユーザー」にし、userId とアイコンを消す
 * - userOutput（アウトプット）: 残す。author の userId・メール・Slack 名を消す
 *
 * prepare（下ごしらえ）で、書き込み用の設定があるか・読めるか・書き込みが通るか（dryRun）を先に確かめる。
 * ここで止まれば、取り消せない処理（コメントの匿名化など）はまだ何もしていない。
 *
 * 開発環境から本番データセットへ書き込まないよう、production 以外の NODE_ENV で dataset が
 * "production" なら止める（ローカルで試すときは SANITY_DATASET=development 等にする）。
 */

function getDataset(): string {
  return (
    process.env.SANITY_DATASET || process.env.NEXT_PUBLIC_SANITY_DATASET || "production"
  );
}

const QUERY = `*[_type in ["question", "userOutput"] && author.userId == $uid]{_id, _type}`;

async function buildTransaction(sanity: SanityClient, userId: string) {
  const docs = await sanity.fetch<Array<{ _id: string; _type: string }>>(QUERY, { uid: userId });
  if (docs.length === 0) return null;
  const tx = sanity.transaction();
  for (const doc of docs) {
    if (doc._type === "question") {
      tx.patch(doc._id, (p) =>
        p.set({ "author.displayName": WITHDRAWN_USER_NAME }).unset(["author.userId", "author.avatarUrl"]),
      );
    } else {
      tx.patch(doc._id, (p) => p.unset(["author.userId", "author.email", "author.slackAccountName"]));
    }
  }
  return tx;
}

export function createSanityAnonymizer(client?: SanityClient): SanityAnonymizer {
  return {
    async prepare(userId: string) {
      // 開発環境で書き込み用の設定が無いときは何もしない（本番では設定が無ければここで止める）
      if (!client && process.env.NODE_ENV !== "production" && !process.env.SANITY_WRITE_TOKEN) {
        console.warn("[account-deletion] sanity anonymize skipped (no write token in development)");
        return { commit: async () => undefined };
      }
      const sanity = client ?? buildWriteClient();

      // 読めるか・書き込みが通るかを、実際には書かずに確かめる
      const dry = await buildTransaction(sanity, userId);
      if (dry) await dry.commit({ dryRun: true });

      return {
        // 本番の書き込みは、下ごしらえの後に増えた投稿も拾うよう読み直してから行う
        async commit() {
          const tx = await buildTransaction(sanity, userId);
          if (tx) await tx.commit();
        },
      };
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
