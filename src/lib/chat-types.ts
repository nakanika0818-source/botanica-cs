/**
 * BOTANICA カスタマーサポート：3つのWorktree（顧客チャット／担当者画面／AIバックエンド）で共通に使う型。
 * プロパティ名はDB（Supabase）の列名に合わせて snake_case にしている。
 * API仕様は docs/chat-api.md を参照。
 */

/** 会話の状態（conversations.status） */
export const CONVERSATION_STATUSES = [
  "ai_handling", // AIが応答中
  "waiting_operator", // AIから引き継がれ、担当者の対応待ち
  "operator_handling", // 担当者が対応中
  "closed", // 対応完了
] as const;
export type ConversationStatus = (typeof CONVERSATION_STATUSES)[number];

/** 送信者の種別（messages.sender_type） */
export const SENDER_TYPES = ["customer", "ai", "operator"] as const;
export type SenderType = (typeof SENDER_TYPES)[number];

/** ISO 8601 形式の日時文字列（例: "2026-12-06T10:00:00.000Z"） */
export type IsoDateString = string;

/** 会話（conversations テーブルの1行） */
export interface Conversation {
  id: string; // uuid
  status: ConversationStatus;
  /** 対応中・対応済みの担当者のユーザーID。担当者が付く前は null */
  assigned_operator_id: string | null;
  /** AIが担当者へ引き継いだ理由。引き継ぎ前は null */
  handoff_reason: string | null;
  created_at: IsoDateString;
  updated_at: IsoDateString;
  closed_at: IsoDateString | null;
}

/** メッセージ（messages テーブルの1行） */
export interface Message {
  id: string; // uuid
  conversation_id: string;
  /** サーバーが認証情報から決めた送信者種別。画面からの値は使わない */
  sender_type: SenderType;
  /** 担当者の場合はユーザーID。顧客とAIは null */
  sender_id: string | null;
  content: string;
  created_at: IsoDateString;
}

/** 担当者向け会話一覧の1件 */
export interface ConversationSummary extends Conversation {
  /** 最新メッセージ。まだなければ null */
  last_message: Pick<Message, "sender_type" | "content" | "created_at"> | null;
}

// ---- API の入出力 ----
// リクエストに sender_type・sender_id・ユーザーIDは含めない。
// 顧客か担当者かは、サーバーが Cookie やログイン情報から判定する。

/** POST /api/conversations */
export interface CreateConversationRequest {
  /** 最初の問い合わせ文（任意） */
  first_message?: string;
}
export interface CreateConversationResponse {
  conversation: Conversation;
  /** first_message を送った場合は、その顧客メッセージとAIの返信 */
  messages: Message[];
}

/** GET /api/operator/conversations */
export interface ListConversationsResponse {
  conversations: ConversationSummary[];
}

/** GET /api/conversations/{id}/messages */
export interface ListMessagesResponse {
  conversation: Conversation;
  messages: Message[];
}

/** POST /api/conversations/{id}/messages */
export interface SendMessageRequest {
  content: string;
}
export interface SendMessageResponse {
  /** 保存した、送信者自身のメッセージ */
  message: Message;
  /** 顧客がAI対応中に送った場合だけ、AIの返信（なければ null） */
  ai_reply: Message | null;
  /** 送信後の会話（AIが引き継ぎを判断した場合は status が変わる） */
  conversation: Conversation;
}

/** POST /api/operator/conversations/{id}/start と /close */
export interface ConversationActionResponse {
  conversation: Conversation;
}

/** エラー時の共通レスポンス */
export type ApiErrorCode =
  | "unauthorized" // 401 顧客Cookieやログインがない
  | "forbidden" // 403 権限がない（他人の会話、担当者でない など）
  | "not_found" // 404 会話がない
  | "invalid_request" // 400 入力が不正
  | "invalid_status" // 409 今の状態ではその操作ができない
  | "internal_error"; // 500
export interface ApiError {
  error: { code: ApiErrorCode; message: string };
}
