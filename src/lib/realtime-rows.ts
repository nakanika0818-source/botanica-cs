/**
 * Supabase Realtime（postgres_changes）で届いた行を、画面で使う型に直す（顧客チャット・担当者画面で共通）。
 * 形が合わない行は null にして使わない。Realtime は表示の更新だけに使い、届いた値をそのまま信用して操作はしない。
 */
import {
  CONVERSATION_STATUSES,
  SENDER_TYPES,
  type Conversation,
  type ConversationStatus,
  type Message,
} from "@/lib/chat-types";

const isString = (v: unknown): v is string => typeof v === "string";
const isNullableString = (v: unknown): v is string | null => v === null || typeof v === "string";

/** Realtime の行が messages の形かを確かめる */
export function toMessage(row: unknown): Message | null {
  const r = row as Record<string, unknown> | null;
  if (
    !r ||
    !isString(r.id) ||
    !isString(r.conversation_id) ||
    !(SENDER_TYPES as readonly unknown[]).includes(r.sender_type) ||
    !isNullableString(r.sender_id) ||
    !isString(r.content) ||
    !isString(r.created_at)
  ) {
    return null;
  }
  return {
    id: r.id,
    conversation_id: r.conversation_id,
    sender_type: r.sender_type as Message["sender_type"],
    sender_id: r.sender_id,
    content: r.content,
    created_at: r.created_at,
  };
}

/** Realtime の行が conversations の形かを確かめる */
export function toConversation(row: unknown): Conversation | null {
  const r = row as Record<string, unknown> | null;
  if (
    !r ||
    !isString(r.id) ||
    !isString(r.customer_user_id) ||
    !(CONVERSATION_STATUSES as readonly unknown[]).includes(r.status) ||
    !isNullableString(r.assigned_operator_id) ||
    !isNullableString(r.category) ||
    !isString(r.created_at)
  ) {
    return null;
  }
  return {
    id: r.id,
    customer_user_id: r.customer_user_id,
    status: r.status as ConversationStatus,
    assigned_operator_id: r.assigned_operator_id,
    category: r.category,
    created_at: r.created_at,
  };
}

/** 状態は ai_handling → waiting_operator → operator_handling → closed の順にしか進まない */
const STATUS_ORDER: Record<ConversationStatus, number> = {
  ai_handling: 0,
  waiting_operator: 1,
  operator_handling: 2,
  closed: 3,
};

/** next が current より前の状態なら true（遅れて届いた古い変更で、表示を戻さないために使う） */
export function isStatusRegression(current: ConversationStatus, next: ConversationStatus): boolean {
  return STATUS_ORDER[next] < STATUS_ORDER[current];
}

/** メッセージを ID で重複を除き、created_at・id の古い順に並べる */
export function mergeMessagesById(current: readonly Message[], incoming: readonly Message[]): Message[] {
  const byId = new Map(current.map((m) => [m.id, m]));
  for (const m of incoming) byId.set(m.id, m);
  return [...byId.values()].sort(
    (a, b) =>
      Date.parse(a.created_at) - Date.parse(b.created_at) ||
      a.created_at.localeCompare(b.created_at) ||
      a.id.localeCompare(b.id),
  );
}
