/**
 * POST /api/conversations（docs/chat-api.md 3.1）
 * 有効なセッションがなければ匿名ログインし、発行されたセッションを Cookie で返す（cookies() で書いたものが応答に付く）。
 */
import { NextResponse, type NextRequest } from "next/server";
import type { ApiError, ApiErrorCode } from "@/lib/chat-types";
import { createCustomerConversation, parseCreateConversationBody } from "@/lib/chat/create-conversation";
import { createSupabaseChatStore } from "@/lib/chat/store";
import { createAdminClient } from "@/lib/supabase/admin";
import { AnonymousSignInError, getOrSignInAnonymousUser } from "@/lib/supabase/server";

function errorJson(status: number, code: ApiErrorCode, message: string) {
  return NextResponse.json<ApiError>({ error: { code, message } }, { status });
}

export async function POST(request: NextRequest) {
  try {
    // 本文を先に確かめ、不正なリクエストではログインも会話の作成もしない
    const text = await request.text();
    let body: unknown;
    if (text.trim() !== "") {
      try {
        body = JSON.parse(text);
      } catch {
        return errorJson(400, "invalid_request", "リクエストの形式が正しくありません");
      }
    }
    const parsed = parseCreateConversationBody(body);
    if (!parsed.ok) return errorJson(400, "invalid_request", parsed.message);

    let user;
    try {
      ({ user } = await getOrSignInAnonymousUser());
    } catch (error) {
      if (error instanceof AnonymousSignInError) {
        console.error(`POST /api/conversations: 匿名ログインに失敗しました (status ${error.status ?? "-"})`);
        if (error.status !== undefined && error.status >= 400 && error.status < 500) {
          return errorJson(401, "unauthorized", "ログインできませんでした。時間をおいてもう一度お試しください");
        }
      }
      throw error;
    }

    const result = await createCustomerConversation(createSupabaseChatStore(createAdminClient()), user);
    if (!result.ok) return errorJson(result.status, result.code, result.message);
    return NextResponse.json(result.body, { status: result.status });
  } catch (error) {
    const e = error as { name?: string };
    console.error(`POST /api/conversations: ${e?.name ?? "Error"}`);
    return errorJson(500, "internal_error", "サーバーでエラーが発生しました。時間をおいてもう一度お試しください");
  }
}
