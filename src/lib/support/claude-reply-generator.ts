/**
 * Claude API で返信文を整える ReplyGenerator。サーバー専用。
 *
 * - Claude を呼ぶのは、判定が「FAQ回答（faq_answer）」のときだけ。
 *   引き継ぎ・対象外は既存の定型文（TemplateReplyGenerator）を返し、Claude は呼ばない。
 * - Claude に渡すのは、選ばれたFAQの質問と回答だけ。顧客の入力原文・注文番号などは送らない。
 * - 1つのメッセージに複数の質問があれば、選ばれたFAQ（triage.faqs）だけをすべて渡し、1つの返信にまとめてもらう。
 * - 失敗したとき（通信エラー、拒否、途中で切れた、空、FAQにない数字が入った、
 *   複数のFAQのどれかの案内が抜けた など）は、選ばれたFAQの回答原文をすべて返す。
 *
 * 環境変数（.env.local など。NEXT_PUBLIC_ を付けないこと）
 * - ANTHROPIC_API_KEY: Claude API のキー
 * - CLAUDE_MODEL: 使うモデル名（例: claude-opus-5-5）
 */
import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import type { FaqEntry } from "./faq";
import {
  FaqOriginalReplyGenerator,
  TemplateReplyGenerator,
  faqOriginalAnswers,
  type ReplyGenerator,
  type ReplyGeneratorInput,
} from "./reply-generator";

const SYSTEM_PROMPT = `あなたは、スキンケアブランド「ボタニカ」のカスタマーサポートの文面担当です。
渡されたFAQの回答を、お客様にそのままお送りできる丁寧な日本語の文章に整えてください。

守ること:
- 根拠は <faq_answer> の内容だけです。FAQにない条件・事実・数字・日付・金額・手続き・約束を書き足さないでください。
- FAQにある条件（期限、金額、対象、例外など）は省かず、意味を変えずにすべて残してください。
- 在庫数や個別の配送状況など、FAQから分からないことには触れないでください。
- 挨拶や締めの一文は短くしてかまいませんが、案内の内容は増やさないでください。
- <faq> が複数あるときは、お客様が1つのメッセージで複数の質問をしています。どのFAQの案内も省かずに、1つの返信にまとめてください。
- 出力は、お客様に送る本文だけにしてください。見出し、箇条書きの記号、注記、前置きは付けないでください。`;

export interface ClaudeReplyGeneratorOptions {
  client: Anthropic;
  model: string;
  /** 1回の呼び出しの待ち時間（ミリ秒）。チャットの応答を待たせすぎないための上限 */
  timeoutMs?: number;
}

export class ClaudeReplyGenerator implements ReplyGenerator {
  private readonly client: Anthropic;
  private readonly model: string;
  private readonly timeoutMs: number;
  private readonly template = new TemplateReplyGenerator();

  constructor({ client, model, timeoutMs = 30_000 }: ClaudeReplyGeneratorOptions) {
    this.client = client;
    this.model = model;
    this.timeoutMs = timeoutMs;
  }

  async generate(input: ReplyGeneratorInput): Promise<string> {
    // 引き継ぎ・対象外は定型文。Claude は呼ばない
    if (input.triage.kind !== "faq_answer") return this.template.generate(input);

    const faqs = input.triage.faqs;
    try {
      const text = await this.rewrite(faqs);
      if (text !== null) return text;
    } catch (error) {
      logFailure(error);
    }
    return faqOriginalAnswers(faqs); // 失敗時は選ばれたFAQの原文（複数ならすべて）
  }

  /** 選ばれたFAQの質問と回答だけを渡して整える。使えない応答なら null */
  private async rewrite(faqs: readonly FaqEntry[]): Promise<string | null> {
    const response = await this.client.messages.create(
      {
        model: this.model,
        max_tokens: 4096,
        output_config: { effort: "low" },
        system: SYSTEM_PROMPT,
        messages: [
          {
            role: "user",
            content: faqPrompt(faqs),
          },
        ],
      },
      { timeout: this.timeoutMs },
    );

    if (response.stop_reason !== "end_turn") {
      console.warn(`ClaudeReplyGenerator: stop_reason=${response.stop_reason} のためFAQ原文を使います`);
      return null;
    }
    const text = response.content
      .flatMap((block) => (block.type === "text" ? [block.text] : []))
      .join("")
      .trim();
    if (text === "") {
      console.warn("ClaudeReplyGenerator: 応答が空のためFAQ原文を使います");
      return null;
    }
    if (!keepsToFaqFacts(text, faqOriginalAnswers(faqs))) {
      console.warn("ClaudeReplyGenerator: FAQにない数字が含まれたためFAQ原文を使います");
      return null;
    }
    if (faqs.length > 1 && !coversEachFaq(text, faqs)) {
      console.warn("ClaudeReplyGenerator: 複数のFAQのうち案内が抜けたものがあるためFAQ原文を使います");
      return null;
    }
    return text;
  }
}

