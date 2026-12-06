/**
 * 会話とメッセージの保存。service_role で、メッセージは DB関数（supabase/chat_message_functions.sql）を呼び、
 * 会話の作成は1行の INSERT で行う。
 * 担当者の対応開始・返信・対応完了も DB関数（supabase/operator_action_functions.sql）で行う。
 * 確認と保存は DB 関数の中で1つのトランザクションとして行う（会話の行を FOR UPDATE でロックする）。
 * AIの返信は、生成が終わってから別の呼び出しで保存するので、Claude の呼び出し中にトランザクションは開いていない。
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Conversation, Message } from "@/lib/chat-types";

export type InsertCustomerMessageResult =
  | { result: "ok"; message: Message; conversation: Conversation }
  | { result: "not_found" }
  | { result: "forbidden" }
  | { result: "closed" };

export type SaveAiReplyResult =
  | { result: "ok"; message: Message; conversation: Conversation }
  /** 会話がもう ai_handling でなかったので、何も保存・変更しなかった */
  | { result: "status_changed"; conversation: Conversation }
  | { result: "not_found" };

/** 担当者の操作の結果（not_operator: p_operator_id が operators に登録されていない） */
export type OperatorStartResult =
  | { result: "ok"; conversation: Conversation }
  | { result: "invalid_status"; conversation: Conversation }
  | { result: "not_found" }
  | { result: "not_operator" };

export type InsertOperatorMessageResult =
  | { result: "ok"; message: Message; conversation: Conversation }
  | { result: "closed"; conversation: Conversation }
  | { result: "invalid_status"; conversation: Conversation }
  /** 本人が担当していない operator_handling の会話 */
  | { result: "forbidden" }
  | { result: "not_found" }
  | { result: "not_operator" };

export type OperatorCloseResult =
  | { result: "ok"; conversation: Conversation }
  /** すでに closed */
  | { result: "invalid_status"; conversation: Conversation }
  /** ほかの担当者が対応中の会話 */
  | { result: "forbidden" }
  | { result: "not_found" }
  | { result: "not_operator" };

export interface AiReplyToSave {
  content: string;
  /** true なら、返信の保存と同時に会話を waiting_operator にする */
  handoff: boolean;
  /** 会話の分類。会話にまだ分類がないときだけ入る */
  category: string | null;
}

export interface ChatStore {
  /** 顧客の会話を ai_handling で作る */
  createConversation(customerUserId: string): Promise<Conversation>;
  /** 会話の所有者と状態を確かめ、顧客メッセージを保存する（closed なら保存しない） */
  insertCustomerMessage(
    conversationId: string,
    customerUserId: string,
    content: string,
  ): Promise<InsertCustomerMessageResult>;
  /** 会話がまだ ai_handling のときだけ、AIの返信を保存する（引き継ぎなら状態の変更も同時に） */
  saveAiReply(conversationId: string, reply: AiReplyToSave): Promise<SaveAiReplyResult>;
  /** waiting_operator の会話だけを operator_handling にし、担当者を本人にする */
  operatorStart(conversationId: string, operatorId: string): Promise<OperatorStartResult>;
  /** 本人が担当する operator_handling の会話にだけ、担当者のメッセージを保存する */
  insertOperatorMessage(
    conversationId: string,
    operatorId: string,
    content: string,
  ): Promise<InsertOperatorMessageResult>;
  /** 会話を closed にする（operator_handling は担当している本人だけ） */
  operatorClose(conversationId: string, operatorId: string): Promise<OperatorCloseResult>;
}

export class ChatStoreError extends Error {
  constructor(operation: string, options?: { cause?: unknown }) {
    super(`DBの操作に失敗しました: ${operation}`, options);
    this.name = "ChatStoreError";
  }
}

const CONVERSATION_COLUMNS = "id, customer_user_id, status, assigned_operator_id, category, created_at";

const CUSTOMER_RESULTS = ["ok", "not_found", "forbidden", "closed"] as const;
const AI_RESULTS = ["ok", "status_changed", "not_found"] as const;
const START_RESULTS = ["ok", "invalid_status", "not_found", "not_operator"] as const;
const OPERATOR_MESSAGE_RESULTS = ["ok", "closed", "invalid_status", "forbidden", "not_found", "not_operator"] as const;
const CLOSE_RESULTS = ["ok", "invalid_status", "forbidden", "not_found", "not_operator"] as const;

function checkResult<T extends { result: string }>(
  data: unknown,
  allowed: readonly string[],
  operation: string,
): T {
  const result = (data as { result?: unknown } | null)?.result;
  if (typeof result !== "string" || !allowed.includes(result)) {
    throw new ChatStoreError(`${operation}（想定外の応答）`);
  }
  return data as T;
}

/** service_role のクライアントで動く ChatStore */
export function createSupabaseChatStore(db: SupabaseClient): ChatStore {
  return {
    async createConversation(customerUserId) {
      const { data, error } = await db
        .from("conversations")
        .insert({ customer_user_id: customerUserId, status: "ai_handling" })
        .select(CONVERSATION_COLUMNS)
        .single();
      if (error || !data) throw new ChatStoreError("会話の作成", { cause: error });
      return data as Conversation;
    },

    async insertCustomerMessage(conversationId, customerUserId, content) {
      const { data, error } = await db.rpc("chat_insert_customer_message", {
        p_conversation_id: conversationId,
        p_customer_user_id: customerUserId,
        p_content: content,
      });
      if (error) throw new ChatStoreError("顧客メッセージの保存", { cause: error });
      return checkResult<InsertCustomerMessageResult>(data, CUSTOMER_RESULTS, "顧客メッセージの保存");
    },

    async saveAiReply(conversationId, reply) {
      const { data, error } = await db.rpc("chat_save_ai_reply", {
        p_conversation_id: conversationId,
        p_content: reply.content,
        p_handoff: reply.handoff,
        p_category: reply.category,
      });
      if (error) throw new ChatStoreError("AIの返信の保存", { cause: error });
      return checkResult<SaveAiReplyResult>(data, AI_RESULTS, "AIの返信の保存");
    },

    async operatorStart(conversationId, operatorId) {
      const { data, error } = await db.rpc("chat_operator_start", {
        p_conversation_id: conversationId,
        p_operator_id: operatorId,
      });
      if (error) throw new ChatStoreError("対応開始", { cause: error });
      return checkResult<OperatorStartResult>(data, START_RESULTS, "対応開始");
    },

    async insertOperatorMessage(conversationId, operatorId, content) {
      const { data, error } = await db.rpc("chat_insert_operator_message", {
        p_conversation_id: conversationId,
        p_operator_id: operatorId,
        p_content: content,
      });
      if (error) throw new ChatStoreError("担当者の返信の保存", { cause: error });
      return checkResult<InsertOperatorMessageResult>(data, OPERATOR_MESSAGE_RESULTS, "担当者の返信の保存");
    },

    async operatorClose(conversationId, operatorId) {
      const { data, error } = await db.rpc("chat_operator_close", {
        p_conversation_id: conversationId,
        p_operator_id: operatorId,
      });
      if (error) throw new ChatStoreError("対応完了", { cause: error });
      return checkResult<OperatorCloseResult>(data, CLOSE_RESULTS, "対応完了");
    },
  };
}
