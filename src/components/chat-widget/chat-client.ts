/**
 * 顧客チャット画面が使うAPIの窓口（docs/chat-api.md）。
 * 実装は2つ:
 * - api-chat-client.ts: fetch で /api/conversations を呼び、Realtime で変更を受け取る
 *   （本番。模擬通信もこれに偽の fetch と模擬の Realtime を渡して使う）
 * - mock-chat-client.ts: 画面だけを確かめる仮データ（担当者の仮の返信や自動の状態切り替えを含む）
 */
import type {
  ApiErrorCode,
  Conversation,
  CreateConversationRequest,
  CreateConversationResponse,
  ListMessagesResponse,
  Message,
  SendMessageRequest,
  SendMessageResponse,
} from "@/lib/chat-types";

/** Realtime で届く変更（messages の INSERT と conversations の UPDATE） */
export type ChatEvent =
  | { type: "message"; message: Message }
  | { type: "conversation"; conversation: Conversation };

/** 購読の通知先 */
export interface ChatSubscriptionHandlers {
  onEvent(event: ChatEvent): void;
  /**
   * 購読が有効になった。初回と、切れたあとに再接続できたときのたびに呼ぶ。
   * 画面はここで履歴を読み直し、切れている間に届いたメッセージを取りこぼさないようにする
   */
  onConnected(): void;
  /** 接続が切れた（自動で再接続を試みる） */
  onDisconnected(): void;
}

/** 表示中の会話だけを購読する仕組み（Supabase Realtime、または模擬） */
export interface ChatRealtimeSource {
  /** 戻り値の関数で購読をやめる */
  subscribe(conversationId: string, handlers: ChatSubscriptionHandlers): () => void;
}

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
  /** GET /api/conversations/{id}/messages。購読の開始時と再接続時に、履歴を読み直すために使う */
  listMessages?(conversationId: string): Promise<ListMessagesResponse>;
  /** Realtime の購読。表示中の会話IDだけを購読し、戻り値の関数でやめる */
  subscribe?(
    conversationId: string,
    handlers: ChatSubscriptionHandlers,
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
