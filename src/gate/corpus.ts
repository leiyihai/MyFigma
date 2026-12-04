import { createHash } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';

import type { CutoutOptions } from '../core/types.ts';

/**
 * 黄金语料的契约：一张期望选项表 + 一份哈希清单。
 *
 * 两者都是**数据**，不是代码：加一张图、换一张图都要人工确认，闸门自己绝不重写它们。
 * 闸门启动时先校验这份契约，任何缺失、改动、未登记都直接失败——绝不静默跳过一张图。
 */

/** 源图目录。语料里的目录名沿用调研时的称呼（见 spec「语料实测发现」）。 */
export const SOURCE_SUBDIR = '原图';
/** 「正常图」目录：这条流水线要逼近的答案。 */
export const NORMAL_SUBDIR = '正常图';
/** 「有白边翻车的」目录：只作历史参考，新的判据不拿它做比较（见 spec「禁用」那条）。 */
export const BAD_SUBDIR = '有白边翻车的';

/** 语料固定 7 张原图；少一张就说明语料被动了，不能假装跑完。 */
export const EXPECTED_CORPUS_SIZE = 7;

/** 每张图的期望选项；没写的键走核心默认值。 */
export const EXPECTATIONS_FILE = 'expected-options.json';
/** 每个语料文件的 sha256 清单，格式同 `sha256sum`：`<64 位十六进制>␠␠<相对路径>`。 */
export const MANIFEST_FILE = 'manifest.sha256';

/** 契约文件本身不是语料，扫描时排除。 */
const CONTRACT_FILES = new Set([EXPECTATIONS_FILE, MANIFEST_FILE]);

/** 语料契约有问题：给操作者看的错误，不是程序 bug。 */
export class CorpusError extends Error {}

/** 文件名 → 该图选项。空对象表示全部走默认值。 */
export type ExpectedOptionsTable = Record<string, CutoutOptions>;
/** 相对语料根目录的 posix 路径 → sha256（小写十六进制）。 */
export type CorpusManifest = Map<string, string>;

type CorpusContract = {
  expectations: ExpectedOptionsTable;
  manifest: CorpusManifest;
};

const NUMBER_OPTIONS: Record<string, { min: number; exclusiveMin?: boolean; integer?: boolean }> = {
  erode: { min: 0 },
  softness: { min: 0, exclusiveMin: true },
  tolerance: { min: 0 },
  ringWidth: { min: 1, integer: true },
};

const BOOLEAN_OPTIONS = new Set(['decontaminate']);

function parseOptions(file: string, raw: unknown): CutoutOptions {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new CorpusError(`期望表里 ${file} 的选项必须是对象，例如 {} 或 { "erode": 12 }`);
  }
  const options: CutoutOptions = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (BOOLEAN_OPTIONS.has(key)) {
      if (typeof value !== 'boolean') {
        throw new CorpusError(`期望表里 ${file} 的 ${key} 必须是布尔值，收到 ${JSON.stringify(value)}`);
      }
      options[key as 'decontaminate'] = value;
      continue;
    }
    const rule = NUMBER_OPTIONS[key];
    if (rule === undefined) {
      throw new CorpusError(
        `期望表里 ${file} 有核心不认识的选项 "${key}"（可用：${[...Object.keys(NUMBER_OPTIONS), ...BOOLEAN_OPTIONS].join('、')}）`,
      );
    }
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new CorpusError(`期望表里 ${file} 的 ${key} 必须是有限数值，收到 ${JSON.stringify(value)}`);
    }
    if (rule.exclusiveMin ? value <= rule.min : value < rule.min) {
      throw new CorpusError(`期望表里 ${file} 的 ${key} 必须${rule.exclusiveMin ? '大于' : '不小于'} ${rule.min}，收到 ${value}`);
    }
    if (rule.integer && !Number.isInteger(value)) {
      throw new CorpusError(`期望表里 ${file} 的 ${key} 必须是整数，收到 ${value}`);
    }
    options[key as keyof typeof NUMBER_OPTIONS] = value;
  }
  return options;
}

/**
 * 校验并归一化期望选项表。
 *
 * 只允许核心真正认识的选项键：拼错一个键名会让那张图悄悄走默认值，那是最难发现的回归。
 */
export function parseExpectedOptions(raw: unknown): ExpectedOptionsTable {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new CorpusError('期望表必须是以文件名为键的对象');
  }
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length === 0) {
    throw new CorpusError('期望表是空的：每张原图都要有一条（走默认值写 {}）');
  }
  const table: ExpectedOptionsTable = {};
  for (const [file, value] of entries) {
    if (file.trim() === '') throw new CorpusError('期望表里有空文件名');
    table[file] = parseOptions(file, value);
  }
  return table;
}

/** 解析 sha256 清单；空行与 `#` 注释忽略。 */
export function parseManifest(text: string): CorpusManifest {
  const manifest: CorpusManifest = new Map();
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (line === '' || line.startsWith('#')) continue;
    const match = /^([0-9a-f]{64}) {2}(.+)$/.exec(line);
    if (match === null) {
      throw new CorpusError(`语料清单第 ${index + 1} 行格式不对，应为 "<sha256>  <相对路径>"：${line}`);
    }
    const [, hash, file] = match;
    const normalized = file.replaceAll('\\', '/');
    if (manifest.has(normalized)) {
      throw new CorpusError(`语料清单里 ${normalized} 重复出现`);
    }
    manifest.set(normalized, hash);
  }
  if (manifest.size === 0) throw new CorpusError('语料清单是空的');
  return manifest;
}

