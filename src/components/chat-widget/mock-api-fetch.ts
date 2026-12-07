/**
 * 模擬通信: /api/conversations のサーバーの応答をブラウザの中で再現する偽の fetch。
 * api-chat-client.ts にそのまま渡し、API接続と同じコードで画面を確かめるために使う。
 * Supabase や Claude には接続しない。担当者の返信や状態の自動切り替えはしない（API と同じ）。
 * 保存したメッセージと状態の変化は onMockServerChange で知らせる（mock-realtime.ts が Realtime の代わりに届ける）。
 * 担当者の操作は mockOperator で再現する（本番では担当者画面のAPIで行われる）。
 *
 * 送る文に次の言葉が入っていると、その応答を返す（MOCK_API_SCENARIOS）。
 */
import type {
  ApiError,
  ApiErrorCode,
  Conversation,
  CreateConversationResponse,
  ListMessagesResponse,
  Message,
  SendMessageResponse,
} from "@/lib/chat-types";
import type { ChatEvent } from "./chat-client";

export const MOCK_API_SCENARIOS = [
  { keyword: "担当者", result: "AIが引き継ぎを判断し、担当者待ち（waiting_operator）になる" },
  { keyword: "失敗", result: "503 ai_reply_failed（質問は保存済み、AIの返信なし）" },
  { keyword: "完了済み", result: "409 invalid_status（会話が対応完了になっていた）" },
  { keyword: "通信エラー", result: "通信そのものが失敗する" },
] as const;

const MOCK_USER_ID = "00000000-0000-4000-8000-000000000001";
const DELAY_MS = { create: 400, save: 300, ai: 1200, list: 200 };

const MOCK_OPERATOR_ID = "00000000-0000-4000-8000-0000000000aa";

const conversations = new Map<string, Conversation>();
const messages = new Map<string, Message[]>();
const changeListeners = new Set<(event: ChatEvent) => void>();
let seq = 0;
let operatorReplyCount = 0;

/** 模擬サーバーで保存・変更があったら呼ばれる（Realtime の代わり） */
export function onMockServerChange(listener: (event: ChatEvent) => void): () => void {
  changeListeners.add(listener);
  return () => changeListeners.delete(listener);
}

function saveMessage(m: Message): Message {
  messages.set(m.conversation_id, [...(messages.get(m.conversation_id) ?? []), m]);
  changeListeners.forEach((l) => l({ type: "message", message: m }));
  return m;
}

function saveConversation(c: Conversation): Conversation {
  const before = conversations.get(c.id);
  conversations.set(c.id, c);
  if (before && JSON.stringify(before) !== JSON.stringify(c)) {
    changeListeners.forEach((l) => l({ type: "conversation", conversation: c }));
  }
  return c;
}

/** 会話の最新のメッセージ（重複して届く場合の確認用） */
export function latestMockMessage(conversationId: string): Message | undefined {
  return messages.get(conversationId)?.at(-1);
}

/** crypto.randomUUID は http でスマートフォンから開くと使えないため、UUID の形の仮IDを自前で作る */
function newUuid(): string {
  seq += 1;
  const hex = (Date.now().toString(16) + seq.toString(16).padStart(4, "0")).padStart(12, "0").slice(-12);
  return `00000000-0000-4000-8000-${hex}`;
}
const now = () => new Date().toISOString();
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}
function error(status: number, code: ApiErrorCode, message: string): Response {
  return json(status, { error: { code, message } } satisfies ApiError);
}

function message(conversationId: string, sender: Pick<Message, "sender_type" | "sender_id">, content: string): Message {
  return { id: newUuid(), conversation_id: conversationId, ...sender, content, created_at: now() };
}

async function createConversation(body: unknown): Promise<Response> {
  await wait(DELAY_MS.create);
  if (body !== undefined && (typeof body !== "object" || body === null || "first_message" in body)) {
    return error(400, "invalid_request", "first_message には対応していません");
  }
  const conversation: Conversation = {
    id: newUuid(),
    customer_user_id: MOCK_USER_ID,
    status: "ai_handling",
    assigned_operator_id: null,
    category: null,
    created_at: now(),
  };
  conversations.set(conversation.id, conversation);
  return json(201, { conversation, messages: [] } satisfies CreateConversationResponse);
}

