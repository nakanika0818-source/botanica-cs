/**
 * 顧客のメッセージ送信（POST /api/conversations/{id}/messages の顧客側）。
 * 本人確認（セッションの検証）は呼び出し側の Route Handler で済ませ、検証済みのユーザーIDだけを受け取る。
 *
 * 保存の流れと、途中で失敗したときに残るもの（docs/chat-api.md 3.4）
 * 1. DB関数 chat_insert_customer_message で、会話の所有者・状態の確認と顧客メッセージの保存を1つのトランザクションで行う。
 *    会話がない → 404、本人の会話でない → 403、closed → 409（何も保存しない）。DBの失敗 → 500 internal_error（何も保存されていない）
 * 2. waiting_operator / operator_handling なら、ここで終わり（ai_reply は null）
 * 3. ai_handling なら AI の返信を作る（トランザクションの外）。失敗 → 503 ai_reply_failed
 *    （顧客メッセージは保存済み。AIの返信は保存せず、会話は ai_handling のまま）
 * 4. DB関数 chat_save_ai_reply で、会話がまだ ai_handling かを確かめ、AIの返信の保存と、
 *    引き継ぎなら waiting_operator への変更を1つのトランザクションで行う。
 *    - 生成中に状態が変わっていたら、上書きせず返信も保存しない（201、ai_reply は null）
 *    - 失敗 → 503 ai_reply_failed（返信の保存も状態の変更も取り消される。顧客メッセージは保存済み、会話は ai_handling のまま）
 */
import type { ApiErrorCode, Conversation, SendMessageResponse } from "@/lib/chat-types";
import type { ChatStore } from "./store";

export const MAX_CONTENT_LENGTH = 2000;

export type ApiResult<T> =
  | { ok: true; status: number; body: T }
  | { ok: false; status: number; code: ApiErrorCode; message: string };

function fail(status: number, code: ApiErrorCode, message: string): ApiResult<never> {
  return { ok: false, status, code, message };
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function isUuid(value: string): boolean {
  return UUID_PATTERN.test(value);
}

/** リクエスト本文から content を取り出し、前後の空白を除いて1〜2000文字か確かめる。ほかの項目は無視する */
export function parseSendMessageBody(
  body: unknown,
): { ok: true; content: string } | { ok: false; message: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, message: "リクエストの形式が正しくありません" };
  }
  const raw = (body as Record<string, unknown>).content;
  if (typeof raw !== "string") return { ok: false, message: "content を文字列で送ってください" };
  const content = raw.trim();
  const length = Array.from(content).length; // 絵文字なども1文字として数える
  if (length === 0) return { ok: false, message: "メッセージを入力してください" };
  if (length > MAX_CONTENT_LENGTH) {
    return { ok: false, message: `メッセージは${MAX_CONTENT_LENGTH}文字以内で入力してください` };
  }
  if (content.includes("\u0000")) return { ok: false, message: "使用できない文字が含まれています" };
  return { ok: true, content };
}

/** AIの返信（createAiReply のうち、ここで使う部分） */
export interface AiReplyLike {
  content: string;
  handoff: boolean;
  category: string | null;
}

export interface SendCustomerMessageInput {
  /** Supabase のセッションから検証したユーザーID */
  userId: string;
  conversationId: string;
  /** parseSendMessageBody で検証済みの本文 */
  content: string;
}

const AI_REPLY_FAILED_MESSAGE =
  "メッセージは受け付けましたが、自動応答を作成できませんでした。同じメッセージを送り直さず、しばらくお待ちください。";

export async function sendCustomerMessage(
  store: ChatStore,
  createReply: (content: string) => Promise<AiReplyLike>,
  { userId, conversationId, content }: SendCustomerMessageInput,
): Promise<ApiResult<SendMessageResponse>> {
  if (!isUuid(conversationId)) return fail(404, "not_found", "会話が見つかりません");

  const saved = await store.insertCustomerMessage(conversationId, userId, content);
  switch (saved.result) {
    case "not_found":
      return fail(404, "not_found", "会話が見つかりません");
    case "forbidden":
      return fail(403, "forbidden", "この会話にはアクセスできません");
    case "closed":
      return fail(409, "invalid_status", "この会話は対応が完了しているため、送信できません");
  }
  const { message, conversation } = saved;

  const done = (conv: Conversation, aiReply: SendMessageResponse["ai_reply"] = null) =>
    ({ ok: true, status: 201, body: { message, ai_reply: aiReply, conversation: conv } }) as const;

  // 担当者待ち・担当者対応中は、顧客メッセージを保存するだけ
  if (conversation.status !== "ai_handling") return done(conversation);

  // 返信の生成（Claude の呼び出しを含む）は、トランザクションの外で行う
  let reply: AiReplyLike;
  try {
    reply = await createReply(content);
  } catch (error) {
    logError("AIの返信の生成に失敗しました", error);
    return fail(503, "ai_reply_failed", AI_REPLY_FAILED_MESSAGE);
  }

  let result;
  try {
    result = await store.saveAiReply(conversation.id, reply);
  } catch (error) {
    logError("AIの返信の保存に失敗しました", error);
    return fail(503, "ai_reply_failed", AI_REPLY_FAILED_MESSAGE);
  }
  switch (result.result) {
    case "ok":
      return done(result.conversation, result.message);
    case "status_changed":
      // 生成中に担当者などが状態を変えていた。上書きせず、返信も保存していない
      return done(result.conversation);
    case "not_found":
      return fail(404, "not_found", "会話が見つかりません");
  }
}

/** エラーの種類だけを記録する（メッセージ本文や個人の情報は出さない） */
function logError(label: string, error: unknown): void {
  const e = error as { name?: string; cause?: { code?: string } };
  console.error(`${label}: ${e?.name ?? "Error"}${e?.cause?.code ? ` (${e.cause.code})` : ""}`);
}
