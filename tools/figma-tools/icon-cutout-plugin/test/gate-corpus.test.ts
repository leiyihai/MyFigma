import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildManifest,
  EXPECTED_CORPUS_SIZE,
  EXPECTATIONS_FILE,
  MANIFEST_FILE,
  loadCorpusContract,
  parseExpectedOptions,
  verifyCorpus,
} from '../src/gate/corpus.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CORPUS = path.join(ROOT, 'fixtures/corpus');
const BALLS = '不想要描边、需要往里切掉黑边的.png';

/** 与闸门同一套规则跑真语料，返回"没通过的原因"列表；空数组即通过。 */
async function verify(dir: string): Promise<string[]> {
  const { expectations, manifest } = await loadCorpusContract(dir);
  return verifyCorpus({ dir, expectations, manifest });
}

/** 一份最小的合成语料：7 个源图 + 对应的正常图/翻车图，外加两份契约文件。 */
const FILE_NAMES = ['a.png', 'b.png', 'c.png', 'd.png', 'e.png', 'f.png', 'g.png'];
const SUBDIRS = ['原图', '正常图', '有白边翻车的'];

async function seedCorpus(dir: string): Promise<void> {
  for (const name of FILE_NAMES) {
    for (const subdir of SUBDIRS) {
      await mkdir(path.join(dir, subdir), { recursive: true });
      await writeFile(path.join(dir, subdir, name), `${subdir}/${name}`);
    }
  }
}

async function writeContract(dir: string, expectations: Record<string, object>): Promise<void> {
  const manifest = await buildManifest(dir);
  const lines = [...manifest.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([file, hash]) => `${hash}  ${file}`);
  await writeFile(path.join(dir, MANIFEST_FILE), `${lines.join('\n')}\n`);
  await writeFile(path.join(dir, EXPECTATIONS_FILE), JSON.stringify(expectations, null, 2));
}

function emptyExpectations(): Record<string, object> {
  return Object.fromEntries(FILE_NAMES.map((name) => [name, {}]));
}

async function withCorpus(t: test.TestContext): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'cutout-corpus-'));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  await seedCorpus(dir);
  await writeContract(dir, emptyExpectations());
  return dir;
}

test('期望选项表：7 张图各一条，只有「不想要描边」不是默认值', async () => {
  const { expectations } = await loadCorpusContract(CORPUS);
  const files = (await readdir(path.join(CORPUS, '原图')))
    .filter((file) => file.toLowerCase().endsWith('.png'))
    .sort();

  assert.equal(files.length, EXPECTED_CORPUS_SIZE, `语料应有 ${EXPECTED_CORPUS_SIZE} 张原图`);
  assert.deepEqual(Object.keys(expectations).sort(), files, '期望表应不多不少覆盖全部原图');
  assert.deepEqual(expectations[BALLS], { erode: 12 }, '「不想要描边」应显式收边 12px');
  for (const file of files.filter((file) => file !== BALLS)) {
    assert.deepEqual(expectations[file], {}, `${file} 应走默认选项，不写冗余字段`);
  }
});

test('期望选项表：只接受核心认识的选项，非法键与取值都被拒', () => {
  assert.deepEqual(parseExpectedOptions({ 'x.png': {} }), { 'x.png': {} });
  assert.deepEqual(parseExpectedOptions({ 'x.png': { erode: 12, softness: 2 } }), {
    'x.png': { erode: 12, softness: 2 },
  });

  assert.throws(() => parseExpectedOptions({ 'x.png': { erode: -1 } }), /erode/);
  assert.throws(() => parseExpectedOptions({ 'x.png': { softness: 0 } }), /softness/);
  assert.throws(() => parseExpectedOptions({ 'x.png': { blur: 3 } }), /blur/);
  assert.throws(() => parseExpectedOptions({ 'x.png': { erode: '12' } }), /erode/);
  assert.throws(() => parseExpectedOptions([]), /期望表/);
  assert.throws(() => parseExpectedOptions({}), /期望表/);
});

test('语料清单：真语料与清单完全一致，校验零问题', async () => {
  assert.deepEqual(await verify(CORPUS), []);

  const { manifest } = await loadCorpusContract(CORPUS);
  assert.equal(manifest.size, EXPECTED_CORPUS_SIZE * 3, '清单应列出原图/正常图/翻车图三套共 21 个文件');
});

test('语料清单：文件内容被改动时报错并指名道姓', async (t) => {
  const dir = await withCorpus(t);
  const tampered = path.join(dir, '原图', 'c.png');
  await writeFile(tampered, 'tampered');

  const problems = await verify(dir);

  assert.ok(problems.length > 0, '改动语料后必须报错');
  const joined = problems.join('\n');
  assert.match(joined, /被改动/);
  assert.match(joined, /原图\/c\.png/);
});

test('语料清单：文件缺失时报错并指名道姓', async (t) => {
  const dir = await withCorpus(t);
  await unlink(path.join(dir, '正常图', 'e.png'));

  const problems = await verify(dir);

  assert.ok(problems.length > 0, '缺失语料后必须报错');
  assert.match(problems.join('\n'), /缺失/);
  assert.match(problems.join('\n'), /正常图\/e\.png/);
});

test('语料清单：多出未登记的文件时报错（新增或改名不会被静默忽略）', async (t) => {
  const dir = await withCorpus(t);
  await writeFile(path.join(dir, '原图', '新来的.png'), 'new');

  const problems = await verify(dir);

  assert.ok(problems.length > 0, '未登记的文件必须报错');
  assert.match(problems.join('\n'), /未登记/);
  assert.match(problems.join('\n'), /原图\/新来的\.png/);
});

test('期望选项表：漏登一张图时报错', async (t) => {
  const dir = await withCorpus(t);
  const expectations = emptyExpectations();
  delete expectations['b.png'];
  await writeContract(dir, expectations);

  const problems = await verify(dir);

  assert.match(problems.join('\n'), /期望表缺少/);
  assert.match(problems.join('\n'), /b\.png/);
});

test('语料数量不是 7 张时报错（语料被整体删掉一半不能静默跑过）', async (t) => {
  const dir = await withCorpus(t);
  for (const subdir of SUBDIRS) {
    await unlink(path.join(dir, subdir, 'g.png'));
  }
  const expectations = emptyExpectations();
  delete expectations['g.png'];
  await writeContract(dir, expectations);

  const problems = await verify(dir);

  assert.match(problems.join('\n'), new RegExp(`应有 ${EXPECTED_CORPUS_SIZE} 张`));
});

test('语料清单：目录不存在时报错而不是抛异常', async () => {
  const dir = path.join(tmpdir(), 'cutout-corpus-missing-0123456789');

  const problems = await verifyCorpus({
    dir,
    expectations: { 'a.png': {} },
    manifest: new Map(),
  });

  assert.equal(problems.length, 1);
  assert.match(problems[0], /语料目录不存在/);
});

test('清单格式：buildManifest 生成的哈希与手算 sha256 一致', async (t) => {
  const dir = await withCorpus(t);

  const manifest = await buildManifest(dir);
  const bytes = await readFile(path.join(dir, '原图', 'a.png'));

  assert.equal(
    manifest.get('原图/a.png'),
    createHash('sha256').update(bytes).digest('hex'),
    '清单里的哈希应是文件的 sha256（小写十六进制）',
  );
});
