/**
 * 批量编排（壳层）：扫描输入、逐张解码 → 核心 → 归置 → 写盘。
 *
 * 算法不在这里：这里只负责"一张图处理失败了整批还要不要继续"、
 * "产物该落在成品目录还是 `_review/`"、"哪张图要附调试图"。
 * 命名与归置的规则在 `layout.ts`（纯函数，有单测）；本文件只做文件系统那一半。
 */

import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

import sharp from 'sharp';

import { core } from '../core/index.ts';
import { MIN_AUTO_CONFIDENCE } from '../core/options.ts';
import type { CutoutOptions, CutoutReport, RgbaImage } from '../core/types.ts';
import { renderDebugImage } from './debug.ts';
import {
  DEBUG_SUFFIX,
  PRODUCT_SUFFIX,
  REVIEW_DIR,
  REVIEW_SUFFIX,
  planPlacement,
} from './layout.ts';
import type { BatchTally } from './layout.ts';
import { trimTransparent } from './trim.ts';
import { isSameFile } from '../io/paths.ts';

/** 批量选项。裁边默认值由壳决定：命令行批量默认裁，插件不裁。 */
export type BatchOptions = {
  /** 递归子目录，并按源目录结构落盘。 */
  recursive: boolean;
  /** 裁掉四周透明留白（命令行批量的默认值；插件传 false）。 */
  trim: boolean;
  /** 透传给核心的算法选项。 */
  cutout?: CutoutOptions;
};

/** 扫描到的一个输入文件：绝对路径用于读，相对路径用于算落点。 */
export type SourceFile = {
  absolute: string;
  relative: string;
};

export type BatchEntry =
  | {
      status: 'product';
      input: string;
      output: string;
      debug: null;
      reason: null;
      report: CutoutReport;
    }
  | {
      status: 'review';
      input: string;
      output: string;
      debug: string;
      reason: string;
      report: CutoutReport;
    }
  | {
      /** 没有成品：解码失败、路径冲突，或核心判不支持（此时 debug 有值）。 */
      status: 'skipped';
      input: string;
      output: null;
      debug: string | null;
      reason: string;
      report: null;
    };

export type BatchResult = {
  entries: BatchEntry[];
  tally: BatchTally;
};

/** 本工具自己产物的后缀：扫描时跳过，避免把上一轮输出当输入。 */
const GENERATED_SUFFIXES = [PRODUCT_SUFFIX, REVIEW_SUFFIX, DEBUG_SUFFIX];

function isGeneratedArtifact(name: string): boolean {
  const stem = name.replace(/\.[^.]+$/, '');
  return GENERATED_SUFFIXES.some((suffix) => stem.endsWith(suffix));
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 收集输入文件。
 *
 * 目录输入：只处理文件（不跟随符号链接目录），`--recursive` 才深入子目录。
 * 跳过隐藏项与 `_review/`（本工具的待复核目录），也跳过带 `__cutout` /
 * `__lowconf` / `__debug` 后缀的产物——原地批量时不会把上一轮输出再跑一遍。
 *
 * 输入根本身不存在/读不了属于致命错误，直接抛出（命令行映射成退出码 2）。
 */
export async function collectSources(inputRoot: string, recursive: boolean): Promise<SourceFile[]> {
  const rootStat = await stat(inputRoot);
  if (rootStat.isFile()) {
    return [{ absolute: path.resolve(inputRoot), relative: path.basename(inputRoot) }];
  }
  if (!rootStat.isDirectory()) {
    throw new Error(`输入既不是文件也不是目录：${inputRoot}`);
  }

  const sources: SourceFile[] = [];

  const walk = async (directory: string, relativeDirectory: string): Promise<void> => {
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;

      if (entry.isDirectory()) {
        if (!recursive) continue;
        if (entry.name === REVIEW_DIR) continue;
        await walk(
          path.join(directory, entry.name),
          relativeDirectory === '' ? entry.name : path.join(relativeDirectory, entry.name),
        );
        continue;
      }
      if (!entry.isFile()) continue;
      if (isGeneratedArtifact(entry.name)) continue;

      sources.push({
        absolute: path.join(directory, entry.name),
        relative:
          relativeDirectory === '' ? entry.name : path.join(relativeDirectory, entry.name),
      });
    }
  };

  await walk(inputRoot, '');
  return sources;
}

async function writePng(target: string, image: RgbaImage): Promise<void> {
  const png = await sharp(image.data, {
    raw: { width: image.width, height: image.height, channels: 4 },
  })
    .png({ compressionLevel: 9 })
    .toBuffer();
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, png);
}

