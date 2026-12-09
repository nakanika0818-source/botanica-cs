/**
 * 顧客メッセージの振り分け（FAQで案内 / 担当者へ引き継ぎ / 対象外）。
 * 料金のかかるAPIは使わず、決まったルールで判定する。判定はここで確定させ、
 * 文面を作る部分（reply-generator.ts）は判定を覆さない。
 */
import type { FaqEntry } from "./faq";

export type HandoffReason =
  | "human_requested" // 担当者・責任者と話したいと言われた
  | "order_specific" // 個別の注文・配送状況（注文番号、届かない など）
  | "return_request" // 個別の返品・交換・返金・キャンセルの依頼
  | "product_issue" // 個別対応が要る破損、漏れ・誤配送・肌トラブルなど
  | "inventory_quantity" // 在庫数（FAQからは答えられない）
  | "no_faq_match"; // サポートの質問だが、FAQで解決できない

export type TriageResult =
  /**
   * faqs: 答えに使うFAQ（質問の順。1件以上）。1つのメッセージに複数の質問があれば複数件になる。
   * faq は faqs[0]（会話の分類などに使う代表のFAQ）
   */
  | { kind: "faq_answer"; faq: FaqEntry; faqs: FaqEntry[]; score: number }
  | { kind: "handoff"; reason: HandoffReason; relatedFaq: FaqEntry | null }
  | { kind: "out_of_scope" };

/** ボタニカのサポートと無関係な話題（サポートの語が混ざっていても対象外にする） */
const OUT_OF_SCOPE_PATTERNS: RegExp[] = [
  /株価|株式|株主|投資|為替|仮想通貨|暗号資産|ビットコイン|上場|決算|配当/,
  /天気|天候|ニュース|スポーツ|試合|占い|宝くじ|選挙|政治/,
  /レシピ|料理の作り方|宿題|プログラミング|翻訳して/,
];

/** 担当者・責任者との対応を求めている（「責任者を出して」「上司に代わって」など） */
const HUMAN_REQUEST_PATTERN = /担当者|オペレーター|有人|人と話|人間と|電話で|責任者|上司|上長|上の(者|人)/;

/**
 * 届いた商品の破損。FAQ（質問文が破損の問い合わせのもの）の案内で答える。
 * 漏れ・不良品・誤配送・肌トラブルなどは、ここに含めず引き継ぎのままにする。
 */
const DAMAGE_PATTERN = /破損|壊れ|割れ|ひび|欠け|潰れ|つぶれ/;

/**
 * 破損の申告でも、FAQの一般的な案内では済まない個別の対応（引き継ぐ）。
 * 期限（到着後8日）を過ぎている、賠償などFAQにない対応を求めている、注文を特定して処理を求めている、
 * ほかの商品トラブル（漏れ・誤配送・不足・肌トラブル）や未着も重なっている。
 */
const DAMAGE_EXCEPTION_PATTERN =
  /(期限|期間|8日).{0,6}(過ぎ|経過|超え|切れ)|\d+(週間|ヶ月|か月|カ月|ヵ月)|[一二三四五六数]+(週間|ヶ月|か月|カ月|ヵ月)|先月|去年|昨年|賠償|補償|慰謝料|弁償|注文番号|注文id|受注番号|\d{5,}|漏れ|不良品|汚れ|間違|違う商品|足りな|入っていな|肌荒れ|かぶれ|赤み|かゆみ|痒み|湿疹|届いていな|届かな|まだ届/;

/** 「10日前に届いた」のように、到着から8日を超えた日数が書かれている */
function mentionsDaysPastLimit(text: string): boolean {
  for (const m of text.matchAll(/(\d+)日(前|経|た|以上)/g)) {
    if (Number(m[1]) > 8) return true;
  }
  return false;
}