/** 序列化成 sha256sum 格式（按路径排序，末尾带换行）。 */
export function formatManifest(manifest: CorpusManifest): string {
  const lines = [...manifest.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([file, hash]) => `${hash}  ${file}`);
  return `${lines.join('\n')}\n`;
}

export async function hashFile(file: string): Promise<string> {
  return createHash('sha256').update(await readFile(file)).digest('hex');
}

/** 递归列出语料目录下的所有文件（posix 相对路径），排除根目录的两份契约文件。 */
export async function listCorpusFiles(dir: string): Promise<string[]> {
  const files: string[] = [];
  async function walk(current: string, prefix: string): Promise<void> {
    const entries = await readdir(current, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const relative = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
      if (entry.isDirectory()) {
        await walk(path.join(current, entry.name), relative);
      } else if (entry.isFile() && !(prefix === '' && CONTRACT_FILES.has(entry.name))) {
        files.push(relative);
      }
    }
  }
  await walk(dir, '');
  return files;
}

/** 按当前磁盘内容生成清单；只能由人显式调用（`--print-manifest`），闸门不会自己写。 */
export async function buildManifest(dir: string): Promise<CorpusManifest> {
  const manifest: CorpusManifest = new Map();
  for (const file of await listCorpusFiles(dir)) {
    manifest.set(file, await hashFile(path.join(dir, ...file.split('/'))));
  }
  return manifest;
}

/** 读并校验两份契约文件本身（格式错误在这里就抛）。 */
export async function loadCorpusContract(dir: string): Promise<CorpusContract> {
  const expectationsPath = path.join(dir, EXPECTATIONS_FILE);
  const manifestPath = path.join(dir, MANIFEST_FILE);

  let expectationsText: string;
  let manifestText: string;
  try {
    [expectationsText, manifestText] = await Promise.all([
      readFile(expectationsPath, 'utf8'),
      readFile(manifestPath, 'utf8'),
    ]);
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).path ?? '';
    throw new CorpusError(`语料契约文件读不到：${missing}（语料缺失，拒绝跑闸门）`);
  }

  let raw: unknown;
  try {
    raw = JSON.parse(expectationsText);
  } catch (error) {
    throw new CorpusError(`期望选项表不是合法 JSON：${(error as Error).message}`);
  }

  return { expectations: parseExpectedOptions(raw), manifest: parseManifest(manifestText) };
}

/**
 * 校验语料与契约完全一致。返回"没通过的原因"；空数组才是可以跑闸门。
 *
 * 四类问题都当失败处理：文件没了、字节变了、多出没登记的文件、期望表漏了某张图。
 */
export async function verifyCorpus(input: {
  dir: string;
  expectations: ExpectedOptionsTable;
  manifest: CorpusManifest;
}): Promise<string[]> {
  const { dir, expectations, manifest } = input;
  try {
    const info = await stat(dir);
    if (!info.isDirectory()) return [`语料目录不是目录：${dir}`];
  } catch {
    return [`语料目录不存在：${dir}`];
  }

  const problems: string[] = [];
  const onDisk = await listCorpusFiles(dir);
  const onDiskSet = new Set(onDisk);

  const sources = onDisk.filter(
    (file) => file.startsWith(`${SOURCE_SUBDIR}/`) && file.toLowerCase().endsWith('.png'),
  );
  if (sources.length !== EXPECTED_CORPUS_SIZE) {
    problems.push(
      `语料应有 ${EXPECTED_CORPUS_SIZE} 张原图，实际 ${sources.length} 张（语料缺失或被动了，拒绝跑闸门）`,
    );
  }

  for (const [file, expected] of [...manifest.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (!onDiskSet.has(file)) {
      problems.push(`语料缺失：${file}（清单登记了它，但文件不在）`);
      continue;
    }
    const actual = await hashFile(path.join(dir, ...file.split('/')));
    if (actual !== expected) {
      problems.push(`语料被改动：${file}（清单 sha256 ${expected}，实际 ${actual}）`);
    }
  }

  for (const file of onDisk) {
    if (!manifest.has(file)) {
      problems.push(
        `语料未登记：${file}（新增或改名；确认无误后运行 npm run golden -- --print-manifest 更新清单）`,
      );
    }
  }

  const sourceSet = new Set(sources);
  for (const file of sources) {
    const name = file.slice(SOURCE_SUBDIR.length + 1);
    if (!(name in expectations)) {
      problems.push(`期望表缺少：${file}（每张原图都要有一条，走默认值写 {}）`);
    }
  }
  for (const file of Object.keys(expectations)) {
    if (!sourceSet.has(`${SOURCE_SUBDIR}/${file}`)) {
      problems.push(`期望表里有不存在的图：${file}`);
    }
  }

  return problems;
}
