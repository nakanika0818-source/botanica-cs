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
    label: "担当者の確認待ち",
    // 営業時間内・時間外のどちらでも使う共通の表示（時間外の案内はAIの返信本文で行う）
    description: "お問い合わせを受け付けました。担当者が順次確認します。",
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
