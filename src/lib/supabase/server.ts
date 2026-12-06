/**
 * ブラウザと同じ Supabase Auth のセッション（Cookie）を読むサーバー用クライアント。サーバー専用。
 * 本人の確認は getUser() で行い、Supabase に問い合わせて改ざんされていないことを確かめる（docs/chat-api.md 1.2）。
 * 会話の作成では、セッションがなければサーバーで匿名ログインし、発行されたセッションを Cookie で返す。
 *
 * 環境変数（どちらもブラウザに出てよい値。Secret key は使わない）
 * - NEXT_PUBLIC_SUPABASE_URL: 顧客画面・担当者画面と同じプロジェクトURL
 * - NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: Publishable key（sb_publishable_...）
 * NEXT_PUBLIC_SUPABASE_URL は、サーバー用の SUPABASE_URL と同じプロジェクトでなければエラーにする。
 */
import "server-only";
import { createServerClient } from "@supabase/ssr";
import type { SupabaseClient, User } from "@supabase/supabase-js";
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

/** Cookie を読み書きするセッション用クライアント。トークンの更新やログインで Cookie が変わると、Route Handler の応答に反映される */
async function createSessionClient(): Promise<SupabaseClient> {
  const { url, publishableKey } = readSessionConfig();
  const cookieStore = await cookies();
  return createServerClient(url, publishableKey, {
    cookies: {
      getAll: () => cookieStore.getAll(),
      setAll: (cookiesToSet) => {
        for (const { name, value, options } of cookiesToSet) cookieStore.set(name, value, options);
      },
    },
  });
}

/** getUser() で Supabase に確かめる。セッションがない・無効なら null、Supabase 側の障害は例外 */
async function verifyUser(supabase: SupabaseClient): Promise<User | null> {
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

/** Cookie のセッションを検証し、ログイン中のユーザーを返す。セッションがない・無効なら null */
export async function getSessionUser(): Promise<User | null> {
  return verifyUser(await createSessionClient());
}

/**
 * Cookie のセッションを検証し、ユーザーと、そのセッションのクライアントを返す。
 * クライアントでの読み取りには本人の権限（authenticated）と RLS がかかる。ユーザーがいなければ user は null
 */
export async function getSessionContext(): Promise<{ supabase: SupabaseClient; user: User | null }> {
  const supabase = await createSessionClient();
  return { supabase, user: await verifyUser(supabase) };
}

/** 匿名ログインに失敗したとき。status は Supabase Auth の HTTP ステータス（通信できなかったときは undefined） */
export class AnonymousSignInError extends Error {
  readonly status: number | undefined;
  constructor(status: number | undefined, options?: { cause?: unknown }) {
    super("匿名ログインに失敗しました", options);
    this.name = "AnonymousSignInError";
    this.status = status;
  }
}

/**
 * 有効なセッションがあればそのユーザーを返す。なければ匿名ログインし、発行されたセッションを Cookie に書く。
 * ログインに失敗したら AnonymousSignInError を投げる（呼び出し側は何も作らない）。
 */
export async function getOrSignInAnonymousUser(): Promise<{ user: User; signedIn: boolean }> {
  const supabase = await createSessionClient();
  const current = await verifyUser(supabase);
  if (current) return { user: current, signedIn: false };

  const { data, error } = await supabase.auth.signInAnonymously();
  if (error || !data.user || !data.session) {
    throw new AnonymousSignInError((error as { status?: number } | null)?.status, { cause: error });
  }
  return { user: data.user, signedIn: true };
}
