import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

type Manifest = {
  name: string;
  api: string;
  main: string;
  ui: string;
  editorType: string[];
  documentAccess?: string;
  networkAccess: { allowedDomains: string[] };
};

async function readManifest(): Promise<Manifest> {
  const content = await readFile(path.resolve(import.meta.dirname, '../plugin/manifest.json'), 'utf8');
  return JSON.parse(content) as Manifest;
}

test('manifest：合法 JSON，入口指向 code.js / ui.html，editorType 只有 figma', async () => {
  const manifest = await readManifest();

  assert.equal(typeof manifest.name, 'string');
  assert.ok(manifest.name.length > 0);
  assert.equal(typeof manifest.api, 'string');
  assert.equal(manifest.main, 'code.js');
  assert.equal(manifest.ui, 'ui.html');
  assert.deepEqual(manifest.editorType, ['figma']);
});

test('manifest：新插件必须声明 dynamic-page，不触发整文件加载', async () => {
  const manifest = await readManifest();

  assert.equal(manifest.documentAccess, 'dynamic-page');
});

test('manifest：完全断网——allowedDomains 只有 none（data:/blob: 不受影响）', async () => {
  const manifest = await readManifest();

  assert.deepEqual(manifest.networkAccess, { allowedDomains: ['none'] });
});
