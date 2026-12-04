import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { core } from '../src/core/index.ts';
import type { RgbaImage } from '../src/core/types.ts';
import { readRgba } from './support/images.ts';
import { alphaMae, assertMetric, bandStats, boundaryBand } from './support/metrics.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SOURCE_DIR = path.join(ROOT, 'fixtures/corpus/原图');
const NORMAL_DIR = path.join(ROOT, 'fixtures/corpus/正常图');

type Case = {
  file: string;
  source: RgbaImage;
  /** 「正常图」：这条流水线要逼近的答案。 */
  normal: RgbaImage;
  /** 默认参数（去污染开）的输出。 */
  output: RgbaImage;
  /** 关掉去污染的对照输出。 */
  plain: RgbaImage;
};

let cases: Case[] = [];

before(async () => {
  const files = (await readdir(SOURCE_DIR))
    .filter((file) => file.toLowerCase().endsWith('.png'))
    .sort();
  assert.equal(files.length, 7, `语料应有 7 张原图，实际 ${files.length} 张`);

  cases = [];
  for (const file of files) {
    const [source, normal] = await Promise.all([
      readRgba(path.join(SOURCE_DIR, file)),
      readRgba(path.join(NORMAL_DIR, file)),
    ]);
    cases.push({
      file,
      source,
      normal,
      output: core(source).image,
      plain: core(source, { decontaminate: false }).image,
    });
  }
});

test('黄金语料：去污染后每张图与「正常图」的 αMAE ≤ 0.04', () => {
  for (const { file, output, normal } of cases) {
    assertMetric(`αMAE（${file}）`, alphaMae(output, normal), { atMost: 0.04 });
  }
});

test('黄金语料：每张图的边界带亮像素占比不超过「正常图」的 2 倍', () => {
  for (const { file, output, normal } of cases) {
    const ours = bandStats(output, boundaryBand(output));
    const reference = bandStats(normal, boundaryBand(normal));

    assert.ok(ours.count > 0, `${file}：去污染后的输出没有可量的边界带`);
    assert.ok(reference.count > 0, `${file}：「正常图」没有可量的边界带`);
    assert.ok(
      ours.brightRatio <= reference.brightRatio * 2,
      `${file}：边界带亮像素占比 ${ours.brightRatio.toFixed(3)}，超过「正常图」` +
        `${reference.brightRatio.toFixed(3)} 的 2 倍`,
    );
  }
});

test('黄金语料：去污染确实把边界带的背景色反算掉了（同一蒙版，只差 RGB）', () => {
  for (const { file, output, plain } of cases) {
    const withDecontamination = bandStats(output, boundaryBand(output));
    const without = bandStats(plain, boundaryBand(plain));

    assert.ok(without.count > 0, `${file}：对照输出没有可量的边界带`);
    assert.ok(
      withDecontamination.luminance < without.luminance,
      `${file}：去污染后边界带亮度 ${withDecontamination.luminance.toFixed(1)} 没有低于对照的 ` +
        `${without.luminance.toFixed(1)}`,
    );
  }
});

test('黄金语料：α=255 且 8 邻域也全不透明的像素，RGB 与源图逐字节一致', () => {
  for (const { file, source, output } of cases) {
    const { width, height } = output;
    const alphaAt = (x: number, y: number): number => output.data[(y * width + x) * 4 + 3];
    let checked = 0;
    for (let y = 1; y < height - 1; y += 1) {
      for (let x = 1; x < width - 1; x += 1) {
        if (alphaAt(x, y) !== 255) continue;
        let interior = true;
        for (let dy = -1; dy <= 1 && interior; dy += 1) {
          for (let dx = -1; dx <= 1; dx += 1) {
            if (alphaAt(x + dx, y + dy) !== 255) {
              interior = false;
              break;
            }
          }
        }
        if (!interior) continue;
        checked += 1;
        const offset = (y * width + x) * 4;
        for (let channel = 0; channel < 3; channel += 1) {
          assert.equal(
            output.data[offset + channel],
            source.data[offset + channel],
            `${file}：像素 (${x},${y}) 的通道 ${channel} 被洗色了`,
          );
        }
      }
    }
    assert.ok(checked > 0, `${file}：应至少有若干远离边界的不透明像素`);
  }
});

test('黄金语料：输出尺寸与源图一致，且同一输入跑两次逐字节相同', () => {
  for (const { file, source, output } of cases) {
    assert.equal(output.width, source.width, `${file}：宽度应等于源图`);
    assert.equal(output.height, source.height, `${file}：高度应等于源图`);

    const again = core(source).image;
    assert.deepEqual(again.data, output.data, `${file}：同一输入两次输出应逐字节一致`);
  }
});
