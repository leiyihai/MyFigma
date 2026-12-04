/**
 * 路径比较（壳层）：判断"输出会不会把输入覆盖掉"。
 *
 * 只比字符串不够：`./a.png` 与 `a.png`、大小写不同的写法、经由软链接目录的路径
 * 都指向同一个文件。这里统一先解析成真实路径再比，产物还不存在时比较
 * "父目录真实路径 + 文件名"，这样软链接目录也能对齐。
 *
 * 大小写折叠只在默认大小写不敏感的平台（Windows / macOS）上做：Linux 上
 * `A.png` 与 `a.png` 是两个文件，不能因为"可能像"就拒绝用户合法的输出路径。
 */

import { realpath } from 'node:fs/promises';
import path from 'node:path';

const CASE_INSENSITIVE = process.platform === 'win32' || process.platform === 'darwin';

/** 文件的真实身份：存在的文件走 realpath，不存在的产物用父目录的真实路径拼回来。 */
async function canonicalPath(target: string): Promise<string> {
  const absolute = path.resolve(target);
  try {
    return await realpath(absolute);
  } catch {
    try {
      const directory = await realpath(path.dirname(absolute));
      return path.join(directory, path.basename(absolute));
    } catch {
      return absolute;
    }
  }
}

function foldCase(value: string): string {
  return CASE_INSENSITIVE ? value.toLowerCase() : value;
}

/** 两个路径是否指向同一个文件（不要求它已经存在）。 */
export async function isSameFile(a: string, b: string): Promise<boolean> {
  const [left, right] = await Promise.all([canonicalPath(a), canonicalPath(b)]);
  return foldCase(left) === foldCase(right);
}
