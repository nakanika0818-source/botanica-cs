/**
 * 模擬通信: /api/conversations のサーバーの応答をブラウザの中で再現する偽の fetch。
 * api-chat-client.ts にそのまま渡し、API接続と同じコードで画面を確かめるために使う。
 * Supabase や Claude には接続しない。担当者の返信や状態の自動切り替えはしない（API と同じ）。
 *
 * 送る文に次の言葉が入っていると、その応答を返す（MOCK_API_SCENARIOS）。
 */
import type {
  ApiError,
  ApiErrorCode,
  Conversation,
  CreateConversationResponse,
  Message,
  SendMessageResponse,
} from "@/lib/chat-types";

export const MOCK_API_SCENARIOS = [
  { keyword: "担当者", result: "AIが引き継ぎを判断し、担当者待ち（waiting_operator）になる" },
  { keyword: "失敗", result: "503 ai_reply_failed（質問は保存済み、AIの返信なし）" },
  { keyword: "完了済み", result: "409 invalid_status（会話が対応完了になっていた）" },
  { keyword: "通信エラー", result: "通信そのものが失敗する" },
] as const;

const MOCK_USER_ID = "00000000-0000-4000-8000-000000000001";
const DELAY_MS = { create: 400, save: 300, ai: 1200 };

const conversations = new Map<string, Conversation>();
let seq = 0;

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
    conversations.set(conversationId, { ...conversation, status: "closed" });
  }
  const current = conversations.get(conversationId)!;
  if (current.status === "closed") {
    return error(409, "invalid_status", "この会話は対応が完了しているため、送信できません");
  }

  const saved = message(conversationId, { sender_type: "customer", sender_id: MOCK_USER_ID }, content);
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
  conversations.set(conversationId, next);
  const aiReply = message(
    conversationId,
    { sender_type: "ai", sender_id: null },
    handoff
      ? "【模擬通信】担当者にお繋ぎします。少々お待ちください。"
      : "【模擬通信】FAQに沿ったAIの返信の例です。実際の文面はAPIの応答をそのまま表示します。",
  );
  return json(201, { message: saved, ai_reply: aiReply, conversation: next } satisfies SendMessageResponse);
}

const MESSAGES_PATH = /^\/api\/conversations\/([^/]+)\/messages$/;

export async function mockApiFetch(input: string, init: RequestInit): Promise<Response> {
  const body = typeof init.body === "string" && init.body.trim() !== "" ? JSON.parse(init.body) : undefined;
  if (init.method === "POST" && input === "/api/conversations") return createConversation(body);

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
