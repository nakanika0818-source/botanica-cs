/**
 * 会話の読み取り（docs/chat-api.md 3.2・3.3）。
 * - GET /api/operator/conversations: 担当者向けの会話一覧
 * - GET /api/conversations/{id}/messages: 会話のメッセージ履歴（会話の顧客本人か、担当者）
 *
 * 読み取りは、リクエストした本人のセッションのクライアント（ChatReader）で行い、既存の RLS に従う。
 * そのうえで、だれとして読むかはここでも確かめる（docs/chat-api.md 1.3）。
 * - 担当者: 匿名ユーザーでない（is_anonymous === false）、かつ operators に登録されている
 * - 顧客: 会話の customer_user_id が本人のユーザーID（RLS に任せきりにせず、条件にも入れる）
 * 匿名ユーザーは operators に登録されていても担当者として扱わない。
 *
 * 会話履歴では、本人が読めない会話と存在しない会話を区別せず、どちらも 404 にする
 * （会話IDが存在するかどうかを、読めない人に知らせない。service_role での確認もしない）。
 */
import {
  CONVERSATION_STATUSES,
  type Conversation,
  type ConversationStatus,
  type ConversationSummary,
  type ListConversationsResponse,
  type ListMessagesResponse,
  type Message,
} from "@/lib/chat-types";
import type { ApiResult } from "./customer-message";

/** getUser() で検証したユーザー（ここで使う部分） */
export interface SessionUserLike {
  id: string;
  /** Supabase Auth の is_anonymous */
  is_anonymous?: boolean;
}

/** 本人のセッションで読むクライアント。結果には RLS がかかる */
export interface ChatReader {
  /** operators に本人の行があるか（RLS により、匿名ユーザーには見えない） */
  isRegisteredOperator(userId: string): Promise<boolean>;
  /** 指定の状態の会話を created_at の新しい順に、最新メッセージ付きで返す */
  listConversations(statuses: readonly ConversationStatus[]): Promise<ConversationSummary[]>;
  /** 会話を1件読む。customerUserId を渡したら、その顧客の会話に限る。見えなければ null */
  getConversation(id: string, filter: { customerUserId?: string }): Promise<Conversation | null>;
  /** 会話のメッセージを created_at・id の古い順に返す。after より後だけに絞れる */
  listMessages(conversationId: string, after: string | null): Promise<Message[]>;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** status を省いたときに返す状態（closed 以外） */
export const DEFAULT_LIST_STATUSES: readonly ConversationStatus[] = CONVERSATION_STATUSES.filter(
  (s) => s !== "closed",
);

function fail(status: number, code: Extract<ApiResult<never>, { ok: false }>["code"], message: string) {
  return { ok: false, status, code, message } as const;
}
const UNAUTHORIZED = fail(401, "unauthorized", "ログインしてください");
const NOT_OPERATOR = fail(403, "forbidden", "担当者として登録されていません");
const CONVERSATION_NOT_FOUND = fail(404, "not_found", "会話が見つかりません");

/** 匿名でなく、operators に登録されていれば担当者 */
export async function isOperator(reader: ChatReader, user: SessionUserLike): Promise<boolean> {
  if (user.is_anonymous !== false) return false;
  return reader.isRegisteredOperator(user.id);
}

/** ?status=a,b を読む。省略・空なら closed 以外。知らない状態があれば null */
export function parseStatusQuery(raw: string | null): ConversationStatus[] | null {
  if (raw === null || raw.trim() === "") return [...DEFAULT_LIST_STATUSES];
  const parts = raw.split(",").map((s) => s.trim()).filter((s) => s !== "");
  if (parts.length === 0) return [...DEFAULT_LIST_STATUSES];
  if (!parts.every((s): s is ConversationStatus => (CONVERSATION_STATUSES as readonly string[]).includes(s))) {
    return null;
  }
  return [...new Set(parts)];
}

/** ?after= を読む。省略なら null、日時として読めなければ undefined */
export function parseAfterQuery(raw: string | null): string | null | undefined {
  if (raw === null || raw.trim() === "") return null;
  const time = Date.parse(raw);
  if (Number.isNaN(time)) return undefined;
  return new Date(time).toISOString();
}

/** GET /api/operator/conversations */
export async function listOperatorConversations(
  reader: ChatReader,
  user: SessionUserLike | null,
  statusQuery: string | null,
): Promise<ApiResult<ListConversationsResponse>> {
  if (!user) return UNAUTHORIZED;
  if (!(await isOperator(reader, user))) return NOT_OPERATOR;

  const statuses = parseStatusQuery(statusQuery);
  if (!statuses) {
    return fail(400, "invalid_request", `status は ${CONVERSATION_STATUSES.join(", ")} から指定してください`);
  }
  const conversations = await reader.listConversations(statuses);
  return { ok: true, status: 200, body: { conversations } };
}

/** GET /api/conversations/{id}/messages */
export async function listConversationMessages(
  reader: ChatReader,
  user: SessionUserLike | null,
  conversationId: string,
  afterQuery: string | null,
): Promise<ApiResult<ListMessagesResponse>> {
  if (!user) return UNAUTHORIZED;
  if (!UUID_PATTERN.test(conversationId)) return CONVERSATION_NOT_FOUND;

  const after = parseAfterQuery(afterQuery);
  if (after === undefined) return fail(400, "invalid_request", "after は ISO 8601 形式の日時で指定してください");

  // 担当者でなければ、本人が顧客の会話だけを読む
  const operator = await isOperator(reader, user);
  const conversation = await reader.getConversation(
    conversationId,
    operator ? {} : { customerUserId: user.id },
  );
  // 本人に見えない（他人の会話）か、存在しない。どちらも 404
  if (!conversation) return CONVERSATION_NOT_FOUND;
  if (!operator && conversation.customer_user_id !== user.id) return CONVERSATION_NOT_FOUND;

  const messages = await reader.listMessages(conversation.id, after);
  return { ok: true, status: 200, body: { conversation, messages } };
}
