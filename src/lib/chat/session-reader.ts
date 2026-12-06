/**
 * 会話の読み取りの Supabase 実装。リクエストした本人のセッションのクライアントで読む
 * （authenticated の select と RLS に従う。service_role は使わない）。
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Conversation, ConversationSummary, Message } from "@/lib/chat-types";
import type { ChatReader } from "./read-conversations";
import { ChatStoreError } from "./store";

const CONVERSATION_COLUMNS = "id, customer_user_id, status, assigned_operator_id, category, created_at";
const MESSAGE_COLUMNS = "id, conversation_id, sender_type, sender_id, content, created_at";

type ConversationWithLast = Conversation & {
  messages: Pick<Message, "sender_type" | "content" | "created_at">[] | null;
};

export function createSessionChatReader(db: SupabaseClient): ChatReader {
  return {
    async isRegisteredOperator(userId) {
      const { data, error } = await db
        .from("operators")
        .select("user_id")
        .eq("user_id", userId)
        .maybeSingle();
      if (error) throw new ChatStoreError("担当者の確認", { cause: error });
      return data !== null;
    },

    async listConversations(statuses) {
      // 各会話の最新メッセージを1件だけ、同じ問い合わせで取る（messages.conversation_id の外部キーでつなぐ）
      const { data, error } = await db
        .from("conversations")
        .select(`${CONVERSATION_COLUMNS}, messages(sender_type, content, created_at)`)
        .in("status", statuses)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .order("created_at", { referencedTable: "messages", ascending: false })
        .order("id", { referencedTable: "messages", ascending: false })
        .limit(1, { referencedTable: "messages" });
      if (error || !data) throw new ChatStoreError("会話一覧の取得", { cause: error });
      return (data as ConversationWithLast[]).map(({ messages, ...conversation }): ConversationSummary => ({
        ...conversation,
        last_message: messages?.[0] ?? null,
      }));
    },

    async getConversation(id, { customerUserId }) {
      let query = db.from("conversations").select(CONVERSATION_COLUMNS).eq("id", id);
      if (customerUserId !== undefined) query = query.eq("customer_user_id", customerUserId);
      const { data, error } = await query.maybeSingle();
      if (error) throw new ChatStoreError("会話の取得", { cause: error });
      return (data as Conversation | null) ?? null;
    },

    async listMessages(conversationId, after) {
      let query = db.from("messages").select(MESSAGE_COLUMNS).eq("conversation_id", conversationId);
      if (after !== null) query = query.gt("created_at", after);
      const { data, error } = await query
        .order("created_at", { ascending: true })
        .order("id", { ascending: true });
      if (error || !data) throw new ChatStoreError("メッセージの取得", { cause: error });
      return data as Message[];
    },
  };
}
