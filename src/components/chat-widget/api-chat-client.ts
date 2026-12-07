/**
 * fetch で顧客向けのチャットAPI（docs/chat-api.md 3.1・3.4）を呼ぶ。
 *
 * - セッションは Cookie だけで受け渡す。POST /api/conversations の応答で Set-Cookie された
 *   匿名ログインのセッションを、同じブラウザのまま /messages でも使う（credentials: "same-origin"）。
 *   画面からユーザーIDや送信者の種別は送らない。
 * - 履歴の読み直しは GET /api/conversations/{id}/messages（docs/chat-api.md 3.3）。
 * - Realtime（subscribe）は渡された ChatRealtimeSource に任せる（本番は Supabase Realtime）。
 */
import type {
  ApiError,
  CreateConversationResponse,
  ListMessagesResponse,
  SendMessageResponse,
} from "@/lib/chat-types";
import {
  ChatApiError,
  type ChatRealtimeSource,
  type CustomerChatClient,
} from "./chat-client";

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

const NETWORK_ERROR_MESSAGE =
  "通信できませんでした。通信環境をご確認のうえ、もう一度お試しください。";
const INVALID_RESPONSE_MESSAGE =
  "サーバーから正しい応答がありませんでした。時間をおいてもう一度お試しください。";

function isApiError(body: unknown): body is ApiError {
  const error = (body as ApiError | null)?.error;
  return (
    typeof error === "object" &&
    error !== null &&
    typeof error.code === "string" &&
    typeof error.message === "string"
  );
}

async function requestJson<T>(
  fetchImpl: FetchLike,
  path: string,
  body: unknown,
  expectedStatus: number,
): Promise<T> {
  let res: Response;
  try {
    res = await fetchImpl(
      path,
      body === undefined
        ? {
            method: "GET",
            headers: { Accept: "application/json" },
            credentials: "same-origin",
            cache: "no-store",
          }
        : {
            method: "POST",
            headers: { "Content-Type": "application/json", Accept: "application/json" },
            body: JSON.stringify(body),
            credentials: "same-origin",
            cache: "no-store",
          },
    );
  } catch {
    throw new ChatApiError("network_error", NETWORK_ERROR_MESSAGE);
  }

  let json: unknown;
  try {
    json = await res.json();
  } catch {
    throw new ChatApiError("invalid_response", INVALID_RESPONSE_MESSAGE, res.status);
  }

  if (res.status === expectedStatus) return json as T;
  if (isApiError(json)) {
    throw new ChatApiError(json.error.code, json.error.message, res.status);
  }
  throw new ChatApiError("invalid_response", INVALID_RESPONSE_MESSAGE, res.status);
}

const messagesPath = (conversationId: string) =>
  `/api/conversations/${encodeURIComponent(conversationId)}/messages`;

export function createApiChatClient(
  fetchImpl: FetchLike = (input, init) => fetch(input, init),
  realtime?: ChatRealtimeSource,
): CustomerChatClient {
  return {
    // 初回版は first_message に未対応（送ると 400）なので、本文は常に {} にする
    createConversation: () =>
      requestJson<CreateConversationResponse>(fetchImpl, "/api/conversations", {}, 201),

    // content だけを送る（sender_type などはサーバーがセッションから決める）
    sendMessage: (conversationId, req) =>
      requestJson<SendMessageResponse>(fetchImpl, messagesPath(conversationId), { content: req.content }, 201),

    // 会話の全履歴と最新の状態を読み直す（本人の会話だけ。RLS に従う）
    listMessages: (conversationId) =>
      requestJson<ListMessagesResponse>(fetchImpl, messagesPath(conversationId), undefined, 200),

    subscribe: realtime && ((conversationId, handlers) => realtime.subscribe(conversationId, handlers)),
  };
}