/** Claude に渡すFAQ。1件なら従来どおりの形、複数なら1件ずつ <faq> で囲む */
function faqPrompt(faqs: readonly FaqEntry[]): string {
  const one = (faq: FaqEntry) =>
    `<faq_question>${faq.question}</faq_question>\n<faq_answer>${faq.answer}</faq_answer>`;
  if (faqs.length === 1) return one(faqs[0]);
  return faqs.map((faq) => `<faq>\n${one(faq)}\n</faq>`).join("\n");
}

/** 文中の数字（全角・桁区切りをそろえる） */
function numbersIn(s: string): Set<string> {
  return new Set(s.normalize("NFKC").replace(/(\d),(?=\d{3})/g, "$1").match(/\d+(?:\.\d+)?/g) ?? []);
}

/** 応答に出てくる数字が、すべてFAQの回答にあるか（FAQにない金額・日数などを足していないかの最低限の確認） */
export function keepsToFaqFacts(reply: string, faqAnswer: string): boolean {
  const allowed = numbersIn(faqAnswer);
  for (const n of numbersIn(reply)) if (!allowed.has(n)) return false;
  return true;
}

/**
 * 複数のFAQで答えるとき、どのFAQの案内も抜けていないかの最低限の確認。
 * 回答に数字があるFAQは、その数字が応答に1つ以上出てくること（数字のないFAQは確かめられない）。
 */
export function coversEachFaq(reply: string, faqs: readonly FaqEntry[]): boolean {
  const replyNumbers = numbersIn(reply);
  return faqs.every((faq) => {
    const own = numbersIn(faq.answer);
    return own.size === 0 || [...own].some((n) => replyNumbers.has(n));
  });
}

/** 失敗の種類だけを記録する（FAQ本文やキーはログに出さない） */
function logFailure(error: unknown): void {
  if (error instanceof Anthropic.RateLimitError) {
    console.warn("ClaudeReplyGenerator: レート制限のためFAQ原文を使います");
  } else if (error instanceof Anthropic.AuthenticationError) {
    console.warn("ClaudeReplyGenerator: APIキーが無効なためFAQ原文を使います");
  } else if (error instanceof Anthropic.APIConnectionError) {
    console.warn("ClaudeReplyGenerator: 接続できない（またはタイムアウト）ためFAQ原文を使います");
  } else if (error instanceof Anthropic.APIError) {
    console.warn(`ClaudeReplyGenerator: APIエラー ${error.status} のためFAQ原文を使います`);
  } else {
    console.warn("ClaudeReplyGenerator: 予期しないエラーのためFAQ原文を使います", (error as Error)?.name);
  }
}

/**
 * 環境変数から返信の作り方を決める。
 * - AI_REPLY_MODE=faq_original なら、FAQの回答原文をそのまま返す（Claude は呼ばない。結合テスト用）
 * - ANTHROPIC_API_KEY と CLAUDE_MODEL の両方があれば Claude、どちらかがなければ定型文（Claude は呼ばない）
 * キーは明示的に渡し、ほかの認証情報（ローカルのログイン情報など）には頼らない。
 */
export function createReplyGenerator(env: NodeJS.ProcessEnv = process.env): ReplyGenerator {
  if (env.AI_REPLY_MODE?.trim() === "faq_original") return new FaqOriginalReplyGenerator();
  const apiKey = env.ANTHROPIC_API_KEY?.trim();
  const model = env.CLAUDE_MODEL?.trim();
  if (!apiKey || !model) return new TemplateReplyGenerator();
  return new ClaudeReplyGenerator({ client: new Anthropic({ apiKey }), model });
}
