/**
 * 顧客チャット画面が使うAPIの窓口（docs/chat-api.md）。
 * 実装は2つ:
 * - api-chat-client.ts: fetch で /api/conversations を呼ぶ（本番。模擬通信もこれに偽の fetch を渡して使う）
 * - mock-chat-client.ts: 画面だけを確かめる仮データ（担当者の仮の返信や自動の状態切り替えを含む）
 */
import type {
  ApiErrorCode,
  Conversation,
  CreateConversationRequest,
  CreateConversationResponse,
  Message,
  SendMessageRequest,
  SendMessageResponse,
} from "@/lib/chat-types";

/** Realtime で届く想定の変更 */
export type ChatEvent =
  | { type: "message"; message: Message }
  | { type: "conversation"; conversation: Conversation };

export interface CustomerChatClient {
  /** POST /api/conversations。本文は空か {}（初回版は first_message に未対応） */
  createConversation(
    req: CreateConversationRequest,
  ): Promise<CreateConversationResponse>;
  /** POST /api/conversations/{id}/messages */
  sendMessage(
    conversationId: string,
    req: SendMessageRequest,
  ): Promise<SendMessageResponse>;
  /**
   * Realtime の購読。戻り値の関数で購読をやめる。
   * API接続では次の工程（Supabase Realtime）で実装するので、今はない。
   */
  subscribe?(
    conversationId: string,
    onEvent: (event: ChatEvent) => void,
  ): () => void;
}

/** 前後の空白を除いて1〜2000文字（サーバーと同じ上限） */
export const MAX_CONTENT_LENGTH = 2000;

/** APIの応答がエラーだったとき、または通信できなかったとき */
export type ChatErrorCode = ApiErrorCode | "network_error" | "invalid_response";

export class ChatApiError extends Error {
  constructor(
    readonly code: ChatErrorCode,
    message: string,
    /** HTTP のステータス。通信できなかったときは undefined */
    readonly status?: number,
  ) {
    super(message);
    this.name = "ChatApiError";
  }
}
