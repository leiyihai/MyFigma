import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { core } from '../src/core/index.ts';
import type { RgbaImage } from '../src/core/types.ts';
import { readRgba } from './support/images.ts';

/** 20×20 的纯色底图。 */
function solid(width: number, height: number, rgb: [number, number, number]): RgbaImage {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    data[i * 4] = rgb[0];
    data[i * 4 + 1] = rgb[1];
    data[i * 4 + 2] = rgb[2];
    data[i * 4 + 3] = 255;
  }
  return { data, width, height };
}

function paintRect(
  image: RgbaImage,
  x0: number,
  y0: number,
  width: number,
  height: number,
  rgb: [number, number, number],
): void {
  for (let y = y0; y < y0 + height; y += 1) {
    for (let x = x0; x < x0 + width; x += 1) {
      if (x < 0 || x >= image.width || y < 0 || y >= image.height) continue;
      const offset = (y * image.width + x) * 4;
      image.data[offset] = rgb[0];
      image.data[offset + 1] = rgb[1];
      image.data[offset + 2] = rgb[2];
    }
  }
}

/** 整幅压暗：模拟"背景不是浅色"的源图，RGB 按比例缩，alpha 不变。 */
function darken(image: RgbaImage, factor: number): RgbaImage {
  const data = new Uint8Array(image.data);
  for (let offset = 0; offset < data.length; offset += 4) {
    data[offset] = Math.round(data[offset] * factor);
    data[offset + 1] = Math.round(data[offset + 1] * factor);
    data[offset + 2] = Math.round(data[offset + 2] * factor);
  }
  return { data, width: image.width, height: image.height };
}

/** 报告中所有字段：少一个、多一个都算契约变了。 */
const REPORT_FIELDS = [
  'autoProcessable',
  'background',
  'backgroundConsistency',
  'confidence',
  'edgeAnomaly',
  'foregroundRatio',
  'reason',
  'supported',
  'warnings',
];

test('报告：含置信度、估计背景色、前景占比、告警列表，字段形状固定', () => {
  const source = solid(20, 20, [255, 255, 255]);
  paintRect(source, 8, 8, 4, 4, [0, 0, 0]);

  const { report } = core(source, { erode: 0 });

  assert.deepEqual(Object.keys(report).sort(), REPORT_FIELDS, '报告字段就是这些，不多不少');
  assert.deepEqual(Object.keys(report.background).sort(), ['b', 'g', 'r'], '背景色是 RGB 三元组');
  assert.deepEqual(report.background, { r: 255, g: 255, b: 255 }, '白底应估出纯白背景');
  assert.equal(report.foregroundRatio, 16 / 400, '前景占比按 α>0 的像素算');
  assert.ok(
    report.confidence >= 0 && report.confidence <= 1,
    `置信度应在 0–1，实际 ${report.confidence}`,
  );
  assert.ok(
    report.backgroundConsistency >= 0 && report.backgroundConsistency <= 1,
    `一致性应在 0–1，实际 ${report.backgroundConsistency}`,
  );
  assert.ok(
    report.edgeAnomaly >= 0 && report.edgeAnomaly <= 1,
    `边缘异常度应在 0–1，实际 ${report.edgeAnomaly}`,
  );
  assert.equal(report.supported, true);
  assert.equal(report.autoProcessable, true);
  assert.equal(report.reason, null);
  assert.deepEqual(report.warnings, []);
});

test('降级：整幅压暗的深色背景 → 判不支持、给出原因、不再自动处理', () => {
  const source = solid(80, 80, [255, 255, 255]);
  paintRect(source, 30, 30, 20, 20, [30, 30, 30]);
  const dark = darken(source, 0.2);

  const { image, report } = core(dark);

  assert.equal(report.supported, false, '深色背景应判不支持');
  assert.equal(report.autoProcessable, false, '不支持就不可能自动处理');
  assert.ok(report.warnings.includes('background-too-dark'), `告警应含背景过暗：${report.warnings}`);
  assert.ok(report.reason !== null, '不支持必须给出原因');
  assert.match(report.reason, /200/, `原因要写清阈值，实际：${report.reason}`);
  assert.match(report.reason, /背景/, `原因要写清是背景的问题，实际：${report.reason}`);
  // 核心是纯函数，永远返回图像字节；"不产出成品"是命令行/插件的职责。
  assert.equal(image.width, dark.width);
});

test('降级：主体贴到画布边缘 → 仍然产出，但报告挂贴边告警', () => {
  // 白底 + 黑方块；方块左边伸出画布 3px，贴着 x=0 这一列。
  const source = solid(40, 40, [255, 255, 255]);
  paintRect(source, -3, 16, 11, 9, [0, 0, 0]);

  const { image, report } = core(source);

  assert.ok(report.warnings.includes('subject-touches-border'), `告警应含贴边：${report.warnings}`);
  assert.equal(report.supported, true, '贴边不是"不支持"，只是告警');
  assert.ok(
    report.autoProcessable,
    `只贴一点点边时仍应可自动处理，实际 confidence=${report.confidence}`,
  );
  let opaque = 0;
  for (let pixel = 0; pixel < image.width * image.height; pixel += 1) {
    if (image.data[pixel * 4 + 3] > 0) opaque += 1;
  }
  assert.ok(opaque > 0, '贴边图仍必须产出成品（有前景像素）');
});

test('零误杀：7 张黄金语料全部判为可自动处理，含四边只有窄白边的 Image 331', async () => {
  const sourceDir = fileURLToPath(new URL('../fixtures/corpus/原图', import.meta.url));
  const files = (await readdir(sourceDir)).filter((file) => file.toLowerCase().endsWith('.png')).sort();
  assert.equal(files.length, 7, `语料应有 7 张原图，实际 ${files.length} 张`);

  for (const file of files) {
    const source = await readRgba(path.join(sourceDir, file));
    const { report } = core(source);

    assert.equal(report.supported, true, `${file}：不应被判不支持（背景是浅色）`);
    assert.ok(
      report.autoProcessable,
      `${file}：应判为可自动处理，实际 confidence=${report.confidence.toFixed(4)}`,
    );
    assert.ok(
      report.confidence >= 0.9,
      `${file}：置信度应 ≥ 0.9，实际 ${report.confidence.toFixed(4)}`,
    );
  }
});
