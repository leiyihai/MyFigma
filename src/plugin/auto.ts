/**
 * 自动模式的编排：选层 → 读字节 → 解码 → 核心 → 编码 → 原地换 fill。
 *
 * 算法不在这里，Figma API 也不在这里：宿主与编解码都是注入进来的。
 * 因此同一个 `runAutoMode` 既跑在插件主线程（注入 Figma 宿主 + 消息编解码），
 * 也跑在 headless 测试里（注入假宿主 + sharp 编解码）。
 *
 * 失败隔离：任何一张图读不了/解不开/写不回都只记一笔跳过，整批继续——
 * 与命令行的"单个文件失败不中断整批"是同一条产品规则。
 */

import { core } from '../core/index.ts';
import type { CutoutOptions, RgbaImage } from '../core/types.ts';
import type { Codec, Host } from './contract.ts';
import {
  MAX_IMAGE_DIMENSION,
  decideOutcome,
  oversizeDetail,
  planSelection,
} from './plan.ts';
import type { AutoResult, SkipEntry } from './plan.ts';

export type AutoOptions = {
  /** 透传给核心的算法选项。插件自动模式用默认值（含默认收边 1）。 */
  cutout?: CutoutOptions;
};

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 跑一次自动模式。
 *
 * 只有核心判定"支持且置信度达标"的图层才编码写回；其余保持原 image fill 不动，
 * 分别进入 `kept`（低置信度/不支持）与 `skipped`（非图片、超限、失败）清单。
 */
export async function runAutoMode(
  host: Host,
  codec: Codec,
  options: AutoOptions = {},
): Promise<AutoResult> {
  const layers = await host.getSelection();
  const plan = planSelection(layers);
  const result: AutoResult = {
    applied: [],
    kept: [],
    skipped: [...plan.skipped],
  };

  for (const task of plan.tasks) {
    const skip = (reason: SkipEntry['reason'], detail: string): void => {
      result.skipped.push({
        layerId: task.layerId,
        layerName: task.layerName,
        reason,
        detail,
      });
    };

    let bytes: Uint8Array;
    try {
      bytes = await host.readImageBytes(task.imageHash);
    } catch (error) {
      skip('read-failed', message(error));
      continue;
    }

    let source: RgbaImage;
    try {
      source = await codec.decode(bytes);
    } catch (error) {
      skip('decode-failed', message(error));
      continue;
    }

    // Figma 的 4096 上限约束的是**图片资源像素尺寸**，图层 bbox 不参与判定
    // （1000px 图放大到 8000px 图层是正常用法）。这个值只有解码后才知道，
    // 所以计划阶段不拦，这里按 source.width/height 硬挡，且不许静默缩小。
    if (source.width > MAX_IMAGE_DIMENSION || source.height > MAX_IMAGE_DIMENSION) {
      skip('too-large', oversizeDetail(source.width, source.height));
      continue;
    }

    let cutout: ReturnType<typeof core>;
    try {
      cutout = core(source, options.cutout);
    } catch (error) {
      skip('process-failed', message(error));
      continue;
    }

    const decision = decideOutcome(cutout.report);
    if (decision.kind === 'keep') {
      result.kept.push({
        layerId: task.layerId,
        layerName: task.layerName,
        confidence: cutout.report.confidence,
        reason: decision.reason,
        detail: decision.detail,
      });
      continue;
    }

    let png: Uint8Array;
    try {
      png = await codec.encodePng(cutout.image);
    } catch (error) {
      skip('apply-failed', message(error));
      continue;
    }

    try {
      const newImageHash = await host.createImage(png);
      await host.replaceImageFill(task.layerId, task.paintIndex, newImageHash);
      result.applied.push({
        layerId: task.layerId,
        layerName: task.layerName,
        paintIndex: task.paintIndex,
        confidence: cutout.report.confidence,
        previousImageHash: task.imageHash,
        newImageHash,
      });
    } catch (error) {
      skip('apply-failed', message(error));
    }
  }

  return result;
}

/**
 * 一次性"还原本次"：把自动模式换过的 fill 全换回原 image hash。
 *
 * 这是插件面板上的按钮，不是撤销的替代品：Figma 里一次插件运行天然是一个撤销步，
 * Ctrl+Z 就能整体退回；这里只是让用户不离开插件也能回到原状。
 */
export async function restoreApplied(host: Host, result: AutoResult): Promise<void> {
  for (const entry of result.applied) {
    await host.replaceImageFill(entry.layerId, entry.paintIndex, entry.previousImageHash);
  }
}
