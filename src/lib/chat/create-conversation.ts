/**
 * 会話の作成（POST /api/conversations）。docs/chat-api.md 3.1
 * ログイン（必要なら匿名ログイン）は Route Handler で済ませ、検証済みのユーザーだけを受け取る。
 * 会話の所有者はそのユーザーID、状態は ai_handling。本文の customer_user_id・status などは使わない。
 */
import type { CreateConversationResponse } from "@/lib/chat-types";
import type { ApiResult } from "./customer-message";
import type { ChatStore } from "./store";

/**
 * リクエスト本文を確かめる。本文なし・{} を受け付ける。
 * first_message は初回版では受け付けない（会話を作ってから /messages に送る）。ほかの項目は無視する。
 */
export function parseCreateConversationBody(
  body: unknown,
): { ok: true } | { ok: false; message: string } {
  if (body === undefined || body === null) return { ok: true };
  if (typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, message: "リクエストの形式が正しくありません" };
  }
  const first = (body as Record<string, unknown>).first_message;
  if (first !== undefined && first !== null) {
    return {
      ok: false,
      message:
        "first_message には対応していません。会話を作成してから /api/conversations/{id}/messages に送信してください",
    };
  }
  return { ok: true };
}

export interface SessionCustomer {
  id: string;
  /** Supabase Auth の is_anonymous */
  is_anonymous?: boolean;
}

export async function createCustomerConversation(
  store: ChatStore,
  user: SessionCustomer,
): Promise<ApiResult<CreateConversationResponse>> {
  // 顧客は匿名ユーザー。担当者など匿名でないユーザーは会話を作れない
  if (user.is_anonymous !== true) {
    return { ok: false, status: 403, code: "forbidden", message: "このアカウントでは会話を作成できません" };
  }
  const conversation = await store.createConversation(user.id);
  return { ok: true, status: 201, body: { conversation, messages: [] } };
}
