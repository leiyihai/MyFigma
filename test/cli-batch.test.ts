import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import sharp from 'sharp';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CORPUS = path.join(ROOT, 'fixtures/corpus/原图');

type CliRun = { status: number; stdout: string; stderr: string };

function runCli(args: string[]): CliRun {
  const result = spawnSync(process.execPath, [path.join(ROOT, 'src/cli.ts'), ...args], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  return { status: result.status ?? -1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

async function withWorkdir(t: test.TestContext): Promise<string> {
  const workdir = await mkdtemp(path.join(tmpdir(), 'cutout-batch-'));
  t.after(async () => {
    await rm(workdir, { recursive: true, force: true });
  });
  return workdir;
}

/** 白底（或指定底色）+ 中央方块，方块大小与颜色可调。 */
async function writeIcon(
  target: string,
  background: [number, number, number],
  subject: [number, number, number],
): Promise<void> {
  const width = 80;
  const height = 80;
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const inside = x >= 20 && x < 60 && y >= 20 && y < 60;
      const rgb = inside ? subject : background;
      const offset = (y * width + x) * 4;
      data[offset] = rgb[0];
      data[offset + 1] = rgb[1];
      data[offset + 2] = rgb[2];
      data[offset + 3] = 255;
    }
  }
  await mkdir(path.dirname(target), { recursive: true });
  await sharp(data, { raw: { width, height, channels: 4 } }).png().toFile(target);
}

async function imageSize(file: string): Promise<{ width: number; height: number }> {
  const meta = await sharp(file).metadata();
  return { width: meta.width ?? 0, height: meta.height ?? 0 };
}

/** 数一数图里有多少像素是纯红（调试图的标记色）。 */
async function countRed(file: string): Promise<{ red: number; total: number }> {
  const { data, info } = await sharp(file)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  let red = 0;
  for (let pixel = 0; pixel < info.width * info.height; pixel += 1) {
    const offset = pixel * 4;
    if (data[offset] === 255 && data[offset + 1] === 0 && data[offset + 2] === 0) red += 1;
  }
  return { red, total: info.width * info.height };
}

test('批量：7 张图目录 → 7 个 __cutout.png，输入字节与修改时间不变，退出 0', async (t) => {
  const workdir = await withWorkdir(t);
  const output = path.join(workdir, 'out');
  const names = (await readdir(CORPUS)).filter((name) => name.endsWith('.png')).sort();
  assert.equal(names.length, 7, '黄金语料应有 7 张');

  const bytesBefore = new Map<string, Buffer>();
  const mtimeBefore = new Map<string, number>();
  for (const name of names) {
    const source = path.join(CORPUS, name);
    bytesBefore.set(name, await readFile(source));
    mtimeBefore.set(name, (await stat(source)).mtimeMs);
  }

  const run = runCli([CORPUS, output]);
  assert.equal(run.status, 0, `全部成功应退出 0，实际 ${run.status}：${run.stderr}`);

  for (const name of names) {
    const product = path.join(output, `${path.basename(name, '.png')}__cutout.png`);
    assert.ok(existsSync(product), `缺成品：${product}`);
    const source = await imageSize(path.join(CORPUS, name));
    const produced = await imageSize(product);
    assert.ok(
      produced.width < source.width && produced.height < source.height,
      `${name} 应已裁掉四周透明留白：${produced.width}×${produced.height} vs ${source.width}×${source.height}`,
    );
  }
  assert.equal(existsSync(path.join(output, '_review')), false, '全部可信时不该有 _review/');

  for (const name of names) {
    const source = path.join(CORPUS, name);
    assert.deepEqual(await readFile(source), bytesBefore.get(name), `${name} 的字节必须不变`);
    assert.equal((await stat(source)).mtimeMs, mtimeBefore.get(name), `${name} 的修改时间必须不变`);
  }

  assert.match(run.stdout, /成功 7 张/, `清单应写明成功 7 张：${run.stdout}`);
  assert.match(run.stdout, /低置信度 0 张/);
  assert.match(run.stdout, /跳过 0 张/);
});

test('批量：低置信度落 _review/（__lowconf + __debug）；不支持的只留调试图与清单，不产出成品', async (t) => {
  const workdir = await withWorkdir(t);
  const input = path.join(workdir, 'in');
  const output = path.join(workdir, 'out');

  await writeIcon(path.join(input, 'good.png'), [255, 255, 255], [225, 225, 225]);
  await writeIcon(path.join(input, 'faint.png'), [255, 255, 255], [230, 230, 230]);
  await writeIcon(path.join(input, 'dark.png'), [40, 40, 40], [0, 0, 0]);

  const run = runCli([input, output]);
  assert.equal(run.status, 1, `存在低置信度或跳过应退出 1，实际 ${run.status}：${run.stderr}`);

  assert.ok(existsSync(path.join(output, 'good__cutout.png')), '可信的图应进成品目录');
  assert.equal(existsSync(path.join(output, 'faint__cutout.png')), false, '低置信度不得混进成品');
  assert.equal(existsSync(path.join(output, 'dark__cutout.png')), false, '不支持的图不得进成品');

  // 低置信度：它是真抠图，只是要人工确认 → 产出 __lowconf + __debug。
  const faintLowconf = path.join(output, '_review', 'faint__lowconf.png');
  const faintDebug = path.join(output, '_review', 'faint__debug.png');
  assert.ok(existsSync(faintLowconf), `缺待复核产物：${faintLowconf}`);
  assert.ok(existsSync(faintDebug), `缺调试图：${faintDebug}`);

  // 不支持：连成品都不算 → 不产出 __lowconf，只留调试图，交给清单说明。
  const darkLowconf = path.join(output, '_review', 'dark__lowconf.png');
  const darkDebug = path.join(output, '_review', 'dark__debug.png');
  assert.equal(existsSync(darkLowconf), false, '不支持的图不该有 __lowconf 成品');
  assert.ok(existsSync(darkDebug), `不支持的图仍要附调试图：${darkDebug}`);

  for (const name of ['faint', 'dark']) {
    const debug = path.join(output, '_review', `${name}__debug.png`);
    const { red, total } = await countRed(debug);
    assert.ok(red > 0, `${name} 的调试图必须标出东西`);
    assert.ok(red < total, `${name} 的调试图不能整张全红`);
    assert.deepEqual(await imageSize(debug), { width: 80, height: 80 }, '调试图不裁边，要能叠回源图看');
  }

  assert.match(run.stdout, /成功 1 张/);
  assert.match(run.stdout, /低置信度 1 张/);
  assert.match(run.stdout, /跳过 1 张/);
  assert.match(run.stdout, /faint\.png/, '清单要列出低置信度的文件名');
  assert.match(run.stdout, /dark\.png/, '不支持的图要列进清单');
  assert.match(run.stdout, /置信度/, '清单要写清原因');
  assert.match(run.stdout, /背景不是浅色/, '不支持的原因要写清是背景的问题');
});

test('批量：一个损坏文件不打断整批，其余照常产出、退出 1、列进清单', async (t) => {
  const workdir = await withWorkdir(t);
  const input = path.join(workdir, 'in');
  const output = path.join(workdir, 'out');

  await writeIcon(path.join(input, 'good.png'), [255, 255, 255], [225, 225, 225]);
  const broken = path.join(input, 'broken.png');
  await writeFile(broken, 'this is not a png');
  const brokenBefore = await readFile(broken);
  const brokenMtime = (await stat(broken)).mtimeMs;

  const run = runCli([input, output]);
  assert.equal(run.status, 1, `有跳过应退出 1，实际 ${run.status}：${run.stderr}`);
  assert.ok(existsSync(path.join(output, 'good__cutout.png')), '坏文件之后的图仍应产出');
  assert.match(run.stdout, /成功 1 张/);
  assert.match(run.stdout, /跳过 1 张/);
  assert.match(run.stdout, /broken\.png/, '清单要列出被跳过的文件');
  assert.match(run.stdout, /解码|图片/, '清单要写清跳过原因');

  assert.deepEqual(await readFile(broken), brokenBefore, '损坏文件也不能被改动');
  assert.equal((await stat(broken)).mtimeMs, brokenMtime);
});

test('批量：--recursive 保留子目录结构；不加开关不深入子目录', async (t) => {
  const workdir = await withWorkdir(t);
  const input = path.join(workdir, 'in');
  const recursiveOut = path.join(workdir, 'recursive');
  const flatOut = path.join(workdir, 'flat');

  await writeIcon(path.join(input, 'top.png'), [255, 255, 255], [225, 225, 225]);
  await writeIcon(path.join(input, 'sub', 'nested', 'icon.png'), [255, 255, 255], [225, 225, 225]);

  const recursive = runCli([input, recursiveOut, '--recursive']);
  assert.equal(recursive.status, 0, `应退出 0，实际 ${recursive.status}：${recursive.stderr}`);
  assert.ok(existsSync(path.join(recursiveOut, 'top__cutout.png')));
  assert.ok(
    existsSync(path.join(recursiveOut, 'sub', 'nested', 'icon__cutout.png')),
    '子目录结构要保留：sub/nested/icon__cutout.png',
  );
  assert.match(recursive.stdout, /成功 2 张/);

  const flat = runCli([input, flatOut]);
  assert.equal(flat.status, 0, `应退出 0，实际 ${flat.status}：${flat.stderr}`);
  assert.ok(existsSync(path.join(flatOut, 'top__cutout.png')));
  assert.equal(existsSync(path.join(flatOut, 'sub')), false, '不加 --recursive 不该深入子目录');
  assert.match(flat.stdout, /成功 1 张/);
});

test('批量：命令行默认裁边，--no-trim 关掉后保持源图尺寸', async (t) => {
  const workdir = await withWorkdir(t);
  const input = path.join(workdir, 'in');
  const trimmedOut = path.join(workdir, 'trimmed');
  const fullOut = path.join(workdir, 'full');
  await writeIcon(path.join(input, 'icon.png'), [255, 255, 255], [225, 225, 225]);

  assert.equal(runCli([input, trimmedOut]).status, 0);
  assert.equal(runCli([input, fullOut, '--no-trim']).status, 0);

  const trimmed = await imageSize(path.join(trimmedOut, 'icon__cutout.png'));
  const full = await imageSize(path.join(fullOut, 'icon__cutout.png'));
  assert.ok(trimmed.width < 80 && trimmed.height < 80, `默认应裁边：${trimmed.width}×${trimmed.height}`);
  assert.deepEqual(full, { width: 80, height: 80 }, '--no-trim 应保持源图尺寸');
});

test('批量：单文件 + 目录输出 = 一张的批量，命名与裁边照批量规矩来', async (t) => {
  const workdir = await withWorkdir(t);
  const source = path.join(workdir, 'in', 'single.png');
  const output = path.join(workdir, 'out');
  await writeIcon(source, [255, 255, 255], [225, 225, 225]);

  const run = runCli([source, output]);
  assert.equal(run.status, 0, `应退出 0，实际 ${run.status}：${run.stderr}`);

  const product = path.join(output, 'single__cutout.png');
  assert.ok(existsSync(product), '输出目录里应是 single__cutout.png');
  const size = await imageSize(product);
  assert.ok(size.width < 80, '单文件进目录时也按命令行默认裁边');
});

test('批量：输入目录与输出目录相同也不覆盖输入，产物加后缀另存', async (t) => {
  const workdir = await withWorkdir(t);
  const input = path.join(workdir, 'in');
  const source = path.join(input, 'icon.png');
  await writeIcon(source, [255, 255, 255], [225, 225, 225]);
  const bytesBefore = await readFile(source);
  const mtimeBefore = (await stat(source)).mtimeMs;

  const run = runCli([input, input]);
  assert.equal(run.status, 0, `应退出 0，实际 ${run.status}：${run.stderr}`);
  assert.ok(existsSync(path.join(input, 'icon__cutout.png')), '成品应写在同目录但换名字');

  assert.deepEqual(await readFile(source), bytesBefore, '输入字节必须不变');
  assert.equal((await stat(source)).mtimeMs, mtimeBefore, '输入修改时间必须不变');
});

test('单文件精确输出：命令行默认裁边，--no-trim 才保留原画布', async (t) => {
  const workdir = await withWorkdir(t);
  const source = path.join(workdir, 'in', 'single.png');
  const plain = path.join(workdir, 'plain.png');
  const untrimmed = path.join(workdir, 'untrimmed.png');
  const explicitTrim = path.join(workdir, 'explicit-trim.png');
  await writeIcon(source, [255, 255, 255], [225, 225, 225]);

  assert.equal(runCli([source, plain]).status, 0);
  assert.equal(runCli([source, untrimmed, '--no-trim']).status, 0);
  assert.equal(runCli([source, explicitTrim, '--trim']).status, 0);

  const plainSize = await imageSize(plain);
  assert.ok(
    plainSize.width < 80 && plainSize.height < 80,
    `默认应裁边：${plainSize.width}×${plainSize.height}`,
  );
  assert.deepEqual(await imageSize(untrimmed), { width: 80, height: 80 });
  assert.deepEqual(await imageSize(explicitTrim), plainSize);
});

test('批量 --json：stdout 只有一个可解析的文档，含逐条结果与汇总', async (t) => {
  const workdir = await withWorkdir(t);
  const input = path.join(workdir, 'in');
  const output = path.join(workdir, 'out');
  await writeIcon(path.join(input, 'good.png'), [255, 255, 255], [225, 225, 225]);

  const run = runCli([input, output, '--json']);
  assert.equal(run.status, 0, `应退出 0，实际 ${run.status}：${run.stderr}`);
  const json = JSON.parse(run.stdout) as Record<string, unknown>;
  const results = json.results as Array<Record<string, unknown>>;
  assert.equal(results.length, 1);
  assert.equal(results[0].status, 'product');
  assert.equal(results[0].output, 'good__cutout.png');
  assert.deepEqual(json.summary, { succeeded: 1, review: 0, skipped: 0 });
});

test('批量：输入路径不存在属于 IO 错误，退出 2', async (t) => {
  const workdir = await withWorkdir(t);
  const run = runCli([path.join(workdir, 'no-such-dir'), path.join(workdir, 'out')]);
  assert.equal(run.status, 2, `IO 错误应退出 2，实际 ${run.status}：${run.stderr}`);
  assert.match(run.stderr, /失败|错误/);
});
