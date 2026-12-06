/**
 * 担当者画面から呼ぶAPI（docs/chat-api.md 3.2〜3.6）。
 * 認証はブラウザの Supabase セッション（Cookie）だけで行う。担当者IDや送信者種別は送らない（サーバーが決める）。
 */
import {
  CONVERSATION_STATUSES,
  type ApiError,
  type ApiErrorCode,
  type ConversationActionResponse,
  type ListConversationsResponse,
  type ListMessagesResponse,
  type SendMessageRequest,
  type SendMessageResponse,
} from "@/lib/chat-types";

export type ApiFailure = {
  ok: false;
  /** HTTP ステータス。通信できなかったときは 0 */
  status: number;
  code: ApiErrorCode | "network_error";
  message: string;
};
export type ApiResult<T> = { ok: true; data: T } | ApiFailure;

async function request<T>(path: string, init?: { method: "POST"; body?: unknown }): Promise<ApiResult<T>> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: init?.method ?? "GET",
      credentials: "same-origin",
      cache: "no-store",
      headers: init?.body === undefined ? undefined : { "Content-Type": "application/json" },
      body: init?.body === undefined ? undefined : JSON.stringify(init.body),
    });
  } catch {
    return {
      ok: false,
      status: 0,
      code: "network_error",
      message: "サーバーに接続できませんでした。通信状況を確認して、もう一度お試しください",
    };
  }

  const json: unknown = await response.json().catch(() => null);
  if (response.ok && json !== null) return { ok: true, data: json as T };

  const error = (json as Partial<ApiError> | null)?.error;
  return {
    ok: false,
    status: response.status,
    code: error?.code ?? "internal_error",
    message: error?.message ?? `サーバーでエラーが発生しました（${response.status}）`,
  };
}

const id = (conversationId: string) => encodeURIComponent(conversationId);

/** 3.2 会話一覧。画面で状態ごとに絞り込むため、完了済みも含めてすべての状態を取る */
export function fetchConversations() {
  return request<ListConversationsResponse>(
    `/api/operator/conversations?status=${CONVERSATION_STATUSES.join(",")}`,
  );
}

/** 3.3 会話履歴 */
export function fetchMessages(conversationId: string) {
  return request<ListMessagesResponse>(`/api/conversations/${id(conversationId)}/messages`);
}

/** 3.4 返信（担当者として送るかはサーバーが判定する） */
export function postReply(conversationId: string, content: string) {
  const body: SendMessageRequest = { content };
  return request<SendMessageResponse>(`/api/conversations/${id(conversationId)}/messages`, {
    method: "POST",
    body,
  });
}

/** 3.5 対応開始 */
export function postStart(conversationId: string) {
  return request<ConversationActionResponse>(`/api/operator/conversations/${id(conversationId)}/start`, {
    method: "POST",
  });
}

/** 3.6 対応完了 */
export function postClose(conversationId: string) {
  return request<ConversationActionResponse>(`/api/operator/conversations/${id(conversationId)}/close`, {
    method: "POST",
  });
}
