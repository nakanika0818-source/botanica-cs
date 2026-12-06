import type { ConversationStatus } from "@/lib/chat-types";

/** 会話の状態ごとの、顧客向けの表示 */
export const STATUS_DISPLAY: Record<
  ConversationStatus,
  { label: string; description: string; tone: "ai" | "waiting" | "operator" | "closed" }
> = {
  ai_handling: {
    label: "AIが回答中",
    description: "AIアシスタントがお答えします",
    tone: "ai",
  },
  waiting_operator: {
    label: "担当者をお待ちください",
    description: "担当者におつなぎしています。このままお待ちください",
    tone: "waiting",
  },
  operator_handling: {
    label: "担当者が対応中",
    description: "担当者がお答えします",
    tone: "operator",
  },
  closed: {
    label: "対応完了",
    description: "このご相談は対応完了となりました",
    tone: "closed",
  },
};