/** 待复核的人话原因：不支持写核心给的原因，低置信度写清分数与门槛。 */
function reviewReason(report: CutoutReport): string {
  if (!report.supported) return report.reason ?? '背景不是浅色，无法自动处理';
  const confidence = Math.round(report.confidence * 100);
  const threshold = Math.round(MIN_AUTO_CONFIDENCE * 100);
  return `置信度 ${confidence}% 低于 ${threshold}%`;
}

/**
 * 处理一张图。
 *
 * 解码/读取失败只跳过这一张（整批继续）；写输出失败视为 IO 错误，向上抛。
 * 输出永远带后缀，且显式检查"目标就是输入"与"同批目标冲突"两道防线。
 */
async function processSource(
  source: SourceFile,
  outputRoot: string,
  options: BatchOptions,
  taken: Set<string>,
): Promise<BatchEntry> {
  const skippedEntry = (reason: string): BatchEntry => ({
    status: 'skipped',
    input: source.relative,
    output: null,
    debug: null,
    reason,
    report: null,
  });

  let sourceImage: RgbaImage;
  try {
    const inputBytes = await readFile(source.absolute);
    const decoded = await sharp(inputBytes, { failOn: 'error' })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    sourceImage = {
      data: new Uint8Array(decoded.data),
      width: decoded.info.width,
      height: decoded.info.height,
    };
  } catch (error) {
    return skippedEntry(`无法解码（不是可读图片）：${message(error)}`);
  }

  const { image, report } = core(sourceImage, options.cutout);
  const placement = planPlacement(source.relative, report);
  const outputAbsolute =
    placement.relativeOutput === null ? null : path.resolve(outputRoot, placement.relativeOutput);
  const debugAbsolute =
    placement.relativeDebug === null ? null : path.resolve(outputRoot, placement.relativeDebug);

  if (outputAbsolute !== null) {
    if (await isSameFile(outputAbsolute, source.absolute)) {
      return skippedEntry('输出与输入是同一个文件，拒绝覆盖');
    }
    if (taken.has(outputAbsolute)) {
      return skippedEntry('与本批另一张图的输出路径冲突，已跳过');
    }
    taken.add(outputAbsolute);
  }
  if (debugAbsolute !== null) {
    if (taken.has(debugAbsolute)) {
      return skippedEntry('与本批另一张图的调试图路径冲突，已跳过');
    }
    taken.add(debugAbsolute);
  }

  try {
    if (outputAbsolute !== null) {
      const delivered = options.trim ? trimTransparent(image) : image;
      await writePng(outputAbsolute, delivered);
    }
    if (debugAbsolute !== null) {
      // 调试图始终画在**未裁边**的图上：它要能直接叠回源图看（spec 的"叠在原图上"），
      // 也避免裁边后红色标记贴着图框、看不出问题在主体哪一侧。
      await writePng(debugAbsolute, renderDebugImage(image, report.background));
    }
  } catch (error) {
    throw new Error(
      `写输出失败（${placement.relativeOutput ?? placement.relativeDebug}）：${message(error)}`,
    );
  }

  if (placement.kind === 'product') {
    return {
      status: 'product',
      input: source.relative,
      output: placement.relativeOutput,
      debug: null,
      reason: null,
      report,
    };
  }

  // 低置信度与不支持都进清单，但只有低置信度有成品：不支持连 __lowconf 都不产出。
  if (placement.kind === 'review') {
    return {
      status: 'review',
      input: source.relative,
      output: placement.relativeOutput,
      debug: placement.relativeDebug,
      reason: reviewReason(report),
      report,
    };
  }

  return {
    status: 'skipped',
    input: source.relative,
    output: null,
    debug: placement.relativeDebug,
    reason: reviewReason(report),
    report: null,
  };
}

/** 跑一批：建输出根目录，逐张处理，返回逐条结果与计数。 */
export async function runBatch(
  sources: SourceFile[],
  outputRoot: string,
  options: BatchOptions,
): Promise<BatchResult> {
  await mkdir(outputRoot, { recursive: true });

  const entries: BatchEntry[] = [];
  const tally: BatchTally = { succeeded: 0, review: 0, skipped: 0 };
  const taken = new Set<string>();

  for (const source of sources) {
    const entry = await processSource(source, outputRoot, options, taken);
    entries.push(entry);
    if (entry.status === 'product') tally.succeeded += 1;
    else if (entry.status === 'review') tally.review += 1;
    else tally.skipped += 1;
  }

  return { entries, tally };
}
