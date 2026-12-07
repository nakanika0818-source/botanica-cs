/**
 * 顧客チャット画面がどの窓口を使うか。NEXT_PUBLIC_CHAT_CLIENT（ビルド時に埋め込まれる）で選ぶ。
 * - "api"（既定）: 実際のAPI（/api/conversations）を呼び、Supabase Realtime で変更を受け取る
 * - "mock-api": 模擬通信。API接続と同じクライアントに、サーバーを再現する偽の fetch と模擬の Realtime を渡す
 * - "demo": 以前の仮データ。担当者の仮の返信と自動の状態切り替えを含む（画面の見た目の確認用）
 * API接続と模擬通信では、仮の担当者の返信や自動切り替えは使わない。
 */
import { createApiChatClient } from "./api-chat-client";
import type { CustomerChatClient } from "./chat-client";
import { mockApiFetch } from "./mock-api-fetch";
import { mockChatClient } from "./mock-chat-client";
import { mockRealtime } from "./mock-realtime";
import { createSupabaseRealtime } from "./supabase-realtime";

export type ChatClientMode = "api" | "mock-api" | "demo";

function readMode(): ChatClientMode {
  const value = process.env.NEXT_PUBLIC_CHAT_CLIENT;
  return value === "mock-api" || value === "demo" ? value : "api";
}

export const CHAT_CLIENT_MODE: ChatClientMode = readMode();

export const defaultChatClient: CustomerChatClient =
  CHAT_CLIENT_MODE === "demo"
    ? mockChatClient
    : CHAT_CLIENT_MODE === "mock-api"
      ? createApiChatClient(mockApiFetch, mockRealtime)
      : createApiChatClient(undefined, createSupabaseRealtime());