async function sendMessage(conversationId: string, body: unknown): Promise<Response> {
  await wait(DELAY_MS.save);
  const raw = (body as { content?: unknown } | null)?.content;
  const content = typeof raw === "string" ? raw.trim() : "";
  if (!content) return error(400, "invalid_request", "メッセージを入力してください");

  const conversation = conversations.get(conversationId);
  if (!conversation) return error(404, "not_found", "会話が見つかりません");

  if (content.includes("完了済み")) {
    saveConversation({ ...conversation, status: "closed" });
  }
  const current = conversations.get(conversationId)!;
  if (current.status === "closed") {
    return error(409, "invalid_status", "この会話は対応が完了しているため、送信できません");
  }

  const saved = saveMessage(message(conversationId, { sender_type: "customer", sender_id: MOCK_USER_ID }, content));
  if (current.status !== "ai_handling") {
    return json(201, { message: saved, ai_reply: null, conversation: current } satisfies SendMessageResponse);
  }

  await wait(DELAY_MS.ai);
  if (content.includes("失敗")) {
    return error(
      503,
      "ai_reply_failed",
      "メッセージは受け付けましたが、自動応答を作成できませんでした。同じメッセージを送り直さず、しばらくお待ちください。",
    );
  }

  const handoff = content.includes("担当者");
  const next: Conversation = handoff ? { ...current, status: "waiting_operator", category: current.category ?? "その他" } : current;
  const aiReply = saveMessage(message(
    conversationId,
    { sender_type: "ai", sender_id: null },
    handoff
      ? "【模擬通信】担当者にお繋ぎします。少々お待ちください。"
      : "【模擬通信】FAQに沿ったAIの返信の例です。実際の文面はAPIの応答をそのまま表示します。",
  ));
  saveConversation(next);
  return json(201, { message: saved, ai_reply: aiReply, conversation: next } satisfies SendMessageResponse);
}

async function listMessages(conversationId: string): Promise<Response> {
  await wait(DELAY_MS.list);
  const conversation = conversations.get(conversationId);
  if (!conversation) return error(404, "not_found", "会話が見つかりません");
  return json(200, {
    conversation,
    messages: [...(messages.get(conversationId) ?? [])],
  } satisfies ListMessagesResponse);
}

const MESSAGES_PATH = /^\/api\/conversations\/([^/]+)\/messages$/;

export async function mockApiFetch(input: string, init: RequestInit): Promise<Response> {
  const body = typeof init.body === "string" && init.body.trim() !== "" ? JSON.parse(init.body) : undefined;
  if (init.method === "POST" && input === "/api/conversations") return createConversation(body);

  const listMatch = (init.method ?? "GET") === "GET" ? MESSAGES_PATH.exec(input) : null;
  if (listMatch) return listMessages(decodeURIComponent(listMatch[1]));

  const match = init.method === "POST" ? MESSAGES_PATH.exec(input) : null;
  if (match) {
    if (typeof body?.content === "string" && body.content.includes("通信エラー")) {
      await wait(DELAY_MS.save);
      throw new TypeError("Failed to fetch");
    }
    return sendMessage(decodeURIComponent(match[1]), body);
  }
  return error(404, "not_found", "見つかりません");
}

/** 担当者側の操作の再現（本番では担当者画面から /api/operator/... と /messages で行う） */
export const mockOperator = {
  /** 対応開始（担当者待ちの会話だけ） */
  start(conversationId: string) {
    const c = conversations.get(conversationId);
    if (!c || c.status !== "waiting_operator") return;
    saveConversation({ ...c, status: "operator_handling", assigned_operator_id: MOCK_OPERATOR_ID });
  },
  /** 担当者の返信（担当者対応中の会話だけ） */
  reply(conversationId: string) {
    const c = conversations.get(conversationId);
    if (!c || c.status !== "operator_handling") return;
    operatorReplyCount += 1;
    saveMessage(
      message(
        conversationId,
        { sender_type: "operator", sender_id: MOCK_OPERATOR_ID },
        `【模擬】担当者からの返信 ${operatorReplyCount}`,
      ),
    );
  },
  /** 対応完了 */
  close(conversationId: string) {
    const c = conversations.get(conversationId);
    if (!c || c.status === "closed") return;
    saveConversation({ ...c, status: "closed" });
  },
};
