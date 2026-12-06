/**
 * FAQ（教材 case4-faq.csv）の読み込み。サーバー側だけで使う。
 * FAQ の内容はCSVだけを根拠にし、コードの中で回答文を作り足さない。
 */
import { readFileSync } from "node:fs";
import path from "node:path";

export interface FaqEntry {
  /** CSV の「番号」 */
  id: number;
  /** CSV の「カテゴリ」（在庫 / 配送 / 返品 / 商品質問 / その他） */
  category: string;
  question: string;
  answer: string;
}

/** 既定のFAQファイル（プロジェクト直下の data/case4-faq.csv） */
export const DEFAULT_FAQ_PATH = path.join(process.cwd(), "data", "case4-faq.csv");

const EXPECTED_HEADER = ["番号", "カテゴリ", "質問", "回答"];

/** ダブルクォート（"" のエスケープ、セル内の改行・カンマ）に対応したCSVの読み取り */
function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  const src = text.replace(/^﻿/, "");

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  if (inQuotes) throw new Error("FAQ CSV: クォートが閉じられていません");
  if (cell !== "" || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

/** CSVの文字列を FaqEntry の配列にする。形式が想定と違えば例外を投げる */
export function parseFaqCsv(text: string): FaqEntry[] {
  const [header, ...body] = parseCsvRows(text);
  if (!header || EXPECTED_HEADER.some((h, i) => header[i]?.trim() !== h)) {
    throw new Error(`FAQ CSV: 見出しが ${EXPECTED_HEADER.join(",")} ではありません`);
  }
  return body.map((cols, idx) => {
    if (cols.length !== EXPECTED_HEADER.length) {
      throw new Error(`FAQ CSV: ${idx + 2}行目の列数が ${cols.length} です`);
    }
    const [id, category, question, answer] = cols.map((c) => c.trim());
    const num = Number(id);
    if (!Number.isInteger(num) || !category || !question || !answer) {
      throw new Error(`FAQ CSV: ${idx + 2}行目に空の項目か不正な番号があります`);
    }
    return { id: num, category, question, answer };
  });
}

let cache: { path: string; entries: FaqEntry[] } | null = null;

/** FAQを読み込む（同じパスは2回目からキャッシュを返す） */
export function loadFaq(filePath: string = DEFAULT_FAQ_PATH): FaqEntry[] {
  if (cache?.path === filePath) return cache.entries;
  const entries = parseFaqCsv(readFileSync(filePath, "utf8"));
  cache = { path: filePath, entries };
  return entries;
}
