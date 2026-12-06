/**
 * 担当者画面を開いた人が、登録済みの担当者かをサーバー側で確かめる（docs/chat-api.md 1.3）。
 * - Cookie のセッションを getUser() で Supabase に確かめる（改ざんされていないこと）
 * - 匿名ユーザーでなく、operators に本人の行があること（本人のセッションで読み、RLS に従う）
 * 画面の表示を切り替えるための確認で、各APIもリクエストごとに同じ確認を行う。
 */
import "server-only";
import { connection } from "next/server";
import { isOperator } from "@/lib/chat/read-conversations";
import { createSessionChatReader } from "@/lib/chat/session-reader";
import { SupabaseConfigError } from "@/lib/supabase/admin";
import { getSessionContext } from "@/lib/supabase/server";

export type OperatorSession =
  | { kind: "signed_out" }
  | { kind: "not_operator"; email: string | null }
  | { kind: "operator"; operator: { id: string; email: string | null } }
  | { kind: "config_error"; message: string };

export async function getOperatorSession(): Promise<OperatorSession> {
  // 設定の確認より先に、リクエストを待つ。設定がないままビルドしたときに、
  // 「設定を確認してください」の表示が静的なページとして固定されないようにする
  await connection();
  let context: Awaited<ReturnType<typeof getSessionContext>>;
  try {
    context = await getSessionContext();
  } catch (error) {
    // 設定の誤りは画面に出す（値そのものはメッセージに含まれない）。それ以外の障害は上に返す
    if (error instanceof SupabaseConfigError) return { kind: "config_error", message: error.message };
    throw error;
  }
  const { supabase, user } = context;
  if (!user) return { kind: "signed_out" };

  const email = user.email ?? null;
  if (!(await isOperator(createSessionChatReader(supabase), user))) return { kind: "not_operator", email };
  return { kind: "operator", operator: { id: user.id, email } };
}
