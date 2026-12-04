import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

const SRC = path.resolve(import.meta.dirname, '../src');

async function sourcesIn(directory: string): Promise<Array<{ name: string; content: string }>> {
  const names = await readdir(directory);
  const files = names.filter((name) => name.endsWith('.ts'));
  return Promise.all(
    files.map(async (name) => ({
      name: path.join(directory, name),
      content: await readFile(path.join(directory, name), 'utf8'),
    })),
  );
}

test('边界：src/core 零依赖——不引用 sharp、figma、Node 内建或插件适配层', async () => {
  const sources = await sourcesIn(path.join(SRC, 'core'));

  assert.ok(sources.length >= 4, '核心文件应被扫描到');
  for (const source of sources) {
    assert.doesNotMatch(source.content, /from\s+['"]sharp['"]/, `${source.name} 不许 import sharp`);
    assert.doesNotMatch(source.content, /from\s+['"]node:/, `${source.name} 不许 import Node 内建`);
    assert.doesNotMatch(source.content, /from\s+['"][^'"]*figma[^'"]*['"]/, `${source.name} 不许 import figma`);
    assert.doesNotMatch(source.content, /from\s+['"][^'"]*plugin\//, `${source.name} 不许引用插件层`);
  }
});

test('边界：插件逻辑层能在浏览器里打包——不引用 sharp 或 Node 内建', async () => {
  const sources = await sourcesIn(path.join(SRC, 'plugin'));

  assert.ok(sources.length >= 4, '插件文件应被扫描到');
  for (const source of sources) {
    assert.doesNotMatch(source.content, /from\s+['"]sharp['"]/, `${source.name} 不许 import sharp`);
    assert.doesNotMatch(source.content, /from\s+['"]node:/, `${source.name} 不许 import Node 内建`);
  }
});
