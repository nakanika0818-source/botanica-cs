/**
 * ブラウザと同じ Supabase Auth のセッション（Cookie）を読むサーバー用クライアント。サーバー専用。
 * 本人の確認は getUser() で行い、Supabase に問い合わせて改ざんされていないことを確かめる（docs/chat-api.md 1.2）。
 *
 * 環境変数（どちらもブラウザに出てよい値。Secret key は使わない）
 * - NEXT_PUBLIC_SUPABASE_URL: 顧客画面・担当者画面と同じプロジェクトURL
 * - NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: Publishable key（sb_publishable_...）
 * NEXT_PUBLIC_SUPABASE_URL は、サーバー用の SUPABASE_URL と同じプロジェクトでなければエラーにする。
 */
import "server-only";
import { createServerClient } from "@supabase/ssr";
import type { User } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { readAdminConfig, SupabaseConfigError } from "./admin";

export function readSessionConfig(env: NodeJS.ProcessEnv = process.env): {
  url: string;
  publishableKey: string;
} {
  const url = env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const publishableKey = env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim();
  if (!url) throw new SupabaseConfigError("NEXT_PUBLIC_SUPABASE_URL が設定されていません");
  if (!publishableKey) {
    throw new SupabaseConfigError("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY が設定されていません");
  }
  if (publishableKey.startsWith("sb_secret_")) {
    throw new SupabaseConfigError(
      "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY に Secret key が入っています。Publishable key を設定してください",
    );
  }
  let origin: string;
  try {
    origin = new URL(url).origin;
  } catch {
    throw new SupabaseConfigError("NEXT_PUBLIC_SUPABASE_URL がURLの形式ではありません");
  }
  if (origin !== readAdminConfig(env).url) {
    throw new SupabaseConfigError("NEXT_PUBLIC_SUPABASE_URL と SUPABASE_URL のプロジェクトが違います");
  }
  return { url: origin, publishableKey };
}

/** Cookie のセッションを検証し、ログイン中のユーザーを返す。セッションがない・無効なら null */
export async function getSessionUser(): Promise<User | null> {
  const { url, publishableKey } = readSessionConfig();
  const cookieStore = await cookies();
  const supabase = createServerClient(url, publishableKey, {
    cookies: {
      getAll: () => cookieStore.getAll(),
      // トークンが更新されたときは、Route Handler の応答で新しい Cookie を返す
      setAll: (cookiesToSet) => {
        for (const { name, value, options } of cookiesToSet) cookieStore.set(name, value, options);
      },
    },
  });
  const { data, error } = await supabase.auth.getUser();
  if (error) {
    // セッションがない・期限切れ・無効なトークンは「未ログイン」。Supabase 側の障害はエラーとして上に返す
    const status = (error as { status?: number }).status;
    if (error.name === "AuthSessionMissingError" || (status !== undefined && status >= 400 && status < 500)) {
      return null;
    }
    throw error;
  }
  return data.user ?? null;
}
