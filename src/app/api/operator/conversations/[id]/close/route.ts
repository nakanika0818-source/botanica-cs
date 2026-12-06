/**
 * POST /api/operator/conversations/{id}/close（docs/chat-api.md 3.6）
 * 会話を対応完了（closed）にする。担当者対応中の会話は担当している本人だけ、AI対応中・担当者待ちはどの担当者でも。
 * 本文はいらない。完了した会話には、担当者の返信も顧客のメッセージも保存されない。
 */
import { unstable_rethrow } from "next/navigation";
import { NextResponse, type NextRequest } from "next/server";
import type { ApiError, ApiErrorCode } from "@/lib/chat-types";
import { closeOperatorConversation } from "@/lib/chat/operator-actions";
import { createSessionChatReader } from "@/lib/chat/session-reader";
import { createSupabaseChatStore } from "@/lib/chat/store";
import { createAdminClient } from "@/lib/supabase/admin";
import { getSessionContext } from "@/lib/supabase/server";

function errorJson(status: number, code: ApiErrorCode, message: string) {
  return NextResponse.json<ApiError>({ error: { code, message } }, { status });
}

export async function POST(
  _request: NextRequest,
  ctx: RouteContext<"/api/operator/conversations/[id]/close">,
) {
  try {
    const { supabase, user } = await getSessionContext();
    const { id } = await ctx.params;
    const result = await closeOperatorConversation(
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
    console.error(`POST /api/operator/conversations/[id]/close: ${e?.name ?? "Error"}`);
    return errorJson(500, "internal_error", "サーバーでエラーが発生しました。時間をおいてもう一度お試しください");
  }
}
