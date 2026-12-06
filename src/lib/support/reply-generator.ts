/**
 * AIの返信文を作る部分。差し替えられるようにインターフェースにしている。
 * 今は料金のかかるAPIを呼ばない仮実装（TemplateReplyGenerator）を使う。
 *
 * 本物のLLMに差し替えるときの約束:
 * - 判定（triage）の結果は変えない。対象外・引き継ぎを、生成側でFAQ回答に変えない。
 * - faq_answer のときは、渡した FAQ の回答だけを根拠にする。在庫数や個別の配送状況を推測しない。
 */
import type { TriageResult } from "./triage";

export interface ReplyGeneratorInput {
  /** 顧客のメッセージ（前後の空白を除いたもの） */
  customerMessage: string;
  triage: TriageResult;
}

export interface ReplyGenerator {
  generate(input: ReplyGeneratorInput): Promise<string>;
}

export const HANDOFF_REPLY =
  "お問い合わせありがとうございます。こちらのご用件は担当者が確認いたしますので、担当者にお繋ぎします。少々お待ちください。";

export const OUT_OF_SCOPE_REPLY =
  "申し訳ございません。こちらのチャットでは、ボタニカの商品・ご注文・配送・返品などに関するお問い合わせのみご案内しております。そのほかのご質問にはお答えできかねますので、ご了承ください。";

/** FAQの回答をそのまま使う、定型文の仮実装 */
export class TemplateReplyGenerator implements ReplyGenerator {
  async generate({ triage }: ReplyGeneratorInput): Promise<string> {
    switch (triage.kind) {
      case "faq_answer":
        return `${triage.faq.answer}\n\nほかにご不明な点があれば、お気軽にお尋ねください。`;
      case "handoff":
        return HANDOFF_REPLY;
      case "out_of_scope":
        return OUT_OF_SCOPE_REPLY;
    }
  }
}

/** FAQ回答のときはFAQの回答原文だけを返す（引き継ぎ・対象外は定型文）。結合テストなど、Claude を呼ばずに動かすとき用 */
export class FaqOriginalReplyGenerator implements ReplyGenerator {
  private readonly template = new TemplateReplyGenerator();
  async generate(input: ReplyGeneratorInput): Promise<string> {
    return input.triage.kind === "faq_answer" ? input.triage.faq.answer : this.template.generate(input);
  }
}
