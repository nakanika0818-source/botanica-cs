/**
 * fetch で顧客向けのチャットAPI（docs/chat-api.md 3.1・3.4）を呼ぶ。
 *
 * - セッションは Cookie だけで受け渡す。POST /api/conversations の応答で Set-Cookie された
 *   匿名ログインのセッションを、同じブラウザのまま /messages でも使う（credentials: "same-origin"）。
 *   画面からユーザーIDや送信者の種別は送らない。
 * - Realtime（subscribe）は次の工程で追加する。
 */
import type {
  ApiError,
  CreateConversationResponse,
  SendMessageResponse,
} from "@/lib/chat-types";
import { ChatApiError, type CustomerChatClient } from "./chat-client";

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

async function postJson<T>(
  fetchImpl: FetchLike,
  path: string,
  body: unknown,
  expectedStatus: number,
): Promise<T> {
  let res: Response;
  try {
    res = await fetchImpl(path, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
      credentials: "same-origin",
      cache: "no-store",
    });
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

export function createApiChatClient(
  fetchImpl: FetchLike = (input, init) => fetch(input, init),
): CustomerChatClient {
  return {
    // 初回版は first_message に未対応（送ると 400）なので、本文は常に {} にする
    createConversation: () =>
      postJson<CreateConversationResponse>(fetchImpl, "/api/conversations", {}, 201),

    // content だけを送る（sender_type などはサーバーがセッションから決める）
    sendMessage: (conversationId, req) =>
      postJson<SendMessageResponse>(
        fetchImpl,
        `/api/conversations/${encodeURIComponent(conversationId)}/messages`,
        { content: req.content },
        201,
      ),
  };
}
