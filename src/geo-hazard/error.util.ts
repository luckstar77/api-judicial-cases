/** 控制字元（含換行、Unicode 行／段落分隔與雙向文字控制）；上游原文可能夾帶，會偽造或打亂日誌 */
const CONTROL_CHARACTER_PATTERN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;
const CONTROL_CHARACTER_REPLACEMENT = ' ';
/** 錯誤訊息可能內插上游的值（最大可到整個回應），日誌與失敗紀錄只需要開頭 */
const MAX_DESCRIPTION_LENGTH = 500;
const TRUNCATION_MARKER = '…';
const HIGH_SURROGATE_MIN = 0xd800;
const HIGH_SURROGATE_MAX = 0xdbff;

function truncate(text: string): string {
  if (text.length <= MAX_DESCRIPTION_LENGTH) return text;
  let head = text.slice(0, MAX_DESCRIPTION_LENGTH - TRUNCATION_MARKER.length);
  // 不留下被切半的 surrogate pair，寫入資料庫時才不會變成無效字元
  const lastCode = head.charCodeAt(head.length - 1);
  if (lastCode >= HIGH_SURROGATE_MIN && lastCode <= HIGH_SURROGATE_MAX) head = head.slice(0, -1);
  return `${head}${TRUNCATION_MARKER}`;
}

/** 例外的文字描述，給日誌與同步失敗紀錄使用；所有上游內容都經過這裡才進日誌，所以在這裡統一清理 */
export function describeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return truncate(message).replace(CONTROL_CHARACTER_PATTERN, CONTROL_CHARACTER_REPLACEMENT);
}
