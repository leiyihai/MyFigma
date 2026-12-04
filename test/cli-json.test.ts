import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import sharp from 'sharp';

import type { RgbaImage } from '../src/core/types.ts';
import { readRgba } from './support/images.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SOURCE = path.join(ROOT, 'fixtures/corpus/原图/内部有白色填充.png');

type CliRun = { status: number; stdout: string; stderr: string };

function runCli(args: string[]): CliRun {
  const result = spawnSync(process.execPath, [path.join(ROOT, 'src/cli.ts'), ...args], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  return { status: result.status ?? -1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

/** `--json` 的 stdout 必须只有一个能被直接 JSON.parse 的文档。 */
function parseJson(run: CliRun): Record<string, unknown> {
  try {
    return JSON.parse(run.stdout) as Record<string, unknown>;
  } catch (error) {
    throw new Error(`stdout 不是合法 JSON：${run.stdout}\n${String(error)}`);
  }
}

async function withWorkdir(t: test.TestContext): Promise<string> {
  const workdir = await mkdtemp(path.join(tmpdir(), 'cutout-json-'));
  t.after(async () => {
    await rm(workdir, { recursive: true, force: true });
  });
  return workdir;
}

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

/** 整幅压暗：把一张原图的 RGB 全部乘 0.2，模拟"背景根本不是浅色"。 */
async function writeDarkenedPng(workdir: string, sourcePath: string): Promise<string> {
  const source = await readRgba(sourcePath);
  const data = new Uint8Array(source.data);
  for (let offset = 0; offset < data.length; offset += 4) {
    data[offset] = Math.round(data[offset] * 0.2);
    data[offset + 1] = Math.round(data[offset + 1] * 0.2);
    data[offset + 2] = Math.round(data[offset + 2] * 0.2);
  }
  const target = path.join(workdir, 'dark.png');
  await sharp(data, { raw: { width: source.width, height: source.height, channels: 4 } })
    .png()
    .toFile(target);
  return target;
}

/** 白底 + 黑方块，方块左边伸出画布 6px：主体贴到画布边缘。 */
async function writeShiftedPng(workdir: string): Promise<string> {
  const image = solid(160, 120, [255, 255, 255]);
  paintRect(image, -6, 40, 46, 40, [0, 0, 0]);
  const target = path.join(workdir, 'shifted.png');
  await sharp(image.data, { raw: { width: image.width, height: image.height, channels: 4 } })
    .png()
    .toFile(target);
  return target;
}

/** JSON 报告的字段集合：改名字、加字段、删字段都必须同步改这张断言。 */
const JSON_FIELDS = [
  'autoProcessable',
  'background',
  'backgroundConsistency',
  'confidence',
  'edgeAnomaly',
  'foregroundRatio',
  'input',
  'output',
  'reason',
  'supported',
  'warnings',
];

test('命令行 --json：可被直接 JSON.parse，字段名与嵌套形状稳定', async (t) => {
  const workdir = await withWorkdir(t);
  const output = path.join(workdir, 'out.png');

  const run = runCli([SOURCE, output, '--json']);
  assert.equal(run.status, 0, `应退出 0，实际 ${run.status}：${run.stderr}`);

  const json = parseJson(run);
  assert.deepEqual(Object.keys(json).sort(), JSON_FIELDS, 'JSON 报告的字段就是这些，不多不少');
  assert.deepEqual(
    Object.keys(json.background as object).sort(),
    ['b', 'g', 'r'],
    '背景色是 RGB 三元组',
  );

  assert.equal(typeof json.input, 'string');
  assert.equal(json.output, output);
  assert.equal(json.supported, true);
  assert.equal(json.autoProcessable, true);
  assert.equal(json.reason, null);
  assert.deepEqual(json.warnings, []);
  assert.equal(typeof json.confidence, 'number');
  assert.equal(typeof json.backgroundConsistency, 'number');
  assert.equal(typeof json.edgeAnomaly, 'number');
  assert.equal(typeof json.foregroundRatio, 'number');

  // 值域也是契约的一部分：只钉类型的话，把 0.98 写成 98 照样通过。
  for (const key of ['confidence', 'backgroundConsistency', 'edgeAnomaly', 'foregroundRatio'] as const) {
    const value = json[key];
    assert.ok(
      typeof value === 'number' && value >= 0 && value <= 1,
      `${key} 应落在 0–1，实际 ${String(value)}`,
    );
  }
  const background = json.background as { r: number; g: number; b: number };
  for (const channel of ['r', 'g', 'b'] as const) {
    const value = background[channel];
    assert.ok(
      Number.isInteger(value) && value >= 0 && value <= 255,
      `background.${channel} 应是 0–255 的整数，实际 ${String(value)}`,
    );
  }
  // 告警词表：只允许已知的三个，改名或多出一个都必须让这里红。
  const WARNING_VOCAB = ['background-not-uniform', 'background-too-dark', 'subject-touches-border'];
  for (const warning of json.warnings as string[]) {
    assert.ok(WARNING_VOCAB.includes(warning), `未登记的告警词：${warning}`);
  }

  assert.ok(existsSync(output), '支持时仍应产出成品');
});

test('命令行 --json：深色背景判不支持 → 不产出、退出码 1、原因写在报告里', async (t) => {
  const workdir = await withWorkdir(t);
  const dark = await writeDarkenedPng(workdir, SOURCE);
  const output = path.join(workdir, 'dark-out.png');

  const run = runCli([dark, output, '--json']);
  assert.equal(run.status, 1, `不支持应退出 1，实际 ${run.status}：${run.stderr}`);

  const json = parseJson(run);
  assert.equal(json.supported, false);
  assert.equal(json.autoProcessable, false);
  assert.equal(json.output, null, '不产出成品时 output 必须是 null');
  assert.equal(typeof json.reason, 'string');
  assert.match(String(json.reason), /200/, `原因要写清阈值：${json.reason}`);
  assert.match(String(json.reason), /背景/, `原因要写清是背景的问题：${json.reason}`);
  assert.ok(
    (json.warnings as string[]).includes('background-too-dark'),
    `告警应含 background-too-dark：${JSON.stringify(json.warnings)}`,
  );
  assert.equal(existsSync(output), false, '判不支持时不得写输出文件');
});

test('命令行 --json：主体贴边 → 仍然产出、退出码 0、报告挂贴边告警', async (t) => {
  const workdir = await withWorkdir(t);
  const shifted = await writeShiftedPng(workdir);
  const output = path.join(workdir, 'shifted-out.png');

  const run = runCli([shifted, output, '--json']);
  assert.equal(run.status, 0, `贴边只是告警，应退出 0，实际 ${run.status}：${run.stderr}`);

  const json = parseJson(run);
  assert.equal(json.supported, true, '贴边不是不支持');
  assert.ok(
    (json.warnings as string[]).includes('subject-touches-border'),
    `告警应含 subject-touches-border：${JSON.stringify(json.warnings)}`,
  );
  assert.equal(json.output, output);
  assert.ok(existsSync(output), '贴边时仍必须产出成品');
});

test('命令行（非 JSON）：深色背景以退出码 1 结束，并把原因打给人看', async (t) => {
  const workdir = await withWorkdir(t);
  const dark = await writeDarkenedPng(workdir, SOURCE);
  const output = path.join(workdir, 'dark-out.png');

  const run = runCli([dark, output]);
  assert.equal(run.status, 1, `不支持应退出 1，实际 ${run.status}：${run.stderr}`);
  assert.match(`${run.stdout}${run.stderr}`, /背景不是浅色|不支持/, '人读输出要说清原因');
  assert.equal(existsSync(output), false, '判不支持时不得写输出文件');
});