/** 担当者への引き継ぎが必要な依頼（FAQの一般的な案内では解決できないもの） */
const HANDOFF_PATTERNS: { reason: HandoffReason; pattern: RegExp }[] = [
  { reason: "human_requested", pattern: HUMAN_REQUEST_PATTERN },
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

/** カタカナ語は、一方がもう一方を含めば同じ語とみなす（ローション ⊂ ボタニカローション） */
function hasKatakana(t: Tokens, w: string): boolean {
  return t.katakana.some((v) => v.includes(w) || w.includes(v));
}

/** 重なる語の重みの合計（weight を省くと、重なる語の数） */
function countShared(a: Tokens, b: Tokens, weight: (token: string) => number = () => 1): number {
  let n = 0;
  for (const g of a.bigrams) if (b.bigrams.has(g)) n += weight(g);
  for (const w of a.katakana) if (hasKatakana(b, w)) n += weight(w);
  return n;
}

/** FAQ1件分の語（質問文と回答文） */
interface FaqTokens {
  faq: FaqEntry;
  question: Tokens;
  answer: Tokens;
  all: Tokens;
}

function tokenizeFaqs(faqs: FaqEntry[]): FaqTokens[] {
  return faqs.map((faq) => ({
    faq,
    question: tokenize(faq.question),
    answer: tokenize(faq.answer),
    all: tokenize(`${faq.question}\n${faq.answer}`),
  }));
}

/**
 * 語の重み。多くのFAQに出てくる語（「商品」など）ほど軽く、少ないFAQにしか出てこない語（「送料」など）ほど重い。
 * 質問の具体的な意図を表す語を、どこにでも出てくる語より優先するため（log(1 + FAQ数 / その語を含むFAQ数)）。
 */
function tokenWeights(index: FaqTokens[]): (token: string) => number {
  const cache = new Map<string, number>();
  return (token) => {
    let w = cache.get(token);
    if (w === undefined) {
      const isKatakana = /^[\p{Script=Katakana}ー]+$/u.test(token);
      const df = index.filter((f) => (isKatakana ? hasKatakana(f.all, token) : f.all.bigrams.has(token))).length;
      w = Math.log(1 + index.length / Math.max(df, 1));
      cache.set(token, w);
    }
    return w;
  };
}

interface FaqScore {
  /** 重なる語の数による近さ（質問文の一致を回答文の一致の2倍に数える）。一致の強さの下限の判定に使う */
  score: number;
  /** 語の重みを付けた近さ（数え方は score と同じ）。FAQの順位を決めるのに使う */
  weighted: number;
  questionHits: number;
}

/** メッセージとFAQの近さ */
function scoreFaq(msg: Tokens, f: FaqTokens, weight: (token: string) => number): FaqScore {
  const questionHits = countShared(msg, f.question);
  return {
    score: questionHits * 2 + countShared(msg, f.answer),
    weighted: countShared(msg, f.question, weight) * 2 + countShared(msg, f.answer, weight),
    questionHits,
  };
}

/** 重み付きの近さの比較（小数の誤差は同点とみなす） */
const EPSILON = 1e-9;
function compareScores(a: FaqScore, b: FaqScore): number {
  if (Math.abs(a.weighted - b.weighted) > EPSILON) return b.weighted - a.weighted;
  return b.questionHits - a.questionHits;
}

/** 質問文と1つ以上の語が重なるFAQを、近い順に並べる（同点は faq_number の小さい順） */
function rankFaqs(msg: Tokens, index: FaqTokens[], weight: (token: string) => number) {
  return index
    .map((f) => ({ faq: f.faq, ...scoreFaq(msg, f, weight) }))
    .filter((m) => m.questionHits > 0)
    .sort(compareScores);
}

/** 質問文が破損の問い合わせのFAQ（複数あれば faq_number の小さいもの）。なければ null（そのときは引き継ぐ） */
function findDamageFaq(faqs: FaqEntry[]): FaqEntry | null {
  return faqs.find((faq) => DAMAGE_PATTERN.test(normalize(faq.question))) ?? null;
}

/** 最も近いFAQ。質問文と1つ以上の語が重なるものだけを候補にする */
export function findBestFaq(
  message: string,
  faqs: FaqEntry[],
): { faq: FaqEntry; score: number } | null {
  const index = tokenizeFaqs(faqs);
  const [best] = rankFaqs(tokenize(message), index, tokenWeights(index));
  return best ? { faq: best.faq, score: best.score } : null;
}

/** 質問の区切り（句点・疑問符・感嘆符・改行・読点、「それと」「それから」「および」） */
const QUESTION_SEPARATOR = /[。．.？?！!\n、,，]|それと|それから|および|及び/;

/** 区切った1つの質問について、FAQに採用する最低の近さ（質問文と1語＋回答文と1語の一致に当たる） */
const MIN_PART_SCORE = 3;

/**
 * メッセージを質問ごとに区切り、それぞれに当たるFAQを出てきた順に返す（同じFAQは1回だけ）。
 * 区切った部分の一致が弱い（MIN_PART_SCORE 未満）か、2番目のFAQと同点であいまいなときは、その部分は使わない。
 */
function findFaqsPerQuestion(message: string, faqs: FaqEntry[]): { faq: FaqEntry; score: number }[] {
  const index = tokenizeFaqs(faqs);
  const weight = tokenWeights(index);
  const found: { faq: FaqEntry; score: number }[] = [];
  for (const part of message.split(QUESTION_SEPARATOR)) {
    const [top, second] = rankFaqs(tokenize(part), index, weight);
    if (!top || top.score < MIN_PART_SCORE) continue;
    if (second && compareScores(top, second) === 0) continue;
    if (!found.some((m) => m.faq.faq_number === top.faq.faq_number)) {
      found.push({ faq: top.faq, score: top.score });
    }
  }
  return found;
}

export function triageMessage(message: string, faqs: FaqEntry[]): TriageResult {
  const text = normalize(message);
  if (text === "") return { kind: "out_of_scope" };

  if (OUT_OF_SCOPE_PATTERNS.some((p) => p.test(text))) {
    return { kind: "out_of_scope" };
  }

  const best = findBestFaq(message, faqs);

  // 破損の申告は、個別の対応が要らなければ破損のFAQで案内する（担当者の希望があれば引き継ぐ）
  if (
    DAMAGE_PATTERN.test(text) &&
    !HUMAN_REQUEST_PATTERN.test(text) &&
    !DAMAGE_EXCEPTION_PATTERN.test(text) &&
    !mentionsDaysPastLimit(text)
  ) {
    const damageFaq = findDamageFaq(faqs);
    if (damageFaq) {
      return {
        kind: "faq_answer",
        faq: damageFaq,
        faqs: [damageFaq],
        score: countShared(tokenize(message), tokenize(damageFaq.question)) * 2 +
          countShared(tokenize(message), tokenize(damageFaq.answer)),
      };
    }
  }

  const handoff = HANDOFF_PATTERNS.find(({ pattern }) => pattern.test(text));
  if (handoff) {
    return { kind: "handoff", reason: handoff.reason, relatedFaq: best?.faq ?? null };
  }

  // 1つのメッセージに複数の質問があり、それぞれ別のFAQに当たるなら、そのFAQすべてで答える
  const perQuestion = findFaqsPerQuestion(message, faqs);
  if (perQuestion.length >= 2) {
    return {
      kind: "faq_answer",
      faq: perQuestion[0].faq,
      faqs: perQuestion.map((m) => m.faq),
      score: Math.min(...perQuestion.map((m) => m.score)),
    };
  }

  if (best) return { kind: "faq_answer", faq: best.faq, faqs: [best.faq], score: best.score };

  if (SUPPORT_SCOPE_PATTERN.test(text)) {
    return { kind: "handoff", reason: "no_faq_match", relatedFaq: null };
  }
  return { kind: "out_of_scope" };
}
