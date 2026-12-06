/**
 * BOTANICA カスタマーサポート：3つのWorktree（顧客チャット／担当者画面／AIバックエンド）で共通に使う型。
 * プロパティ名は Supabase の既存テーブル（operators / conversations / messages）の列名に合わせている。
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

/** 担当者（operators テーブルの1行）。登録は管理者が SQL Editor などで行う */
export interface Operator {
  user_id: string; // auth.users.id
  created_at: IsoDateString;
}

/** 会話（conversations テーブルの1行） */
export interface Conversation {
  id: string; // uuid
  /** 会話を作った顧客（Supabase Auth の匿名ユーザー）のユーザーID */
  customer_user_id: string;
  status: ConversationStatus;
  /** 対応中・対応済みの担当者のユーザーID（operators.user_id）。担当者が付く前は null */
  assigned_operator_id: string | null;
  /** 問い合わせの分類。サーバー側だけが設定する。未設定なら null */
  category: string | null;
  created_at: IsoDateString;
}

/** メッセージ（messages テーブルの1行） */
export interface Message {
  id: string; // uuid
  conversation_id: string;
  /** サーバーが Supabase セッションから決めた送信者種別。画面から送られた値は使わない */
  sender_type: SenderType;
  /** 顧客と担当者はそのユーザーID、AIは null（DBの制約 messages_sender_identity と同じ） */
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
// リクエストに sender_type・sender_id・customer_user_id・ユーザーIDは含めない。
// 顧客か担当者かは、サーバーが Supabase セッションと operators テーブルから判定する。

/** POST /api/conversations */
export interface CreateConversationRequest {
  /** 最初の問い合わせ文。初回版では未対応（送ると 400）。会話を作ってから /messages に送る */
  first_message?: string;
}
export interface CreateConversationResponse {
  conversation: Conversation;
  /** 初回版では常に空の配列（first_message に対応したら、その顧客メッセージとAIの返信が入る） */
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
  /** 送信後の会話（AIが担当者への引き継ぎを判断した場合は status が waiting_operator になる） */
  conversation: Conversation;
}

/** POST /api/operator/conversations/{id}/start と /close */
export interface ConversationActionResponse {
  conversation: Conversation;
}

/** エラー時の共通レスポンス */
export type ApiErrorCode =
  | "unauthorized" // 401 Supabase セッションがない、または無効
  | "forbidden" // 403 権限がない（他人の会話、operators に未登録 など）
  | "not_found" // 404 会話がない
  | "invalid_request" // 400 入力が不正
  | "invalid_status" // 409 今の状態ではその操作ができない
  | "internal_error" // 500
  | "ai_reply_failed"; // 503 顧客メッセージは保存済みだが、AIの返信を作成・保存できなかった（送り直さない）
export interface ApiError {
  error: { code: ApiErrorCode; message: string };
}
