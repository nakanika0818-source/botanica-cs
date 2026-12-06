/**
 * service_role（Secret key）で Supabase に接続するクライアント。サーバー専用。
 * RLS を通らないので、使う側で権限の確認をしてから使う（docs/chat-api.md 1.4）。
 *
 * 環境変数（.env.local など。NEXT_PUBLIC_ を付けないこと）
 * - SUPABASE_URL: 案件4の Supabase プロジェクトのURL（https://<project-ref>.supabase.co）
 * - SUPABASE_SECRET_KEY: 案件4のプロジェクトの Secret key（sb_secret_...）
 */
import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export class SupabaseConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SupabaseConfigError";
  }
}

/** 環境変数を確認する。値はエラーメッセージに含めない */
export function readAdminConfig(env: NodeJS.ProcessEnv = process.env): {
  url: string;
  secretKey: string;
} {
  const url = env.SUPABASE_URL?.trim();
  const secretKey = env.SUPABASE_SECRET_KEY?.trim();
  if (!url) throw new SupabaseConfigError("SUPABASE_URL が設定されていません");
  if (!secretKey) throw new SupabaseConfigError("SUPABASE_SECRET_KEY が設定されていません");

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new SupabaseConfigError("SUPABASE_URL がURLの形式ではありません");
  }
  if (parsed.protocol !== "https:") {
    throw new SupabaseConfigError("SUPABASE_URL は https で指定してください");
  }
  if (secretKey.startsWith("sb_publishable_")) {
    throw new SupabaseConfigError(
      "SUPABASE_SECRET_KEY に Publishable key が入っています。Secret key を設定してください",
    );
  }
  return { url: parsed.origin, secretKey };
}

let client: SupabaseClient | null = null;

export function createAdminClient(): SupabaseClient {
  if (client) return client;
  const { url, secretKey } = readAdminConfig();
  client = createClient(url, secretKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  return client;
}
