/**
 * 错误值 → 人话。全仓只有这一份，避免每个壳各写一遍
 * `error instanceof Error ? error.message : String(error)`。
 */

/** 把任意 catch 到的值收成 `Error`：字符串、数字、对象都行。 */
export function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

/** 只取错误信息，用于拼进面板或终端的一行话。 */
export function message(error: unknown): string {
  return asError(error).message;
}
