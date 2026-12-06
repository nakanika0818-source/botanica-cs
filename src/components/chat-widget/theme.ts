import type { CSSProperties } from "react";

/**
 * 顧客チャット画面の配色（仮）。
 * 正式なブランドカラーが届くまでは、深緑とアイボリーを使う。
 * 差し替えるときは、ここの値だけを変えればよい。
 */
export const brandThemeStyle = {
  "--bc-green": "#1f4a36", // 深緑（メイン）
  "--bc-green-dark": "#153325", // 深緑（押したとき）
  "--bc-green-soft": "#e1eadf", // 深緑の薄い色（AIの吹き出しなど）
  "--bc-ivory": "#f8f4e9", // アイボリー（背景）
  "--bc-ivory-dark": "#ece5d2", // アイボリーの濃い色（区切り線など）
  "--bc-ink": "#1d2a22", // 本文の文字色
  "--bc-muted": "#56645a", // 補足の文字色
  "--bc-amber": "#8a5a12", // 担当者待ちの表示
  "--bc-amber-soft": "#f6e7c8",
} as CSSProperties;
