import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, stat, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import sharp from 'sharp';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

type CliRun = { status: number; stdout: string; stderr: string };

function runCli(args: string[], cwd: string = ROOT): CliRun {
  const result = spawnSync(process.execPath, [path.join(ROOT, 'src/cli.ts'), ...args], {
    cwd,
    encoding: 'utf8',
  });
  return { status: result.status ?? -1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

async function withWorkdir(t: test.TestContext): Promise<string> {
  const workdir = await mkdtemp(path.join(tmpdir(), 'cutout-overwrite-'));
  t.after(async () => {
    await rm(workdir, { recursive: true, force: true });
  });
  return workdir;
}

/** 白底 + 中央灰方块：会被判为可自动处理，所以"输出与输入同一个文件"真的会走到写盘。 */
async function writeIcon(target: string): Promise<void> {
  const width = 40;
  const height = 40;
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const inside = x >= 12 && x < 28 && y >= 12 && y < 28;
      const offset = (y * width + x) * 4;
      const value = inside ? 225 : 255;
      data[offset] = value;
      data[offset + 1] = value;
      data[offset + 2] = value;
      data[offset + 3] = 255;
    }
  }
  await sharp(data, { raw: { width, height, channels: 4 } }).png().toFile(target);
}

/** 断言"拒绝覆盖"：退出 2、说明原因、输入字节与修改时间一个都不许变。 */
async function assertRefused(run: CliRun, source: string, bytesBefore: Buffer, mtimeBefore: number): Promise<void> {
  assert.equal(run.status, 2, `输出与输入同一个文件应退出 2，实际 ${run.status}：${run.stderr}`);
  assert.match(`${run.stdout}${run.stderr}`, /同一个文件|覆盖/, '要说明是拒绝覆盖输入');
  assert.deepEqual(await readFile(source), bytesBefore, '输入字节必须一个字节都不变');
  assert.equal((await stat(source)).mtimeMs, mtimeBefore, '输入修改时间必须不变');
}

test('单文件精确输出：输出就是输入文件时拒绝覆盖并退出 2', async (t) => {
  const workdir = await withWorkdir(t);
  const source = path.join(workdir, 'icon.png');
  await writeIcon(source);
  const bytesBefore = await readFile(source);
  const mtimeBefore = (await stat(source)).mtimeMs;

  const run = runCli([source, source]);

  await assertRefused(run, source, bytesBefore, mtimeBefore);
});

test('单文件精确输出：同一路径的不同写法（./icon.png 与 icon.png）也要认出来', async (t) => {
  const workdir = await withWorkdir(t);
  await writeIcon(path.join(workdir, 'icon.png'));
  const bytesBefore = await readFile(path.join(workdir, 'icon.png'));
  const mtimeBefore = (await stat(path.join(workdir, 'icon.png'))).mtimeMs;

  const run = runCli(['icon.png', './icon.png'], workdir);

  await assertRefused(run, path.join(workdir, 'icon.png'), bytesBefore, mtimeBefore);
});

test('单文件精确输出：大小写不同的同一路径也拒绝（大小写不敏感的文件系统）', async (t) => {
  if (process.platform !== 'win32' && process.platform !== 'darwin') {
    t.skip('这个平台大小写敏感，不同大小写是两个文件');
    return;
  }
  const workdir = await withWorkdir(t);
  const source = path.join(workdir, 'icon.png');
  await writeIcon(source);
  const bytesBefore = await readFile(source);
  const mtimeBefore = (await stat(source)).mtimeMs;

  const run = runCli([source, path.join(workdir, 'ICON.png')]);

  await assertRefused(run, source, bytesBefore, mtimeBefore);
});

test('单文件精确输出：输出是输入的软链接时也拒绝', async (t) => {
  const workdir = await withWorkdir(t);
  const source = path.join(workdir, 'icon.png');
  const link = path.join(workdir, 'alias.png');
  await writeIcon(source);
  try {
    await symlink('icon.png', link);
  } catch {
    t.skip('这个环境不允许创建软链接');
    return;
  }
  const bytesBefore = await readFile(source);
  const mtimeBefore = (await stat(source)).mtimeMs;

  const run = runCli([source, link]);

  await assertRefused(run, source, bytesBefore, mtimeBefore);
});

test('单文件精确输出：写到别的路径照常出图（拒绝逻辑不许误杀）', async (t) => {
  const workdir = await withWorkdir(t);
  const source = path.join(workdir, 'icon.png');
  const output = path.join(workdir, 'icon__cutout.png');
  await writeIcon(source);
  const bytesBefore = await readFile(source);

  const run = runCli([source, output]);

  assert.equal(run.status, 0, `常规输出应退出 0，实际 ${run.status}：${run.stderr}`);
  assert.ok(existsSync(output), '应产出成品');
  assert.deepEqual(await readFile(source), bytesBefore, '输入文件仍必须不变');
});
