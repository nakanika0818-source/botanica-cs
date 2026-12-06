/**
 * GET /api/operator/conversations（docs/chat-api.md 3.2）
 * 匿名でなく operators に登録された担当者だけが、会話の一覧を読める。読み取りは本人のセッションで行い、RLS に従う。
 */
import { unstable_rethrow } from "next/navigation";
import { NextResponse, type NextRequest } from "next/server";
import type { ApiError, ApiErrorCode } from "@/lib/chat-types";
import { listOperatorConversations } from "@/lib/chat/read-conversations";
import { createSessionChatReader } from "@/lib/chat/session-reader";
import { getSessionContext } from "@/lib/supabase/server";

/** 会話の中身を含むので、ブラウザや途中で保存させない */
const NO_STORE = { "Cache-Control": "private, no-store" };

function errorJson(status: number, code: ApiErrorCode, message: string) {
  return NextResponse.json<ApiError>({ error: { code, message } }, { status, headers: NO_STORE });
}

export async function GET(request: NextRequest) {
  try {
    const { supabase, user } = await getSessionContext();
    const result = await listOperatorConversations(
      createSessionChatReader(supabase),
      user,
      request.nextUrl.searchParams.get("status"),
    );
    if (!result.ok) return errorJson(result.status, result.code, result.message);
    return NextResponse.json(result.body, { status: result.status, headers: NO_STORE });
  } catch (error) {
    // cookies() などが投げる Next.js 内部のエラー（ビルド時の事前レンダリングの打ち切りなど）は握りつぶさない
    unstable_rethrow(error);
    const e = error as { name?: string };
    console.error(`GET /api/operator/conversations: ${e?.name ?? "Error"}`);
    return errorJson(500, "internal_error", "サーバーでエラーが発生しました。時間をおいてもう一度お試しください");
  }
}
