/**
 * FAQの型と、取得した行の検証。
 * FAQの内容は Supabase の public.faqs だけを根拠にし、コードの中で回答文を作り足さない。
 * 取得は faq-source.ts（サーバー専用）で行う。
 */

/** public.faqs の1行のうち、回答に使う列（プロパティ名は列名と同じ） */
export interface FaqEntry {
  faq_number: number;
  /** 在庫 / 配送 / 返品 / 商品質問 / その他 */
  category: string;
  question: string;
  answer: string;
}

/** FAQが取得できない、または空のときのエラー。このときは回答を作らない */
export class FaqUnavailableError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "FaqUnavailableError";
  }
}

function isNonBlankString(v: unknown): v is string {
  return typeof v === "string" && v.trim() !== "";
}

/**
 * 取得した行を検証し、faq_number の小さい順に並べて返す。
 * 0件、形の違う行、faq_number の重複があれば FaqUnavailableError を投げる。
 */
export function toFaqEntries(rows: unknown): FaqEntry[] {
  if (!Array.isArray(rows)) throw new FaqUnavailableError("FAQの取得結果が配列ではありません");
  if (rows.length === 0) throw new FaqUnavailableError("FAQが登録されていません");

  const seen = new Set<number>();
  const entries = rows.map((row: unknown, i): FaqEntry => {
    const r = (row ?? {}) as Record<string, unknown>;
    const n = r.faq_number;
    if (
      typeof n !== "number" ||
      !Number.isInteger(n) ||
      n <= 0 ||
      !isNonBlankString(r.category) ||
      !isNonBlankString(r.question) ||
      !isNonBlankString(r.answer)
    ) {
      throw new FaqUnavailableError(`FAQの${i + 1}件目の形が正しくありません`);
    }
    if (seen.has(n)) throw new FaqUnavailableError(`faq_number ${n} が重複しています`);
    seen.add(n);
    return {
      faq_number: n,
      category: r.category.trim(),
      question: r.question.trim(),
      answer: r.answer.trim(),
    };
  });
  return entries.sort((a, b) => a.faq_number - b.faq_number);
}
