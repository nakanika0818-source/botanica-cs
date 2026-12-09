/**
 * 担当者の対応時間（日本時間 10:00 以上 18:00 未満）の判定。サーバー側で使う。
 * 日本時間に夏時間はないので、UTC に9時間足して時・分を読む（サーバーのタイムゾーン設定に左右されない）。
 * 曜日・祝日は見ない（対応時間は毎日同じとする）。
 */

/** 対応開始（この時刻を含む） */
export const OPERATOR_HOURS_START_MINUTES = 10 * 60;
/** 対応終了（この時刻を含まない） */
export const OPERATOR_HOURS_END_MINUTES = 18 * 60;

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

/** 日本時間で、その日の0時からの分 */
function jstMinutesOfDay(at: Date): number {
  const jst = new Date(at.getTime() + JST_OFFSET_MS);
  return jst.getUTCHours() * 60 + jst.getUTCMinutes();
}

/** at が担当者の対応時間内か */
export function isWithinOperatorHours(at: Date): boolean {
  const minutes = jstMinutesOfDay(at);
  return minutes >= OPERATOR_HOURS_START_MINUTES && minutes < OPERATOR_HOURS_END_MINUTES;
}
