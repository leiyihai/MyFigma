import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { EXPECTATIONS_FILE, EXPECTED_CORPUS_SIZE } from '../src/gate/corpus.ts';
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const GATE = path.join(ROOT, 'src/gate.ts');
const CORPUS = path.join(ROOT, 'fixtures/corpus');
const BALLS = '不想要描边、需要往里切掉黑边的.png';

function runGate(args: string[] = []): { status: number; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [GATE, ...args], { cwd: ROOT, encoding: 'utf8' });
  return { status: result.status ?? -1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

/** 复制一份真语料，测试随便改，不碰工作区里的黄金样本。 */
async function copyCorpus(t: test.TestContext): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'cutout-gate-'));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  await cp(CORPUS, dir, { recursive: true });
  return dir;
}

test('闸门：整份黄金语料跑完，退出 0，表里有 7 张图', async () => {
  const files = (await readdir(path.join(CORPUS, '原图')))
    .filter((file) => file.toLowerCase().endsWith('.png'))
    .sort();

  const run = runGate();

  assert.equal(run.status, 0, `闸门应退出 0：\n${run.stdout}\n${run.stderr}`);
  assert.match(
    run.stdout,
    new RegExp(`黄金语料闸门 · ${EXPECTED_CORPUS_SIZE} 张原图`),
    '表头张数应与语料契约常量一致',
  );
  for (const file of files) {
    assert.ok(run.stdout.includes(file), `输出表里应有 ${file}：\n${run.stdout}`);
  }
  assert.match(run.stdout, /总耗时|用时/);
});

test('闸门：语料被改动时非零退出，并指名是哪个文件', async (t) => {
  const dir = await copyCorpus(t);
  const tampered = path.join(dir, '原图', 'Image 323.png');
  await writeFile(tampered, Buffer.concat([await readFile(tampered), Buffer.from('tampered')]));

  const run = runGate(['--corpus', dir]);

  assert.equal(run.status, 1, `语料被改动应退出 1：\n${run.stdout}\n${run.stderr}`);
  assert.match(run.stderr, /语料被改动/);
  assert.match(run.stderr, /Image 323\.png/);
  assert.doesNotMatch(run.stdout, /全部通过/, '语料校验失败时不能打印"全部通过"');
});

test('闸门：某张图的 erode 写错时非零退出，说清哪张、哪项、实测多少', async (t) => {
  const dir = await copyCorpus(t);
  const expectationsPath = path.join(dir, EXPECTATIONS_FILE);
  const expectations = JSON.parse(await readFile(expectationsPath, 'utf8')) as Record<
    string,
    Record<string, unknown>
  >;
  expectations[BALLS] = { erode: 0 };
  await writeFile(expectationsPath, JSON.stringify(expectations, null, 2));

  const run = runGate(['--corpus', dir]);

  assert.equal(run.status, 1, `收边改错应退出 1：\n${run.stdout}\n${run.stderr}`);
  assert.match(run.stderr, /不想要描边、需要往里切掉黑边的\.png/);
  assert.match(run.stderr, /IoU/);
  assert.match(run.stderr, /0\.93/, '失败信息应带实测值');
  assert.match(run.stderr, /闸门未通过/);
});

test('闸门：--print-manifest 打印的是当前磁盘内容的 sha256 清单', async () => {
  const run = runGate(['--print-manifest']);

  assert.equal(run.status, 0, run.stderr);
  const lines = run.stdout.trim().split('\n');
  assert.equal(lines.length, 21, '应列出 3 套共 21 个语料文件的哈希');
  for (const line of lines) {
    assert.match(line, /^[0-9a-f]{64} {2}(原图|正常图|有白边翻车的)\/.+$/);
  }
});

test('闸门：未知参数退出 2 并打印用法（参数错误不是"闸门变红"）', () => {
  const run = runGate(['--unknown']);

  assert.equal(run.status, 2);
  assert.match(run.stderr, /用法/);
});
