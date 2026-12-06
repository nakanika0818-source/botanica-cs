/**
 * POST /api/operator/conversations/{id}/start（docs/chat-api.md 3.5）
 * 担当者待ち（waiting_operator）の会話を、ログイン中の担当者が対応開始する。本文はいらない（担当者IDも送らない）。
 */
import { unstable_rethrow } from "next/navigation";
import { NextResponse, type NextRequest } from "next/server";
import type { ApiError, ApiErrorCode } from "@/lib/chat-types";
import { startOperatorConversation } from "@/lib/chat/operator-actions";
import { createSessionChatReader } from "@/lib/chat/session-reader";
import { createSupabaseChatStore } from "@/lib/chat/store";
import { createAdminClient } from "@/lib/supabase/admin";
import { getSessionContext } from "@/lib/supabase/server";

function errorJson(status: number, code: ApiErrorCode, message: string) {
  return NextResponse.json<ApiError>({ error: { code, message } }, { status });
}

export async function POST(
  _request: NextRequest,
  ctx: RouteContext<"/api/operator/conversations/[id]/start">,
) {
  try {
    const { supabase, user } = await getSessionContext();
    const { id } = await ctx.params;
    const result = await startOperatorConversation(
      createSupabaseChatStore(createAdminClient()),
      createSessionChatReader(supabase),
      user,
      id,
    );
    if (!result.ok) return errorJson(result.status, result.code, result.message);
    return NextResponse.json(result.body, { status: result.status });
  } catch (error) {
    unstable_rethrow(error);
    const e = error as { name?: string };
    console.error(`POST /api/operator/conversations/[id]/start: ${e?.name ?? "Error"}`);
    return errorJson(500, "internal_error", "サーバーでエラーが発生しました。時間をおいてもう一度お試しください");
  }
}
