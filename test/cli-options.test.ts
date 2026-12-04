import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { DEFAULT_ERODE } from '../src/core/options.ts';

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

async function withWorkdir(t: test.TestContext): Promise<string> {
  const workdir = await mkdtemp(path.join(tmpdir(), 'cutout-cli-opt-'));
  t.after(async () => {
    await rm(workdir, { recursive: true, force: true });
  });
  return workdir;
}

test('命令行：--erode 12 被接受，且输出与默认不同', async (t) => {
  const workdir = await withWorkdir(t);
  const plain = path.join(workdir, 'plain.png');
  const eroded = path.join(workdir, 'eroded.png');

  assert.equal(runCli([SOURCE, plain]).status, 0);
  const run = runCli([SOURCE, eroded, '--erode', '12']);
  assert.equal(run.status, 0, `应退出 0，实际 ${run.status}：${run.stderr}`);

  const plainBytes = await readFile(plain);
  const erodedBytes = await readFile(eroded);
  assert.notDeepEqual(erodedBytes, plainBytes, '收边 12 应改变输出蒙版');
});

test('命令行：不传参数等价于 --erode 1（默认收边 1px，复刻手工收边 1px）', async (t) => {
  const workdir = await withWorkdir(t);
  const plain = path.join(workdir, 'plain.png');
  const one = path.join(workdir, 'one.png');
  const zero = path.join(workdir, 'zero.png');

  assert.equal(runCli([SOURCE, plain]).status, 0);
  assert.equal(runCli([SOURCE, one, '--erode', '1']).status, 0);
  assert.deepEqual(await readFile(one), await readFile(plain), '不传参数应等价于 --erode 1');

  assert.equal(runCli([SOURCE, zero, '--erode', '0']).status, 0);
  assert.notDeepEqual(
    await readFile(zero),
    await readFile(plain),
    '默认收边是 1，--erode 0 应产出不同的蒙版',
  );
});

test('命令行：--erode 0 在人读摘要里也要显示（0 是合法值，不是"没传"）', async (t) => {
  const workdir = await withWorkdir(t);
  const output = path.join(workdir, 'zero.png');

  const run = runCli([SOURCE, output, '--erode', '0']);

  assert.equal(run.status, 0, `应退出 0，实际 ${run.status}：${run.stderr}`);
  assert.match(run.stdout, /收边 0px/, `摘要要写明收边 0：${run.stdout}`);
});

test('命令行：用法文案里的收边默认值与实际默认值一致', () => {
  const run = runCli([]);

  assert.equal(run.status, 2);
  assert.match(run.stderr, new RegExp(`默认 ${DEFAULT_ERODE}\\b`), `用法应写明默认 ${DEFAULT_ERODE}：${run.stderr}`);
});

test('命令行：--softness 1.2 与默认一致，--softness 3 会变', async (t) => {
  const workdir = await withWorkdir(t);
  const plain = path.join(workdir, 'plain.png');
  const same = path.join(workdir, 'soft12.png');
  const wider = path.join(workdir, 'soft3.png');

  assert.equal(runCli([SOURCE, plain]).status, 0);
  assert.equal(runCli([SOURCE, same, '--softness', '1.2']).status, 0);
  assert.equal(runCli([SOURCE, wider, '--softness', '3']).status, 0);

  assert.deepEqual(await readFile(same), await readFile(plain));
  assert.notDeepEqual(await readFile(wider), await readFile(plain));
});

test('命令行：同一收边值跑两次，输出字节一致（确定性）', async (t) => {
  const workdir = await withWorkdir(t);
  const first = path.join(workdir, 'first.png');
  const second = path.join(workdir, 'second.png');

  assert.equal(runCli([SOURCE, first, '--erode', '2.5']).status, 0);
  assert.equal(runCli([SOURCE, second, '--erode', '2.5']).status, 0);

  assert.deepEqual(await readFile(second), await readFile(first));
});

test('命令行：--no-decontaminate 被接受，且输出与默认不同（对照实验用）', async (t) => {
  const workdir = await withWorkdir(t);
  const plain = path.join(workdir, 'plain.png');
  const off = path.join(workdir, 'off.png');

  assert.equal(runCli([SOURCE, plain]).status, 0);
  const run = runCli([SOURCE, off, '--no-decontaminate']);
  assert.equal(run.status, 0, `应退出 0，实际 ${run.status}：${run.stderr}`);

  assert.notDeepEqual(await readFile(off), await readFile(plain), '关掉去污染应改变输出像素');
});

test('命令行：--no-decontaminate 跑两次输出字节一致（确定性）', async (t) => {
  const workdir = await withWorkdir(t);
  const first = path.join(workdir, 'first.png');
  const second = path.join(workdir, 'second.png');

  assert.equal(runCli([SOURCE, first, '--no-decontaminate']).status, 0);
  assert.equal(runCli([SOURCE, second, '--no-decontaminate']).status, 0);

  assert.deepEqual(await readFile(second), await readFile(first));
});

const INVALID_CASES: Array<{ args: string[]; expect: string; why: string }> = [
  { args: ['--erode', '-1'], expect: '收边', why: '负数' },
  { args: ['--erode', '33'], expect: '收边', why: '超过上限 32' },
  { args: ['--erode', '1.3'], expect: '收边', why: '不是 0.5 的倍数' },
  { args: ['--erode', 'abc'], expect: '收边', why: '非数字' },
  { args: ['--erode'], expect: '收边', why: '缺少数值' },
  { args: ['--softness', '0'], expect: '软边', why: '软边为 0' },
  { args: ['--softness', '-2'], expect: '软边', why: '软边为负' },
  { args: ['--softness', 'abc'], expect: '软边', why: '软边非数字' },
  { args: ['--unknown'], expect: '未知参数', why: '未知参数' },
];

test('命令行：非法参数以退出码 2 报错，且不产出文件', async (t) => {
  const workdir = await withWorkdir(t);

  for (const { args, expect, why } of INVALID_CASES) {
    const output = path.join(workdir, `${why}.png`);
    const run = runCli([SOURCE, output, ...args]);

    assert.equal(run.status, 2, `${why}（${args.join(' ')}）应退出 2，实际 ${run.status}`);
    assert.match(run.stderr, new RegExp(expect), `${why} 的错误信息应提到「${expect}」：${run.stderr}`);
    assert.ok(run.stderr.includes('用法'), `${why} 的错误信息应带上用法：${run.stderr}`);
    assert.equal(existsSync(output), false, `${why} 不应产出文件`);
  }
});
