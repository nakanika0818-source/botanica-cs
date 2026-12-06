/**
 * 担当者画面の動作確認用の仮データ。
 * Supabase の conversations / messages と同じ形（src/lib/chat-types.ts）で持つ。
 * ログイン実装までは、ログイン中の担当者を MOCK_CURRENT_OPERATOR_ID で代用する。
 */
import type { Conversation, Message } from "@/lib/chat-types";

/** ログイン中の担当者役（仮）のユーザーID */
export const MOCK_CURRENT_OPERATOR_ID = "0a000000-0000-4000-8000-00000000000a";
/** 別の担当者（仮）のユーザーID */
export const MOCK_OTHER_OPERATOR_ID = "0b000000-0000-4000-8000-00000000000b";

export interface MockState {
  conversations: Conversation[];
  messages: Message[];
}

const customer = (n: number) => `cu000000-0000-4000-8000-00000000000${n}`;
const conversationId = (n: number) => `c0000000-0000-4000-8000-00000000000${n}`;

const conversations: Conversation[] = [
  {
    id: conversationId(1),
    customer_user_id: customer(1),
    status: "waiting_operator",
    assigned_operator_id: null,
    category: "返品・返金",
    created_at: "2026-12-06T02:40:00.000Z",
  },
  {
    id: conversationId(2),
    customer_user_id: customer(2),
    status: "ai_handling",
    assigned_operator_id: null,
    category: null,
    created_at: "2026-12-06T02:25:00.000Z",
  },
  {
    id: conversationId(3),
    customer_user_id: customer(3),
    status: "waiting_operator",
    assigned_operator_id: null,
    category: "配送",
    created_at: "2026-12-06T01:50:00.000Z",
  },
  {
    id: conversationId(4),
    customer_user_id: customer(4),
    status: "operator_handling",
    assigned_operator_id: MOCK_CURRENT_OPERATOR_ID,
    category: "育て方",
    created_at: "2026-12-06T01:10:00.000Z",
  },
  {
    id: conversationId(5),
    customer_user_id: customer(5),
    status: "operator_handling",
    assigned_operator_id: MOCK_OTHER_OPERATOR_ID,
    category: "注文内容の変更",
    created_at: "2026-12-06T00:30:00.000Z",
  },
  {
    id: conversationId(6),
    customer_user_id: customer(6),
    status: "closed",
    assigned_operator_id: MOCK_CURRENT_OPERATOR_ID,
    category: "ギフト",
    created_at: "2026-12-05T23:00:00.000Z",
  },
];

type Draft = [conversation: number, sender: Message["sender_type"], minute: string, content: string];

const drafts: Draft[] = [
  [1, "customer", "02:40", "先週届いたモンステラの葉が何枚も黄色くなっていて、返金してもらえますか？"],
  [1, "ai", "02:40", "ご不便をおかけしております。お届けした植物の状態を確認させてください。到着時の写真はお持ちでしょうか。"],
  [1, "customer", "02:42", "写真はあります。返金か交換をお願いしたいです。"],
  [1, "ai", "02:42", "返金・交換のご相談は担当者が確認いたします。担当者にお繋ぎしますので、少々お待ちください。"],

  [2, "customer", "02:25", "サンスベリアの水やりは冬だとどのくらいの頻度がいいですか？"],
  [2, "ai", "02:25", "冬は休眠期のため、土が完全に乾いてから1〜2週間あけて、月1回程度を目安にしてください。"],

  [3, "customer", "01:50", "12月1日に注文した鉢植えがまだ届きません。注文番号は BT-20481 です。"],
  [3, "ai", "01:51", "ご注文の配送状況をお調べするため、担当者にお繋ぎします。少々お待ちください。"],

  [4, "customer", "01:10", "パキラの植え替えをしたいのですが、今の時期でも大丈夫ですか？"],
  [4, "ai", "01:10", "詳しい状態を伺いたいので、担当者にお繋ぎします。少々お待ちください。"],
  [4, "operator", "01:15", "担当の者です。植え替えのご相談ですね。現在の鉢のサイズと、根が鉢底から出ているか教えていただけますか。"],
  [4, "customer", "01:20", "6号鉢で、底から根が少し出ています。"],

  [5, "customer", "00:30", "注文したギフトのメッセージカードの文面を変えたいです。"],
  [5, "ai", "00:31", "注文内容の変更は担当者が承ります。担当者にお繋ぎします。"],
  [5, "operator", "00:35", "担当の者です。変更後の文面をお知らせください。"],

  [6, "customer", "23:00", "ラッピングの色は選べますか？"],
  [6, "ai", "23:00", "担当者にお繋ぎします。少々お待ちください。"],
  [6, "operator", "23:05", "担当の者です。グリーンとクラフトの2色からお選びいただけます。"],
  [6, "customer", "23:07", "ありがとうございます、グリーンにします。"],
];

const messages: Message[] = drafts.map(([n, sender, time, content], index) => {
  const day = n === 6 ? "2026-12-05" : "2026-12-06";
  const senderId =
    sender === "customer"
      ? customer(n)
      : sender === "operator"
        ? (conversations[n - 1].assigned_operator_id ?? MOCK_CURRENT_OPERATOR_ID)
        : null;
  return {
    id: `m0000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
    conversation_id: conversationId(n),
    sender_type: sender,
    sender_id: senderId,
    content,
    created_at: `${day}T${time}:00.000Z`,
  };
});

export const INITIAL_MOCK_STATE: MockState = { conversations, messages };
