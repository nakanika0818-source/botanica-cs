/**
 * 担当者画面の Supabase Realtime（docs/chat-api.md 1.5）。
 *
 * - ブラウザの Supabase クライアント（Publishable key と、Cookie にある担当者のログインセッション）をそのまま使う。
 *   Secret key は使わない。Realtime にも RLS がかかるので、届くのは担当者として読める行だけ（今の閲覧権限のまま）。
 * - 購読は2つに分ける
 *   - 一覧: conversations の INSERT（新しい会話）と UPDATE（担当者待ちへの引き継ぎ・対応開始・対応完了など）
 *   - 開いている会話: messages の INSERT（conversation_id=eq.{id}）。会話を切り替えたら前の購読をやめる
 * - Realtime は表示の更新だけに使う。返信や状態の変更は API を通す。
 * - 接続が切れると supabase-js が自動で再接続し、購読が有効に戻るたびに SUBSCRIBED が届く。
 *   そのたびに onConnected を呼び、画面に読み直してもらう（切れている間の変更を取りこぼさない）。
 */
import type { RealtimeChannel, RealtimePostgresChangesPayload } from "@supabase/supabase-js";
import type { Conversation, Message } from "@/lib/chat-types";
import { toConversation, toMessage } from "@/lib/realtime-rows";
import { getBrowserSupabase } from "@/lib/supabase/browser";

export interface SubscriptionStateHandlers {
  /** 購読が有効になった（初回と、切れたあとに再接続できたときのたび） */
  onConnected(): void;
  /** 接続が切れた（自動で再接続を試みる） */
  onDisconnected(): void;
}

type Row = Record<string, unknown>;
type Binding = {
  event: "INSERT" | "UPDATE";
  table: "conversations" | "messages";
  filter?: string;
  callback: (payload: RealtimePostgresChangesPayload<Row>) => void;
};

/** チャンネルを1つ開く。戻り値の関数で購読をやめる（何度呼んでもよい） */
function openChannel(name: string, bindings: Binding[], handlers: SubscriptionStateHandlers): () => void {
  let stopped = false;
  let channel: RealtimeChannel | null = null;

  const start = async () => {
    let supabase;
    try {
      supabase = getBrowserSupabase();
      // ログイン中の担当者のセッションを Realtime の認証に使う（RLS で担当者として扱われる）
      await supabase.realtime.setAuth();
    } catch {
      if (!stopped) handlers.onDisconnected();
      return;
    }
    if (stopped) return;

    // React の開発時の二重実行などで、解除中のチャンネルと名前がぶつからないようにする
    let next = supabase.channel(`${name}:${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`);
    for (const b of bindings) {
      next = next.on(
        "postgres_changes",
        { event: b.event, schema: "public", table: b.table, ...(b.filter ? { filter: b.filter } : {}) },
        (payload: RealtimePostgresChangesPayload<Row>) => {
          if (!stopped) b.callback(payload);
        },
      );
    }
    channel = next.subscribe((status) => {
      if (stopped) return;
      if (status === "SUBSCRIBED") handlers.onConnected();
      else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") handlers.onDisconnected();
    });
  };
  void start();

  return () => {
    if (stopped) return;
    stopped = true;
    if (channel) void getBrowserSupabase().removeChannel(channel);
    channel = null;
  };
}

/** 一覧の購読：会話の追加と変更 */
export function subscribeConversationList(
  handlers: SubscriptionStateHandlers & {
    onConversation(conversation: Conversation, event: "INSERT" | "UPDATE"): void;
  },
): () => void {
  const binding = (event: "INSERT" | "UPDATE"): Binding => ({
    event,
    table: "conversations",
    callback: (p) => {
      const conversation = toConversation(p.new);
      if (conversation) handlers.onConversation(conversation, event);
    },
  });
  return openChannel("operator-conversations", [binding("INSERT"), binding("UPDATE")], handlers);
}

/** 開いている会話の購読：その会話のメッセージの追加だけ */
export function subscribeConversationMessages(
  conversationId: string,
  handlers: SubscriptionStateHandlers & { onMessage(message: Message): void },
): () => void {
  return openChannel(
    "operator-messages",
    [
      {
        event: "INSERT",
        table: "messages",
        filter: `conversation_id=eq.${conversationId}`,
        callback: (p) => {
          const message = toMessage(p.new);
          if (message && message.conversation_id === conversationId) handlers.onMessage(message);
        },
      },
    ],
    handlers,
  );
}
