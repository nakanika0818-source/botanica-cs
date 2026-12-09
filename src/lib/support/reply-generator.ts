/**
 * AIの返信文を作る部分。差し替えられるようにインターフェースにしている。
 * 今は料金のかかるAPIを呼ばない仮実装（TemplateReplyGenerator）を使う。
 *
 * 本物のLLMに差し替えるときの約束:
 * - 判定（triage）の結果は変えない。対象外・引き継ぎを、生成側でFAQ回答に変えない。
 * - faq_answer のときは、渡した FAQ（triage.faqs）の回答だけを根拠にする。在庫数や個別の配送状況を推測しない。
 *   複数のFAQが渡されたら、そのすべてに1つの返信で答える。
 */
import type { FaqEntry } from "./faq";
import type { TriageResult } from "./triage";

export interface ReplyGeneratorInput {
  /** 顧客のメッセージ（前後の空白を除いたもの） */
  customerMessage: string;
  triage: TriageResult;
  /** true なら担当者の対応時間外（引き継ぎの案内を時間外用にする。FAQ回答・対象外は変わらない） */
  afterHours?: boolean;
}

export interface ReplyGenerator {
  generate(input: ReplyGeneratorInput): Promise<string>;
}

export const HANDOFF_REPLY =
  "お問い合わせありがとうございます。こちらのご用件は担当者が確認いたしますので、担当者にお繋ぎします。少々お待ちください。";

/** 対応時間外の引き継ぎ案内。会話は waiting_operator で残り、担当者が次の営業日に確認する */
export const AFTER_HOURS_HANDOFF_REPLY =
  "お問い合わせありがとうございます。ただいま担当者の対応時間外（対応時間：日本時間 10:00〜18:00）のため、こちらのご用件は翌営業日に担当者が確認します。お手数ですが、担当者からのご連絡をお待ちください。";

export const OUT_OF_SCOPE_REPLY =
  "申し訳ございません。こちらのチャットでは、ボタニカの商品・ご注文・配送・返品などに関するお問い合わせのみご案内しております。そのほかのご質問にはお答えできかねますので、ご了承ください。";

/** 選ばれたFAQの回答原文（複数なら質問の順に、空行で区切ってすべて） */
export function faqOriginalAnswers(faqs: readonly FaqEntry[]): string {
  return faqs.map((faq) => faq.answer).join("\n\n");
}

/** FAQの回答をそのまま使う、定型文の仮実装 */
export class TemplateReplyGenerator implements ReplyGenerator {
  async generate({ triage, afterHours = false }: ReplyGeneratorInput): Promise<string> {
    switch (triage.kind) {
      case "faq_answer":
        return `${faqOriginalAnswers(triage.faqs)}\n\nほかにご不明な点があれば、お気軽にお尋ねください。`;
      case "handoff":
        return afterHours ? AFTER_HOURS_HANDOFF_REPLY : HANDOFF_REPLY;
      case "out_of_scope":
        return OUT_OF_SCOPE_REPLY;
    }
  }
}

/** FAQ回答のときはFAQの回答原文だけを返す（引き継ぎ・対象外は定型文）。結合テストなど、Claude を呼ばずに動かすとき用 */
export class FaqOriginalReplyGenerator implements ReplyGenerator {
  private readonly template = new TemplateReplyGenerator();
  async generate(input: ReplyGeneratorInput): Promise<string> {
    return input.triage.kind === "faq_answer"
      ? faqOriginalAnswers(input.triage.faqs)
      : this.template.generate(input);
  }
}
