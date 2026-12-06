/**
 * POST /api/conversations/{id}/messages（docs/chat-api.md 3.4）
 * 今は顧客の送信だけを扱う。担当者の送信は次の工程で追加する（それまでは本人の会話でなければ 403）。
 */
import { NextResponse, type NextRequest } from "next/server";
import type { ApiError, ApiErrorCode } from "@/lib/chat-types";
import { parseSendMessageBody, sendCustomerMessage } from "@/lib/chat/customer-message";
import { createSupabaseChatStore } from "@/lib/chat/store";
import { createAdminClient } from "@/lib/supabase/admin";
import { getSessionUser } from "@/lib/supabase/server";
import { createAiReply } from "@/lib/support/ai-reply";

function errorJson(status: number, code: ApiErrorCode, message: string) {
  return NextResponse.json<ApiError>({ error: { code, message } }, { status });
}

export async function POST(
  request: NextRequest,
  ctx: RouteContext<"/api/conversations/[id]/messages">,
) {
  try {
    const user = await getSessionUser();
    if (!user) return errorJson(401, "unauthorized", "ログインしてください");

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return errorJson(400, "invalid_request", "リクエストの形式が正しくありません");
    }
    // sender_type・sender_id などが送られてきても使わない（本文の content だけを読む）
    const parsed = parseSendMessageBody(body);
    if (!parsed.ok) return errorJson(400, "invalid_request", parsed.message);

    const { id } = await ctx.params;
    const result = await sendCustomerMessage(
      createSupabaseChatStore(createAdminClient()),
      (content) => createAiReply(content),
      { userId: user.id, conversationId: id, content: parsed.content },
    );
    if (!result.ok) return errorJson(result.status, result.code, result.message);
    return NextResponse.json(result.body, { status: result.status });
  } catch (error) {
    const e = error as { name?: string };
    console.error(`POST /api/conversations/[id]/messages: ${e?.name ?? "Error"}`);
    return errorJson(500, "internal_error", "サーバーでエラーが発生しました。時間をおいてもう一度お試しください");
  }
}
