import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

type Manifest = {
  name: string;
  id?: string;
  api: string;
  main: string;
  ui: string;
  editorType: string[];
  documentAccess?: string;
  networkAccess: { allowedDomains: string[] };
};

async function readManifest(): Promise<Manifest> {
  const content = await readFile(path.resolve(import.meta.dirname, '../manifest.json'), 'utf8');
  return JSON.parse(content) as Manifest;
}

test('manifest：合法 JSON，入口指向 dist 下的产物，editorType 只有 figma', async () => {
  const manifest = await readManifest();

  assert.equal(typeof manifest.name, 'string');
  assert.ok(manifest.name.length > 0);
  assert.equal(typeof manifest.api, 'string');
  // 清单在插件根，产物在 dist/：与 figma-tools 里其他插件一致。
  assert.equal(manifest.main, 'dist/code.js');
  assert.equal(manifest.ui, 'dist/ui.html');
  assert.deepEqual(manifest.editorType, ['figma']);
});

test('manifest：声明稳定 id，便于在开发插件列表里识别', async () => {
  const manifest = await readManifest();

  assert.equal(manifest.id, 'figma-tools-icon-cutout');
});

test('manifest：新插件必须声明 dynamic-page，不触发整文件加载', async () => {
  const manifest = await readManifest();

  assert.equal(manifest.documentAccess, 'dynamic-page');
});

test('manifest：完全断网——allowedDomains 只有 none（data:/blob: 不受影响）', async () => {
  const manifest = await readManifest();

  assert.deepEqual(manifest.networkAccess, { allowedDomains: ['none'] });
});
