/**
 * docs/chat-api.md の担当者向けAPIを、画面の中だけで再現する仮実装。
 * Supabase と接続するときは、これらの関数を fetch による API 呼び出しに置き換える。
 *
 * 関数は state を書き換えず、新しい state を返す。
 * 日時とIDは呼び出し側から渡す（描画中に new Date() や乱数を使わないため）。
 */
import type {
  ApiError,
  ConversationActionResponse,
  ConversationStatus,
  ConversationSummary,
  ListMessagesResponse,
  SendMessageResponse,
} from "@/lib/chat-types";
import type { MockState } from "./mock-data";

export const MAX_CONTENT_LENGTH = 2000;

export type MockResult<T> =
  | { ok: true; data: T; state: MockState }
  | { ok: false; status: number; error: ApiError["error"] };

const fail = (status: number, code: ApiError["error"]["code"], message: string) =>
  ({ ok: false, status, error: { code, message } }) as const;

const byCreatedAtThenId = (a: { created_at: string; id: string }, b: { created_at: string; id: string }) =>
  a.created_at === b.created_at ? a.id.localeCompare(b.id) : a.created_at.localeCompare(b.created_at);

/** GET /api/operator/conversations 相当。statuses を省略すると closed 以外を返す */
export function listConversations(
  state: MockState,
  statuses?: readonly ConversationStatus[],
): ConversationSummary[] {
  const wanted = statuses ?? (["ai_handling", "waiting_operator", "operator_handling"] as const);
  return state.conversations
    .filter((c) => wanted.includes(c.status))
    .sort((a, b) => byCreatedAtThenId(b, a))
    .map((c) => {
      const last = state.messages
        .filter((m) => m.conversation_id === c.id)
        .sort(byCreatedAtThenId)
        .at(-1);
      return {
        ...c,
        last_message: last
          ? { sender_type: last.sender_type, content: last.content, created_at: last.created_at }
          : null,
      };
    });
}

/** GET /api/conversations/{id}/messages 相当 */
export function listMessages(state: MockState, id: string): ListMessagesResponse | null {
  const conversation = state.conversations.find((c) => c.id === id);
  if (!conversation) return null;
  return {
    conversation,
    messages: state.messages.filter((m) => m.conversation_id === id).sort(byCreatedAtThenId),
  };
}

/** POST /api/conversations/{id}/messages 相当（担当者として送信） */
export function sendOperatorMessage(
  state: MockState,
  id: string,
  operatorId: string,
  rawContent: string,
  generated: { messageId: string; now: string },
): MockResult<SendMessageResponse> {
  const conversation = state.conversations.find((c) => c.id === id);
  if (!conversation) return fail(404, "not_found", "会話が見つかりません");

  const content = rawContent.trim();
  if (content.length === 0) return fail(400, "invalid_request", "本文を入力してください");
  if (content.length > MAX_CONTENT_LENGTH)
    return fail(400, "invalid_request", `本文は${MAX_CONTENT_LENGTH}文字以内で入力してください`);

  if (conversation.status === "closed") return fail(409, "invalid_status", "対応完了した会話には返信できません");
  if (conversation.status !== "operator_handling")
    return fail(409, "invalid_status", "対応開始してから返信してください");
  if (conversation.assigned_operator_id !== operatorId)
    return fail(403, "forbidden", "ほかの担当者が対応中の会話には返信できません");

  const message = {
    id: generated.messageId,
    conversation_id: id,
    sender_type: "operator" as const,
    sender_id: operatorId,
    content,
    created_at: generated.now,
  };
  return {
    ok: true,
    data: { message, ai_reply: null, conversation },
    state: { ...state, messages: [...state.messages, message] },
  };
}

/** POST /api/operator/conversations/{id}/start 相当 */
export function startConversation(
  state: MockState,
  id: string,
  operatorId: string,
): MockResult<ConversationActionResponse> {
  const conversation = state.conversations.find((c) => c.id === id);
  if (!conversation) return fail(404, "not_found", "会話が見つかりません");
  // 実際のAPIでは WHERE status = 'waiting_operator' 付きで更新し、同時に押されても1人だけが担当になる
  if (conversation.status !== "waiting_operator")
    return fail(409, "invalid_status", "担当者待ちの会話ではないため、対応開始できません");

  const updated = { ...conversation, status: "operator_handling" as const, assigned_operator_id: operatorId };
  return { ok: true, data: { conversation: updated }, state: replaceConversation(state, updated) };
}

/** POST /api/operator/conversations/{id}/close 相当 */
export function closeConversation(
  state: MockState,
  id: string,
  operatorId: string,
): MockResult<ConversationActionResponse> {
  const conversation = state.conversations.find((c) => c.id === id);
  if (!conversation) return fail(404, "not_found", "会話が見つかりません");
  if (conversation.status === "closed") return fail(409, "invalid_status", "この会話はすでに対応完了しています");
  if (conversation.status === "operator_handling" && conversation.assigned_operator_id !== operatorId)
    return fail(403, "forbidden", "ほかの担当者が対応中の会話は完了できません");

  const updated = { ...conversation, status: "closed" as const };
  return { ok: true, data: { conversation: updated }, state: replaceConversation(state, updated) };
}

/** 画面のボタンを出し分けるための判定（サーバー側の判定と同じ条件） */
export function canStart(c: { status: ConversationStatus }) {
  return c.status === "waiting_operator";
}
export function canReply(c: { status: ConversationStatus; assigned_operator_id: string | null }, operatorId: string) {
  return c.status === "operator_handling" && c.assigned_operator_id === operatorId;
}
export function canClose(c: { status: ConversationStatus; assigned_operator_id: string | null }, operatorId: string) {
  if (c.status === "closed") return false;
  return c.status !== "operator_handling" || c.assigned_operator_id === operatorId;
}

function replaceConversation(state: MockState, updated: MockState["conversations"][number]): MockState {
  return { ...state, conversations: state.conversations.map((c) => (c.id === updated.id ? updated : c)) };
}
