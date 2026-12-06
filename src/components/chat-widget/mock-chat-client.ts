/**
 * 画面確認用の仮データ（モック）。Supabase や外部APIには接続しない。
 *
 * docs/chat-api.md の入出力（src/lib/chat-types.ts の型）に合わせてあるので、
 * 次の工程で CustomerChatClient を「fetch + Supabase Realtime」の実装に差し替えれば、
 * 画面側はそのまま使える。
 */
import type {
  ApiErrorCode,
  Conversation,
  CreateConversationRequest,
  CreateConversationResponse,
  Message,
  SendMessageRequest,
  SendMessageResponse,
} from "@/lib/chat-types";

/** Realtime で届く想定の変更 */
export type ChatEvent =
  | { type: "message"; message: Message }
  | { type: "conversation"; conversation: Conversation };

/** 顧客チャット画面が使うAPIの窓口 */
export interface CustomerChatClient {
  /** POST /api/conversations */
  createConversation(
    req: CreateConversationRequest,
  ): Promise<CreateConversationResponse>;
  /** POST /api/conversations/{id}/messages */
  sendMessage(
    conversationId: string,
    req: SendMessageRequest,
  ): Promise<SendMessageResponse>;
  /** Realtime の購読。戻り値の関数で購読をやめる */
  subscribe(
    conversationId: string,
    onEvent: (event: ChatEvent) => void,
  ): () => void;
}

export const MAX_CONTENT_LENGTH = 2000;

export class ChatApiError extends Error {
  constructor(
    readonly code: ApiErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ChatApiError";
  }
}

// ---- ここから仮データの実装 ----

/** 仮の匿名ユーザーと担当者（本番では Supabase Auth のユーザーID） */
const MOCK_CUSTOMER_USER_ID = "mock-anonymous-customer";
const MOCK_OPERATOR_USER_ID = "mock-operator";

/**
 * 仮モードで返信を決める規則（本番ではAIバックエンドが判断する）。
 * 上から順に調べ、最初に当てはまったものを使う。
 */
/** 担当者と話したい、という希望 → 担当者待ち */
const ASK_FOR_OPERATOR = /担当者|オペレーター|人と話/;
/** 自分の注文についての返品・返金・交換の依頼 → 担当者待ち */
const OWN_ORDER_RETURN_REQUEST =
  /(私の|自分の)?注文.*(返品|返金|交換)|(返品|返金|交換)(したい|を希望|お願い)/;
/** 返品・返金・交換の条件や方法についての質問 → FAQ案内 */
const RETURN_POLICY_QUESTION = /返品|返金|交換/;

/** 画面確認用の操作パネルに出す、送ってみる文の例 */
const DEMO_EXAMPLES = {
  faq: "返品の条件を教えてください",
  handoff: ["私の注文を返品したい", "担当者と話したい"],
};

/** 仮の案内であることを、顧客にも分かるように付ける */
const MOCK_NOTICE =
  "【仮の案内】画面確認用の文面です。実際の内容は正式なFAQに差し替えます。";

const AI_REPLY_DELAY_MS = 1200;
const OPERATOR_JOIN_DELAY_MS = 5000;
const OPERATOR_REPLY_DELAY_MS = 2000;

const conversations = new Map<string, Conversation>();
const messagesByConversation = new Map<string, Message[]>();
const listeners = new Map<string, Set<(event: ChatEvent) => void>>();

let idSeq = 0;
/** crypto.randomUUID は http でスマートフォンから開くと使えないため、仮のIDを自前で作る */
function newId(prefix: string): string {
  idSeq += 1;
  return `${prefix}-${Date.now().toString(36)}-${idSeq}-${Math.random().toString(36).slice(2, 8)}`;
}

const now = () => new Date().toISOString();
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function emit(conversationId: string, event: ChatEvent) {
  listeners.get(conversationId)?.forEach((listener) => listener(event));
}

function saveMessage(
  conversationId: string,
  sender: Pick<Message, "sender_type" | "sender_id">,
  content: string,
): Message {
  const message: Message = {
    id: newId("msg"),
    conversation_id: conversationId,
    ...sender,
    content,
    created_at: now(),
  };
  messagesByConversation.get(conversationId)?.push(message);
  return message;
}

function updateConversation(
  id: string,
  patch: Partial<Conversation>,
): Conversation {
  const current = conversations.get(id);
  if (!current) throw new ChatApiError("not_found", "会話が見つかりません");
  const next = { ...current, ...patch };
  conversations.set(id, next);
  return next;
}

function validateContent(content: unknown): string {
  const text = typeof content === "string" ? content.trim() : "";
  if (text.length === 0 || text.length > MAX_CONTENT_LENGTH) {
    throw new ChatApiError(
      "invalid_request",
      `メッセージは1〜${MAX_CONTENT_LENGTH}文字で入力してください`,
    );
  }
  return text;
}

