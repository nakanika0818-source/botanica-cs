/**
 * ボタンの出し分け（docs/chat-api.md 3.4〜3.6 のサーバー側の判定と同じ条件）。
 * 表示のためだけに使う。実際に操作できるかは、毎回サーバーが判定する。
 */
import type { ConversationStatus } from "@/lib/chat-types";

/** 返信の最大文字数（前後の空白を除く） */
export const MAX_CONTENT_LENGTH = 2000;

type Target = { status: ConversationStatus; assigned_operator_id: string | null };

export function canStart(c: { status: ConversationStatus }) {
  return c.status === "waiting_operator";
}

export function canReply(c: Target, operatorId: string) {
  return c.status === "operator_handling" && c.assigned_operator_id === operatorId;
}

export function canClose(c: Target, operatorId: string) {
  if (c.status === "closed") return false;
  return c.status !== "operator_handling" || c.assigned_operator_id === operatorId;
}
