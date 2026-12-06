import type { ConversationStatus, SenderType } from "@/lib/chat-types";

export const STATUS_LABELS: Record<ConversationStatus, string> = {
  ai_handling: "AI対応中",
  waiting_operator: "担当者待ち",
  operator_handling: "担当者対応中",
  closed: "対応完了",
};

export const STATUS_BADGE_CLASSES: Record<ConversationStatus, string> = {
  ai_handling: "bg-sky-100 text-sky-800 ring-sky-200",
  waiting_operator: "bg-amber-100 text-amber-900 ring-amber-300",
  operator_handling: "bg-emerald-100 text-emerald-800 ring-emerald-200",
  closed: "bg-stone-200 text-stone-600 ring-stone-300",
};

export const SENDER_LABELS: Record<SenderType, string> = {
  customer: "顧客",
  ai: "AI",
  operator: "担当者",
};

// サーバーとブラウザで同じ表示になるよう、タイムゾーンを固定する
const dateTimeFormat = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

export function formatDateTime(iso: string) {
  return dateTimeFormat.format(new Date(iso));
}

/** 顧客名の列はないので、ユーザーIDの末尾で見分ける */
export function customerLabel(customerUserId: string) {
  return `顧客 …${customerUserId.slice(-6)}`;
}
