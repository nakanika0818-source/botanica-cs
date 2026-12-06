/**
 * ブラウザで使う Supabase クライアント（docs/chat-api.md 1.2）。
 * ログインしたセッションは @supabase/ssr の形式で Cookie に保存され、API（サーバー）はその Cookie を読む。
 * Realtime もこのクライアントをそのまま使う。
 *
 * ブラウザに出してよい値だけを使う（NEXT_PUBLIC_SUPABASE_URL と Publishable key）。
 * Secret key（SUPABASE_SECRET_KEY）はここでは読まない。誤って Secret key が入っていたら使わずにエラーにする。
 */
import { createBrowserClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";

export class BrowserSupabaseConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BrowserSupabaseConfigError";
  }
}

let client: SupabaseClient | null = null;

export function getBrowserSupabase(): SupabaseClient {
  if (client) return client;
  // NEXT_PUBLIC_ の値はビルド時に埋め込まれるため、process.env.名前 の形で直接書く
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim();
  if (!url || !publishableKey) {
    throw new BrowserSupabaseConfigError("Supabase の接続設定（NEXT_PUBLIC_SUPABASE_URL など）がありません");
  }
  if (publishableKey.startsWith("sb_secret_")) {
    throw new BrowserSupabaseConfigError("ブラウザ用の設定に Secret key が入っています。Publishable key を設定してください");
  }
  client = createBrowserClient(url, publishableKey);
  return client;
}
