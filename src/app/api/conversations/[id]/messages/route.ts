/**
 * GET  /api/conversations/{id}/messages（docs/chat-api.md 3.3）: 会話の顧客本人か、登録済みの担当者が履歴を読む
 *   本人のセッションだけで読む（service_role は使わない）。読めない会話と存在しない会話は、どちらも 404
 * POST /api/conversations/{id}/messages（docs/chat-api.md 3.4）
 *   顧客と担当者の送信。どちらとして送るかは、セッションと operators からサーバーが決める（sendMessageFromSession）。
 *   担当者が送れるのは、本人が担当する operator_handling の会話だけ。
 */
import { unstable_rethrow } from "next/navigation";
import { NextResponse, type NextRequest } from "next/server";
import type { ApiError, ApiErrorCode } from "@/lib/chat-types";
import { parseSendMessageBody } from "@/lib/chat/customer-message";
import { sendMessageFromSession } from "@/lib/chat/operator-actions";
import { listConversationMessages } from "@/lib/chat/read-conversations";
import { createSessionChatReader } from "@/lib/chat/session-reader";
import { createSupabaseChatStore } from "@/lib/chat/store";
import { createAdminClient } from "@/lib/supabase/admin";
import { getSessionContext } from "@/lib/supabase/server";
import { createAiReply } from "@/lib/support/ai-reply";

/** 会話の中身を含むので、ブラウザや途中で保存させない */
const NO_STORE = { "Cache-Control": "private, no-store" };

function errorJson(status: number, code: ApiErrorCode, message: string) {
  return NextResponse.json<ApiError>({ error: { code, message } }, { status, headers: NO_STORE });
}

export async function GET(
  request: NextRequest,
  ctx: RouteContext<"/api/conversations/[id]/messages">,
) {
  try {
    // 読み取りは本人のセッションのクライアントで行い、RLS に従う
    const { supabase, user } = await getSessionContext();
    const { id } = await ctx.params;
    const result = await listConversationMessages(
      createSessionChatReader(supabase),
      user,
      id,
      request.nextUrl.searchParams.get("after"),
    );
    if (!result.ok) return errorJson(result.status, result.code, result.message);
    return NextResponse.json(result.body, { status: result.status, headers: NO_STORE });
  } catch (error) {
    // cookies() などが投げる Next.js 内部のエラー（ビルド時の事前レンダリングの打ち切りなど）は握りつぶさない
    unstable_rethrow(error);
    const e = error as { name?: string };
    console.error(`GET /api/conversations/[id]/messages: ${e?.name ?? "Error"}`);
    return errorJson(500, "internal_error", "サーバーでエラーが発生しました。時間をおいてもう一度お試しください");
  }
}

export async function POST(
  request: NextRequest,
  ctx: RouteContext<"/api/conversations/[id]/messages">,
) {
  try {
    const { supabase, user } = await getSessionContext();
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
    const result = await sendMessageFromSession(
      createSupabaseChatStore(createAdminClient()),
      createSessionChatReader(supabase),
      (content) => createAiReply(content),
      user,
      id,
      parsed.content,
    );
    if (!result.ok) return errorJson(result.status, result.code, result.message);
    return NextResponse.json(result.body, { status: result.status });
  } catch (error) {
    unstable_rethrow(error);
    const e = error as { name?: string };
    console.error(`POST /api/conversations/[id]/messages: ${e?.name ?? "Error"}`);
    return errorJson(500, "internal_error", "サーバーでエラーが発生しました。時間をおいてもう一度お試しください");
  }
}
