/**
 * 顧客が ai_handling の会話に送ったメッセージに対する、AIの返信と引き継ぎ判定。
 * API（POST /api/conversations, POST /api/conversations/{id}/messages）から呼ぶ想定。
 *
 * 呼び出し側（次の工程）でやること:
 * - content を messages に sender_type "ai"、sender_id null で保存する
 * - handoff が true なら、conversations.status を waiting_operator に変える
 *   （担当者の対応時間外でも同じ。返信文だけが「翌営業日に担当者が確認します」の案内になる）
 * - category を conversations.category に入れる（null なら変えない）
 * - FaqUnavailableError などで返信を作れなかったら、AIの返信を保存せず 503 ai_reply_failed を返す
 *   （顧客メッセージは保存済み。会話は ai_handling のまま。画面は自動で送り直さない。docs/chat-api.md 3.4・4.1）
 */
import "server-only";
import { isWithinOperatorHours } from "./business-hours";
import { FaqUnavailableError, type FaqEntry } from "./faq";
import { fetchFaqs } from "./faq-source";
import { createReplyGenerator } from "./claude-reply-generator";
import type { ReplyGenerator } from "./reply-generator";
import { triageMessage, type TriageResult } from "./triage";

export interface AiReplyResult {
  /** AIの返信文（messages.content にそのまま入れる） */
  content: string;
  /** true なら担当者に引き継ぐ（status を waiting_operator にする） */
  handoff: boolean;
  /** 問い合わせの分類（FAQのカテゴリ）。決められないときは null */
  category: string | null;
  /** 判定の詳細（ログや確認用。DBには保存しない） */
  triage: TriageResult;
}

export interface AiReplyOptions {
  /** faq_number 順のFAQ。省略すると Supabase の public.faqs から取得する */
  faqs?: FaqEntry[];
  /** 返信文の作り方。省略すると環境変数で決める（Claude の設定がなければ定型文） */
  generator?: ReplyGenerator;
  /** 現在時刻（担当者の対応時間の判定に使う）。省略するとサーバーの現在時刻。テストで時刻を固定するときに渡す */
  now?: Date;
}

let defaultGenerator: ReplyGenerator | null = null;

export async function createAiReply(
  customerMessage: string,
  { faqs, generator = (defaultGenerator ??= createReplyGenerator()), now = new Date() }: AiReplyOptions = {},
): Promise<AiReplyResult> {
  // FAQが取れない・空のときは、判定も返信もせずにエラーにする（推測で答えない）
  const faqList = faqs ?? (await fetchFaqs());
  if (faqList.length === 0) throw new FaqUnavailableError("FAQが登録されていません");

  const message = customerMessage.trim();
  const triage = triageMessage(message, faqList);
  // 対応時間外でも判定（FAQ回答 / 引き継ぎ / 対象外）は変えない。引き継ぎの案内だけを時間外用にする
  const afterHours = !isWithinOperatorHours(now);
  const content = (await generator.generate({ customerMessage: message, triage, afterHours })).trim();
  if (content === "") throw new Error("AIの返信が空です");

  return { content, handoff: triage.kind === "handoff", category: categoryOf(triage, message), triage };
}

/**
 * 会話の分類。FAQで案内したときはそのFAQのカテゴリ。引き継ぎのときは理由から決め、
 * 決められなければ null（あいまいなFAQの一致からは決めない）。
 */
function categoryOf(triage: TriageResult, message: string): string | null {
  if (triage.kind === "faq_answer") return triage.faq.category;
  if (triage.kind !== "handoff") return null;
  switch (triage.reason) {
    case "return_request":
    case "product_issue":
      return "返品";
    case "inventory_quantity":
      return "在庫";
    case "order_specific":
      return /届|配送|発送|配達|追跡/.test(message) ? "配送" : null;
    default:
      return null;
  }
}
