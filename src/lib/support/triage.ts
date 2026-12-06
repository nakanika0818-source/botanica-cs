/**
 * 顧客メッセージの振り分け（FAQで案内 / 担当者へ引き継ぎ / 対象外）。
 * 料金のかかるAPIは使わず、決まったルールで判定する。判定はここで確定させ、
 * 文面を作る部分（reply-generator.ts）は判定を覆さない。
 */
import type { FaqEntry } from "./faq";

export type HandoffReason =
  | "human_requested" // 担当者と話したいと言われた
  | "order_specific" // 個別の注文・配送状況（注文番号、届かない など）
  | "return_request" // 個別の返品・交換・返金・キャンセルの依頼
  | "product_issue" // 破損・誤配送・肌トラブルなど
  | "inventory_quantity" // 在庫数（FAQからは答えられない）
  | "no_faq_match"; // サポートの質問だが、FAQで解決できない

export type TriageResult =
  | { kind: "faq_answer"; faq: FaqEntry; score: number }
  | { kind: "handoff"; reason: HandoffReason; relatedFaq: FaqEntry | null }
  | { kind: "out_of_scope" };

/** ボタニカのサポートと無関係な話題（サポートの語が混ざっていても対象外にする） */
const OUT_OF_SCOPE_PATTERNS: RegExp[] = [
  /株価|株式|株主|投資|為替|仮想通貨|暗号資産|ビットコイン|上場|決算|配当/,
  /天気|天候|ニュース|スポーツ|試合|占い|宝くじ|選挙|政治/,
  /レシピ|料理の作り方|宿題|プログラミング|翻訳して/,
];

/** 担当者への引き継ぎが必要な依頼（FAQの一般的な案内では解決できないもの） */
const HANDOFF_PATTERNS: { reason: HandoffReason; pattern: RegExp }[] = [
  { reason: "human_requested", pattern: /担当者|オペレーター|有人|人と話|人間と|電話で/ },
  {
    reason: "inventory_quantity",
    pattern: /在庫数|在庫.{0,8}(何個|何点|何本|いくつ|数量|残り)|残り.{0,4}(何|いくつ)|あと何(個|点|本)/,
  },
  {
    reason: "product_issue",
    pattern: /破損|壊れ|割れ|漏れ|不良品|汚れ|間違|違う商品|足りな|入っていな|肌荒れ|かぶれ|赤み|かゆみ|痒み|湿疹/,
  },
  {
    reason: "return_request",
    pattern:
      /(返品|交換|返金|キャンセル|取り消).{0,8}(したい|して(ほし|欲し|くださ|もら|いただ)|お願い|希望|できますか.*(注文|購入|届いた|買った))/,
  },
  {
    reason: "order_specific",
    pattern:
      /注文番号|注文ID|受注番号|\d{5,}|注文した|注文済み|購入した|買った|私の注文|届いた商品|届いていな|届かな|まだ届|届きません|発送されな|遅れて/,
  },
  {
    // 注文やアカウントの登録内容の変更（FAQにない個別の手続き）
    reason: "order_specific",
    pattern: /(住所|届け先|お届け先|送り先|配送先|注文内容|数量|メールアドレス|電話番号).{0,8}(変更|修正|訂正)/,
  },
];

/** ボタニカのサポート（商品・注文・アカウント）に関係する語 */
const SUPPORT_SCOPE_PATTERN =
  /ボタニカ|botanica|商品|注文|購入|返品|返金|交換|配送|発送|配達|届|送料|在庫|入荷|予約|ローション|化粧|成分|肌|使用期限|定期|解約|支払|決済|領収書|ポイント|ラッピング|ギフト|マイページ|会員|ログイン|パスワード|問い合わせ|キャンセル/i;

/** 文字の幅や大小をそろえ、空白を取る */
function normalize(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/\s+/g, "");
}

/** 漢字・英数字は2文字ずつ、カタカナは1語ずつ取り出す（ひらがなと記号は照合に使わない） */
const HAN_OR_ALNUM = /[\p{Script=Han}a-z0-9]/u;
const KATAKANA_WORD = /[\p{Script=Katakana}ー]{2,}/gu;

interface Tokens {
  bigrams: Set<string>;
  katakana: string[];
}

function tokenize(text: string): Tokens {
  const norm = normalize(text);
  const chars = Array.from(norm);
  const bigrams = new Set<string>();
  for (let i = 0; i < chars.length - 1; i++) {
    if (HAN_OR_ALNUM.test(chars[i]) && HAN_OR_ALNUM.test(chars[i + 1])) {
      bigrams.add(chars[i] + chars[i + 1]);
    }
  }
  return { bigrams, katakana: norm.match(KATAKANA_WORD) ?? [] };
}

/** 重なる語の数。カタカナ語は、一方がもう一方を含めば同じ語とみなす（ローション ⊂ ボタニカローション） */
function countShared(a: Tokens, b: Tokens): number {
  let n = 0;
  for (const g of a.bigrams) if (b.bigrams.has(g)) n++;
  for (const w of a.katakana) {
    if (b.katakana.some((v) => v.includes(w) || w.includes(v))) n++;
  }
  return n;
}

/** 最も近いFAQ。質問文と1つ以上の語が重なるものだけを候補にする */
export function findBestFaq(
  message: string,
  faqs: FaqEntry[],
): { faq: FaqEntry; score: number } | null {
  const msg = tokenize(message);
  let best: { faq: FaqEntry; score: number; questionHits: number } | null = null;
  for (const faq of faqs) {
    const questionHits = countShared(msg, tokenize(faq.question));
    if (questionHits === 0) continue;
    const answerHits = countShared(msg, tokenize(faq.answer));
    const score = questionHits * 2 + answerHits;
    if (
      !best ||
      score > best.score ||
      (score === best.score && questionHits > best.questionHits)
    ) {
      best = { faq, score, questionHits };
    }
  }
  return best && { faq: best.faq, score: best.score };
}

export function triageMessage(message: string, faqs: FaqEntry[]): TriageResult {
  const text = normalize(message);
  if (text === "") return { kind: "out_of_scope" };

  if (OUT_OF_SCOPE_PATTERNS.some((p) => p.test(text))) {
    return { kind: "out_of_scope" };
  }

  const best = findBestFaq(message, faqs);

  const handoff = HANDOFF_PATTERNS.find(({ pattern }) => pattern.test(text));
  if (handoff) {
    return { kind: "handoff", reason: handoff.reason, relatedFaq: best?.faq ?? null };
  }

  if (best) return { kind: "faq_answer", faq: best.faq, score: best.score };

  if (SUPPORT_SCOPE_PATTERN.test(text)) {
    return { kind: "handoff", reason: "no_faq_match", relatedFaq: null };
  }
  return { kind: "out_of_scope" };
}
