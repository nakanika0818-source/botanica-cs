/**
 * 模擬通信用の Realtime。mock-api-fetch.ts の模擬サーバーで保存・変更があると、
 * 購読中の会話にだけイベントを届ける（Supabase Realtime の代わり）。
 *
 * 確認のための操作（mockRealtimeControl）
 * - disconnect: 接続が切れた状態にする。切れている間の変更は届かない（本物と同じく、あとから再送されない）
 * - reconnect: 再接続する。購読ごとに onConnected が呼ばれ、画面は履歴を読み直す
 * - redeliverLatest: 最新のメッセージを2回続けて届ける（重複して届いた場合の確認）
 */
import { useSyncExternalStore } from "react";
import type { ChatEvent, ChatRealtimeSource, ChatSubscriptionHandlers } from "./chat-client";
import { latestMockMessage, onMockServerChange } from "./mock-api-fetch";

const DELIVERY_DELAY_MS = 50;
const JOIN_DELAY_MS = 150;

type Subscription = { conversationId: string; handlers: ChatSubscriptionHandlers };

let online = true;
const subscriptions = new Set<Subscription>();

// ---- 模擬パネルに出す状態（購読の件数と接続） ----
export interface MockRealtimeInfo {
  online: boolean;
  subscriptions: number;
  subscribedIds: string[];
}
const SERVER_INFO: MockRealtimeInfo = { online: true, subscriptions: 0, subscribedIds: [] };
let info: MockRealtimeInfo = SERVER_INFO;
const infoListeners = new Set<() => void>();
function publishInfo() {
  info = {
    online,
    subscriptions: subscriptions.size,
    subscribedIds: [...subscriptions].map((s) => s.conversationId),
  };
  infoListeners.forEach((l) => l());
  // 自動テスト（e2e/customer-realtime-mock）が、チャットを閉じている間も購読の数を確かめられるようにする
  (globalThis as { __botanicaMockRealtime?: MockRealtimeInfo }).__botanicaMockRealtime = info;
}
export function useMockRealtimeInfo(): MockRealtimeInfo {
  return useSyncExternalStore(
    (listener) => {
      infoListeners.add(listener);
      return () => infoListeners.delete(listener);
    },
    () => info,
    () => SERVER_INFO,
  );
}

const eventConversationId = (event: ChatEvent) =>
  event.type === "message" ? event.message.conversation_id : event.conversation.id;

function deliver(event: ChatEvent) {
  setTimeout(() => {
    if (!online) return;
    for (const s of subscriptions) {
      if (s.conversationId === eventConversationId(event)) s.handlers.onEvent(event);
    }
  }, DELIVERY_DELAY_MS);
}

/** 購読が有効になったことを知らせる（初回と再接続） */
function join(s: Subscription) {
  setTimeout(() => {
    if (online && subscriptions.has(s)) s.handlers.onConnected();
  }, JOIN_DELAY_MS);
}

onMockServerChange((event) => {
  if (online) deliver(event);
});

export const mockRealtime: ChatRealtimeSource = {
  subscribe(conversationId, handlers) {
    const s: Subscription = { conversationId, handlers };
    subscriptions.add(s);
    publishInfo();
    join(s);
    return () => {
      subscriptions.delete(s);
      publishInfo();
    };
  },
};

export const mockRealtimeControl = {
  disconnect() {
    if (!online) return;
    online = false;
    subscriptions.forEach((s) => s.handlers.onDisconnected());
    publishInfo();
  },
  reconnect() {
    if (online) return;
    online = true;
    subscriptions.forEach(join);
    publishInfo();
  },
  redeliverLatest(conversationId: string) {
    const latest = latestMockMessage(conversationId);
    if (!latest) return;
    deliver({ type: "message", message: latest });
    deliver({ type: "message", message: latest });
  },
};
