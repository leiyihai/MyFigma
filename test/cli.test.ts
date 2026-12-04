import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import sharp from 'sharp';

import { readRgba } from './support/images.ts';
import { assertMetric, binaryIoU } from './support/metrics.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SOURCE = path.join(ROOT, 'fixtures/corpus/原图/内部有白色填充.png');
const NORMAL = path.join(ROOT, 'fixtures/corpus/正常图/内部有白色填充.png');

test('命令行：一张图 → 8-bit RGBA PNG，输入不变、两次运行字节一致', async (t) => {
  const workdir = await mkdtemp(path.join(tmpdir(), 'cutout-cli-'));
  t.after(async () => {
    await rm(workdir, { recursive: true, force: true });
  });
  const first = path.join(workdir, 'first.png');
  const second = path.join(workdir, 'second.png');

  const sourceBytesBefore = await readFile(SOURCE);

  const run = (out: string): void => {
    execFileSync(process.execPath, [path.join(ROOT, 'src/cli.ts'), SOURCE, out], {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  };
  run(first);
  run(second);

  assert.deepEqual(await readFile(SOURCE), sourceBytesBefore, '输入文件字节必须不变');

  const meta = await sharp(first).metadata();
  assert.equal(meta.format, 'png');
  assert.equal(meta.width, 1024);
  assert.equal(meta.height, 1024);
  assert.equal(meta.channels, 4);
  assert.equal(meta.hasAlpha, true);
  assert.equal(meta.depth, 'uchar');

  const output = await readRgba(first);
  const normal = await readRgba(NORMAL);

  for (const { x, y } of [
    { x: 0, y: 0 },
    { x: 1023, y: 0 },
    { x: 0, y: 1023 },
    { x: 1023, y: 1023 },
  ]) {
    assert.equal(
      output.data[(y * 1024 + x) * 4 + 3],
      0,
      `输出图角 (${x},${y}) 的 α 应为 0`,
    );
  }
  assert.equal(
    output.data[(500 * 1024 + 500) * 4 + 3],
    255,
    '输出图内部白色填充 (500,500) 的 α 应为 255',
  );

  assertMetric('IoU', binaryIoU(output, normal), { atLeast: 0.95 });

  assert.deepEqual(await readFile(second), await readFile(first), '同一输入连跑两次输出字节必须一致');
});
