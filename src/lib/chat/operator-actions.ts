/**
 * 担当者の操作（docs/chat-api.md 3.4・3.5・3.6）
 * - 対応開始: POST /api/operator/conversations/{id}/start
 * - 返信:     POST /api/conversations/{id}/messages（担当者として判定されたとき）
 * - 対応完了: POST /api/operator/conversations/{id}/close
 *
 * 操作できるのは、ログイン済みで匿名でなく、operators に登録された担当者だけ（isOperator。本人のセッションと RLS で確かめる）。
 * 担当者IDは、検証したセッションのユーザーIDだけを使う（本文やクエリの値は使わない）。
 * 状態の確認と書き込みは DB関数（supabase/operator_action_functions.sql）の中で、会話の行をロックして一体に行う。
 */
import type { ConversationActionResponse, SendMessageResponse } from "@/lib/chat-types";
import { sendCustomerMessage, type AiReplyLike, type ApiResult } from "./customer-message";
import { isOperator, type ChatReader, type SessionUserLike } from "./read-conversations";
import type { ChatStore } from "./store";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Failure = Extract<ApiResult<never>, { ok: false }>;
function fail(status: number, code: Failure["code"], message: string): Failure {
  return { ok: false, status, code, message };
}
const UNAUTHORIZED = fail(401, "unauthorized", "ログインしてください");
const NOT_OPERATOR = fail(403, "forbidden", "担当者として登録されていません");
const NOT_FOUND = fail(404, "not_found", "会話が見つかりません");
const CLOSED = fail(409, "invalid_status", "この会話は対応が完了しているため、操作できません");
const ASSIGNED_TO_OTHER = fail(403, "forbidden", "ほかの担当者が対応中の会話です");

/** 401・403（担当者でない）・404（IDの形が違う）を先に確かめる。問題なければ null */
async function checkOperator(
  reader: ChatReader,
  user: SessionUserLike | null,
  conversationId: string,
): Promise<Failure | null> {
  if (!user) return UNAUTHORIZED;
  if (!(await isOperator(reader, user))) return NOT_OPERATOR;
  if (!UUID_PATTERN.test(conversationId)) return NOT_FOUND;
  return null;
}

/** 対応開始。waiting_operator の会話だけ。2人が同時に押しても、担当になるのは1人だけ（もう1人は 409） */
export async function startOperatorConversation(
  store: ChatStore,
  reader: ChatReader,
  user: SessionUserLike | null,
  conversationId: string,
): Promise<ApiResult<ConversationActionResponse>> {
  const denied = await checkOperator(reader, user, conversationId);
  if (denied) return denied;

  const r = await store.operatorStart(conversationId, user!.id);
  switch (r.result) {
    case "ok":
      return { ok: true, status: 200, body: { conversation: r.conversation } };
    case "invalid_status":
      return r.conversation.status === "closed"
        ? CLOSED
        : fail(409, "invalid_status", "担当者待ちの会話ではないため、対応を開始できません（すでにほかの担当者が開始した可能性があります）");
    case "not_found":
      return NOT_FOUND;
    case "not_operator":
      return NOT_OPERATOR;
  }
}

/** 対応完了。operator_handling は担当している本人だけ、ai_handling・waiting_operator はどの担当者でも */
export async function closeOperatorConversation(
  store: ChatStore,
  reader: ChatReader,
  user: SessionUserLike | null,
  conversationId: string,
): Promise<ApiResult<ConversationActionResponse>> {
  const denied = await checkOperator(reader, user, conversationId);
  if (denied) return denied;

  const r = await store.operatorClose(conversationId, user!.id);
  switch (r.result) {
    case "ok":
      return { ok: true, status: 200, body: { conversation: r.conversation } };
    case "invalid_status":
      return fail(409, "invalid_status", "この会話はすでに対応が完了しています");
    case "forbidden":
      return ASSIGNED_TO_OTHER;
    case "not_found":
      return NOT_FOUND;
    case "not_operator":
      return NOT_OPERATOR;
  }
}

/**
 * 担当者の返信。本人が担当する operator_handling の会話にだけ保存する。
 * 呼び出し側で isOperator を確かめ、content は parseSendMessageBody で検証済みであること。
 */
export async function sendOperatorMessage(
  store: ChatStore,
  { operatorId, conversationId, content }: { operatorId: string; conversationId: string; content: string },
): Promise<ApiResult<SendMessageResponse>> {
  if (!UUID_PATTERN.test(conversationId)) return NOT_FOUND;

  const r = await store.insertOperatorMessage(conversationId, operatorId, content);
  switch (r.result) {
    case "ok":
      return { ok: true, status: 201, body: { message: r.message, ai_reply: null, conversation: r.conversation } };
    case "closed":
      return fail(409, "invalid_status", "この会話は対応が完了しているため、送信できません");
    case "invalid_status":
      return fail(409, "invalid_status", "担当者が対応中の会話ではありません。対応を開始してから送信してください");
    case "forbidden":
      return ASSIGNED_TO_OTHER;
    case "not_found":
      return NOT_FOUND;
    case "not_operator":
      return NOT_OPERATOR;
  }
}

/**
 * POST /api/conversations/{id}/messages の送信者を、セッションからサーバーが決めて送る（docs/chat-api.md 1.3）。
 * - 会話の顧客本人なら、顧客として送る（担当者として登録されていても）
 * - 顧客本人でなく、担当者（匿名でなく operators に登録済み）なら、担当者として送る
 * - どちらでもなければ顧客として扱い、DB関数が本人の会話でないことを確かめて 403 / 404 にする
 * 本文の sender_type・sender_id などは使わない。
 */
export async function sendMessageFromSession(
  store: ChatStore,
  reader: ChatReader,
  createReply: (content: string) => Promise<AiReplyLike>,
  user: SessionUserLike,
  conversationId: string,
  content: string,
): Promise<ApiResult<SendMessageResponse>> {
  if (await isOperator(reader, user)) {
    const ownConversation =
      UUID_PATTERN.test(conversationId) &&
      (await reader.getConversation(conversationId, { customerUserId: user.id })) !== null;
    if (!ownConversation) {
      return sendOperatorMessage(store, { operatorId: user.id, conversationId, content });
    }
  }
  return sendCustomerMessage(store, createReply, { userId: user.id, conversationId, content });
}