function makeAiReply(text: string): { content: string; handoff: boolean } {
  if (ASK_FOR_OPERATOR.test(text) || OWN_ORDER_RETURN_REQUEST.test(text)) {
    return {
      content:
        "かしこまりました。このご相談は担当者がお答えいたします。担当者におつなぎしますので、このままお待ちください。",
      handoff: true,
    };
  }
  if (RETURN_POLICY_QUESTION.test(text)) {
    return {
      content: [
        MOCK_NOTICE,
        "",
        "返品・交換の条件についてご案内します。",
        "・商品到着後○日以内にご連絡ください",
        "・未開封・未使用の商品が対象です",
        "・お肌に合わなかった場合の扱いは、FAQ「返品・交換について」をご確認ください",
        "",
        "ご自身のご注文の返品をご希望の場合は「私の注文を返品したい」とお送りください。担当者におつなぎします。",
      ].join("\n"),
      handoff: false,
    };
  }
  if (/配送|届|発送|注文/.test(text)) {
    return {
      content:
        "ご注文の状況をお調べします。ご注文確認メールに記載の注文番号を教えていただけますか？",
      handoff: false,
    };
  }
  return {
    content:
      "ご質問ありがとうございます。スキンケア商品、ご注文や配送について、詳しい状況を教えていただけますか？担当者との相談をご希望の場合は「担当者と話したい」とお送りください。",
    handoff: false,
  };
}

/** AIの返信を作る。引き継ぐ場合は waiting_operator に変えて、担当者の参加を予約する */
async function replyByAi(
  conversationId: string,
  text: string,
): Promise<{ reply: Message; conversation: Conversation }> {
  await wait(AI_REPLY_DELAY_MS);
  const { content, handoff } = makeAiReply(text);
  const reply = saveMessage(
    conversationId,
    { sender_type: "ai", sender_id: null },
    content,
  );
  let conversation = conversations.get(conversationId)!;
  if (handoff) {
    conversation = updateConversation(conversationId, {
      status: "waiting_operator",
    });
    setTimeout(() => mockDemo.operatorStart(conversationId), OPERATOR_JOIN_DELAY_MS);
  }
  return { reply, conversation };
}

export const mockChatClient: CustomerChatClient = {
  async createConversation(req) {
    const firstMessage =
      req.first_message === undefined
        ? undefined
        : validateContent(req.first_message);
    const conversation: Conversation = {
      id: newId("conv"),
      customer_user_id: MOCK_CUSTOMER_USER_ID,
      status: "ai_handling",
      assigned_operator_id: null,
      category: null,
      created_at: now(),
    };
    conversations.set(conversation.id, conversation);
    messagesByConversation.set(conversation.id, []);

    if (!firstMessage) return { conversation, messages: [] };

    const customerMessage = saveMessage(
      conversation.id,
      { sender_type: "customer", sender_id: MOCK_CUSTOMER_USER_ID },
      firstMessage,
    );
    const ai = await replyByAi(conversation.id, firstMessage);
    return {
      conversation: { ...ai.conversation },
      messages: [customerMessage, ai.reply],
    };
  },

  async sendMessage(conversationId, req) {
    const text = validateContent(req.content);
    const conversation = conversations.get(conversationId);
    if (!conversation) throw new ChatApiError("not_found", "会話が見つかりません");
    if (conversation.status === "closed") {
      throw new ChatApiError("invalid_status", "この会話は対応完了しています");
    }

    await wait(300);
    const message = saveMessage(
      conversationId,
      { sender_type: "customer", sender_id: MOCK_CUSTOMER_USER_ID },
      text,
    );

    if (conversation.status === "ai_handling") {
      const ai = await replyByAi(conversationId, text);
      return {
        message,
        ai_reply: ai.reply,
        conversation: { ...ai.conversation },
      };
    }

    if (conversation.status === "operator_handling") {
      // 担当者の返信（本番では担当者画面から送られ、Realtime で届く）
      setTimeout(() => {
        const latest = conversations.get(conversationId);
        if (latest?.status !== "operator_handling") return;
        const reply = saveMessage(
          conversationId,
          { sender_type: "operator", sender_id: MOCK_OPERATOR_USER_ID },
          "承知しました。確認いたしますので、少々お待ちください。",
        );
        emit(conversationId, { type: "message", message: reply });
      }, OPERATOR_REPLY_DELAY_MS);
    }

    return { message, ai_reply: null, conversation: { ...conversation } };
  },

  subscribe(conversationId, onEvent) {
    const set = listeners.get(conversationId) ?? new Set();
    set.add(onEvent);
    listeners.set(conversationId, set);
    return () => {
      set.delete(onEvent);
    };
  },
};

/**
 * 画面確認用の操作。本番では担当者画面のAPI
 * （/api/operator/conversations/{id}/start・/close）で行われる。
 */
export const mockDemo = {
  examples: DEMO_EXAMPLES,

  /** 担当者が対応を開始する（waiting_operator のときだけ） */
  operatorStart(conversationId: string) {
    const current = conversations.get(conversationId);
    if (current?.status !== "waiting_operator") return;
    const conversation = updateConversation(conversationId, {
      status: "operator_handling",
      assigned_operator_id: MOCK_OPERATOR_USER_ID,
    });
    emit(conversationId, { type: "conversation", conversation });
    setTimeout(() => {
      const message = saveMessage(
        conversationId,
        { sender_type: "operator", sender_id: MOCK_OPERATOR_USER_ID },
        "お待たせいたしました。BOTANICAサポート担当です。ご相談内容を確認いたします。",
      );
      emit(conversationId, { type: "message", message });
    }, 800);
  },

  /** 担当者が対応を完了する */
  operatorClose(conversationId: string) {
    const current = conversations.get(conversationId);
    if (!current || current.status === "closed") return;
    const conversation = updateConversation(conversationId, {
      status: "closed",
    });
    emit(conversationId, { type: "conversation", conversation });
  },
};
