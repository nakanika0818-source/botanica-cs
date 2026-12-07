/**
 * 顧客チャットの Supabase Realtime（docs/chat-api.md 1.5）。
 *
 * - ブラウザの Supabase クライアント（Publishable key と、Cookie にある匿名ログインのセッション）をそのまま使う。
 *   Secret key は使わない。Realtime にも RLS がかかるので、本人の会話のイベントだけが届く。
 * - 表示中の会話IDに絞って購読する
 *   - messages の INSERT（conversation_id=eq.{id}）: 担当者の返信など
 *   - conversations の UPDATE（id=eq.{id}）: 担当者対応中・対応完了などの状態
 * - Realtime は表示の更新だけに使う。送信や状態の変更は API を通す。
 * - 接続が切れると supabase-js が自動で再接続し、購読が有効に戻るたびに SUBSCRIBED が届く。
 *   そのたびに onConnected を呼び、画面に履歴を読み直してもらう（切れている間のメッセージを取りこぼさない）。
 */
import type { RealtimeChannel } from "@supabase/supabase-js";
import { toConversation, toMessage } from "@/lib/realtime-rows";
import { getBrowserSupabase } from "@/lib/supabase/browser";
import type { ChatRealtimeSource } from "./chat-client";

export function createSupabaseRealtime(): ChatRealtimeSource {
  return {
    subscribe(conversationId, handlers) {
      let stopped = false;
      let channel: RealtimeChannel | null = null;

      const start = async () => {
        let supabase;
        try {
          supabase = getBrowserSupabase();
          // 会話の作成時にサーバーが Cookie に入れた匿名ログインのセッションを、Realtime の認証に使う
          await supabase.realtime.setAuth();
        } catch {
          if (!stopped) handlers.onDisconnected();
          return;
        }
        if (stopped) return;

        channel = supabase
          .channel(`customer-chat:${conversationId}`)
          .on(
            "postgres_changes",
            { event: "INSERT", schema: "public", table: "messages", filter: `conversation_id=eq.${conversationId}` },
            (payload) => {
              const message = toMessage(payload.new);
              if (message && message.conversation_id === conversationId) handlers.onEvent({ type: "message", message });
            },
          )
          .on(
            "postgres_changes",
            { event: "UPDATE", schema: "public", table: "conversations", filter: `id=eq.${conversationId}` },
            (payload) => {
              const conversation = toConversation(payload.new);
              if (conversation && conversation.id === conversationId) {
                handlers.onEvent({ type: "conversation", conversation });
              }
            },
          )
          .subscribe((status) => {
            if (stopped) return;
            if (status === "SUBSCRIBED") handlers.onConnected();
            else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
              handlers.onDisconnected();
            }
          });
      };
      void start();

      return () => {
        stopped = true;
        if (channel) void getBrowserSupabase().removeChannel(channel);
      };
    },
  };
}
